import { Parser } from "@dbml/core";
import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { type DbmlTokenType, dbml, dbmlLexer } from "../src/index";
import { type CoreModel, projectCoreModel } from "./core-projection";
import { CORPUS } from "./corpus";
import type { ProjectedDocument, ProjectedRef } from "./projection";
import { WORKSPACE_CORPUS, type WorkspaceSample } from "./workspace-corpus";

// What the differential tests against `@dbml/core` share: `@dbml/core`'s
// verdict on a document and its model on the common shape, the known
// differences between the two parsers, and the corpus mutants.
// `differential.test.ts` holds the parser to `@dbml/core`'s parser, and
// `resolve.differential.test.ts` holds `parse` + `resolve()` to its whole
// `Parser.parse` (parser, validator and model).

export const coreParser = new Parser();

/** `@dbml/core`'s model of `source`, mapped onto the common shape; throws what `@dbml/core` throws. */
export const coreProjection = (source: string): ProjectedDocument =>
  projectCoreModel(coreParser.parse(source, "dbmlv2").normalize() as unknown as CoreModel);

/**
 * `@dbml/core` error codes that are semantic, not syntactic: name
 * resolution, duplicates, empty elements, conflicting settings, record field
 * counts, colour validation.
 */
export const SEMANTIC_CODES = new Set([
  3003, // DUPLICATE_NAME
  3012, // DUPLICATE_TABLE_SETTING
  3018, // EMPTY_TABLE
  3023, // DUPLICATE_COLUMN_NAME (also a duplicate enum value)
  3024, // DUPLICATE_COLUMN_SETTING
  3031, // DUPLICATE_ENUM_ELEMENT_SETTING
  3033, // EMPTY_ENUM
  3036, // DUPLICATE_REF_SETTING
  3046, // NOTE_REDEFINED
  3050, // DUPLICATE_NOTE_SETTING
  3056, // DUPLICATE_INDEX_SETTING
  3057, // DUPLICATE_INDEX_COLUMN
  3061, // PROJECT_REDEFINED
  3070, // DUPLICATE_TABLE_PARTIAL_SETTING
  3074, // DUPLICATE_TABLE_PARTIAL_INJECTION_NAME
  3081, // DUPLICATE_CHECK_SETTING
  3086, // DUPLICATE_COLUMN_REFERENCES_IN_RECORDS
  3087, // DUPLICATE_RECORDS_FOR_TABLE
  3089, // DUPLICATE_RECORDS_SETTING
  3097, // DUPLICATE_DIAGRAMVIEW_FIELD (a name listed twice in a DiagramView block)
  3098, // DUPLICATE_TABLEGROUP_SETTING
  3100, // DUPLICATE_DEP_SETTING (a Dep body or list key given twice)
  4000, // BINDING_ERROR (unknown table, column, enum or schema)
  4001, // NONEXISTENT_MODULE (a file a `use` names isn't there: loading, not syntax)
  5001, // CIRCULAR_REF (two refs with the same endpoints)
  5002, // SAME_ENDPOINT (a ref from a column to itself; a Dep edge given twice)
  5003, // DEP_SELF_LOOP
  5004, // DEP_MIXED_DOWNSTREAM_TABLES (one Dep block, several downstream tables)
  5005, // DEP_DUPLICATE_DOWNSTREAM_TABLE
  5006, // DEP_MIXED_LEVEL
  5007, // UNEQUAL_FIELDS_BINARY_REF
  5008, // CONFLICTING_SETTING (`null` and `not null`)
  5009, // TABLE_REAPPEAR_IN_TABLEGROUP
  5012, // DUPLICATE_METADATA_FIELD
]);

type CoreLocation = { start?: { line: number; column: number }; end?: { line: number; column: number } };

/**
 * Whether a `@dbml/core` location (1-based lines and columns, on one line)
 * spans a colour token: the value itself (`#3a5x`), or a setting whose value
 * it is (`color: #12`).
 */
const spansColour = (source: string, location: CoreLocation | undefined): boolean => {
  const { start, end } = location ?? {};
  if (start === undefined || end === undefined || start.line !== end.line) return false;
  const text = source.split("\n")[start.line - 1]?.slice(start.column - 1, end.column - 1) ?? "";
  return /^(?:[^:]*:)?\s*#/.test(text);
};

