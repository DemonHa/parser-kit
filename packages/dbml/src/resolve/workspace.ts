import { ParseError, type Position, type Span } from "@parser-kit/core";
import type { DbmlDocument, Element, Ident, QualifiedName, Use } from "../ast";
import type { DbmlFile, DbmlWorkspace, FileError } from "../workspace";
import type { DbmlModel } from "./model";
import { type DeclarationKind, type FileScope, once, resolveWith } from "./resolve";

// Resolving a workspace, as `@dbml/core`'s `parseDbmlProject` does. Each file
// sees its own declarations and what its `use` / `reuse` statements import:
//
//   - `use` makes a file's imports visible in it; `reuse` also passes them on
//     to files that import it, so `use` is not transitive and `reuse` is;
//   - a list imports the named declarations (`table`, `enum`, `tablepartial`,
//     `note`), what a file shows in a `schema` (`public` with its table
//     groups and their tables), or a `tablegroup` with its tables; `*`
//     imports everything the file passes on;
//   - an alias renames what it imports, and hides the name it had;
//   - refs, records, Deps and Metadata come along from the files a file
//     reaches, where every name they use is visible in it. Metadata applies in
//     import order (a later import's wins), and a file's own last.
//
// Each file resolves on its own: its declarations and its imports' make one
// document, and a name written in an imported file is looked up the way that
// file sees it (`FileScope`). Only errors in the file's own text count for it;
// an imported file reports its own. The model is the entry file's.

/** A declaration a file can see, under the name it sees it by. */
interface Visible {
  kind: DeclarationKind;
  element: Declaration;
  /** The file it is declared in. */
  origin: string;
  schema: string;
  name: string;
  /** The alias it was imported under, renaming it; `null` when it keeps its name. */
  alias: Ident | null;
  /**
   * A table's or enum's own alias (`Table a as A`), when it is visible beside
   * its name: in its own file, and through `*`. Any other import makes it
   * visible by one name, as in `@dbml/core`: a `schema` import by its own
   * alias, a list or a table group by the name it is listed by.
   */
  ownAlias: Ident | null;
  /** The import in the file whose scope this is that brought it; `null` for its own declarations. */
  via: Use | null;
  /**
   * Set for a table a table group import brought: a `schema` import finds it
   * in `public`, by the name it is listed by, and a list doesn't find it.
   */
  member?: true;
}

type Declaration = Extract<Element, { type: "table" | "enum" | "tablePartial" | "tableGroup" | "stickyNote" }>;

const PUBLIC = "public";

/** Errors that two imported files' refs, records or Deps make together. */
const CONFLICTS = [/^Another ref already connects/, /^Another Dep already has/, /has more than one records block$/];

const KIND_OF: Readonly<Record<Declaration["type"], DeclarationKind>> = {
  table: "table",
  enum: "enum",
  tablePartial: "tablePartial",
  tableGroup: "tableGroup",
  stickyNote: "note",
};

const KIND_NAMES: Readonly<Record<DeclarationKind | "schema", string>> = {
  table: "Table",
  enum: "Enum",
  tablePartial: "TablePartial",
  tableGroup: "TableGroup",
  note: "Note",
  schema: "Schema",
};

/** A declaration's own name: `public` for one written without a schema. */
const declaredName = (element: Declaration): { schema: string; name: string } =>
  element.type === "tablePartial" || element.type === "tableGroup"
    ? { schema: PUBLIC, name: element.name.value }
    : { schema: element.name.schema?.value ?? PUBLIC, name: element.name.name.value };

/** A table's or enum's own alias (`Table a as A`). */
const ownAlias = (element: Declaration): Ident | null =>
  element.type === "table" || element.type === "enum" ? element.alias : null;

const display = (schema: string, name: string) => `"${schema === PUBLIC ? "" : `${schema}.`}${name}"`;

