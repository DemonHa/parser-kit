import { ParseError, type Position, type Span } from "@parser-kit/core";
import type {
  Column,
  DataType,
  DbmlDocument,
  Dep,
  DepEndpoint,
  DiagramView,
  DiagramViewCategory,
  DiagramViewEntry,
  Element,
  Endpoint,
  Enum,
  Ident,
  IndexEntry,
  Metadata,
  Note,
  QualifiedName,
  RecordField,
  Records,
  Relation,
  Setting,
  Table,
  TableGroup,
  TableItem,
  TablePartial,
  Value,
} from "../ast";
import type {
  Cardinality,
  DbmlModel,
  ModelCheck,
  ModelColumn,
  ModelColumnType,
  ModelDep,
  ModelDepEnd,
  ModelDiagramView,
  ModelEndpoint,
  ModelEnum,
  ModelIndex,
  ModelProject,
  ModelProperty,
  ModelRecords,
  ModelRecordValue,
  ModelRef,
  ModelSchema,
  ModelSource,
  ModelStickyNote,
  ModelTable,
  ModelTableGroup,
  ModelViewSelection,
} from "./model";

// The semantic pass. It walks a parsed document once per concern (names,
// partials and tables, records, refs, groups), builds the model and reports
// what `@dbml/core`'s validator and model would reject, no more: the checks
// mirror its own. An item that fails a check is reported and left out of the
// model, and resolution goes on, so one mistake costs one error.
//
// Messages state the problem plainly (`Table "users" is defined twice`), as
// `@dbml/core`'s validator words them; `Expected X but found Y` is for parse
// errors. Each points at the offending name, or at the item when it has none.

const PUBLIC = "public";

/**
 * `warnings` with a repeat (the same message at the same place: a column that
 * is `pk` and in a `pk` index, or a workspace file's passes) left out.
 */
export const once = <T extends { start: Position; msg: string }>(warnings: T[]): T[] => {
  const seen = new Set<string>();
  return warnings.filter(({ start, msg }) => {
    const id = `${start.row}:${start.col}:${msg}`;
    return !seen.has(id) && Boolean(seen.add(id));
  });
};

/** Resolves a parsed document: its model, and the semantic errors and the warnings, each in source order. */
export function resolveDocument(doc: DbmlDocument): {
  model: DbmlModel;
  errors: ParseError[];
  warnings: ParseError[];
} {
  const errors: ParseError[] = [];
  const warnings: ParseError[] = [];
  const into = (list: ParseError[]) => (msg: string, span: Span) =>
    list.push(new ParseError(msg, span.start, span.end));
  const model = resolveWith(doc, into(errors), undefined, into(warnings));
  for (const list of [errors, warnings]) list.sort((a, b) => a.start.row - b.start.row || a.start.col - b.start.col);
  return { model, errors, warnings: once(warnings) };
}

/** Kinds of declaration a name may refer to across files. */
export type DeclarationKind = "table" | "enum" | "tablePartial" | "tableGroup" | "note";

/**
 * How one file of a workspace sees the others. A name written in another
 * file (an imported table's inline ref, a ref an imported file brings) is
 * looked up in that file's scope and renamed to how this file sees the same
 * declaration, or is hidden here.
 */
export interface FileScope {
  /** The file a position is in. */
  pathOf(position: Position): string | null;
  /** Whether an element of this file's document comes from another file. */
  imported(element: object): boolean;
  /**
   * For a name written in another file: its name in this file (`schema` `null`
   * for an unqualified one), or `null` when this file can't see it.
   * `undefined` when it is written in this file.
   */
  rename(
    kind: DeclarationKind,
    schema: string | null,
    name: string,
    at: Position,
  ): { schema: string | null; name: string } | null | undefined;
}

/**
 * Resolves `doc`, reporting errors through `report` and warnings (what
 * `@dbml/core`'s compiler reports as infos: records values that don't fit
 * their column, repeated or missing keys, refs to values that aren't there)
 * through `warn`, flagging ref warnings, which a workspace takes from any
 * file; with a `scope`, as one file of a workspace.
 */
export const resolveWith = (doc: DbmlDocument, report: Report, scope?: FileScope, warn: Report = () => {}): DbmlModel =>
  new Resolver(doc, report, scope, warn).run();

export type Report = (msg: string, span: Span, fk?: boolean) => void;

/**
 * A copy of an AST value or span, so the model shares no object with the tree:
 * changing one never changes the other. AST nodes are plain JSON.
 */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** An entity's source: the span copied, and the file it is in (`null` for a single document). */
type Source = (span: Span) => ModelSource;

const key = (schema: string, name: string) => `${schema}\0${name}`;

/** `"t"`, or `"s.t"` outside the `public` schema. */
const display = (schema: string | null, name: string) =>
  `"${schema === null || schema === PUBLIC ? "" : `${schema}.`}${name}"`;

/** A table being built: the model entry plus what later passes look up. */
interface Built {
  table: ModelTable;
  ast: Table;
  /** Each final column's inline refs: the column, its settings' refs, and the partial it came from. */
  inline: { column: ModelColumn; refs: RefSetting[]; partial: TablePartial | null }[];
}

type RefSetting = Extract<Setting, { kind: "ref" }>;

/** An endpoint resolved to a table and existing columns. */
interface Resolved {
  table: ModelTable;
  columns: string[];
}

class Resolver {
  private readonly tables = new Map<string, Built>();
  /** Table aliases, and the names of `public` tables, which share one namespace. */
  private readonly tableAliases = new Map<string, Built>();
  private readonly enums = new Map<string, ModelEnum>();
  private readonly enumAliases = new Map<string, ModelEnum>();
  /** Aliases alone, which `public.alias` also reaches. */
  private readonly tableAliasesOnly = new Map<string, Built>();
  private readonly enumAliasesOnly = new Map<string, ModelEnum>();
  private readonly partials = new Map<string, TablePartial>();
  /** A partial column's inline ref target, resolved once (and reported once) at the partial. */
  private readonly partialTargets = new Map<RefSetting, Resolved | null>();
  /** What Metadata and DiagramViews look up, filled in as each element is resolved. */
  private readonly refOf = new Map<object, ModelRef>();
  private readonly depOf = new Map<object, ModelDep>();
  private readonly groups = new Map<string, ModelTableGroup>();
  /**
   * Sticky notes by name, with the schema their name was written with
   * (`public` when none): a DiagramView finds only those in `public`, and
   * Metadata only by the same schema.
   */
  private readonly stickies = new Map<string, { note: ModelStickyNote; schema: string }>();
  /** Each table's records rows that take part in key and FK checks (no field-count error), with their values. */
  private readonly keyRows = new Map<ModelTable, KeyRow[]>();
  /** Primary key indexes made from two or more `pk` columns, and the columns that lost their `pk` flag to one. */
  private readonly madePk = new WeakSet<object>();
  /** Every schema a table, an enum or a sticky note was written in, and `public`. */
  private readonly schemaNames = new Set<string>([PUBLIC]);

  constructor(
    private readonly doc: DbmlDocument,
    private readonly report: Report,
    private readonly scope?: FileScope,
    private readonly warn: Report = () => {},
  ) {}

  /** The source of an entity at `span`, in this resolution's file. */
  private readonly source: Source = (span) => ({ path: this.scope?.pathOf(span.start) ?? null, span: copy(span) });

  /** How a name written at `at` reads in this file (see `FileScope.rename`); unchanged in a single document. */
  private seen(kind: DeclarationKind, schema: string | null, name: string, at: Position) {
    const renamed = this.scope?.rename(kind, schema, name, at);
    return renamed === undefined ? { schema, name } : renamed;
  }

  run(): DbmlModel {
    const of = <T extends Element["type"]>(type: T) =>
      this.doc.elements.filter((element): element is Extract<Element, { type: T }> => element.type === type);

    for (const element of this.doc.elements) this.checkElementSettings(element);

    const enums = new Map(of("enum").flatMap((element) => this.declareEnum(element).map((entry) => [element, entry])));
    for (const partial of of("tablePartial")) this.declarePartial(partial);
    const built = of("table").flatMap((table) => this.declareTable(table));
    for (const entry of built) this.mergeTable(entry);
    for (const partial of this.partials.values()) this.checkPartial(partial);
    this.attachRecords(built);

    const schemas: ModelSchema[] = [];
    const schemaOf = (name: string) => {
      let schema = schemas.find((entry) => entry.name === name);
      if (!schema) schemas.push((schema = { name, tables: [], enums: [] }));
      return schema;
    };
    for (const element of this.doc.elements) {
      if (element.type === "table") {
        const entry = built.find((candidate) => candidate.ast === element);
        if (entry) schemaOf(entry.table.schema).tables.push(entry.table);
      } else if (element.type === "enum") {
        const entry = enums.get(element);
        if (entry) schemaOf(entry.schema).enums.push(entry);
      }
    }

    const frontMatter = this.doc.frontMatter?.entries ?? [];
    for (const element of this.doc.elements)
      if (element.type === "table" || element.type === "enum" || element.type === "stickyNote")
        this.schemaNames.add(element.name.schema?.value ?? PUBLIC);
    const model: DbmlModel = {
      frontMatter:
        frontMatter.length === 0
          ? null
          : Object.fromEntries(frontMatter.map(({ key, value }) => [key.value, value.value])),
      project: this.project(of("project")),
      schemas,
      refs: this.refs(built),
      deps: this.deps(built),
      tableGroups: this.tableGroups(of("tableGroup")),
      stickyNotes: this.stickyNotes(of("stickyNote")),
      diagramViews: this.diagramViews(of("diagramView")),
    };
    checkKeys(
      built.map((entry) => entry.table),
      model.refs,
      (table) => this.keyRows.get(table) ?? [],
      this.madePk,
      this.warn,
    );
    for (const metadata of of("metadata")) this.applyMetadata(metadata);
    // A single document's imports aren't loaded: each is reported, and the
    // rest resolves as if it imported nothing.
    if (!this.scope)
      for (const use of of("use"))
        this.report(`The import "${use.path.value}" is not loaded: resolve() reads one document`, use.path.span);
    return model;
  }