/**
 * Whether a `@dbml/core` error is semantic. Code 3085 (INVALID_RECORDS_FIELD)
 * covers both a row with the wrong number of fields, which is semantic
 * ("Expected 2 values but got 1"), and a malformed row, which isn't ("Invalid
 * record row structure"). "… must be a color literal" (3076 for
 * `headercolor`, 3037 for a Ref's `color`, …) covers both a colour token whose
 * digits aren't 3 or 6 hex (`#3a5x`), which here is a semantic check that
 * `resolve()` makes, and a value that isn't a colour at all (`1`, `red`),
 * which the parser rejects: what the error's location spans tells them apart,
 * when `source` is given.
 */
export const isSemantic = (code: number, message: string, source?: string, location?: CoreLocation) =>
  SEMANTIC_CODES.has(code) ||
  (code === 3085 && message.startsWith("Expected ")) ||
  (message.endsWith("must be a color literal") && source !== undefined && spansColour(source, location));

/**
 * What `@dbml/core` makes of `source`: `accepts`; `invalid` when its parser
 * takes it but validation fails, with only `SEMANTIC_CODES` or errors from its
 * model (a missing column, a duplicate field, which come without a code);
 * `rejects` otherwise. `@dbml/core` wraps every exception as a diagnostic, so
 * anything else without a code is a crash inside it, and is thrown rather
 * than counted as a rejection.
 */
export const coreVerdict = (source: string): "accepts" | "invalid" | "rejects" => {
  try {
    coreParser.parse(source, "dbmlv2");
    return "accepts";
  } catch (error) {
    const diags = (error as { diags?: unknown[] }).diags;
    if (!diags) throw error;
    let semantic = true;
    for (const diag of diags as { code?: unknown; message?: string; location?: CoreLocation }[]) {
      if (typeof diag.code === "number") semantic &&= isSemantic(diag.code, diag.message ?? "", source, diag.location);
      else if (!(diag instanceof Error && (diag as { error?: unknown }).error === "error"))
        throw new Error(`@dbml/core crashed: ${diag.message}`, { cause: diag });
    }
    return semantic ? "invalid" : "rejects";
  }
};

/** What `@dbml/core` keeps of each DiagramView: per category, `null`, `[]` for everything, or the names. */
export interface CoreViewEntities {
  tables: { name: string; schemaName: string }[] | null;
  stickyNotes: { name: string }[] | null;
  tableGroups: { name: string }[] | null;
  schemas: { name: string }[] | null;
}

/** `@dbml/core`'s DiagramViews for `source`, by name; they sit outside its normalized model. */
export const coreDiagramViews = (source: string): Map<string, CoreViewEntities> => {
  const db = coreParser.parse(source, "dbmlv2") as unknown as {
    diagramViews: { name: string; visibleEntities: CoreViewEntities }[];
  };
  return new Map(db.diagramViews.map((view) => [view.name, view.visibleEntities]));
};

/** `@dbml/core`'s diagnostics for `source`: `[]` when it accepts it, a `code` of `-1` for a model error, which has none. */
export const coreDiagnostics = (source: string): { code: number; message: string }[] => {
  try {
    coreParser.parse(source, "dbmlv2");
    return [];
  } catch (error) {
    const diags = (error as { diags?: { code?: unknown; message?: string }[] }).diags;
    if (!diags) throw error;
    return diags.map((diag) => ({ code: typeof diag.code === "number" ? diag.code : -1, message: diag.message ?? "" }));
  }
};

/** The codes `@dbml/core` reports for `source` (see `coreDiagnostics`). */
export const coreCodes = (source: string): number[] => coreDiagnostics(source).map((diag) => diag.code);

/** Whether `@dbml/core`'s parser takes `source`, whatever its validator says. */
export const coreParses = (source: string) => coreVerdict(source) !== "rejects";

/** Whether this package parses `source`. Anything thrown besides a `ParseError` is a crash and propagates. */
export const accepts = (source: string): boolean => {
  try {
    dbml.parse(source);
    return true;
  } catch (error) {
    if (error instanceof ParseError) return false;
    throw error;
  }
};

/**
 * Sorts the top-level lists by content, and each ref's two endpoints, since
 * the two models order them differently (core groups by schema, and lists an
 * inline ref's target first).
 */