/** Resolves a loaded workspace: the entry file's model, and the semantic errors of every file. */
export function resolveWorkspace(workspace: DbmlWorkspace): {
  model: DbmlModel;
  errors: FileError[];
  warnings: FileError[];
} {
  const files = new Map(workspace.files.map((file) => [file.path, file]));
  const errors: FileError[] = [];
  const fail = (path: string, msg: string, span: Span) =>
    errors.push({ path, error: new ParseError(msg, span.start, span.end) });

  // Which file each position is in: every node of a file carries its positions
  // (positions are leaves; the walk allocates nothing per node).
  const fileOf = new WeakMap<object, string>();
  const mark = (node: object, path: string) => {
    if ("row" in node && "col" in node) {
      fileOf.set(node, path);
      return;
    }
    for (const key in node) {
      const child = (node as Record<string, unknown>)[key];
      if (child !== null && typeof child === "object") mark(child, path);
    }
  };
  for (const file of workspace.files) mark(file.document, file.path);
  const pathOf = (position: Position) => fileOf.get(position) ?? null;

  const locals = (file: DbmlFile): Visible[] =>
    file.document.elements.flatMap((element) =>
      element.type in KIND_OF
        ? [
            {
              kind: KIND_OF[element.type as Declaration["type"]],
              element: element as Declaration,
              origin: file.path,
              ...declaredName(element as Declaration),
              alias: null,
              ownAlias: ownAlias(element as Declaration),
              via: null,
            },
          ]
        : [],
    );

  /** What one import of `file` brings: the declarations it names, as `file` sees them. Reports a name it lacks. */
  const imported = (file: DbmlFile, index: number, report: boolean): Visible[] => {
    const { use, path, found } = file.imports[index]!;
    const target = path !== null && found ? files.get(path) : undefined;
    if (!target) return [];
    const offered = exportsOf(target.path);
    const bring = (entries: Visible[], alias: Ident | null = null) =>
      entries.map((entry) => ({
        ...entry,
        via: use,
        ...(alias ? { schema: PUBLIC, name: alias.value, alias, ownAlias: null } : {}),
      }));
    /**
     * The tables a table group brings, which are its own file's (a group can't
     * list an import), each by the name the group lists it by.
     */
    const members = (group: Visible): Visible[] =>
      group.element.type === "tableGroup"
        ? group.element.items.flatMap((member) => {
            if (member.type !== "member") return [];
            const table = find(locals(files.get(group.origin)!), "table", member);
            return table ? [{ ...only(table, member.name.value), member: true as const }] : [];
          })
        : [];
    /** An entry visible by `name` alone: its own name, or its own alias (written unqualified) in its place. */
    const only = (entry: Visible, name: string): Visible =>
      name === entry.name
        ? { ...entry, ownAlias: null, member: undefined }
        : { ...entry, schema: PUBLIC, name, ownAlias: null, member: undefined };
    if (use.imports === null) return bring(offered);
    return use.imports.flatMap((specifier) => {
      const schema = specifier.name.schema?.value ?? PUBLIC;
      const name = specifier.name.name.value;
      const kind = specifier.importKind;
      if (kind === "schema") {
        // As `@dbml/core` does: the schema is one the file's declarations are
        // in (`public` always is), and brings what the file shows in it, each
        // by its declaration's own alias, or else its own name.
        if (name !== PUBLIC && !offered.some((entry) => declaredName(entry.element).schema === name))
          missing(specifier.name.span);
        // A table group is in `public`, and brings its tables as a list of it does.
        const matched = offered.filter((entry) => (entry.member ? PUBLIC : entry.schema) === name);
        return bring([
          ...matched.map((entry) =>
            entry.member || entry.kind === "tableGroup"
              ? { ...entry, member: undefined }
              : {
                  ...entry,
                  name: ownAlias(entry.element)?.value ?? declaredName(entry.element).name,
                  alias: null,
                  ownAlias: null,
                },
          ),
          ...matched.flatMap(members),
        ]);
      }
      // By name; or, for an unqualified name, by a table's or enum's own alias. Either hides the other.
      // A table a reused table group passes on is not there, as in `@dbml/core`: only `*` brings it.
      const listable = offered.filter((entry) => !entry.member);
      let matched: Visible[] = listable
        .filter((entry) => entry.kind === kind && entry.schema === schema && entry.name === name)
        .map((entry) => only(entry, entry.name));
      if (matched.length === 0 && specifier.name.schema === null)
        matched = listable
          .filter((entry) => entry.kind === kind && entry.ownAlias?.value === name)
          .map((entry) => only(entry, name));
      if (matched.length === 0) {
        missing(specifier.name.span);
        return [];
      }
      // Its alias renames a table group alone.
      return [...bring(matched, specifier.alias), ...bring(kind === "tableGroup" ? matched.flatMap(members) : [])];

      function missing(span: Span) {
        if (report) fail(file.path, `${KIND_NAMES[kind]} ${display(schema, name)} is not in "${use.path.value}"`, span);
      }
    });
  };

  // What each file passes on: its declarations and its `reuse` imports. Import
  // cycles pass things round, so this grows to a fixed point.
  const exported = new Map(workspace.files.map((file) => [file.path, locals(file)]));
  const exportsOf = (path: string): Visible[] => exported.get(path) ?? [];
  // The loop stops when a pass leaves every file's export count unchanged. The
  // count, not the contents, on purpose: an unqualified list import falls back
  // to a table's own alias only while nothing matches by name, so an entry can
  // be swapped for another without the count changing (`Table x as T` and a
  // `reuse` of another `T` in one file). Stopping there keeps the entry an
  // earlier pass found, as `@dbml/core` does (pinned in resolve.test.ts).
  for (let changed = true; changed; ) {
    changed = false;
    for (const file of workspace.files) {
      const seen = new Set<string>();
      const next = [
        ...locals(file),
        ...file.imports.flatMap((entry, index) => (entry.use.reexport ? imported(file, index, false) : [])),
      ].filter((entry) => {
        const id = `${entry.origin}\0${entry.kind}\0${entry.schema}\0${entry.name}\0${entry.ownAlias?.value ?? ""}\0${entry.member ? "member" : ""}`;
        return !seen.has(id) && Boolean(seen.add(id));
      });
      if (next.length !== exported.get(file.path)!.length) {
        exported.set(file.path, next);
        changed = true;
      }
    }
  }

  const scopeCache = new Map<string, Visible[]>();
  /** What a file sees: its declarations and every import's, each under every name it is imported by. */
  const scopeOf = (path: string, report = false): Visible[] => {
    const cached = scopeCache.get(path);
    if (cached && !report) return cached;
    const file = files.get(path)!;
    const names = new Map<object, Set<string>>();
    const result = [...locals(file), ...file.imports.flatMap((_, index) => imported(file, index, report))].filter(
      (entry) => {
        const seen = names.get(entry.element) ?? new Set<string>();
        names.set(entry.element, seen);
        const name = `${entry.schema}\0${entry.name}\0${entry.ownAlias?.value ?? ""}`;
        return !seen.has(name) && Boolean(seen.add(name));
      },
    );
    scopeCache.set(path, result);
    return result;
  };

  /** The declaration a name written in `path` refers to there. */
  function lookUp(path: string, kind: DeclarationKind, name: QualifiedName | { schema: null; name: Ident }) {
    return find(scopeOf(path), kind, name);
  }

  /** The entry of `scope` a name refers to: by its name, or, unqualified, by a table's or enum's own alias. */
  function find(scope: Visible[], kind: DeclarationKind, name: QualifiedName | { schema: null; name: Ident }) {
    const schema = name.schema?.value ?? PUBLIC;
    return (
      scope.find((entry) => entry.kind === kind && entry.schema === schema && entry.name === name.name.value) ??
      (name.schema === null
        ? scope.find((entry) => entry.kind === kind && entry.ownAlias?.value === name.name.value)
        : undefined)
    );
  }

  const results = new Map<string, { model: DbmlModel; errors: FileError[] }>();
  // Each file's warnings, filled by every file's pass (see `warn`), then
  // deduplicated and sorted once all have run.
  const warningsOf = new Map(workspace.files.map((file) => [file.path, [] as FileError[]]));
  const conflicts: { file: DbmlFile; origin: string; msg: string; start: Position }[] = [];
  for (const file of workspace.files) {
    const own: FileError[] = [];
    const before = errors.length;
    const scope = scopeOf(file.path, true);
    own.push(...errors.splice(before));
    const report = (msg: string, span: Span) => {
      const path = pathOf(span.start);
      if (path === file.path) own.push({ path: file.path, error: new ParseError(msg, span.start, span.end) });
      // A conflict between what two imported files bring, which neither sees on its own.
      else if (path !== null && CONFLICTS.some((conflict) => conflict.test(msg)))
        conflicts.push({ file, origin: path, msg, start: span.start });
    };
    const ownElements = new Set<object>(file.document.elements);
    /** The name a declaration goes by in this file's document: the first it is seen by. */
    const primary = (element: object) => {
      const here = scope.find((candidate) => candidate.element === element)!;
      return { schema: here.schema === PUBLIC ? null : here.schema, name: here.name };
    };
    const fileScope: FileScope = {
      pathOf,
      imported: (element) => !ownElements.has(element),
      rename: (kind, schema, name, at) => {
        const written = pathOf(at);
        if (written === null) return undefined;
        if (written === file.path) {
          // Another name this file imports a declaration by reads as the one its document uses.
          const entry = find(scope, kind, {
            schema: schema === null ? null : ({ value: schema } as Ident),
            name: { value: name } as Ident,
          } as QualifiedName);
          if (!entry || entry.via === null) return undefined;
          const first = primary(entry.element);
          return first.name === name && (first.schema ?? PUBLIC) === (schema ?? PUBLIC) ? undefined : first;
        }
        const entry = lookUp(written, kind, {
          schema: schema === null ? null : ({ value: schema } as Ident),
          name: { value: name } as Ident,
        } as QualifiedName);
        return entry && scope.some((candidate) => candidate.element === entry.element) ? primary(entry.element) : null;
      },
    };
    // A file's records are checked in every file that brings them: the file
    // they are written in reports their values and keys. A foreign key
    // warning comes from whichever file sees the ref, and goes to the file of
    // the field it points at, as in `@dbml/core`.
    const warn = (msg: string, span: Span, fk?: boolean) => {
      const path = pathOf(span.start);
      if (path !== null && (path === file.path || fk))
        warningsOf.get(path)?.push({ path, error: new ParseError(msg, span.start, span.end) });
    };
    const model = resolveWith(merged(file, scope, own), report, fileScope, warn);
    results.set(file.path, { model, errors: own });
  }

  // A conflict an imported file reports itself is that file's; any other is
  // reported at the import that reaches the file it is written in.
  for (const { file, origin, msg, start } of conflicts) {
    if (results.get(origin)?.errors.some(({ error }) => error.msg === msg && error.start === start)) continue;
    const via = file.imports.find((entry) => entry.path !== null && reaches(entry.path, origin, new Set()));
    if (!via) continue;
    const { span } = via.use.path;
    const error = new ParseError(`${msg}, in "${origin}"`, span.start, span.end);
    const errors = results.get(file.path)!.errors;
    if (!errors.some((other) => other.error.msg === error.msg && other.error.start === span.start))
      errors.push({ path: file.path, error });
  }

  // An import whose file has errors, or imports one that has, is an error too.
  const broken = new Set([...results].filter(([, result]) => result.errors.length > 0).map(([path]) => path));
  for (let changed = true; changed; ) {
    changed = false;
    for (const file of workspace.files)
      if (!broken.has(file.path) && file.imports.some((entry) => entry.path !== null && broken.has(entry.path))) {
        broken.add(file.path);
        changed = true;
      }
  }
  for (const file of workspace.files) {
    const result = results.get(file.path)!;
    for (const entry of file.imports)
      if (entry.path !== null && broken.has(entry.path))
        result.errors.push({
          path: file.path,
          error: new ParseError(
            `The import "${entry.use.path.value}" has errors`,
            entry.use.path.span.start,
            entry.use.path.span.end,
          ),
        });
    result.errors.sort((a, b) => a.error.start.row - b.error.start.row || a.error.start.col - b.error.start.col);
  }

  /** Whether `from`, or a file it imports, is `to`. */
  function reaches(from: string, to: string, seen: Set<string>): boolean {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (files.get(from)?.imports ?? []).some((entry) => entry.path !== null && reaches(entry.path, to, seen));
  }

  const entry = workspace.files[0];
  return {
    model: entry ? results.get(entry.path)!.model : emptyModel(),
    errors: workspace.files.flatMap((file) => results.get(file.path)!.errors),
    warnings: workspace.files.flatMap((file) =>
      once(warningsOf.get(file.path)!.map(({ error }) => error))
        .sort((a, b) => a.start.row - b.start.row || a.start.col - b.start.col)
        .map((error) => ({ path: file.path, error })),
    ),
  };

  /**
   * One file's document: the declarations it imports (renamed by an alias),
   * then the refs, records, Deps and Metadata of the files it reaches, then
   * its own elements. Reports what only the import makes wrong: two imports of
   * one name, and an imported table whose partial isn't imported too.
   */
  function merged(file: DbmlFile, scope: Visible[], own: FileError[]): DbmlDocument {
    const add = (msg: string, span: Span) =>
      own.push({ path: file.path, error: new ParseError(msg, span.start, span.end) });
    const ownElements = new Set<object>(file.document.elements);
    const declarations: Element[] = [];
    const taken = new Map<string, Visible>();
    const added = new Set<object>();
    for (const entry of scope) {
      if (entry.via === null || ownElements.has(entry.element)) continue;
      if (added.has(entry.element)) continue;
      // The names it takes here: the one it goes by, and a table's or enum's own alias where that is visible.
      const names: [string, string][] = [[entry.schema, entry.name]];
      if (entry.ownAlias && !entry.alias) names.push([PUBLIC, entry.ownAlias.value]);
      const clash = names.find(([schema, name]) => {
        const other = taken.get(`${entry.kind}\0${schema}\0${name}`);
        return other && other.element !== entry.element;
      });
      if (clash) {
        add(`${KIND_NAMES[entry.kind]} ${display(clash[0], clash[1])} is imported twice`, entry.via.path.span);
        continue;
      }
      for (const [schema, name] of names) taken.set(`${entry.kind}\0${schema}\0${name}`, entry);
      if (entry.element.type === "table")
        for (const item of entry.element.items)
          if (item.type === "partialInjection") {
            const partial = lookUp(entry.origin, "tablePartial", { schema: null, name: item.name });
            if (!partial || !scope.some((candidate) => candidate.element === partial.element))
              add(
                `Table ${display(entry.schema, entry.name)} injects TablePartial "${item.name.value}", which isn't imported`,
                entry.via.path.span,
              );
          }
      added.add(entry.element);
      declarations.push(renamed(entry));
    }
    // The files this one reaches, in import order, each after the files it imports.
    const reached: DbmlFile[] = [];
    const visit = (path: string) => {
      const next = files.get(path);
      if (!next || reached.includes(next) || next === file) return;
      reached.push(next);
      for (const entry of next.imports) if (entry.path !== null) visit(entry.path);
      reached.push(reached.splice(reached.indexOf(next), 1)[0]!);
    };
    for (const entry of file.imports) if (entry.path !== null) visit(entry.path);
    const brought = reached.flatMap((other) =>
      other.document.elements.filter(
        (element) =>
          element.type === "ref" || element.type === "records" || element.type === "dep" || element.type === "metadata",
      ),
    );
    return { ...file.document, elements: [...declarations, ...brought, ...file.document.elements] };
  }
}

/**
 * A declaration as an importing file sees it: under its alias, or the name it
 * is visible by, with its own alias only where that is visible too.
 */
const renamed = ({ element, alias, schema, name, ownAlias }: Visible): Element => {
  switch (element.type) {
    case "table":
    case "enum": {
      const span = element.name.span;
      const visible = declaredName(element);
      return {
        ...element,
        name: alias
          ? { schema: null, name: alias, span: alias.span }
          : visible.schema === schema && visible.name === name
            ? element.name
            : { schema: schema === PUBLIC ? null : { value: schema, span }, name: { value: name, span }, span },
        alias: ownAlias,
      };
    }
    case "stickyNote":
      return alias ? { ...element, name: { schema: null, name: alias, span: alias.span } } : element;
    default:
      return alias ? { ...element, name: alias } : element;
  }
};

const emptyModel = (): DbmlModel => ({
  frontMatter: null,
  project: null,
  schemas: [],
  refs: [],
  deps: [],
  tableGroups: [],
  stickyNotes: [],
  diagramViews: [],
});