  // --- Lookups ---

  /**
   * The table a name refers to. An unqualified name may be an alias, and so
   * may a name in `public` (`public.U`), except where `@dbml/core` doesn't
   * look (a table group member). Reports nothing.
   */
  private findTable(written: QualifiedName, publicAlias = true): Built | undefined {
    const name = this.seen("table", written.schema?.value ?? null, written.name.value, written.span.start);
    if (name === null) return undefined;
    if (name.schema === null) return this.tableAliases.get(name.name);
    const found = this.tables.get(key(name.schema, name.name));
    if (found || !publicAlias || name.schema !== PUBLIC) return found;
    return this.tableAliasesOnly.get(name.name);
  }

  private lookUpTable(name: QualifiedName, publicAlias = true): Built | undefined {
    const found = this.findTable(name, publicAlias);
    if (!found) this.report(`Table ${display(name.schema?.value ?? null, name.name.value)} does not exist`, name.span);
    return found;
  }

  /** The enum `schema.name` (an unqualified or `public` name may be an alias), if declared. */
  private findEnum(writtenSchema: string | null, writtenName: string, at: Position): ModelEnum | undefined {
    const seen = this.seen("enum", writtenSchema, writtenName, at);
    if (seen === null) return undefined;
    const { schema, name } = seen;
    if (schema === null) return this.enumAliases.get(name);
    const found = this.enums.get(key(schema, name));
    return found ?? (schema === PUBLIC ? this.enumAliasesOnly.get(name) : undefined);
  }

  // --- Settings ---

  /** Every settings list of an element, checked for repeats and for `null` with `not null`. */
  private checkElementSettings(element: Element) {
    const lists: Setting[][] = [];
    const columns = (items: readonly TableItem[]) => {
      for (const item of items) {
        if (item.type === "column") lists.push(item.settings);
        else if (item.type === "indexes" || item.type === "checks")
          for (const entry of item.entries) lists.push(entry.settings);
        else if (item.type === "records") lists.push(item.settings);
      }
    };
    switch (element.type) {
      case "table":
      case "tablePartial":
        lists.push(element.settings);
        columns(element.items);
        break;
      case "enum":
        for (const value of element.values) lists.push(value.settings);
        break;
      case "ref":
      case "tableGroup":
      case "stickyNote":
      case "records":
        lists.push(element.settings);
        break;
      case "project":
      // A Dep's settings and edges are checked once Deps are resolved.
      case "dep":
      // A DiagramView takes no settings; its names are checked once views are resolved.
      case "diagramView":
      // A Metadata block's properties are checked, and applied to their target, once Metadata is resolved.
      case "metadata":
      // A use or reuse has no settings; what it imports is resolved across files.
      case "use":
        break;
    }
    for (const settings of lists) this.checkSettings(settings);
  }

  /**
   * Repeated settings, `null` with `not null`, and colour literals (`#…`) that
   * aren't 3 or 6 hex digits, as a custom property's value too.
   */
  private checkSettings(settings: readonly Setting[]) {
    const seen = new Set<string>();
    for (const setting of settings) {
      if (setting.kind === "property" && setting.value.kind === "color" && !isHexColor(setting.value.value))
        this.report(badColor(setting.key.value.toLowerCase(), setting.value.value), setting.value.span);
      const name = settingKey(setting);
      if (name === null) continue;
      if (seen.has(name)) {
        const written = setting.kind === "pk" ? setting.spelling : name;
        this.report(`"${written}" is set more than once`, setting.span);
      }
      seen.add(name);
      if (setting.kind === "null" && seen.has(setting.not ? "null" : "not null"))
        this.report(`"null" and "not null" can't both be set`, setting.span);
    }
  }

  /** A known colour setting's value; `null` when it is invalid (`checkSettings` reports it). */
  private color(settings: readonly Setting[], name: string): string | null {
    return settingText(settings, name, (text) => isHexColor(text) || text === "none");
  }

  // --- Enums ---

  private declareEnum(element: Enum): ModelEnum[] {
    const schema = element.name.schema?.value ?? PUBLIC;
    const name = element.name.name.value;
    const values: ModelEnum["values"] = [];
    for (const value of element.values) {
      if (values.some((other) => other.name === value.name.value)) {
        this.report(
          `Enum value "${value.name.value}" is defined twice in enum ${display(schema, name)}`,
          value.name.span,
        );
        continue;
      }
      values.push({ name: value.name.value, note: noteOf(value.settings), source: this.source(value.span) });
    }
    if (element.values.length === 0) this.report(`Enum ${display(schema, name)} has no values`, element.name.span);
    const entry: ModelEnum = {
      schema,
      name,
      alias: element.alias?.value ?? null,
      values,
      source: this.source(element.span),
    };

    if (this.enums.has(key(schema, name)) || (schema === PUBLIC && this.enumAliases.has(name))) {
      this.report(`Enum ${display(schema, name)} is defined twice`, element.name.span);
      return [];
    }
    this.enums.set(key(schema, name), entry);
    if (schema === PUBLIC) this.enumAliases.set(name, entry);
    if (element.alias) {
      // An alias may repeat the enum's own name.
      const taken = this.enumAliases.get(element.alias.value);
      if (taken && taken !== entry) {
        this.report(`Enum alias "${element.alias.value}" is already a name in use`, element.alias.span);
        entry.alias = null;
      } else {
        this.enumAliases.set(element.alias.value, entry);
        this.enumAliasesOnly.set(element.alias.value, entry);
      }
    }
    return [entry];
  }

  // --- Partials and tables ---

  private declarePartial(partial: TablePartial) {
    const name = partial.name.value;
    if (this.partials.has(name)) {
      this.report(`TablePartial "${name}" is defined twice`, partial.name.span);
      return;
    }
    this.partials.set(name, partial);
  }

  private declareTable(table: Table): Built[] {
    const schema = table.name.schema?.value ?? PUBLIC;
    const name = table.name.name.value;
    if (this.tables.has(key(schema, name)) || (schema === PUBLIC && this.tableAliases.has(name))) {
      this.report(`Table ${display(schema, name)} is defined twice`, table.name.span);
      return [];
    }
    const entry: Built = {
      ast: table,
      inline: [],
      table: {
        schema,
        name,
        alias: table.alias?.value ?? null,
        columns: [],
        indexes: [],
        checks: [],
        note: null,
        headerColor: null,
        properties: customProperties(this.source, table.settings, ["headercolor"]),
        records: null,
        source: this.source(table.span),
      },
    };
    this.tables.set(key(schema, name), entry);
    if (schema === PUBLIC) this.tableAliases.set(name, entry);
    if (table.alias) {
      // An alias may repeat the table's own name.
      const taken = this.tableAliases.get(table.alias.value);
      if (taken && taken !== entry) {
        this.report(`Table alias "${table.alias.value}" is already a name in use`, table.alias.span);
        entry.table.alias = null;
      } else {
        this.tableAliases.set(table.alias.value, entry);
        this.tableAliasesOnly.set(table.alias.value, entry);
      }
    }
    return [entry];
  }

  /**
   * A table's or a partial's own columns, with repeats reported and left out.
   * A table's enum defaults are checked; `@dbml/core` doesn't check a partial's.
   */
  private ownColumns(items: readonly TableItem[], owner: string, checkDefaults: boolean): Map<string, Column> {
    const columns = new Map<string, Column>();
    for (const item of items) {
      if (item.type !== "column") continue;
      if (columns.has(item.name.value)) {
        this.report(`Column "${item.name.value}" is defined twice in ${owner}`, item.name.span);
        continue;
      }
      columns.set(item.name.value, item);
    }
    if (checkDefaults) for (const column of columns.values()) this.checkDefault(column);
    return columns;
  }

  /** A default naming an enum value (`e.a`, `s.e.a`) must name a declared enum and one of its values. */
  private checkDefault(column: Column) {
    const setting = last(settingsOf(column.settings, "default"));
    if (setting?.value.kind === "enumConstant") this.checkEnumValue(setting.value.path);
  }

  /**
   * An enum value (`e.a`, `s.e.a`), in a default or a records field, must name
   * a declared enum and one of its values. True when it reported an error.
   */
  private checkEnumValue(path: readonly Ident[]): boolean {
    const member = path[path.length - 1]!;
    const enumName = path[path.length - 2]!;
    const schema = path.length === 3 ? path[0]!.value : null;
    const found = this.findEnum(schema, enumName.value, enumName.span.start);
    if (!found) this.report(`Enum ${display(schema, enumName.value)} does not exist`, enumName.span);
    else if (!found.values.some((value) => value.name === member.value))
      this.report(`Enum ${display(found.schema, found.name)} has no value "${member.value}"`, member.span);
    else return false;
    return true;
  }

  /** Repeated `Note` items in a body: one is allowed. */
  private checkNotes(items: readonly { type: string }[], owner: string) {
    const notes = items.filter((item): item is Note => item.type === "note");
    for (const note of notes.slice(1)) this.report(`${owner} has more than one note`, note.span);
  }