export const canonical = (doc: ProjectedDocument): ProjectedDocument => {
  const sorted = <T>(items: T[]) =>
    items
      .map((item) => [JSON.stringify(item), item] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
  return {
    ...doc,
    tables: sorted(doc.tables),
    refs: sorted(doc.refs.map((ref) => ({ ...ref, endpoints: sorted(ref.endpoints) as ProjectedRef["endpoints"] }))),
    deps: sorted(doc.deps),
    enums: sorted(doc.enums),
    tableGroups: sorted(doc.tableGroups),
    notes: sorted(doc.notes),
    records: sorted(doc.records),
  };
};

// `@dbml/core` 13.1.1 merges table partials with `Array#toReversed`, which
// Node 18 lacks, so on Node 18 it crashes on any table that injects a
// partial. There, those documents are still parsed by this package, but their
// comparison is reported as skipped and their mutants aren't generated; both
// run on every newer Node.
export const coreMergesPartials = typeof (Array.prototype as { toReversed?: unknown }).toReversed === "function";
export const injectsPartial = (source: string) =>
  dbml
    .parse(source)
    .elements.some(
      (element) => element.type === "table" && element.items.some((item) => item.type === "partialInjection"),
    );

// --- Known differences ---

export interface KnownDifference {
  /** Why the parsers disagree, for the README's differences list. */
  reason: string;
  /**
   * What this package does with each document. `rejects`: `@dbml/core`'s
   * parser takes it (its validator may still object). `accepts`:
   * `@dbml/core` rejects it (see `coreVerdict`). `differs`: both accept it,
   * but read it differently, so the projections don't match.
   */
  ours: "rejects" | "accepts" | "differs";
  documents: string[];
  /**
   * For `differs`: the type of the document's first column as each parser
   * reads it (`[ours, core]`), one pair per document, so the entry checks
   * the difference itself rather than any difference.
   */
  readings?: [string, string][];
  /** `MALFORMED` entries that show it: `@dbml/core`'s parser takes them. */
  malformed?: string[];
  /** Mutants (see `mutants` below) that show it, by id. */
  mutants?: string[];
}

export const KNOWN_DIFFERENCES: KnownDifference[] = [
  {
    reason:
      "A Metadata header with more than its kind and name (`Metadata Table a as A { … }`, " +
      "`Metadata Table a [k: 1] { … }`), or a name of more than three parts: `@dbml/core` ignores the alias and " +
      "the list, and reports the long name only when it can't resolve it; here a name is followed by its `{`.",
    ours: "rejects",
    documents: [
      "Table a {\n  id int\n}\nMetadata Table a as A {\n  k: 1\n}\n",
      "Table a {\n  id int\n}\nMetadata Table a [k: 1] {\n  j: 2\n}\n",
      "Table s.b {\n  id int\n}\nMetadata Column x.s.b.id {\n  k: 1\n}\n",
    ],
    malformed: ["metadata with an alias"],
  },
  {
    reason:
      "More tokens after a Metadata known key's value (`note: 'x' 'y'`, `headercolor: #fff #000`, " +
      "`color: none #fff`): `@dbml/core` checks only the first and drops the rest; here a value is one token, " +
      "as for any other Metadata key.",
    ours: "rejects",
    documents: [
      "Table a {\n  id int\n}\nMetadata Table a {\n  note: 'x' 'y'\n}\n",
      "Table a {\n  id int\n}\nMetadata Column a.id {\n  note: 'x' [x]\n}\n",
      "Table a {\n  id int\n}\nMetadata Table a {\n  headercolor: #fff #000\n}\n",
      "Note n {\n  'x'\n}\nMetadata Note n {\n  color: none #fff\n}\n",
    ],
  },
  {
    reason:
      "A colour that isn't 3 or 6 hex digits as a Metadata custom value (`c: #zz`): `@dbml/core` rejects it as a " +
      "Metadata value (5011); here a colour's digits are a semantic check, which `resolve()` makes. (Under a " +
      "known key, `headercolor: #ffff`, core's error is the colour one, which counts as semantic.)",
    ours: "accepts",
    documents: ["Table a {\n  id int\n}\nMetadata Table a {\n  c: #zz\n}\n"],
  },
  {
    reason:
      "More than three parts in a Dep endpoint (`x.s.t.id`) or a composite one (`a.(id, x)`): `@dbml/core`'s " +
      "parser takes any dotted name there and reports it only when it can't resolve it.",
    ours: "rejects",
    documents: [
      "Table s.t {\n  id int\n}\nTable b {\n  id int\n}\nDep: x.s.t.id -> b\n",
      "Table a {\n  id int\n  x int\n}\nTable b {\n  id int\n  y int\n}\nDep: a.(id, x) -> b.(id, y)\n",
      "Table s.b {\n  id int\n}\nTable a [dep: <- s.b.id.x] {\n  id int\n}\n",
    ],
    malformed: ["dep endpoint with four parts", "dep composite endpoint"],
  },
  {
    reason:
      "A named note in a Dep body (`Note n { 'x' }`): `@dbml/core` takes it there, though not in a table or " +
      "table group; here a body note has no name anywhere.",
    ours: "rejects",
    documents: ["Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  Note n { 'x' }\n}\n"],
    malformed: ["dep named note in a body"],
  },
  {
    reason:
      "A Dep value of several tokens that aren't all bare words (`k: 1 2`, `owner: data 2`, `color: #fff #000`), " +
      "and a body note with two strings or a settings list (`note: 'x' 'y'`, `Note { 'x' 'y' }`, " +
      "`Note [color: #fff] { 'x' }`, `note: 'x' [k: 1]`): `@dbml/core` keeps such a value's source text (or its " +
      "first color or string) and takes those notes in a Dep body, " +
      "though not elsewhere; here a value is one literal or a run of bare words.",
    ours: "rejects",
    documents: [
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  k: 1 2\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  owner: data 2\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  note: 'x' 'y'\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  color: #fff #000\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  Note { 'x' 'y' }\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  Note [color: #fff] { 'x' }\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDep d {\n  a -> b\n  note: 'x' [k: 1]\n}\n",
    ],
  },
  {
    reason:
      "A DiagramView block line that isn't one name or `*`, or a block header with more than its keyword: " +
      "`@dbml/core` takes any single expression on a block line and silently drops what isn't a name or `*` " +
      "(`a, b`, `s.*`, a string, a backtick expression, a number, a color, `(a)`, `a()`, `a[1]`, `a: b`, a " +
      "nested block, `* a`), keeps a three-part name's last two parts, and ignores a name or settings list after " +
      "a block's keyword or an empty one after the view's name (`Tables x { … }`, `Tables [k: 1] { … }`, " +
      "`DiagramView v [] {}`); here each block line is one name (`t` or `s.t`) or `*`, and a view's name or a " +
      "block's keyword is followed by its `{`.",
    ours: "rejects",
    documents: [
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nDiagramView v {\n  Tables { a, b }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { 'a' }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { Tables { a } }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { * a }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { * * }\n}\n",
      "Table s.b {\n  id int\n}\nDiagramView v {\n  Tables { x.s.b }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables x { a }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables [k: 1] { a }\n}\n",
      "Table s.a {\n  id int\n}\nDiagramView v {\n  Tables { s.* }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { `a` }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { 1 }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { #abc }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { (a) }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { a() }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { a: b }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { -a }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables { *, a }\n}\n",
      "DiagramView v [] {}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables [] { a }\n}\n",
    ],
    malformed: ["diagram view comma-separated names"],
    mutants: ["diagram view layout #6"],
  },
  {
    reason:
      "More than two parts in a table, enum, sticky note, records, table group member or `use` specifier name " +
      "(`a.b.c`), or more than three in a ref endpoint or a records field's enum value: `@dbml/core`'s parser " +
      "reads the extra parts as a nested schema, which its model then accepts where nothing has to resolve " +
      "against it and otherwise reports as unknown (a `use` specifier's, as a missing import).",
    ours: "rejects",
    documents: [
      "Table a.b.c {\n  id int\n}\n",
      "Note a.b.c {\n  'x'\n}\n",
      "Table a.b.t {\n  a int\n}\nrecords a.b.t(a) {\n  1\n}\n",
      "Table a.b.c {\n  d int\n}\nTable e {\n  f int\n}\nRef: a.b.c.d > e.f\n",
      "Table t {\n  id int\n}\nTableGroup g {\n  x.y.t\n}\n",
      "enum a.b.c {\n  x\n}\n",
      "Table t {\n  id int\n}\nrecords t(id) {\n  s.e.v.w\n}\n",
      "use {\n  table a.b.c\n} from './x'\n",
    ],
    malformed: ["table name with three parts", "ref endpoint with four parts"],
    mutants: ["hr and payroll schema #4"],
  },
  {
    reason:
      "A single-part inline ref target (`[ref: > id]`): `@dbml/core` resolves it to a column of the same " +
      "table; here an inline ref target needs a table and a column.",
    ours: "rejects",
    documents: ["Table t {\n  id int\n  c int [ref: > id]\n}\n"],
    malformed: ["ref setting single-part target"],
  },
  {
    reason: "Repeated signs on a number (`--1`, `- -1`) in a default or a records field.",
    ours: "rejects",
    documents: ["Table t {\n  c int [default: --1]\n}\n", "Table t {\n  a int\n}\nrecords t(a) {\n  - -1\n}\n"],
    mutants: ["default negative float #2", "database.io: default negative number #3"],
  },
  {
    reason: "Chained column type suffixes (`int(1)(2)`, `int[](1)`) and comma-separated array sizes (`int[1,2]`).",
    ours: "rejects",
    documents: [
      "Table t {\n  c int(1)(2)\n}\n",
      "Table t {\n  c int[](1)\n}\n",
      "Table t {\n  c int[1,2]\n}\n",
      "Table t {\n  c int\n  [1,2]\n}\n",
    ],
  },
  {
    reason:
      "An architecture file (front matter with `diagram_type: arch` or `architecture`): `@dbml/core` reads its " +
      "elements as another language, and this package rejects them.",
    ours: "rejects",
    documents: ["---\ndiagram_type: arch\n---\nServer api\nDatabase db\nLink: api > db\n"],
    malformed: ["architecture file"],
  },
  {
    reason:
      "The parse stream drops comments and `\\r` before the grammar sees them, so a comment counts as a " +
      "space between glued tokens (`id/**/int`; `text/* c */[pk]` is a type and a settings list), a `\\r` as a " +
      "space before a header's settings, and a comment or `\\r\\n` ends the line before an index's later-line `[`.",
    ours: "accepts",
    documents: [
      "Table t {\n  id/**/int\n}\n",
      "Table a\r\n[note: 'x'] {\r\n  id int\r\n}\r\n",
      "Table t {\n  id int\n  name int\n  indexes {\n    id/**/name\n  }\n}\n",
      "Table t {\n  id int\n  indexes {\n    (id)// c\n    [unique]\n  }\n}\n",
      "Table t {\n  v text/* c */[pk]\n}\n",
      "Table t {\n  id int\n  indexes {\n    (id)/* c */[unique]\n  }\n}\n",
      "Table a {\n  id int\n}\nDiagramView v {\n  Tables/* c */{ a }\n}\n",
    ],
  },
  {
    reason:
      "The same: a block comment between a column type or an index column and a glued `[` makes the `[` a " +
      "settings list here, where `@dbml/core` reads an array suffix or a sort order (`text/* c */[3]`, " +
      "`id/* c */[desc]`).",
    ours: "rejects",
    documents: [
      "Table t {\n  v text/* c */[3]\n}\n",
      "Table t {\n  id int\n  indexes {\n    id/* c */[desc]\n  }\n}\n",
    ],
  },
  {
    reason:
      "The same, where both parsers accept: `text/* c */[]` is a type and an empty settings list here, and the " +
      "array type `text[]` in `@dbml/core`.",
    ours: "differs",
    documents: [
      "Table t {\n  v text/* c */[]\n}\n",
      "Table t {\n  v text[]/* c */[]\n}\n",
      "Table t {\n  v int(1)/* c */[]\n}\n",
      "Table t {\n  v text/* a\n  b */[]\n}\n",
    ],
    readings: [
      ["text", "text[]"],
      ["text[]", "text[][]"],
      ["int(1)", "int(1)[]"],
      ["text", "text[]"],
    ],
  },
  {
    reason:
      "The same, the other way: a comment or `\\r\\n` before an index column's later-line sort order, or a " +
      "column type's later-line array suffix, hides the line break `@dbml/core` attaches the `[` across.",
    ours: "rejects",
    documents: [
      "Table t {\n  id int\n  indexes {\n    id// c\n    [desc]\n  }\n}\n",
      "Table t {\r\n  id int\r\n  indexes {\r\n    id\r\n    [desc]\r\n  }\r\n}\r\n",
      "Table t {\r\n  tags text\r\n  []\r\n}\r\n",
      "Table t {\n  tags text// c\n  []\n}\n",
      "Table t {\n  v int/* c */\n  [1]\n}\n",
    ],
  },
];

/**
 * Workspaces that `resolve(workspace)` and `@dbml/core`'s `parseDbmlProject`
 * give different verdicts, on purpose: they combine own aliases,
 * schema-qualified names, `schema` imports, re-exported table groups and
 * import aliases, where core's lookups follow its symbol tables rather than a
 * rule. `ours` is what `resolve()` does; core does the other.
 */
export const RESOLVE_WORKSPACE_DIFFERENCES: {
  name: string;
  ours: "accepts" | "rejects";
  reason: string;
  files: Record<string, string>;
}[] = [
  {
    name: "a list naming a table in a schema the file doesn't have",
    ours: "rejects",
    reason:
      "`@dbml/core` imports nothing for a schema-qualified name whose schema the file lacks, and reports nothing; here it is a name the file doesn't have.",
    files: { "/main.dbml": "use {\n  table s.a\n} from './b'\n", "/b.dbml": "Table a {\n  id int\n}\n" },
  },
  {
    name: "a list import of a table a `schema public` reuse passes on",
    ours: "accepts",
    reason:
      "`@dbml/core` looks an unqualified list name up among a file's declarations and lists, not its `schema` re-exports, so it rejects it; here the re-export passes the table on.",
    files: {
      "/main.dbml": "use {\n  table a\n} from './z'\n",
      "/z.dbml": "reuse {\n  schema public\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\n",
    },
  },
  {
    name: "a `schema public` import of a table in another schema, written by its own alias",
    ours: "rejects",
    reason:
      "`@dbml/core` shows a table in another schema with an own alias through `schema public` too, by its alias; here a `schema` import brings only its own schema's.",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a `schema` import of a file that only uses a table in it",
    ours: "rejects",
    reason:
      "`@dbml/core` finds the schema among everything the file sees, its plain `use` imports too, though it brings nothing; here the schema must be in what the file passes on.",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\n",
      "/z.dbml": "use * from './b'\n",
      "/b.dbml": "Table s.a {\n  id int\n}\n",
    },
  },
  {
    name: "a `schema public` import of a file whose own table group lists a table by its name, written by that name",
    ours: "accepts",
    reason:
      "`@dbml/core` shows a table with an own alias only by its alias through `schema public`, its group notwithstanding; here the group shows it by the name it lists.",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a table group import of a table group a `schema public` reuse passes on",
    ours: "accepts",
    reason:
      "`@dbml/core` doesn't pass a table group on through a `schema public` re-export to a later list either; here the re-export passes it on.",
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './c'\n",
      "/c.dbml": "reuse {\n  schema public\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a `schema public` import of a reuse alias and a local table of the alias's former name",
    ours: "rejects",
    reason:
      "`@dbml/core` keeps both tables (`a` and `X`); here the import shows the reused one by its own name, `a`, which the local table has.",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\n",
      "/z.dbml": "reuse {\n  table a as X\n} from './b'\nTable a {\n  id int\n}\n",
      "/b.dbml": "Table a {\n  id int\n}\n",
    },
  },
];

