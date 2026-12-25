import type { Span } from "@parser-kit/core";
import type { RecordField, Value } from "../ast";

// The resolved model `resolve()` returns: what a DBML document means, as
// `@dbml/core`'s model reads it, rather than how it was written. Names are
// plain strings (quoting gone), schemas are defaulted to `public`, table
// partials are merged into the tables that inject them, inline refs are refs
// like any other, and every alias is resolved to what it names.
//
// The model holds no references back into the AST and shares no object with
// it: the AST values it keeps (defaults, custom property values, records
// fields) are copies. Each entity carries a `source` (the file and the span it
// came from), so the model stays JSON-serialisable and an editor maps back
// through `path` and `span`.

/** Where an entity was written: its file (`null` for a single document) and its span. */
export interface ModelSource {
  path: string | null;
  span: Span;
}

export interface DbmlModel {
  /**
   * The front matter as `@dbml/core` keeps it: each key's last value; `null`
   * when the file has none or it has no entries.
   */
  frontMatter: Record<string, string> | null;
  /** The `Project` element; `null` when there is none. */
  project: ModelProject | null;
  /** Each schema that holds a table or an enum, in order of first appearance. */
  schemas: ModelSchema[];
  /**
   * Every ref: `Ref` elements and inline `[ref: …]` settings in source order,
   * then the inline refs partials inject, as `@dbml/core` orders them. An
   * injected ref that repeats another ref's endpoints is left out silently.
   */
  refs: ModelRef[];
  /** Every Dep: `Dep` elements and inline `[dep: …]` settings, each inline setting its own Dep. */
  deps: ModelDep[];
  tableGroups: ModelTableGroup[];
  stickyNotes: ModelStickyNote[];
  diagramViews: ModelDiagramView[];
}

export interface ModelProject {
  name: string | null;
  /** The `database_type` property's value. */
  databaseType: string | null;
  note: string | null;
  /** Every `key: 'value'` line, in source order, `database_type` included. */
  properties: { name: string; value: string; source: ModelSource }[];
  source: ModelSource;
}

export interface ModelSchema {
  name: string;
  tables: ModelTable[];
  enums: ModelEnum[];
}

/** A custom property (`[owner: 'x']`). Its name is lowercased, as `@dbml/core` keys it, unless Metadata set it. */
export interface ModelProperty {
  name: string;
  value: Value;
  /**
   * Where the value comes from: a settings list or body line (`setting`), or
   * a `Metadata` block (`metadata`), which wins over the element's own and
   * keeps its key's case as written.
   */
  origin: "setting" | "metadata";
  source: ModelSource;
}

export interface ModelTable {
  schema: string;
  name: string;
  alias: string | null;
  /**
   * The table's own columns and those its partials inject, at the place of
   * each injection. A column the table defines wins over a partial's column of
   * the same name, and among partials the last injected wins.
   */
  columns: ModelColumn[];
  /**
   * Each partial's indexes (the last injected first), then the table's own, as
   * `@dbml/core` builds them. When two or more of one body's own columns are
   * `pk`, a primary key index over them follows that body's indexes, and those
   * columns lose their own `pk` flag. A pk column of the table and one of a
   * partial, or of two partials, stay pk columns.
   */
  indexes: ModelIndex[];
  /** Table-level checks: the partials' first (named `table.check`), then the table's own. */
  checks: ModelCheck[];
  /** A `Note` item wins over a `note:` setting, and the table's own over its partials'. */
  note: string | null;
  headerColor: string | null;
  properties: ModelProperty[];
  /** The table's records, from a block in its body or a top-level one; `null` when it has none. */
  records: ModelRecords | null;
  source: ModelSource;
}

/** A column type. `enum` is the enum the name (or an enum alias) resolves to, if any. */
export interface ModelColumnType {
  /** As written: `null` when unqualified. */
  schema: string | null;
  /** The type name as written, without its arguments or array suffixes. */
  name: string;
  /** Each argument as written (`varchar(255)` has `["255"]`); `null` when there are no parentheses. */
  args: string[] | null;
  /** `[]` and `[3]` suffixes, in order: `null` for `[]`. */
  arraySizes: (number | null)[];
  enum: { schema: string; name: string } | null;
}

export interface ModelColumn {
  name: string;
  type: ModelColumnType;
  pk: boolean;
  unique: boolean;
  /** `true` for `not null`, `false` for `null`, `null` when neither is written. */
  notNull: boolean | null;
  increment: boolean;
  default: Value | null;
  note: string | null;
  checks: { expression: string; source: ModelSource }[];
  properties: ModelProperty[];
  /** The partial the column came from, `null` for the table's own. */
  partial: string | null;
  source: ModelSource;
}

export interface ModelIndexColumn {
  kind: "column" | "expression";
  /** The column name, or the expression's text. */
  value: string;
  order: "asc" | "desc" | null;
}

export interface ModelIndex {
  columns: ModelIndexColumn[];
  name: string | null;
  type: string | null;
  unique: boolean;
  pk: boolean;
  note: string | null;
  source: ModelSource;
}

export interface ModelCheck {
  name: string | null;
  expression: string;
  source: ModelSource;
}

export interface ModelRecords {
  /** The columns the rows fill, in order: as listed, or every column when a block in a table lists none. */
  columns: string[];
  /** Each row's fields as written, and their `values` read against their columns' types. */
  rows: { fields: RecordField[]; values: ModelRecordValue[]; source: ModelSource }[];
  source: ModelSource;
}