  /** An index's columns must exist in `columns`, appear once, and not be `desc` in a primary key index. */
  private checkIndexes(items: readonly TableItem[], columns: ReadonlySet<string>, owner: string) {
    for (const item of items) {
      if (item.type !== "indexes") continue;
      for (const entry of item.entries) {
        const pk = entry.settings.some((setting) => setting.kind === "pk");
        const seen = new Set<string>();
        for (const column of indexColumns(entry)) {
          if (pk && column.order === "desc")
            this.report("A primary key index can't sort a column in descending order", column.span);
          if (column.kind !== "column") continue;
          const name = column.name.value;
          if (!columns.has(name)) this.report(`Column "${name}" does not exist in ${owner}`, column.name.span);
          else if (seen.has(name)) this.report(`Column "${name}" appears twice in this index`, column.name.span);
          seen.add(name);
        }
      }
    }
  }

  /**
   * Merges a table's partials into it, as `@dbml/core` merges them: a
   * partial's columns take the place of its injection; a column the table
   * defines wins over a partial's of the same name, and among partials the
   * last injected wins; `note` and `headercolor` follow the same precedence;
   * the partials' indexes and checks come first, the last injected first.
   */
  private mergeTable(entry: Built) {
    const { ast, table } = entry;
    const owner = `table ${display(table.schema, table.name)}`;
    const own = this.ownColumns(ast.items, owner, true);
    this.checkNotes(ast.items, `Table ${display(table.schema, table.name)}`);

    // Each injection's partial; an unknown or repeated one is reported and adds nothing.
    const injected = new Map<TableItem, TablePartial>();
    const injectedNames = new Set<string>();
    let unknownPartial = false;
    for (const item of ast.items) {
      if (item.type !== "partialInjection") continue;
      const seen = this.seen("tablePartial", null, item.name.value, item.name.span.start);
      const partial = seen ? this.partials.get(seen.name) : undefined;
      if (!partial) {
        this.report(`TablePartial "${item.name.value}" does not exist`, item.name.span);
        unknownPartial = true;
      } else if (injectedNames.has(item.name.value))
        this.report(`TablePartial "${item.name.value}" is injected twice`, item.name.span);
      else injected.set(item, partial);
      injectedNames.add(item.name.value);
    }
    const lastFirst = [...injected].reverse();

    // Which injection supplies each column name the table doesn't define.
    const taken = new Set(own.keys());
    const supplier = new Map<string, TableItem>();
    for (const [item, partial] of lastFirst)
      for (const column of partialColumns(partial))
        if (!taken.has(column.name.value)) {
          taken.add(column.name.value);
          supplier.set(column.name.value, item);
        }

    for (const item of ast.items) {
      if (item.type === "column") {
        if (own.get(item.name.value) !== item) continue;
        const column = this.column(item, null);
        table.columns.push(column);
        entry.inline.push({ column, refs: settingsOf(item.settings, "ref"), partial: null });
      }
      const partial = injected.get(item);
      if (!partial) continue;
      for (const ast of partialColumns(partial)) {
        if (supplier.get(ast.name.value) !== item) continue;
        const column = this.column(ast, partial.name.value);
        table.columns.push(column);
        entry.inline.push({ column, refs: settingsOf(ast.settings, "ref"), partial });
      }
    }

    const partialBodies = lastFirst.map(([, partial]) => partial);
    // Each body (each partial, the last injected first, then the table) adds
    // its indexes, then, when two or more of its own columns are `pk`, a
    // primary key index over them. Those columns, where they reach the table,
    // lose their own flag. A column the table shadows still counts for its
    // partial's index, as `@dbml/core` builds it.
    const bodyIndexes = (items: readonly TableItem[], partial: string | null, span: Span): ModelIndex[] => {
      const result = indexes(items, this.source);
      const pk = items.filter((item): item is Column => item.type === "column" && isPk(item));
      const names = [...new Set(pk.map((column) => column.name.value))];
      if (names.length < 2) return result;
      const made: ModelIndex = {
        columns: names.map((name) => ({ kind: "column", value: name, order: null })),
        name: null,
        type: null,
        unique: false,
        pk: true,
        note: null,
        source: this.source(span),
      };
      result.push(made);
      this.madePk.add(made);
      for (const column of table.columns)
        if (column.partial === partial && names.includes(column.name)) {
          column.pk = false;
          this.madePk.add(column);
        }
      return result;
    };
    table.indexes = [
      ...partialBodies.flatMap((partial) => bodyIndexes(partial.items, partial.name.value, partial.span)),
      ...bodyIndexes(ast.items, null, ast.span),
    ];
    table.checks = [
      ...partialBodies.flatMap((partial) =>
        checks(partial.items, this.source).map((check) => ({
          ...check,
          name: check.name === null ? null : `${table.name}.${check.name}`,
        })),
      ),
      ...checks(ast.items, this.source),
    ];
    const fromPartials = <T>(pick: (partial: TablePartial) => T | null): T | null =>
      partialBodies.map(pick).find((value) => value !== null) ?? null;
    table.note =
      bodyNote(ast.items, ast.settings) ?? fromPartials((partial) => bodyNote(partial.items, partial.settings));
    table.headerColor =
      this.color(ast.settings, "headercolor") ?? fromPartials((partial) => this.color(partial.settings, "headercolor"));

    this.checkIndexes(ast.items, new Set(table.columns.map((column) => column.name)), owner);
    if (table.columns.length === 0 && !unknownPartial)
      this.report(`Table ${display(table.schema, table.name)} has no columns`, ast.name.span);
  }

  /** A partial's own checks, made once whether or not a table injects it. */
  private checkPartial(partial: TablePartial) {
    const owner = `table partial "${partial.name.value}"`;
    const columns = this.ownColumns(partial.items, owner, false);
    this.checkNotes(partial.items, `TablePartial "${partial.name.value}"`);
    this.checkIndexes(partial.items, new Set(columns.keys()), owner);
    for (const column of columns.values())
      for (const ref of settingsOf(column.settings, "ref")) this.partialTargets.set(ref, this.target(ref.target));
  }

  private column(column: Column, partial: string | null): ModelColumn {
    const { settings } = column;
    const nullSetting = last(settingsOf(settings, "null"));
    const defaultSetting = last(settingsOf(settings, "default"));
    return {
      name: column.name.value,
      type: this.columnType(column.dataType),
      pk: isPk(column),
      unique: settings.some((setting) => setting.kind === "unique"),
      notNull: nullSetting ? nullSetting.not : null,
      increment: settings.some((setting) => setting.kind === "increment"),
      default: defaultSetting ? copy(defaultSetting.value) : null,
      note: noteOf(settings),
      checks: settingsOf(settings, "check").map((check) => ({
        expression: check.expression.value,
        source: this.source(check.span),
      })),
      properties: customProperties(this.source, settings, []),
      partial,
      source: this.source(column.span),
    };
  }

  private columnType(dataType: DataType): ModelColumnType {
    const schema = dataType.name.schema?.value ?? null;
    const name = dataType.name.name.value;
    const found = this.findEnum(schema, name, dataType.name.span.start);
    return {
      schema,
      name,
      args: dataType.args?.map(typeArg) ?? null,
      arraySizes: dataType.arraySizes.map((size) => size?.value ?? null),
      enum: found ? { schema: found.schema, name: found.name } : null,
    };
  }

  // --- Records ---

  /** Gives each table its records block, from its body or the top level; a table takes one. */
  private attachRecords(built: readonly Built[]) {
    // In document order: within one file, source order; in a workspace file, its imports' before its own.
    const blocks: { records: Records; entry: Built | undefined }[] = [];
    const byTable = new Map(built.map((entry) => [entry.ast, entry]));
    for (const element of this.doc.elements) {
      if (element.type === "records") {
        if (element.table === null) throw new Error("a top-level records block names its table");
        blocks.push({ records: element, entry: this.lookUpTable(element.table) });
      } else if (element.type === "table") {
        const entry = byTable.get(element);
        if (entry) for (const item of element.items) if (item.type === "records") blocks.push({ records: item, entry });
      }
    }

    for (const { records, entry } of blocks) {
      // A field or row with an error of its own draws no warnings. (`@dbml/core` reports no infos at all once
      // most errors are found; here only the field or row at fault is quiet.)
      const quiet = new Set<object>();
      for (const row of records.rows)
        for (const field of row.fields)
          if (field.kind === "enumConstant" && this.checkEnumValue(field.path)) quiet.add(field);
      if (!entry) continue;
      const { table } = entry;
      if (table.records) {
        this.report(
          `Table ${display(table.schema, table.name)} has more than one records block`,
          records.table?.span ?? records.span,
        );
        continue;
      }
      const names = new Set(table.columns.map((column) => column.name));
      let ok = true;
      const listed = new Set<string>();
      for (const column of records.columns ?? []) {
        if (!names.has(column.value)) {
          this.report(
            `Column "${column.value}" does not exist in table ${display(table.schema, table.name)}`,
            column.span,
          );
          ok = false;
        } else if (records.table !== null && listed.has(column.value)) {
          this.report(`Column "${column.value}" is listed twice in this records block`, column.span);
          ok = false;
        }
        listed.add(column.value);
      }
      if (!ok) continue;
      const columns = records.columns?.map((column) => column.value) ?? table.columns.map((column) => column.name);
      const byName = new Map(table.columns.map((column) => [column.name, column]));
      // A block that lists no columns is left out by `@dbml/core`, its rows unchecked.
      for (const row of records.rows)
        if (columns.length > 0 && row.fields.length !== columns.length && quiet.add(row))
          this.report(
            `This row has ${row.fields.length} ${row.fields.length === 1 ? "value" : "values"} for ${columns.length} ${columns.length === 1 ? "column" : "columns"}`,
            row.span,
          );
      const block: ModelRecords = {
        columns,
        rows: records.rows.map((row) => ({
          fields: copy(row.fields),
          values: row.fields.map((field, index) => {
            const column = byName.get(columns[index] ?? "");
            const members = column?.type.enum && this.enums.get(key(column.type.enum.schema, column.type.enum.name));
            const warn = quiet.has(row) || quiet.has(field) ? undefined : (msg: string) => this.warn(msg, field.span);
            return recordValue(field, column, warn, members ? members.values.map((value) => value.name) : []);
          }),
          source: this.source(row.span),
        })),
        source: this.source(records.span),
      };
      table.records = block;
      this.keyRows.set(
        table,
        records.rows.flatMap((row, index) =>
          // A row with an error anywhere, like one with the wrong field count, takes no part in key and ref checks.
          quiet.has(row) || row.fields.some((field) => quiet.has(field))
            ? []
            : [{ fields: row.fields, values: block.rows[index]!.values, block: records.span }],
        ),
      );
    }
  }