// --- Mutants ---

/** Mutants per corpus document; a mutant's id is its document's name and its index (`"table basic #2"`). */
export const MUTANTS_PER_DOCUMENT = 8;

/**
 * A deterministic set of near-miss documents: for each corpus document of up
 * to 2,000 characters, `MUTANTS_PER_DOCUMENT` mutants, each changing the
 * document at one token drawn by a generator seeded with the document's name,
 * so adding corpus documents leaves existing ids alone. A mutation that leaves
 * the document unchanged is dropped. `withPartials: false` leaves out the
 * documents that inject a partial (see `coreMergesPartials`).
 */
export const mutants = ({ withPartials }: { withPartials: boolean }): { id: string; source: string }[] => {
  const result: { id: string; source: string }[] = [];
  for (const sample of [...CORPUS, ...WORKSPACE_CORPUS]) {
    if (sample.dbml.length > 2000) continue;
    if (!withPartials && injectsPartial(sample.dbml)) continue;
    const tokens = tokenize(sample.dbml);
    if (tokens.length < 2) continue;
    // A 32-bit linear congruential generator; `Math.imul` keeps the product exact.
    let seed = [...sample.name].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0, 7);
    const random = (below: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 16) % below;
    };
    for (let index = 0; index < MUTANTS_PER_DOCUMENT; index++) {
      const token = tokens[random(tokens.length)]!;
      const other = tokens[random(tokens.length)]!;
      const before = sample.dbml.slice(0, token.start);
      const after = sample.dbml.slice(token.end);
      const text = sample.dbml.slice(token.start, token.end);
      const otherText = sample.dbml.slice(other.start, other.end);
      const source = [
        before + after, // drop the token
        `${before}${text} ${text}${after}`, // repeat it
        `${before}\n${text}${after}`, // break the line before it
        before + otherText + after, // replace it with another token of the document
        `${before}${otherText} ${text}${after}`, // insert another token before it
      ][random(5)]!;
      if (source !== sample.dbml) result.push({ id: `${sample.name} #${index}`, source });
    }
  }
  return result;
};

