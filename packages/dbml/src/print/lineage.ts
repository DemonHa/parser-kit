// Dep (data lineage), DiagramView, Metadata, `use` / `reuse` and front matter:
// the elements DBML gained with `@dbml/core` 13.
import type { Doc } from "@parser-kit/core/print";
import type {
  Dep,
  DepEdge,
  DepItem,
  DiagramView,
  FrontMatter,
  Metadata,
  MetadataProperty,
  MetadataTarget,
  Use,
  UseImportKind,
} from "../ast";
import { body, unprintable } from "./context";
import { CONTEXTS, settings } from "./settings";
import { noteItem } from "./table";
import { arrow, bareKey, dottedPath, name, POSITIONS, qualified, type ValuePosition, value } from "./values";

// --- Dep ---

const edge = (e: DepEdge): Doc => [
  dottedPath(e.from.path, e.from, "A Dep endpoint"),
  " ",
  arrow(e.arrow, e),
  " ",
  dottedPath(e.to.path, e.to, "A Dep endpoint"),
  settings(e.settings, CONTEXTS.dep),
];

const depItem = (item: DepItem): Doc => {
  if (item.type === "edge") return edge(item);
  if (item.type === "note") return noteItem(item);
  // A body line `key: value`: one bare word, `color` (lowercase, a color) known.
  const key = bareKey(item.key, 1);
  if (key === "color") return [key, ": ", value(item.value, POSITIONS.color)];
  const folded = key.toLowerCase();
  if (folded === "color" || folded === "note") {
    unprintable(
      "bad-key",
      `A Dep property can't be keyed ${JSON.stringify(key)}: the body reads that word as its own`,
      item,
    );
  }
  return [key, ": ", value(item.value, POSITIONS.depValue)];
};

/** `Dep name [settings]: a -> b [settings]`, or `Dep name [settings] {` its lines `}`. */
export const dep = (d: Dep): Doc => {
  const header: Doc = ["Dep", d.name === null ? "" : [" ", name(d.name)], settings(d.settings, CONTEXTS.dep)];
  if (d.form === "long") return body(header, () => d.items.map(depItem));
  if (d.form !== "short") unprintable("bad-dep", "A Dep's form is short or long", d);
  const only = d.items[0];
  if (d.items.length !== 1 || only?.type !== "edge")
    unprintable("bad-dep", "A short-form Dep holds exactly one edge", d);
  return [header, ": ", edge(only)];
};

// --- DiagramView ---

export const CATEGORY: Readonly<Record<string, string>> = {
  tables: "Tables",
  notes: "Notes",
  tableGroups: "TableGroups",
  schemas: "Schemas",
};

/** `DiagramView name {` its blocks (`Tables { … }`, …) and `*` lines `}`. */
export const diagramView = (v: DiagramView): Doc =>
  body(["DiagramView ", name(v.name)], () =>
    v.blocks.map((b) => {
      if (b.type === "all") return "*";
      const keyword = Object.hasOwn(CATEGORY, b.category) ? CATEGORY[b.category] : undefined;
      if (keyword === undefined)
        unprintable("bad-view", `${JSON.stringify(b.category)} isn't a DiagramView category`, b);
      return body(keyword, () => b.entries.map((e) => (e.type === "all" ? "*" : qualified(e.name))));
    }),
  );

// --- Metadata ---

export const TARGET: Readonly<Record<MetadataTarget, string>> = {
  table: "Table",
  column: "Column",
  tableGroup: "TableGroup",
  note: "Note",
  ref: "Ref",
  dep: "Dep",
};

const COLOR_OR_NONE: ValuePosition = POSITIONS.colorOrNone;

/** Each target's known keys and what their values are, as the grammar's `KNOWN_KEYS` says. */
export const METADATA_KEYS: Readonly<Record<MetadataTarget, Readonly<Record<string, ValuePosition>>>> = {
  table: { note: POSITIONS.string, headercolor: POSITIONS.color },
  column: { note: POSITIONS.string },
  tableGroup: { note: POSITIONS.string, color: POSITIONS.color },
  note: { color: COLOR_OR_NONE },
  ref: { note: POSITIONS.string, color: POSITIONS.color },
  dep: { note: POSITIONS.string, color: POSITIONS.color },
};

const metadataProperty = (p: MetadataProperty, target: MetadataTarget): Doc => {
  const key = bareKey(p.key, 1);
  const known = METADATA_KEYS[target];
  if (Object.hasOwn(known, key)) return [key, ": ", value(p.value, known[key]!)];
  if (Object.hasOwn(known, key.toLowerCase())) {
    unprintable("bad-key", `The known key ${JSON.stringify(key.toLowerCase())} is stored lowercase`, p);
  }
  return [key, ": ", value(p.value, POSITIONS.custom)];
};

/** `Metadata Table users {` its `key: value` lines `}`. */
export const metadata = (m: Metadata): Doc => {
  const keyword = Object.hasOwn(TARGET, m.target) ? TARGET[m.target] : undefined;
  if (keyword === undefined) unprintable("bad-metadata", `${JSON.stringify(m.target)} isn't a Metadata target`, m);
  return body(["Metadata ", keyword, " ", dottedPath(m.name, m, "A Metadata name")], () =>
    m.items.map((p) => metadataProperty(p, m.target)),
  );
};

// --- use / reuse ---

export const KIND: Readonly<Record<UseImportKind, string>> = {
  table: "table",
  enum: "enum",
  tablePartial: "tablepartial",
  note: "note",
  schema: "schema",
  tableGroup: "tablegroup",
};

/** `use * from './x'` or `use {` its specifiers `} from './x'`; `reuse` likewise. */
export const use = (u: Use): Doc => {
  const keyword = u.reexport ? "reuse" : "use";
  const imports: Doc =
    u.imports === null
      ? "*"
      : body("", () =>
          u.imports!.map((s) => {
            const kind = Object.hasOwn(KIND, s.importKind) ? KIND[s.importKind] : undefined;
            if (kind === undefined) unprintable("bad-use", `${JSON.stringify(s.importKind)} isn't an import kind`, s);
            return [kind, " ", qualified(s.name), s.alias === null ? "" : [" as ", name(s.alias)]];
          }),
        );
  return [keyword, " ", imports, " from ", value(u.path, POSITIONS.path)];
};

// --- Front matter ---

const QUOTE_ENDS = /^\s|\s$|^['"]|['"]$/;

/**
 * The `---` block: one `key: value` line per entry. A value with whitespace or a
 * quote at either end is wrapped in `"…"`, which the reader strips again.
 */
export const frontMatter = (f: FrontMatter): string => {
  const lines = f.entries.map((entry) => {
    const key = entry.key.value;
    const text = entry.value.value;
    if (key === "" || key !== key.trim() || key.includes(":") || key.startsWith("---") || key.includes("\n")) {
      unprintable("bad-front-matter", `${JSON.stringify(key)} can't be a front-matter key`, entry);
    }
    if (text.includes("\n")) unprintable("bad-front-matter", "A front-matter value is one line", entry);
    return `${key}: ${QUOTE_ENDS.test(text) ? `"${text}"` : text}`;
  });
  return ["---", ...lines, "---"].join("\n");
};

/** True when the front matter marks an architecture file, as `diagram_type: arch` does. */
export const isArchitecture = (f: FrontMatter): boolean => {
  let type: string | null = null;
  for (const entry of f.entries) if (entry.key.value === "diagram_type") type = entry.value.value;
  return type !== null && ["arch", "architecture"].includes(type.toLowerCase());
};