  // --- Refs ---

  /** An endpoint's table and columns, reported and `null` when either doesn't exist. */
  private target(end: Endpoint): Resolved | null {
    const found = this.lookUpTable(end.table);
    if (!found) return null;
    const names = new Set(found.table.columns.map((column) => column.name));
    let ok = true;
    for (const column of end.columns)
      if (!names.has(column.value)) {
        this.report(
          `Column "${column.value}" does not exist in table ${display(found.table.schema, found.table.name)}`,
          column.span,
        );
        ok = false;
      }
    return ok ? { table: found.table, columns: end.columns.map((column) => column.value) } : null;
  }

  private refs(built: readonly Built[]): ModelRef[] {
    const refs: ModelRef[] = [];
    const seen = new Set<string>();
    /** Adds a ref; one a partial injects is dropped silently when another ref has its endpoints. */
    const add = (ref: ModelRef, span: Span, injected = false, element?: object) => {
      const [left, right] = ref.endpoints;
      if (left.columns.length !== right.columns.length) {
        this.report("The two endpoints of a ref have different numbers of columns", span);
        return;
      }
      const ends = ref.endpoints.map((end) => JSON.stringify([end.schema, end.table, [...end.columns].sort()])).sort();
      if (ends[0] === ends[1]) {
        this.report("The two endpoints of a ref are the same", span);
        return;
      }
      const pair = ends.join("\0");
      if (seen.has(pair)) {
        if (!injected) this.report("Another ref already connects these endpoints", span);
        return;
      }
      seen.add(pair);
      refs.push(ref);
      if (element) this.refOf.set(element, ref);
    };

    // `@dbml/core` adds the refs partials inject after every other ref.
    const injected: [ModelRef, Span][] = [];
    const byTable = new Map(built.map((entry) => [entry.ast, entry]));
    for (const element of this.doc.elements) {
      if (element.type === "ref") {
        const left = this.target(element.left);
        const right = this.target(element.right);
        if (!left || !right) continue;
        const [l, r] = cardinalities(element.relation);
        const { settings } = element;
        const action = (on: "delete" | "update") =>
          last(settingsOf(settings, "action").filter((setting) => setting.on === on))?.action ?? null;
        add(
          {
            name: element.name?.value ?? null,
            endpoints: [endpoint(left, l), endpoint(right, r)],
            foreignKey: foreignKey(element.relation, 1),
            inline: false,
            onDelete: action("delete"),
            onUpdate: action("update"),
            color: this.color(settings, "color"),
            inactive: settings.some((setting) => setting.kind === "inactive"),
            note: noteOf(settings),
            properties: customProperties(this.source, settings, ["color"]),
            source: this.source(element.span),
          },
          element.span,
          false,
          element,
        );
        continue;
      }
      const entry = element.type === "table" ? byTable.get(element) : undefined;
      if (!entry) continue;
      for (const { column, refs: settings, partial } of entry.inline)
        for (const setting of settings) {
          const other = partial ? this.partialTargets.get(setting) : this.target(setting.target);
          if (!other) continue;
          const [l, r] = cardinalities(setting.relation);
          const own: Resolved = { table: entry.table, columns: [column.name] };
          const ref: ModelRef = {
            name: null,
            endpoints: [endpoint(own, l), endpoint(other, r)],
            foreignKey: foreignKey(setting.relation, 0),
            inline: true,
            onDelete: null,
            onUpdate: null,
            color: null,
            inactive: false,
            note: null,
            properties: [],
            source: this.source(setting.span),
          };
          if (partial) injected.push([ref, setting.span]);
          else add(ref, setting.span);
        }
    }
    for (const [ref, span] of injected) add(ref, span, true);
    return refs;
  }

  // --- Deps ---

  /**
   * A written Dep endpoint: one part is a table (or its alias); two are
   * `schema.table` when that table exists, and `table.column` otherwise;
   * three are `schema.table.column`. Reports what doesn't resolve.
   */
  private depEnd(end: DepEndpoint): DepEnd | null {
    const [a, b, c] = end.path;
    const name = (schema: Ident | null, table: Ident): QualifiedName => ({
      schema,
      name: table,
      span: { start: (schema ?? table).span.start, end: table.span.end },
    });
    if (!b) {
      const found = this.lookUpTable(name(null, a!));
      return found ? { built: found, columns: [] } : null;
    }
    if (!c) {
      const table = this.findTable(name(a!, b));
      if (table) return { built: table, columns: [] };
      const owner = this.findTable(name(null, a!));
      if (!owner) {
        this.report(`Neither table "${a!.value}.${b.value}" nor table "${a!.value}" exists`, end.span);
        return null;
      }
      return this.depColumn(owner, b);
    }
    const owner = this.lookUpTable(name(a!, b));
    return owner ? this.depColumn(owner, c) : null;
  }

  private depColumn(owner: Built, column: Ident): DepEnd | null {
    if (!owner.table.columns.some((entry) => entry.name === column.value)) {
      this.report(
        `Column "${column.value}" does not exist in table ${display(owner.table.schema, owner.table.name)}`,
        column.span,
      );
      return null;
    }
    return { built: owner, columns: [column.value] };
  }

  private deps(built: readonly Built[]): ModelDep[] {
    const deps: ModelDep[] = [];
    /** Each directed edge, by the tables and columns it resolves to; an edge may appear once in the document. */
    const edges = new Set<string>();
    const byTable = new Map(built.map((entry) => [entry.ast, entry]));

    const add = (dep: ModelDep, ends: [DepEnd, DepEnd, Span][], element: object | null, long: boolean) => {
      for (const [up, down, span] of ends) {
        if (up.columns.length > 0 && up.built === down.built && up.columns.join() === down.columns.join()) {
          this.report("A column can't depend on itself", span);
          return;
        }
      }
      const keys = ends.map(([up, down]) =>
        JSON.stringify([
          up.built.table.schema,
          up.built.table.name,
          up.columns,
          down.built.table.schema,
          down.built.table.name,
          down.columns,
        ]),
      );
      const repeated = keys.findIndex((edgeKey, index) => edges.has(edgeKey) || keys.indexOf(edgeKey) !== index);
      for (const edgeKey of keys) edges.add(edgeKey);
      if (repeated >= 0) {
        this.report("Another Dep already has this edge", ends[repeated]![2]);
        return;
      }
      if (long && ends.length > 1) {
        const [first] = ends;
        if (ends.some(([, down]) => down.built !== first![1].built)) {
          this.report("All edges of a Dep block must have the same downstream table", dep.source.span);
          return;
        }
        const level = (up: DepEnd, down: DepEnd) => up.columns.length > 0 || down.columns.length > 0;
        if (ends.some(([up, down]) => level(up, down) !== level(first![0], first![1]))) {
          this.report("The edges of a Dep block must all link tables or all link columns", dep.source.span);
          return;
        }
      }
      dep.edges = ends.map(([up, down, span]) => ({
        upstream: modelDepEnd(up),
        downstream: modelDepEnd(down),
        source: this.source(span),
      }));
      deps.push(dep);
      if (element) this.depOf.set(element, dep);
    };

    /** An inline `[dep: …]` setting: its own Dep with one edge, `own` being the table or column that carries it. */
    const inline = (setting: DepSetting, own: DepEnd | null, targetsColumn: boolean) => {
      let other: DepEnd | null;
      const { path } = setting.target;
      if (targetsColumn) {
        if (path.length === 1) {
          this.report("A column's dep must name a table and a column", setting.target.span);
          return;
        }
        other = this.depEnd(setting.target);
        if (other && other.columns.length === 0) {
          // Two parts naming `schema.table`: a column's dep reads them as `table.column`.
          const owner = this.findTable({ schema: null, name: path[0]!, span: path[0]!.span });
          other = owner ? this.depColumn(owner, path[1]!) : null;
          if (!owner) this.report(`Table "${path[0]!.value}" does not exist`, path[0]!.span);
        }
      } else {
        if (path.length === 3) {
          this.report(`Table "${path.map((part) => part.value).join(".")}" does not exist`, setting.target.span);
          return;
        }
        const name = path.length === 1 ? { schema: null, name: path[0]! } : { schema: path[0]!, name: path[1]! };
        const found = this.lookUpTable({ ...name, span: setting.target.span });
        other = found ? { built: found, columns: [] } : null;
      }
      if (!other || !own) return;
      const [up, down] = setting.arrow === "<-" ? [other, own] : [own, other];
      const dep: ModelDep = {
        name: null,
        edges: [],
        inline: true,
        note: null,
        color: null,
        properties: [],
        source: this.source(setting.span),
      };
      add(dep, [[up, down, setting.span]], null, false);
    };

    for (const element of this.doc.elements) {
      if (element.type === "table") {
        const entry = byTable.get(element);
        if (!entry) continue;
        const ownTable: DepEnd = { built: entry, columns: [] };
        for (const setting of settingsOf(element.settings, "dep")) inline(setting, ownTable, false);
        for (const item of element.items) {
          if (item.type !== "column") continue;
          const ownColumn: DepEnd = { ...ownTable, columns: [item.name.value] };
          for (const setting of settingsOf(item.settings, "dep")) inline(setting, ownColumn, true);
        }
        continue;
      }
      if (element.type !== "dep") continue;
      const dep = this.depElement(element);
      const ends: [DepEnd, DepEnd, Span][] = [];
      let ok = true;
      for (const item of element.items) {
        if (item.type !== "edge") continue;
        const from = this.depEnd(item.from);
        const to = this.depEnd(item.to);
        if (!from || !to) {
          ok = false;
          continue;
        }
        ends.push(item.arrow === "->" ? [from, to, item.span] : [to, from, item.span]);
      }
      // A Dep with no edges is left out of the model, as `@dbml/core` leaves it out.
      if (ok && ends.length > 0) add(dep, ends, element, element.form === "long");
    }
    return deps;
  }