/**
 * A records field read against its column's type, as `@dbml/core` types it.
 * `type` is `integer`, `real`, `bool`, `string`, `date`, `time`, `datetime` or
 * `expression`, or, for any other column type, its name as written (`uuid`,
 * `json`). A field that doesn't fit is kept, not rejected, as in `@dbml/core`,
 * and `resolve` reports it in `warnings`:
 *
 *   - a number in an integer column is rounded down (`1.5` gives `1`);
 *   - a number, boolean or string in a numeric column that isn't a number
 *     keeps its text (`'3'` gives `"3"`), as does one in a boolean column
 *     that isn't a boolean;
 *   - in a boolean column, `true` / `false`, `1` / `0` and the strings
 *     `'true'`, `'yes'`, `'y'`, `'t'`, `'1'` and `'false'`, `'no'`, `'n'`,
 *     `'f'`, `'0'` (any case) are booleans;
 *   - in a string column every value is its text (`1.50` gives `"1.5"`);
 *   - `null`, an empty field, and `''` outside a string column are `null`;
 *   - a backtick expression is `{ type: "expression", value }` with its text,
 *     and so is an enum value (`e.a`) outside an enum column, with `""`;
 *   - in a column typed with an enum's unqualified name or alias, the type
 *     is `string` and the value the field's text, or an enum value's member
 *     name; a type written with its schema (`s.e`) is read as a type named
 *     `e`, as `@dbml/core` reads it;
 *   - a field with no column (past the end of a row that is too long, or in
 *     a block that lists no columns) has type `""` and its text.
 *
 * Unlike `@dbml/core`, date and time values keep their text as written (it
 * rewrites them to ISO form), and in an enum-typed column an enum value keeps
 * its member's name and a number its text (it keeps no value for either).
 */
export interface ModelRecordValue {
  type: string;
  value: string | number | boolean | null;
}

/** `1` / `*`, prefixed with `0..` when that side is optional (`?`). */
export type Cardinality = "1" | "*" | "0..1" | "0..*";

export interface ModelEndpoint {
  schema: string;
  table: string;
  columns: string[];
  relation: Cardinality;
}

export interface ModelRef {
  name: string | null;
  /** As written: an inline ref's own column first, then its target. */
  endpoints: [ModelEndpoint, ModelEndpoint];
  /**
   * The endpoint that holds the foreign key: the many side of a one-to-many
   * ref; for one-to-one, the second endpoint of a `Ref` element or the column
   * that carries an inline ref. `null` for many-to-many.
   */
  foreignKey: 0 | 1 | null;
  inline: boolean;
  onDelete: string | null;
  onUpdate: string | null;
  color: string | null;
  inactive: boolean;
  note: string | null;
  properties: ModelProperty[];
  source: ModelSource;
}

export interface ModelEnum {
  schema: string;
  name: string;
  alias: string | null;
  values: { name: string; note: string | null; source: ModelSource }[];
  source: ModelSource;
}

export interface ModelTableGroup {
  name: string;
  note: string | null;
  color: string | null;
  properties: ModelProperty[];
  tables: { schema: string; name: string }[];
  source: ModelSource;
}

export interface ModelStickyNote {
  /** The last part of the name: `@dbml/core` drops a sticky note's schema. */
  name: string;
  content: string;
  color: string | null;
  properties: ModelProperty[];
  source: ModelSource;
}

/** A Dep endpoint: a table, and its columns for a column-level edge (`[]` for a table-level one). */
export interface ModelDepEnd {
  schema: string;
  table: string;
  columns: string[];
}

/** One lineage edge: `downstream` is derived from `upstream`, whichever way the arrow was written. */
export interface ModelDepEdge {
  upstream: ModelDepEnd;
  downstream: ModelDepEnd;
  source: ModelSource;
}

export interface ModelDep {
  name: string | null;
  edges: ModelDepEdge[];
  /** An inline `[dep: …]` setting on a table or a column, rather than a `Dep` element. */
  inline: boolean;
  note: string | null;
  color: string | null;
  /** Custom properties from the header list, the body and the edges' lists, then Metadata. */
  properties: ModelProperty[];
  source: ModelSource;
}

/**
 * What one category of a DiagramView shows: everything (`all`, written `*`),
 * or the listed `names`. Names are resolved (a table alias names its table)
 * and listed once.
 */
export interface ModelViewSelection<T> {
  all: boolean;
  /** `[]` when `all` is set, and when every name its block listed was reported and left out. */
  names: T[];
}

export interface ModelDiagramView {
  name: string;
  /** A `*` that is the view body's one line: the view shows everything. */
  all: boolean;
  /**
   * Each category is `null` when the view has no block for it, or only empty
   * ones. A later non-empty block replaces what an earlier one listed, except
   * that a `*` in Tables or Schemas holds. This is how `@dbml/core` reads the
   * view's lines; the visibility it then derives for one category from another
   * isn't modelled.
   */
  tables: ModelViewSelection<{ schema: string; name: string }> | null;
  stickyNotes: ModelViewSelection<string> | null;
  tableGroups: ModelViewSelection<string> | null;
  schemas: ModelViewSelection<string> | null;
  source: ModelSource;
}
