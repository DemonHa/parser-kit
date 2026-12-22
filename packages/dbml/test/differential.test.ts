import { Parser } from "@dbml/core";
import { createInputStream, ParseError, type Token } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { type DbmlTokenType, dbml, dbmlLexer } from "../src/index";
import { type CoreModel, projectCoreModel } from "./core-projection";
import { CORE_CRASHES, CORPUS, MALFORMED, PROJECTION_DEFERRED, type Sample } from "./corpus";
import { type ProjectedDocument, projectDocument } from "./projection";
import { WORKSPACE_CORPUS, WORKSPACE_SETS, type WorkspaceSample } from "./workspace-corpus";

// --- differential test against @dbml/core ---
//
// `@dbml/core` (pinned to 13.1.1 in the workspace catalog) is the incumbent
// DBML parser and the de facto spec. This file holds this package to it:
//
//   - Every `CORPUS` document, and every `PROJECTION_CASES` document below,
//     parses with both, and both results, mapped onto the common shape in
//     `projection.ts`, are equal: tables, columns, types, settings, defaults,
//     notes, indexes, checks, refs (inline ones included), enums, table
//     groups, sticky notes, records and the project, with table partials
//     merged the way `@dbml/core` merges them.
//   - Every `MALFORMED` input is rejected by both. Error messages are not
//     compared; they differ by design. The exception is `CORE_CRASHES`
//     (corpus.ts): inputs `@dbml/core` crashes on instead of rejecting, where
//     the test checks that it still crashes.
//   - Every `WORKSPACE_CORPUS` document (one that imports other files)
//     parses here, and `@dbml/core`'s single-file parse rejects it only for
//     the imports it can't load (codes it counts as semantic).
//   - Every `WORKSPACE_SETS` workspace (workspace-corpus.ts: an entry and
//     every file it imports) loads here, and both this package and
//     `@dbml/core`'s multi-file `parseDbmlProject` find syntax errors in the
//     same files.
//   - A deterministic batch of mutants of the corpus and of `WORKSPACE_CORPUS` (a token dropped,
//     repeated or replaced, another token inserted, or a line break inserted)
//     gets the same verdict from both.
//
// "Rejected by `@dbml/core`" means it reports an error outside
// `SEMANTIC_CODES`. Errors in that list (unknown names, duplicates, empty
// tables, …) come from its validator; this package leaves those checks to a
// later semantic pass and must accept such a document.
//
// Where the two parsers deliberately disagree, the case is listed in
// `KNOWN_DIFFERENCES` with its reason, and the test checks that the
// difference still holds, so an entry can't go stale. Nothing is skipped
// silently: a new disagreement is either a bug to fix or a new entry (in
// `KNOWN_DIFFERENCES`, or in `CORE_CRASHES` when core crashes on it).

const coreParser = new Parser();

/** `@dbml/core`'s model of `source`, mapped onto the common shape; throws what `@dbml/core` throws. */
const coreProjection = (source: string): ProjectedDocument =>
  projectCoreModel(coreParser.parse(source, "dbmlv2").normalize() as unknown as CoreModel);

/**
 * `@dbml/core` error codes that are semantic, not syntactic: name
 * resolution, duplicates, empty elements, conflicting settings, record field
 * counts, colour validation.
 */