  /**
   * A Dep element's own fields: its note and color, and custom properties
   * from the header list, the body and the edges' lists, which share one set
   * of keys (each may appear once).
   */
  private depElement(element: Dep): ModelDep {
    const dep: ModelDep = {
      name: element.name?.value ?? null,
      edges: [],
      inline: false,
      note: null,
      color: null,
      properties: [],
      source: this.source(element.span),
    };
    const seen = new Set<string>();
    const once = (name: string, span: Span) => {
      if (seen.has(name)) this.report(`"${name}" is set more than once`, span);
      seen.add(name);
    };
    /** A key and its value; `@dbml/core` checks a colour's digits except in a body line's custom key. */
    const property = (keyName: string, value: Value, span: Span, inBody = false) => {
      const name = keyName.toLowerCase();
      once(name, span);
      if (value.kind === "color" && !isHexColor(value.value) && !(inBody && name !== "color")) {
        this.report(badColor(name, value.value), value.span);
        return;
      }
      if (name === "color" && value.kind === "color") dep.color = value.value;
      else dep.properties.push({ name, value: copy(value), origin: "setting", source: this.source(span) });
    };
    const settings = (list: readonly Setting[]) => {
      for (const setting of list) {
        if (setting.kind === "note") {
          once("note", setting.span);
          dep.note = setting.value.value;
        } else if (setting.kind === "property") property(setting.key.value, setting.value, setting.span);
      }
    };
    settings(element.settings);
    for (const item of element.items) {
      if (item.type === "note") {
        once("note", item.span);
        dep.note = item.value.value;
      } else if (item.type === "property") property(item.key.value, item.value, item.span, true);
    }
    for (const item of element.items) if (item.type === "edge") settings(item.settings);
    return dep;
  }

  // --- DiagramViews ---

  private diagramViews(views: readonly DiagramView[]): ModelDiagramView[] {
    const result: ModelDiagramView[] = [];
    for (const view of views) {
      if (result.some((other) => other.name === view.name.value)) {
        this.report(`DiagramView "${view.name.value}" is defined twice`, view.name.span);
        continue;
      }
      const entry: ModelDiagramView = {
        name: view.name.value,
        all: false,
        tables: null,
        stickyNotes: null,
        tableGroups: null,
        schemas: null,
        source: this.source(view.span),
      };
      // A `*` line shows everything only as the body's one line, as `@dbml/core` reads it.
      entry.all = view.blocks.length === 1 && view.blocks[0]!.type === "all";
      /** What each category lists, by name as written, to find repeats, which count across blocks. */
      const listed = new Map<string, Set<string>>();
      for (const block of view.blocks) {
        if (block.type === "all" || block.entries.length === 0) continue;
        const selection: ModelViewSelection<unknown> = { all: false, names: [] };
        const seen = listed.get(block.category) ?? new Set<string>();
        listed.set(block.category, seen);
        for (const item of block.entries) {
          // A table's name counts with `public` added, as `@dbml/core` compares them; other names as written.
          const qualifier =
            item.type === "all" ? null : (item.name.schema?.value ?? (block.category === "tables" ? PUBLIC : null));
          const written = item.type === "all" ? "*" : `${qualifier ?? ""}.${item.name.name.value}`;
          if (seen.has(written)) {
            const shown = item.type === "all" ? '"*"' : display(item.name.schema?.value ?? null, item.name.name.value);
            this.report(`${shown} is listed twice in this DiagramView's ${CATEGORY_NAMES[block.category]}`, item.span);
            continue;
          }
          seen.add(written);
          this.viewEntry(selection, block.category, item);
        }
        // Each non-empty block replaces what earlier ones listed for its
        // category, except that a `*` in Tables or Schemas holds.
        const field = VIEW_FIELDS[block.category];
        const before = entry[field] as ModelViewSelection<unknown> | null;
        const sticky = (block.category === "tables" || block.category === "schemas") && before?.all;
        if (!sticky) (entry as unknown as Record<string, ModelViewSelection<unknown>>)[field] = selection;
      }
      result.push(entry);
    }
    return result;
  }

  /** Adds one block line to its block's selection, resolving its name; reports a name that doesn't resolve. */
  private viewEntry(selection: ModelViewSelection<unknown>, category: DiagramViewCategory, item: DiagramViewEntry) {
    if (item.type === "all") {
      selection.all = true;
      selection.names = [];
      return;
    }
    const { name } = item;
    const add = (value: unknown) => {
      if (selection.all || selection.names.some((other) => JSON.stringify(other) === JSON.stringify(value))) return;
      selection.names.push(value);
    };
    switch (category) {
      case "tables": {
        const found = this.lookUpTable(name);
        if (found) add({ schema: found.table.schema, name: found.table.name });
        return;
      }
      // `@dbml/core` looks a note or a table group up by the last part of its
      // name, whatever qualifier is written, and a note only among those in `public`.
      case "notes": {
        const found = this.stickies.get(name.name.value);
        if (found?.schema === PUBLIC) add(found.note.name);
        else this.report(`Note "${name.name.value}" does not exist`, name.name.span);
        return;
      }
      case "tableGroups": {
        const found = this.groups.get(name.name.value);
        if (found) add(found.name);
        else this.report(`TableGroup "${name.name.value}" does not exist`, name.name.span);
        return;
      }
      case "schemas": {
        // Each part of the name must be a schema (`public.s`, `t.s`); the last is the one listed.
        const missing = [name.schema, name.name].filter(
          (part): part is Ident => part !== null && !this.schemaNames.has(part.value),
        );
        for (const part of missing) this.report(`Schema "${part.value}" does not exist`, part.span);
        if (missing.length === 0) add(name.name.value);
        return;
      }
    }
  }

  // --- Metadata ---

  /**
   * Applies a Metadata block to its target: `note` and the target's known
   * colour key set those fields; every other key is a custom property, merged
   * with the target's own by name in any case, the block's spelling and value
   * winning. Blocks apply in source order, so a later one wins.
   */
  private applyMetadata(metadata: Metadata) {
    const target = this.metadataTarget(metadata);
    const known = KNOWN_METADATA_KEYS[metadata.target];
    const seen = new Set<string>();
    for (const item of metadata.items) {
      const name = item.key.value.toLowerCase();
      if (seen.has(name)) {
        this.report(`"${item.key.value}" is set more than once in this Metadata block`, item.key.span);
        continue;
      }
      seen.add(name);
      const { value } = item;
      // The grammar gives a known key its one type: a string, or a colour (`none` too for a sticky note).
      const kind = Object.hasOwn(known, name) ? known[name] : undefined;
      if (value.kind === "color" && !isHexColor(value.value)) {
        this.report(badColor(item.key.value, value.value), value.span);
        continue;
      }
      if (kind !== undefined) {
        if (value.kind === "string") target?.setNote(value.value);
        else target?.setColor(value.kind === "color" ? value.value : "none");
        continue;
      }
      if (!target) continue;
      const property: ModelProperty = {
        name: item.key.value,
        value: copy(value),
        origin: "metadata",
        source: this.source(item.span),
      };
      const index = target.properties.findIndex((other) => other.name.toLowerCase() === name);
      if (index >= 0) target.properties[index] = property;
      else target.properties.push(property);
    }
  }