/** The document's tokens other than comments, as offsets into it. */
export const tokenize = (source: string): { start: number; end: number }[] => {
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  const offset = ({ row, col }: { row: number; col: number }) => lineStarts[row - 1]! + col;
  const stream = dbmlLexer.tokenize(createInputStream(source));
  const tokens: { start: number; end: number }[] = [];
  let token: Token<DbmlTokenType> | null;
  while ((token = stream.next()) !== null)
    if (token.type !== "comment") tokens.push({ start: offset(token.position.start), end: offset(token.position.end) });
  return tokens;
};

export const named = <T extends { name: string }>(items: readonly T[]) =>
  items.map((item) => [item.name, item] as const);

/**
 * What `@dbml/core`'s multi-file `parseDbmlProject` reports for a workspace:
 * the files it can't load (4001, a missing file, which a `WORKSPACE_SETS`
 * workspace must never have), and the files it finds a syntax error in (every
 * other diagnostic's file, less semantic ones and 5013, its note on the
 * importing file that an imported file has errors).
 */
export const coreWorkspace = (sample: WorkspaceSample): { missing: string[]; broken: string[] } => {
  const parser = new Parser();
  for (const [path, text] of Object.entries(sample.files)) parser.setDbmlSource(path, text);
  try {
    parser.parseDbmlProject(Object.keys(sample.files)[0]!);
    return { missing: [], broken: [] };
  } catch (error) {
    const diags = (
      error as { diags?: { code?: unknown; message?: string; filepath?: string; location?: CoreLocation }[] }
    ).diags;
    if (!diags) throw error;
    const missing: string[] = [];
    const broken = new Set<string>();
    for (const diag of diags) {
      if (typeof diag.code !== "number") throw new Error(`@dbml/core crashed: ${diag.message}`, { cause: diag });
      if (diag.code === 4001) missing.push(`${diag.filepath}: ${diag.message}`);
      else if (
        diag.code !== 5013 &&
        !isSemantic(diag.code, diag.message ?? "", sample.files[diag.filepath!], diag.location)
      ) {
        broken.add(diag.filepath!);
      }
    }
    return { missing, broken: [...broken].sort() };
  }
};