const SEMANTIC_CODES = new Set([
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

/**
 * Whether a `@dbml/core` error is semantic. Code 3085 (INVALID_RECORDS_FIELD)
 * covers both a row with the wrong number of fields, which is semantic
 * ("Expected 2 values but got 1"), and a malformed row, which isn't ("Invalid
 * record row structure").
 */
const isSemantic = (code: number, message: string) =>
  SEMANTIC_CODES.has(code) || (code === 3085 && message.startsWith("Expected "));

/**
 * What `@dbml/core` makes of `source`: `accepts`; `invalid` when its parser
 * takes it but validation fails, with only `SEMANTIC_CODES` or errors from its
 * model (a missing column, a duplicate field, which come without a code);
 * `rejects` otherwise. `@dbml/core` wraps every exception as a diagnostic, so
 * anything else without a code is a crash inside it, and is thrown rather
 * than counted as a rejection.
 */
const coreVerdict = (source: string): "accepts" | "invalid" | "rejects" => {
  try {
    coreParser.parse(source, "dbmlv2");
    return "accepts";
  } catch (error) {
    const diags = (error as { diags?: unknown[] }).diags;
    if (!diags) throw error;
    let semantic = true;
    for (const diag of diags as { code?: unknown; message?: string }[]) {
      if (typeof diag.code === "number") semantic &&= isSemantic(diag.code, diag.message ?? "");
      else if (!(diag instanceof Error && (diag as { error?: unknown }).error === "error"))
        throw new Error(`@dbml/core crashed: ${diag.message}`, { cause: diag });
    }
    return semantic ? "invalid" : "rejects";
  }
};

/** Whether `@dbml/core`'s parser takes `source`, whatever its validator says. */
const coreParses = (source: string) => coreVerdict(source) !== "rejects";

/** Whether this package parses `source`. Anything thrown besides a `ParseError` is a crash and propagates. */
const accepts = (source: string): boolean => {
  try {
    dbml.parse(source);
    return true;
  } catch (error) {
    if (error instanceof ParseError) return false;
    throw error;
  }
};

/** Sorts the top-level lists by content, since the two models order them differently (core groups by schema). */
const canonical = (doc: ProjectedDocument): ProjectedDocument => {
  const sorted = <T>(items: T[]) =>
    items
      .map((item) => [JSON.stringify(item), item] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item);
  return {
    ...doc,
    tables: sorted(doc.tables),
    refs: sorted(doc.refs),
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
const coreMergesPartials = typeof (Array.prototype as { toReversed?: unknown }).toReversed === "function";
const injectsPartial = (source: string) =>
  dbml
    .parse(source)
    .elements.some(
      (element) => element.type === "table" && element.items.some((item) => item.type === "partialInjection"),
    );

// --- More documents for the projection ---

/**
 * Documents beyond the corpus that exercise the projection's model rules:
 * how partials merge, when several `pk` columns become an index, how a
 * column type naming an enum or its alias is spelled, alias resolution in
 * refs and groups. Both parsers must accept each and project it the same.
 */
const PROJECTION_CASES: { name: string; dbml: string }[] = [
  {
    name: "partials: precedence, positions, indexes, checks and inline refs",
    dbml: `TablePartial a [note: 'from a', headercolor: #111] {
  x int [note: 'a.x']
  y int [note: 'a.y']
  indexes {
    x
  }
  checks {
    \`x > 0\` [name: 'cx']
  }
}

TablePartial b [headercolor: #222] {
  y int [note: 'b.y']
  z int [ref: > other.id]
  indexes {
    (y, z) [unique]
  }
}

Table other {
  id int
}

Table s.t {
  id int [pk]
  ~a
  mid int
  ~b
  x varchar [note: 'own x']
  indexes {
    id [name: 'own']
  }
}
`,
  },
  {
    name: "partials: a block note, a shadowed partial and two partials with the same column",
    dbml: `TablePartial p {
  a int [note: 'p']
  Note: 'partial note'
}

TablePartial q {
  a int [note: 'q']
}

Table t1 {
  a int
  ~p
}

Table t2 {
  ~p
  ~q
}
`,
  },
  {
    name: "several pk columns make a composite primary key index",
    dbml: `Table u {
  a int [pk]
  b int [pk]
  indexes {
    a [unique]
  }
}
`,
  },
  {
    name: "several pk columns in a partial make its own primary key index",
    dbml: `TablePartial p {
  a int [pk]
  b int [pk]
}

Table t {
  ~p
  c int
}
`,
  },
  {
    name: "records values, and a records block naming a table by its alias",
    dbml: `enum e {
  a
}

Table s.users as U {
  id int
  score float
  status e
  label varchar
  created timestamp
}

records U(id, score, status, label, created) {
  -3, -2.5, e.a, 'x', \`now()\`
  4, 1e2, null, , '2024-01-01'
}
`,
  },
  {
    name: "column types naming an enum, its alias or another schema",
    dbml: `enum s.status as St {
  a
  b
}

enum public.e as E {
  x
}

Table t {
  w St [default: St.a]
  w2 St[]
  w3 St(2)
  x s.status
  y s.status[]
  z e
  v public.e
  u e(1)
  u2 E[3]
  p pg.uuid
  q "pg"."int 4"
}
`,
  },
  {
    name: "array suffixes opening a later line",
    dbml: `Table t {
  tags text
  []
  grid int

  [3]
  [] [not null]
}
`,
  },
  {
    name: "aliases in inline refs, long refs and group members",
    dbml: `Table users as U {
  id int
}

Table posts as P {
  id int
  uid int [ref: > U.id]
}

Ref {
  P.id - U.id
}

TableGroup g {
  U
  posts
}
`,
  },
  {
    name: "inline refs with every relation and optional side",
    dbml: `Table a {
  id int
  b1 int [ref: < b.id]
  b2 int [ref: - b.id]
  b3 int [ref: <> b.id]
  b4 int [ref: ?<>? b.id]
  b5 int [ref: ?> b.id]
}

Table b {
  id int
}
`,
  },
  {
    name: "custom setting keys in any case",
    dbml: `Table t [Owner: 'x', Data Team: 1] {
  c int [MyKey: 'v']
  d int
}

TableGroup g [Hello: 'x'] {
  t
}

Ref: t.c > t.d [Who: 'me']
`,
  },
];

// --- Known differences ---

interface KnownDifference {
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

const KNOWN_DIFFERENCES: KnownDifference[] = [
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
      "A Metadata color that isn't 3 or 6 hex digits (`#zz`, `#ffff`): `@dbml/core` rejects it as a Metadata " +
      "value; here a color's digits are a semantic check, which `resolve()` doesn't make for Metadata yet.",
    ours: "accepts",
    documents: [
      "Table a {\n  id int\n}\nMetadata Table a {\n  c: #zz\n}\n",
      "Table a {\n  id int\n}\nMetadata Table a {\n  headercolor: #ffff\n}\n",
    ],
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
    mutants: ["default negative float #2"],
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
  {
    reason: "An element keyword as a Project property key (`table: 'x'`), which `@dbml/core` reads as an element.",
    ours: "accepts",
    documents: ["Project p {\n  table: 'x'\n}\n"],
  },
  {
    reason:
      "Colour literals aren't validated: `#` followed by letters and digits is a colour (`#3a5x`, `#11223344`), " +
      "as `@dbml/core`'s lexer reads it, but its validator takes only 3- or 6-digit hex.",
    ours: "accepts",
    documents: ["Table t [headercolor: #3a5x] {\n  id int\n}\n", "Table t [headercolor: #11223344] {\n  id int\n}\n"],
  },
];

// --- Mutants ---

/** Mutants per corpus document; a mutant's id is its document's name and its index (`"table basic #2"`). */
const MUTANTS_PER_DOCUMENT = 8;

/**
 * A deterministic set of near-miss documents: for each corpus document of up
 * to 2,000 characters, `MUTANTS_PER_DOCUMENT` mutants, each changing the
 * document at one token drawn by a generator seeded with the document's name,
 * so adding corpus documents leaves existing ids alone. A mutation that leaves
 * the document unchanged is dropped. `withPartials: false` leaves out the
 * documents that inject a partial (see `coreMergesPartials`).
 */
const mutants = ({ withPartials }: { withPartials: boolean }): { id: string; source: string }[] => {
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
const tokenize = (source: string): { start: number; end: number }[] => {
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

// --- Tests ---

const named = <T extends { name: string }>(items: readonly T[]) => items.map((item) => [item.name, item] as const);

const compareProjections = (sample: Pick<Sample, "dbml" | "name">, skip: (note?: string) => void) => {
  const ours = canonical(projectDocument(dbml.parse(sample.dbml)));
  if (PROJECTION_DEFERRED.has(sample.name)) {
    expect(coreVerdict(sample.dbml)).toBe("accepts");
    return;
  }
  if (!coreMergesPartials && injectsPartial(sample.dbml)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
  expect(ours).toEqual(canonical(coreProjection(sample.dbml)));
};

const allowlist = (pick: (difference: KnownDifference) => string[] | undefined) =>
  new Set(KNOWN_DIFFERENCES.flatMap((difference) => pick(difference) ?? []));

describe("differential: CORPUS projects the same with both parsers", () => {
  it.for(named(CORPUS))("%s", ([, sample], { skip }) => compareProjections(sample, skip));
});

describe("differential: more documents project the same with both parsers", () => {
  it("names every case uniquely", () => {
    const names = PROJECTION_CASES.map((sample) => sample.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it.for(named(PROJECTION_CASES))("%s", ([, sample], { skip }) => compareProjections(sample, skip));
});

describe("differential: @dbml/core crashes on settings named after Object.prototype members", () => {
  it.each([
    "Table t {\n  id int [constructor]\n}\n",
    "Table t [__proto__: 1] {\n  id int\n}\n",
    "Table t {\n  id int [constructor: 'x']\n}\n",
  ])("%j", (source) => {
    expect(() => coreVerdict(source)).toThrow(/@dbml\/core crashed/);
  });
});

describe("differential: WORKSPACE_CORPUS parses, and @dbml/core rejects it only for what it imports", () => {
  it.each(named(WORKSPACE_CORPUS))("%s", (_, sample: Sample) => {
    expect(accepts(sample.dbml)).toBe(true);
    // A single-file parse can't find the imported files (4001) or names (4000).
    expect(coreVerdict(sample.dbml)).toBe("invalid");
  });
});

/**
 * What `@dbml/core`'s multi-file `parseDbmlProject` reports for a workspace:
 * the files it can't load (4001, a missing file, which a `WORKSPACE_SETS`
 * workspace must never have), and the files it finds a syntax error in (every
 * other diagnostic's file, less semantic ones and 5013, its note on the
 * importing file that an imported file has errors).
 */
const coreWorkspace = (sample: WorkspaceSample): { missing: string[]; broken: string[] } => {
  const parser = new Parser();
  for (const [path, text] of Object.entries(sample.files)) parser.setDbmlSource(path, text);
  try {
    parser.parseDbmlProject(Object.keys(sample.files)[0]!);
    return { missing: [], broken: [] };
  } catch (error) {
    const diags = (error as { diags?: { code?: unknown; message?: string; filepath?: string }[] }).diags;
    if (!diags) throw error;
    const missing: string[] = [];
    const broken = new Set<string>();
    for (const diag of diags) {
      if (typeof diag.code !== "number") throw new Error(`@dbml/core crashed: ${diag.message}`, { cause: diag });
      if (diag.code === 4001) missing.push(`${diag.filepath}: ${diag.message}`);
      else if (diag.code !== 5013 && !isSemantic(diag.code, diag.message ?? "")) broken.add(diag.filepath!);
    }
    return { missing, broken: [...broken].sort() };
  }
};

describe("differential: WORKSPACE_SETS load, with syntax errors in the files @dbml/core finds them in", () => {
  it.each(WORKSPACE_SETS.map((sample) => [sample.name, sample] as const))("%s", (_, sample) => {
    const entry = Object.keys(sample.files)[0]!;
    const { workspace, errors } = dbml.diagnoseWorkspace(entry, { read: (path) => sample.files[path] });
    expect(workspace.files.map((file) => file.path)).toEqual(sample.loads);
    expect(workspace.files.flatMap((file) => file.imports.filter((link) => !link.found))).toEqual([]);
    const core = coreWorkspace(sample);
    expect(core.missing).toEqual([]);
    expect([...new Set(errors.map((error) => error.path))].sort()).toEqual(core.broken);
  });

  // Each with the file it would name present, so a refusal isn't a missing file.
  it.each([
    ["/lib", "/lib.dbml"],
    ["C:/x", "/C:/x.dbml"],
    ["C:\\x", "/C:\\x.dbml"],
    ["\\x", "/\\x.dbml"],
  ])("neither resolves the use path %j, which starts at a root", (specifier, present) => {
    const source = `use * from '${specifier.replaceAll("\\", "\\\\")}'\n`;
    const files: Record<string, string> = { "/main.dbml": source, [present]: "" };
    const sample = { name: specifier, files, loads: [] };
    expect(coreWorkspace(sample).missing).toEqual([
      `/main.dbml: Failed to resolve the non-existent file '${specifier}'`,
    ]);
    const { workspace } = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => files[path] });
    expect(workspace.files[0]!.imports.map((link) => link.path)).toEqual([null]);
  });

  it("includes clean sets and sets with a broken file", () => {
    const broken = WORKSPACE_SETS.filter((sample) => coreWorkspace(sample).broken.length > 0);
    expect(broken.length).toBeGreaterThan(0);
    expect(broken.length).toBeLessThan(WORKSPACE_SETS.length);
  });
});

describe("differential: MALFORMED is rejected by both parsers", () => {
  const allowed = allowlist((difference) => difference.malformed);

  it.each(named(MALFORMED))("%s", (name, sample: Sample) => {
    expect(accepts(sample.dbml)).toBe(false);
    if (CORE_CRASHES.has(name)) {
      expect(() => coreVerdict(sample.dbml)).toThrow(/@dbml\/core crashed/);
      return;
    }
    // Unless it is a known difference, `@dbml/core` rejects it too.
    expect(coreParses(sample.dbml)).toBe(allowed.has(name));
  });

  it("lists only MALFORMED entries in the known differences, under ones this package rejects", () => {
    const names = new Set(MALFORMED.map((sample) => sample.name));
    expect([...allowed].filter((name) => !names.has(name))).toEqual([]);
    expect(KNOWN_DIFFERENCES.filter((difference) => difference.malformed && difference.ours !== "rejects")).toEqual([]);
  });
});

/**
 * Documents `@dbml/core` rejects only for a semantic error, one per code this
 * package's newer constructs rely on in `SEMANTIC_CODES`: this package must
 * accept them, and core's verdict must be `invalid`, not `rejects`. (The
 * semantic checks themselves belong to `resolve()`.)
 */
const SEMANTIC_ONLY: { code: number; dbml: string }[] = [
  { code: 5012, dbml: "Table a {\n  id int\n}\nMetadata Table a {\n  k: 1\n  k: 2\n}\n" },
  { code: 4000, dbml: "Metadata Table nope {\n  k: 1\n}\n" },
  { code: 4000, dbml: "Table a {\n  id int\n}\nMetadata Column a {\n  k: 1\n}\n" },
  { code: 3097, dbml: "Table a {\n  id int\n}\nDiagramView v {\n  Tables {\n    a\n    a\n  }\n}\n" },
  { code: 3003, dbml: "DiagramView v {}\nDiagramView v {}\n" },
];

describe("differential: semantic-only errors are accepted here", () => {
  it.each(SEMANTIC_ONLY.map((sample) => [sample.code, sample.dbml] as const))("%i: %j", (_, source) => {
    expect(accepts(source)).toBe(true);
    expect(coreVerdict(source)).toBe("invalid");
  });
});

describe("differential: known differences still hold", () => {
  const cases = KNOWN_DIFFERENCES.flatMap((difference) =>
    difference.documents.map((source, index) => [JSON.stringify(source), difference, source, index] as const),
  );

  it("pins a reading per document of each `differs` entry", () => {
    const unpinned = KNOWN_DIFFERENCES.filter(
      (difference) => difference.ours === "differs" && difference.readings?.length !== difference.documents.length,
    );
    expect(unpinned).toEqual([]);
  });

  it.each(cases)("%s", (_, difference: KnownDifference, source: string, index: number) => {
    if (difference.ours === "differs") {
      const firstType = (doc: ProjectedDocument) => doc.tables[0]?.columns[0]?.type.name;
      expect([firstType(projectDocument(dbml.parse(source))), firstType(coreProjection(source))]).toEqual(
        difference.readings?.[index],
      );
      return;
    }
    expect(accepts(source)).toBe(difference.ours === "accepts");
    expect(coreParses(source)).toBe(difference.ours === "rejects");
  });
});

describe("differential: corpus mutants get the same verdict from both parsers", () => {
  const all = mutants({ withPartials: coreMergesPartials });
  const allowed = new Map(
    KNOWN_DIFFERENCES.flatMap((difference) => (difference.mutants ?? []).map((id) => [id, difference.ours] as const)),
  );

  it("generates several hundred mutants", () => {
    expect(all.length).toBeGreaterThan(500);
  });

  it("lists each mutant once, under a difference in verdict", () => {
    const listed = KNOWN_DIFFERENCES.flatMap((difference) => difference.mutants ?? []);
    expect(listed.filter((id, index) => listed.indexOf(id) !== index)).toEqual([]);
    expect(KNOWN_DIFFERENCES.filter((difference) => difference.mutants && difference.ours === "differs")).toEqual([]);
  });

  it("lists only existing mutants in the known differences", () => {
    const ids = new Set(mutants({ withPartials: true }).map(({ id }) => id));
    expect([...allowed.keys()].filter((id) => !ids.has(id))).toEqual([]);
  });

  it("agrees on every mutant outside the known differences", () => {
    const disagreements = all.flatMap(({ id, source }) => {
      let ours: boolean;
      let core: ReturnType<typeof coreVerdict>;
      try {
        ours = accepts(source);
        core = coreVerdict(source);
      } catch (error) {
        throw new Error(`mutant ${JSON.stringify(id)} crashed: ${JSON.stringify(source)}`, { cause: error });
      }
      const agree = ours === (core !== "rejects");
      // An allowlisted mutant must still disagree, the way its entry says.
      const expected = allowed.get(id);
      const ok = expected === undefined ? agree : !agree && ours === (expected === "accepts");
      return ok ? [] : [{ id, ours, core, source }];
    });
    expect(disagreements).toEqual([]);
  });
});