  /** What a Metadata block applies to; `null` (reported) when it names nothing, or nothing it may change. */
  private metadataTarget(metadata: Metadata): MetadataTarget | null {
    const parts = metadata.name;
    const written = parts.map((part) => part.value).join(".");
    const span = { start: parts[0]!.span.start, end: parts[parts.length - 1]!.span.end };
    const missing = (): null => {
      this.report(`Metadata target ${TARGET_NAMES[metadata.target]} "${written}" does not exist`, span);
      return null;
    };
    const qualified = (from: Ident[]): QualifiedName =>
      from.length === 1 ? { schema: null, name: from[0]!, span } : { schema: from[0]!, name: from[1]!, span };
    const single = parts.length === 1 || (parts.length === 2 && parts[0]!.value === PUBLIC);
    const last = parts[parts.length - 1]!.value;
    switch (metadata.target) {
      case "table": {
        const found = parts.length <= 2 ? this.findTable(qualified(parts)) : undefined;
        if (!found) return missing();
        const { table } = found;
        return {
          properties: table.properties,
          setNote: (text) => {
            table.note = text;
          },
          setColor: (color) => {
            table.headerColor = color;
          },
        };
      }
      case "column": {
        const owner =
          parts.length >= 2 && parts.length <= 3 ? this.findTable(qualified(parts.slice(0, -1))) : undefined;
        const column = owner?.table.columns.find((entry) => entry.name === last);
        if (!column) return missing();
        // `@dbml/core` finds a column a partial injects, but doesn't change it.
        if (column.partial !== null) return null;
        return {
          properties: column.properties,
          setNote: (text) => {
            column.note = text;
          },
          setColor: () => {},
        };
      }
      case "tableGroup": {
        const seen = single ? this.seen("tableGroup", null, last, span.start) : null;
        const group = seen ? this.groups.get(seen.name) : undefined;
        if (!group) return missing();
        return {
          properties: group.properties,
          setNote: (text) => {
            group.note = text;
          },
          setColor: (color) => {
            group.color = color;
          },
        };
      }
      case "note": {
        if (parts.length > 2) return missing();
        const seen = this.seen("note", parts.length === 2 ? parts[0]!.value : null, last, span.start);
        const found = seen ? this.stickies.get(seen.name) : undefined;
        if (!found || found.schema !== (seen?.schema ?? PUBLIC)) return missing();
        const { note } = found;
        return {
          properties: note.properties,
          setNote: () => {},
          setColor: (color) => {
            note.color = color;
          },
        };
      }
      case "ref":
      case "dep": {
        const kind = metadata.target;
        // A Dep with no edges isn't in `@dbml/core`'s model, so Metadata can't find it.
        const named = this.doc.elements.filter(
          (element) =>
            element.type === kind &&
            single &&
            element.name?.value === last &&
            (element.type !== "dep" || element.items.some((item) => item.type === "edge")),
        );
        if (named.length === 0) return missing();
        if (named.length > 1) {
          this.report(`${TARGET_NAMES[kind]} "${last}" is defined more than once, so Metadata can't tell which`, span);
          return null;
        }
        const entry = kind === "ref" ? this.refOf.get(named[0]!) : this.depOf.get(named[0]!);
        if (!entry) return null;
        return {
          properties: entry.properties,
          setNote: (text) => {
            entry.note = text;
          },
          setColor: (color) => {
            entry.color = color;
          },
        };
      }
    }
  }

  // --- Other elements ---

  private project(projects: readonly Extract<Element, { type: "project" }>[]): ModelProject | null {
    for (const extra of projects.slice(1))
      this.report("A document can have only one Project", extra.name?.span ?? extra.span);
    const project = projects[0];
    if (!project) return null;
    let note: string | null = null;
    const properties: ModelProject["properties"] = [];
    for (const item of project.items) {
      if (item.type === "note") note = item.value.value;
      else properties.push({ name: item.key.value, value: item.value.value, source: this.source(item.span) });
    }
    return {
      name: project.name?.value ?? null,
      databaseType:
        last(properties.filter((property) => property.name.toLowerCase() === "database_type"))?.value ?? null,
      note,
      properties,
      source: this.source(project.span),
    };
  }

  private tableGroups(groups: readonly TableGroup[]): ModelTableGroup[] {
    const result: ModelTableGroup[] = [];
    const names = new Set<string>();
    const groupOf = new Map<ModelTable, string>();
    for (const group of groups) {
      const name = group.name.value;
      this.checkNotes(group.items, `TableGroup "${name}"`);
      if (names.has(name)) {
        this.report(`TableGroup "${name}" is defined twice`, group.name.span);
        continue;
      }
      names.add(name);
      const tables: ModelTableGroup["tables"] = [];
      for (const item of group.items) {
        if (item.type !== "member") continue;
        const found = this.lookUpTable(item, false);
        if (!found) continue;
        const { table } = found;
        // A group in a workspace file may list only that file's own tables.
        if (this.scope && !this.scope.imported(group) && this.scope.imported(found.ast)) {
          this.report(
            `TableGroup "${name}" can't list ${display(table.schema, table.name)}: the table is imported`,
            item.span,
          );
          continue;
        }
        const other = groupOf.get(table);
        if (other !== undefined) {
          this.report(`Table ${display(table.schema, table.name)} is already in table group "${other}"`, item.span);
          continue;
        }
        groupOf.set(table, name);
        tables.push({ schema: table.schema, name: table.name });
      }
      const entry: ModelTableGroup = {
        name,
        note: bodyNote(group.items, group.settings),
        color: this.color(group.settings, "color"),
        properties: customProperties(this.source, group.settings, ["color"]),
        tables,
        source: this.source(group.span),
      };
      result.push(entry);
      this.groups.set(name, entry);
    }
    return result;
  }

  private stickyNotes(notes: readonly Extract<Element, { type: "stickyNote" }>[]): ModelStickyNote[] {
    const result: ModelStickyNote[] = [];
    for (const note of notes) {
      const name = note.name.name.value;
      const color = this.color(note.settings, "color");
      if (result.some((other) => other.name === name)) {
        this.report(`Note "${name}" is defined twice`, note.name.span);
        continue;
      }
      const entry: ModelStickyNote = {
        name,
        content: note.value.value,
        color,
        properties: customProperties(this.source, note.settings, ["color"]),
        source: this.source(note.span),
      };
      result.push(entry);
      const schema = note.name.schema?.value ?? null;
      this.stickies.set(name, { note: entry, schema: schema ?? PUBLIC });
    }
    return result;
  }
}

// --- Records values ---

// The column type names `@dbml/core` reads records values against: every
// dialect's, matched in lowercase with single spaces.
const words = (text: string) => new Set(text.split(","));
const INTEGER_TYPES = words(
  "bigint,bigint unsigned,bigserial,binary_integer,byteint,int,int unsigned,int2,int4,int8,integer,integer unsigned,mediumint,mediumint unsigned,pls_integer,serial,smallint,smallint unsigned,smallserial,tinyint,tinyint unsigned",
);
const REAL_TYPES = words(
  "binary_double,binary_float,dec,dec unsigned,decimal,decimal unsigned,double,double precision,double precision unsigned,double unsigned,fixed,fixed unsigned,float,float unsigned,float4,float8,money,number,numeric,numeric unsigned,real,real unsigned,smallmoney",
);
const BOOL_TYPES = words("bit,bool,boolean");
const STRING_TYPES = words(
  "char,character,character varying,longtext,mediumtext,nchar,ntext,nvarchar,nvarchar2,string,text,tinytext,varchar,varchar2",
);
const DATETIME_TYPES = words(
  "date,datetime,datetime2,smalldatetime,time,time with time zone,time without time zone,timestamp,timestamp with local time zone,timestamp with time zone,timestamp without time zone,timestamptz,timetz",
);
const TIME_TYPES = words("time,timetz,time with time zone,time without time zone");
const TRUE_TEXTS = words("true,yes,y,t,1");
const FALSE_TEXTS = words("false,no,n,f,0");

const SERIAL_TYPES = words("serial,smallserial,bigserial");

// The texts `@dbml/core` (through Luxon) takes as a date or time: its own
// formats, then ISO 8601's extended forms. Basic format, week and ordinal
// dates, comma fractions, extended years and bracketed zones are left out (see
// the README).
const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
// Luxon's format offset (`ZZ`: `+5`, `+05:30`, no `Z`) and ISO's (`Z`, `+05`, `+0530`).
const CLOCK = "(?<h>\\d\\d):(?<mi>\\d\\d):(?<s>\\d\\d)(?:\\.(?<f>\\d{3}))?(?:[+-]\\d\\d?(?::\\d\\d)?)?";
const ISO_CLOCK =
  "(?<h>\\d\\d)(?::(?<mi>\\d\\d)(?::(?<s>\\d\\d)(?:\\.(?<f>\\d{1,30}))?)?)?(?:z|[+-]\\d\\d(?::?\\d\\d)?)?";
const DATE = "(?<y>\\d{4})-(?<m>\\d\\d)-(?<d>\\d\\d)";
const DATETIME_FORMS = [
  CLOCK,
  DATE,
  "(?<m>\\d\\d?)/(?<d>\\d\\d?)/(?<y>\\d{4})",
  `(?<d>\\d\\d?) (?<mon>${MONTHS}) (?<y>\\d{4})`,
  `(?<mon>${MONTHS}) (?<d>\\d\\d?), (?<y>\\d{4})`,
  `${DATE} ${CLOCK}`,
  `(?<y>\\d{4})(?:-(?<m>\\d\\d)(?:-(?<d>\\d\\d))?)?(?:T${ISO_CLOCK})?`,
  ISO_CLOCK,
].map((form) => new RegExp(`^${form}$`, "i"));

/** The days in `month` of `year`, on the proleptic Gregorian calendar (year 0 is a leap year), as Luxon counts them. */
const daysIn = (year: number, month: number) =>
  month === 2
    ? year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
      ? 29
      : 28
    : 30 + ((month + (month >> 3)) & 1);