// --- Records warnings ---

/**
 * The kinds of records warning, by the start of `@dbml/core`'s info message
 * (its compiler reports them as infos, code 3085) and by this package's
 * wording: values, keys and foreign keys. `coreInfos` throws on any other
 * message, so a kind this list misses fails loudly.
 */
const WARNING_KINDS: { kind: string; core: RegExp; ours: RegExp }[] = [
  { kind: "notNull", core: /^NULL not allowed for NOT NULL column/, ours: /is not null and has no default/ },
  { kind: "enum", core: /^Invalid enum value/, ours: /is not a value of enum/ },
  { kind: "numeric", core: /^Invalid numeric value/, ours: /takes a number, not/ },
  { kind: "integer", core: /^Invalid integer value/, ours: /takes an integer, not/ },
  { kind: "precision", core: /^Numeric value .* exceeds precision/, ours: / digits?; column / },
  { kind: "scale", core: /^Numeric value .* exceeds scale/, ours: / decimal places?; column / },
  { kind: "boolean", core: /^Invalid boolean value/, ours: /takes a boolean, not/ },
  { kind: "datetime", core: /^Invalid datetime value/, ours: /takes a date or time, not/ },
  { kind: "string", core: /^Invalid string value/, ours: /takes a string, not/ },
  { kind: "length", core: /^String value for column .* exceeds maximum length/, ours: / bytes; column / },
  {
    kind: "missing",
    core: /^(Composite )?PK: Columns? .* missing from record/,
    ours: /^Primary key .* is left out of the records/,
  },
  { kind: "pkNull", core: /^NULL in (Composite )?PK: /, ours: /^Primary key .* can't be null$/ },
  { kind: "duplicatePk", core: /^Duplicate (Composite )?PK: /, ours: /^Primary key .* in more than one row$/ },
  { kind: "duplicateUnique", core: /^Duplicate (Composite )?UNIQUE: /, ours: /^Unique .* in more than one row$/ },
  { kind: "fkNull", core: /^FK violation: .* must not be NULL$/, ours: /^Ref: .* can't be null \(it refers to / },
  { kind: "fkMissing", core: /^FK violation: .* does not exist in /, ours: /^Ref: .* doesn't have$/ },
];

const kindOf = (message: string, side: "core" | "ours"): string => {
  const found = WARNING_KINDS.find((entry) => entry[side].test(message));
  if (!found) throw new Error(`no warning kind for ${side} message ${JSON.stringify(message)}`);
  return found.kind;
};

/**
 * `@dbml/core`'s records infos for `files` (the first is the entry), read
 * through its own compiler (`Parser#DBMLCompiler`), as sorted
 * `path|kind|line|column` keys (1-based), one per info: a multiset, so a
 * warning that comes twice, or one that two merge into, shows. The compiler
 * interprets every file, so an imported file's records may come more than
 * once: an info at the same place with the same message counts once, as
 * `resolve()` reports one.
 */
export const coreInfos = (files: Record<string, string>): string[] => {
  const parser = new Parser() as Parser & {
    DBMLCompiler: {
      interpretProject(): {
        getInfos(): {
          code: number;
          diagnostic: string;
          filepath: { absolute: string };
          nodeOrToken: { startPos: { line: number; column: number } };
        }[];
      };
    };
  };
  for (const [path, text] of Object.entries(files)) parser.setDbmlSource(path, text);
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const info of parser.DBMLCompiler.interpretProject().getInfos()) {
    // 3038: a ref whose operator doesn't fit its columns (a nullable column under `>`), which isn't a records warning.
    if (info.code === 3038) continue;
    if (info.code !== 3085) throw new Error(`unexpected @dbml/core info ${info.code}: ${info.diagnostic}`);
    const { line, column } = info.nodeOrToken.startPos;
    const key = `${info.filepath.absolute}|${kindOf(info.diagnostic, "core")}|${line + 1}|${column + 1}`;
    if (seen.has(`${key}|${info.diagnostic}`)) continue;
    seen.add(`${key}|${info.diagnostic}`);
    keys.push(key);
  }
  return keys.sort();
};

/** This package's warnings as `coreInfos` keys, sorted, one per warning. */
export const warningKeys = (warnings: readonly { path: string; error: ParseError }[]): string[] =>
  warnings
    .map(({ path, error }) => `${path}|${kindOf(error.msg, "ours")}|${error.start.row}|${error.start.col + 1}`)
    .sort();

/**
 * Where `resolve()`'s warnings and `@dbml/core`'s infos differ on purpose, by
 * `RECORDS_WARNINGS` document: keys (`coreInfos`' form, path `/main.dbml`)
 * only this package has (`ours`), and only core has (`core`), one per
 * warning, so a key that comes twice is listed twice. The differential
 * checks each still holds, copy for copy, so an entry can't go stale.
 */
export const RECORDS_WARNING_DIFFERENCES: { document: string; reason: string; ours: string[]; core: string[] }[] = [
  {
    document: "not null without a default",
    reason:
      "A leading empty field (`, 2, 3`): the warning is the same, but here it is at the field, at the row's " +
      "start; `@dbml/core` puts it at the end of the row before.",
    ours: ["/main.dbml|notNull|14|3"],
    core: ["/main.dbml|notNull|13|27"],
  },
  {
    document: "a capitalized true or false as an enum member",
    reason:
      "A bare `True` / `False` in an enum column: `@dbml/core` compares the word as written with the members; the " +
      "parse stream folds it to `true` / `false`, so here it matches a member `true` and not `False`.",
    ours: ["/main.dbml|enum|12|9"],
    core: ["/main.dbml|enum|12|3"],
  },
  {
    document: "primary keys",
    reason:
      "A leading empty field (`, 4`) in a primary key column: the warning is the same, but here it is at the " +
      "field, at the row's start; `@dbml/core` puts it at the end of the row before.",
    ours: ["/main.dbml|pkNull|9|3"],
    core: ["/main.dbml|pkNull|8|10"],
  },
  {
    document: "trailing empty fields in ref and primary key columns",
    reason:
      "A trailing empty field (`2,`) in a ref or primary key column: here each draws its warning at the field; " +
      "`@dbml/core` has no node for the field and puts the warning at the records block's `{`, where the " +
      "warnings of all such rows in the block, the same message, come once.",
    ours: ["/main.dbml|fkNull|17|5", "/main.dbml|fkNull|18|5", "/main.dbml|pkNull|22|5", "/main.dbml|pkNull|23|5"],
    core: ["/main.dbml|fkNull|15|21", "/main.dbml|pkNull|20|18"],
  },
  {
    document: "keys on dates, enums and defaults",
    reason:
      "A date or timestamp in a key: `@dbml/core` keys it by its ISO form, so `'2020-01-01'` and `'1/1/2020'` " +
      "(or two spellings of one timestamp) are one value there; the model keeps the text, so here they are two.",
    ours: [],
    core: ["/main.dbml|duplicatePk|11|3", "/main.dbml|duplicatePk|12|3"],
  },
  {
    document: "dates ISO and core read differently",
    reason:
      "ISO 8601 forms `@dbml/core` (through Luxon's `fromISO`) takes as a date or time and this package " +
      "doesn't check for: basic format, week and ordinal dates, a comma fraction, an extended year and a " +
      "bracketed zone. Here they draw a warning.",
    ours: [5, 6, 7, 8, 9, 10].map((line) => `/main.dbml|datetime|${line}|3`),
    core: [],
  },
];