/** Whether `@dbml/core` reads `text` as a date or time: a known form, with a real date and a clock time (24:00 allowed). */
const isDatetime = (text: string) =>
  DATETIME_FORMS.some((form) => {
    const parts = form.exec(text)?.groups;
    if (!parts) return false;
    const month = parts.mon ? MONTHS.split("|").indexOf(parts.mon.toLowerCase()) + 1 : Number(parts.m ?? 1);
    const day = Number(parts.d ?? 1);
    const [hour, minute, second] = [parts.h, parts.mi, parts.s].map((part) => Number(part ?? 0));
    return (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= daysIn(Number(parts.y ?? 2000), month) &&
      (hour! < 24
        ? minute! < 60 && second! < 60
        : hour === 24 && !minute && !second && !/[1-9]/.test((parts.f ?? "").slice(0, 3)))
    );
  });

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A records field as a warning shows it: as written, cut to 40 characters. */
const shown = (field: RecordField): string => {
  const text =
    field.kind === "string"
      ? `'${field.value}'`
      : field.kind === "number"
        ? (field.raw ?? String(field.value))
        : field.kind === "enumConstant"
          ? field.path.map((part) => part.value).join(".")
          : String("value" in field ? field.value : "");
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

/**
 * A records field read against its column, as `@dbml/core` reads it (see
 * `ModelRecordValue`). With `warn`, it also reports what `@dbml/core`'s
 * compiler reports as an info about the value, in the same order; `members`
 * are an enum column's values.
 */
const recordValue = (
  field: RecordField,
  column: ModelColumn | undefined,
  warn?: (msg: string) => void,
  members: readonly string[] = [],
): ModelRecordValue => {
  const name = column?.type.name ?? "";
  const key = name.toLowerCase().trim().replace(/\s+/g, " ");
  // `@dbml/core` links a column to its enum here only when the type is written unqualified (`e` or an alias).
  const isEnum = column?.type.enum != null && column.type.schema === null;
  const type = isEnum
    ? "string"
    : INTEGER_TYPES.has(key)
      ? "integer"
      : REAL_TYPES.has(key)
        ? "real"
        : BOOL_TYPES.has(key)
          ? "bool"
          : STRING_TYPES.has(key)
            ? "string"
            : key === "date"
              ? "date"
              : TIME_TYPES.has(key)
                ? "time"
                : DATETIME_TYPES.has(key)
                  ? "datetime"
                  : name;
  const col = `column "${column?.name}"`;
  // A type's arguments, which `@dbml/core` doesn't see on an array type.
  const args = column && column.type.arraySizes.length === 0 ? column.type.args : null;
  const typeText = `${name}(${args?.join(",")})`;
  const report = (msg: string) => warn?.(msg);
  const Col = `Column "${column?.name}"`;
  if (field.kind === "expression") return { type: "expression", value: field.value };
  if (
    field.kind === "null" ||
    field.kind === "empty" ||
    (field.kind === "string" && field.value === "" && !STRING_TYPES.has(key))
  ) {
    const fallback = column?.default;
    const noDefault =
      !fallback ||
      fallback.kind === "null" ||
      String("value" in fallback ? fallback.value : "").toLowerCase() === "null";
    if (column?.notNull && noDefault && !column.increment && !SERIAL_TYPES.has(key))
      report(`${Col} is not null and has no default, so it can't be null here`);
    return { type, value: null };
  }
  // The field's text: a literal's, or none for an enum value.
  const text = field.kind === "enumConstant" ? null : String(field.value);
  const asWritten: ModelRecordValue = text === null ? { type: "expression", value: "" } : { type, value: text };
  if (isEnum) {
    const value = field.kind === "enumConstant" ? field.path[field.path.length - 1]!.value : text;
    // `@dbml/core` takes only a string as an enum column's value here; `e.a` draws a warning too.
    // A bare `true` / `false` counts by its name, as core reads an identifier.
    // `@dbml/core` doesn't check an enum array's values (`e[]`).
    if (
      column.type.arraySizes.length === 0 &&
      (!(field.kind === "string" || field.kind === "boolean") || !members.includes(String(field.value)))
    )
      report(`${shown(field)} is not a value of enum "${column.type.enum!.name}" (${col})`);
    return { type, value };
  }
  if (INTEGER_TYPES.has(key) || REAL_TYPES.has(key)) {
    if (field.kind !== "number") {
      report(`${Col} takes a number, not ${shown(field)}`);
      return asWritten;
    }
    const number = field.value;
    if (type === "integer" && !Number.isInteger(number)) report(`${Col} takes an integer, not ${shown(field)}`);
    else if (type === "real" && args?.length) {
      const [whole, fraction = ""] = String(number).replace(/^-/, "").split(".");
      const precision = Number(args[0]);
      const scale = args.length > 1 ? Number(args[1]) : 0;
      const digits = whole!.length + fraction.length;
      if (digits > precision)
        report(`${number} has ${plural(digits, "digit")}; ${col} (${typeText}) takes at most ${precision}`);
      else if (fraction.length > scale)
        report(
          `${number} has ${plural(fraction.length, "decimal place")}; ${col} (${typeText}) takes at most ${scale}`,
        );
    }
    return { type, value: type === "integer" ? Math.floor(number) : number };
  }
  if (BOOL_TYPES.has(key)) {
    const lower = text?.toLowerCase() ?? "";
    const value =
      field.kind === "boolean"
        ? field.value
        : field.kind === "number"
          ? field.value === 0 || field.value === 1
            ? field.value === 1
            : null
          : field.kind === "string" && TRUE_TEXTS.has(lower)
            ? true
            : field.kind === "string" && FALSE_TEXTS.has(lower)
              ? false
              : null;
    // `@dbml/core` reads only an unsigned 0 or 1 as a boolean: `-0` and `+1` draw a warning, kept as read here.
    if (value === null || (field.kind === "number" && /^[+-]/.test(field.raw ?? "")))
      report(`${Col} takes a boolean, not ${shown(field)}`);
    if (value === null) {
      return asWritten;
    }
    return { type, value };
  }
  if (DATETIME_TYPES.has(key)) {
    if (field.kind !== "string" || !isDatetime(field.value)) report(`${Col} takes a date or time, not ${shown(field)}`);
    return asWritten;
  }
  if (STRING_TYPES.has(key)) {
    if (text === null) report(`${Col} takes a string, not ${shown(field)}`);
    else {
      const max = Number(args?.[0]);
      const bytes = new TextEncoder().encode(text).length;
      if (max && bytes > max) {
        const value = field.kind === "string" ? shown(field) : text;
        report(`${value} is ${bytes} bytes; ${col} (${typeText}) takes at most ${max}`);
      }
    }
  }
  return asWritten;
};

// --- Keys in records ---

/** A records row that takes part in key checks; `block` is its records block's span (the AST's, which a workspace can place). */
type KeyRow = { fields: RecordField[]; values: ModelRecordValue[]; block: Span };

/** A ref side's bounds as `@dbml/core` reads its cardinality: `*` is one or more. */
const bounds = (cardinality: Cardinality): [number, number | "*"] => [
  cardinality[0] === "0" ? 0 : 1,
  cardinality.endsWith("*") ? "*" : 1,
];

/**
 * What `@dbml/core`'s compiler reports as infos about records against keys
 * and refs, as warnings: primary key columns left out, `null` in a primary
 * key, a key value in more than one row, and ref values that are `null` or
 * that the other side's records don't have. It follows core's rules (its
 * `validateRecords`), quirks included: see the README. `rowsOf` gives a
 * table's rows that take part (none with an error), and `madePk`
 * the primary key indexes the model made of two or more `pk` columns, with
 * the columns that lost their flag to them.
 */
const checkKeys = (
  tables: readonly ModelTable[],
  refs: readonly ModelRef[],
  rowsOf: (table: ModelTable) => KeyRow[],
  madePk: WeakSet<object>,
  warn: Report,
) => {
  /** Each column's value in a row, as core keys it: missing or `null` takes the default, and `e.a` keeps none. */
  const values = (table: ModelTable, row: KeyRow, columns: readonly ModelColumn[]) =>
    columns.map((column) => {
      const index = table.records!.columns.indexOf(column.name);
      const value =
        index < 0 ? undefined : row.fields[index]!.kind === "enumConstant" ? null : row.values[index]!.value;
      return value == null && column.default ? ("value" in column.default ? column.default.value : null) : value;
    });
  /** Whether one of `columns` is `null` or missing in a row, with no default. */
  const empty = (table: ModelTable, row: KeyRow, columns: readonly ModelColumn[]) =>
    values(table, row, columns).some((value, index) => value == null && !columns[index]!.default);
  /** The fields a warning is at: the columns' own in the row, or else every field. */
  const at = (table: ModelTable, row: KeyRow, columns: readonly ModelColumn[]) => {
    const own = columns.flatMap((column) => row.fields[table.records!.columns.indexOf(column.name)] ?? []);
    return own.length > 0 ? own : row.fields;
  };
  /** One item as it is, or more in parentheses. */
  const tuple = (list: string[]) => (list.length === 1 ? list[0]! : `(${list.join(", ")})`);
  const names = (table: ModelTable, columns: readonly ModelColumn[]) =>
    tuple(columns.map((column) => display(table.schema, `${table.name}.${column.name}`)));
  const shownKey = (table: ModelTable, row: KeyRow, columns: readonly ModelColumn[]) =>
    tuple(values(table, row, columns).map((value) => JSON.stringify(value ?? null)));
  /** Rows whose `key` repeats another's, `null` or missing in `required` aside. */
  const duplicates = (table: ModelTable, key: ModelColumn[], required: ModelColumn[], rows: KeyRow[], what: string) => {
    const groups = new Map<string, KeyRow[]>();
    for (const row of rows) {
      if (empty(table, row, required)) continue;
      const id = shownKey(table, row, key);
      groups.set(id, [...(groups.get(id) ?? []), row]);
    }
    for (const group of groups.values())
      if (group.length > 1)
        for (const row of group)
          for (const field of at(table, row, key))
            warn(`${what} ${names(table, key)} is ${shownKey(table, row, key)} in more than one row`, field.span);
  };
  for (const table of tables) {
    const rows = rowsOf(table);
    if (rows.length === 0) continue;
    const byName = new Map(table.columns.map((column) => [column.name, column]));
    const indexed = (pick: "pk" | "unique") =>
      table.indexes
        .filter((index) => index[pick] && !madePk.has(index))
        .map((index) => index.columns.flatMap((column) => byName.get(column.value) ?? []));
    for (const key of [
      ...table.columns.filter((column) => column.pk || madePk.has(column)).map((column) => [column]),
      ...indexed("pk"),
    ]) {
      const left = key.filter(
        (column) => !table.records!.columns.includes(column.name) && !column.increment && !column.default,
      );
      if (left.length > 0) {
        warn(`Primary key ${names(table, left)} is left out of the records, with no default`, rows[0]!.block);
        continue;
      }
      const required = key.filter((column) => !column.increment && !column.default);
      for (const row of rows)
        if (empty(table, row, required))
          for (const field of at(table, row, required))
            warn(`Primary key ${names(table, required)} can't be null`, field.span);
      if (!key.some((column) => column.increment)) duplicates(table, key, required, rows, "Primary key");
    }
    for (const key of [
      ...table.columns.filter((column) => column.unique).map((column) => [column]),
      ...indexed("unique"),
    ])
      duplicates(table, key, key, rows, "Unique");
  }
  /** One side's rows against the other's, by core's rules for a ref's side `own` against `theirs`. */
  const check = (
    table: ModelTable,
    columns: ModelColumn[],
    other: ModelTable,
    otherColumns: ModelColumn[],
    own: [number, number | "*"],
    theirs: [number, number | "*"],
  ) => {
    const present = new Set(rowsOf(other).map((row) => shownKey(other, row, otherColumns)));
    for (const row of rowsOf(table)) {
      const msg = empty(table, row, columns)
        ? theirs[0] === 0
          ? null
          : `Ref: ${names(table, columns)} can't be null (it refers to ${names(other, otherColumns)})`
        : (theirs[1] === "*" && own[0] === 0 && own[1] === "*") || present.has(shownKey(table, row, columns))
          ? null
          : `Ref: ${names(table, columns)} is ${shownKey(table, row, columns)}, which ${names(other, otherColumns)} doesn't have`;
      if (msg !== null) for (const field of at(table, row, columns)) warn(msg, field.span, true);
    }
  };
  // `@dbml/core` doesn't find a table outside `public` that has no records block: such a ref goes unchecked.
  const byKey = new Map(
    tables
      .filter((table) => table.records || table.schema === PUBLIC)
      .map((table) => [key(table.schema, table.name), table]),
  );
  for (const ref of refs) {
    // Core orders an inline ref's ends as (referenced, own column).
    const [first, second] = ref.inline ? [ref.endpoints[1], ref.endpoints[0]] : ref.endpoints;
    const a = byKey.get(key(first.schema, first.table));
    const b = byKey.get(key(second.schema, second.table));
    if (!a || !b) continue;
    const aColumns = first.columns.flatMap((name) => a.columns.find((column) => column.name === name) ?? []);
    const bColumns = second.columns.flatMap((name) => b.columns.find((column) => column.name === name) ?? []);
    const [x, y] = [bounds(first.relation), bounds(second.relation)];
    if (!((x[1] === 1 && y[0] === 0) || (x[1] !== "*" && y[1] !== "*"))) check(a, aColumns, b, bColumns, x, y);
    if (!(y[1] === 1 && x[0] === 0)) check(b, bColumns, a, aColumns, y, x);
  }
};

// --- Helpers ---

type DepSetting = Extract<Setting, { kind: "dep" }>;

/** A Dep endpoint resolved to a table. */
interface DepEnd {
  built: Built;
  /** `[]` for a table-level endpoint. */
  columns: string[];
}

const modelDepEnd = ({ built, columns }: DepEnd): ModelDepEnd => ({
  schema: built.table.schema,
  table: built.table.name,
  columns,
});

/** Each DiagramView block keyword, as messages name it, and the model field it fills. */
const CATEGORY_NAMES: Readonly<Record<DiagramViewCategory, string>> = {
  tables: "Tables",
  notes: "Notes",
  tableGroups: "TableGroups",
  schemas: "Schemas",
};
const VIEW_FIELDS = {
  tables: "tables",
  notes: "stickyNotes",
  tableGroups: "tableGroups",
  schemas: "schemas",
} as const satisfies Record<DiagramViewCategory, keyof ModelDiagramView>;

/** What a Metadata block changes on its target. */
interface MetadataTarget {
  properties: ModelProperty[];
  setNote: (text: string) => void;
  setColor: (color: string) => void;
}

/**
 * The keys a Metadata block reads as fields rather than custom properties,
 * per target, and what their value must be. A sticky note's `note` is a
 * custom property; only a sticky note's color may be `none`.
 */
const KNOWN_METADATA_KEYS: Readonly<
  Record<Metadata["target"], Readonly<Record<string, "string" | "color" | "colorOrNone">>>
> = {
  table: { note: "string", headercolor: "color" },
  column: { note: "string" },
  tableGroup: { note: "string", color: "color" },
  note: { color: "color" },
  ref: { note: "string", color: "color" },
  dep: { note: "string", color: "color" },
};

/** How messages name each Metadata target kind. */
const TARGET_NAMES: Readonly<Record<Metadata["target"], string>> = {
  table: "Table",
  column: "Column",
  tableGroup: "TableGroup",
  note: "Note",
  ref: "Ref",
  dep: "Dep",
};

const last = <T>(items: readonly T[]): T | undefined => items[items.length - 1];

type SettingOf<K extends Setting["kind"]> = Extract<Setting, { kind: K }>;

const settingsOf = <K extends Setting["kind"]>(settings: readonly Setting[], kind: K): SettingOf<K>[] =>
  settings.filter((setting): setting is SettingOf<K> => setting.kind === kind);

/** What a setting is called when it repeats; `null` for the settings that may repeat (`ref`, `check`). */
const settingKey = (setting: Setting): string | null => {
  switch (setting.kind) {
    case "ref":
    case "check":
    case "dep":
      return null;
    case "null":
      return setting.not ? "not null" : "null";
    case "action":
      return setting.on;
    case "property":
      return setting.key.value.toLowerCase();
    default:
      return setting.kind;
  }
};

const isPk = (column: Column) => column.settings.some((setting) => setting.kind === "pk");

const noteOf = (settings: readonly Setting[]): string | null => last(settingsOf(settings, "note"))?.value.value ?? null;

/** A body's note: a `Note` item wins over a `note:` setting. */
const bodyNote = (items: readonly { type: string }[], settings: readonly Setting[]): string | null =>
  last(items.filter((item): item is Note => item.type === "note"))?.value.value ?? noteOf(settings);

const isHexColor = (text: string) => /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text);

const badColor = (name: string, text: string) => `"${name}" must be a color, # and 3 or 6 hex digits, not "${text}"`;

/** The text of a known `key: value` property, when `valid` takes it. */
const settingText = (settings: readonly Setting[], name: string, valid: (text: string) => boolean = () => true) => {
  const setting = last(settingsOf(settings, "property").filter((property) => property.key.value === name));
  if (!setting) return null;
  const { value } = setting;
  const text = value.kind === "identifier" ? value.value.value : "value" in value ? String(value.value) : null;
  return text !== null && valid(text) ? text : null;
};

/** The custom properties among `settings`, named in lowercase; `known` lists the keys that aren't custom. */
const customProperties = (source: Source, settings: readonly Setting[], known: readonly string[]): ModelProperty[] => {
  const result: ModelProperty[] = [];
  for (const setting of settingsOf(settings, "property"))
    if (!known.includes(setting.key.value))
      result.push({
        name: setting.key.value.toLowerCase(),
        value: copy(setting.value),
        origin: "setting",
        source: source(setting.span),
      });
  return result;
};

const typeArg = (value: Value): string => {
  switch (value.kind) {
    case "number":
      return value.raw ?? String(value.value);
    case "identifier":
      return value.value.value;
    case "enumConstant":
      return value.path.map((part) => part.value).join(".");
    case "null":
      return "null";
    default:
      return String(value.value);
  }
};

const partialColumns = (partial: TablePartial): Column[] => {
  const seen = new Set<string>();
  return partial.items.filter((item): item is Column => {
    if (item.type !== "column" || seen.has(item.name.value)) return false;
    seen.add(item.name.value);
    return true;
  });
};

const indexColumns = (entry: IndexEntry) =>
  entry.fields.flatMap((field) => (field.kind === "composite" ? field.columns : [field]));

const indexes = (items: readonly TableItem[], source: Source): ModelIndex[] =>
  items.flatMap((item) =>
    item.type === "indexes"
      ? item.entries.map((entry) => ({
          columns: indexColumns(entry).map((column) =>
            column.kind === "column"
              ? { kind: "column" as const, value: column.name.value, order: column.order }
              : { kind: "expression" as const, value: column.expression.value, order: column.order },
          ),
          name: settingText(entry.settings, "name"),
          type: settingText(entry.settings, "type"),
          unique: entry.settings.some((setting) => setting.kind === "unique"),
          pk: entry.settings.some((setting) => setting.kind === "pk"),
          note: noteOf(entry.settings),
          source: source(entry.span),
        }))
      : [],
  );

const checks = (items: readonly TableItem[], source: Source): ModelCheck[] =>
  items.flatMap((item) =>
    item.type === "checks"
      ? item.entries.map((entry) => ({
          name: settingText(entry.settings, "name"),
          expression: entry.expression.value,
          source: source(entry.span),
        }))
      : [],
  );

const cardinalities = (relation: Relation): [Cardinality, Cardinality] => {
  const [left, right]: ["1" | "*", "1" | "*"] =
    relation.op === ">" ? ["*", "1"] : relation.op === "<" ? ["1", "*"] : relation.op === "-" ? ["1", "1"] : ["*", "*"];
  return [relation.leftOptional ? `0..${left}` : left, relation.rightOptional ? `0..${right}` : right];
};

/** Which endpoint holds the foreign key; `oneToOne` is the side that does for `-`. */
const foreignKey = (relation: Relation, oneToOne: 0 | 1): 0 | 1 | null =>
  relation.op === ">" ? 0 : relation.op === "<" ? 1 : relation.op === "-" ? oneToOne : null;

const endpoint = ({ table, columns }: Resolved, relation: Cardinality): ModelEndpoint => ({
  schema: table.schema,
  table: table.name,
  columns,
  relation,
});
