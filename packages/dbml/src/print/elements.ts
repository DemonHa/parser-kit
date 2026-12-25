// The top-level elements and the document.
import { type Doc, definePrinter, hardline } from "@parser-kit/core/print";
import type { DbmlDocument, Element, Ident, ProjectProperty } from "../ast";
import { body, unprintable } from "./context";
import { dep, diagramView, frontMatter, isArchitecture, metadata, use } from "./lineage";
import { CONTEXTS, endpoint, relation, settings } from "./settings";
import { noteItem, records, tableItem } from "./table";
import { bareKey, name, qualified, string } from "./values";

/**
 * Keys a Project body reads as something else: `note` starts a note, and the
 * other element keywords are rejected (`ELEMENT_KEYS` in `grammar/project.ts`,
 * which test/print-grammar.test.ts compares with this list).
 */
export const PROJECT_RESERVED_KEYS: readonly string[] = [
  "note",
  "table",
  "ref",
  "dep",
  "project",
  "enum",
  "tablegroup",
  "tablepartial",
  "records",
  "diagramview",
  "metadata",
  "checks",
  "indexes",
];

const projectProperty = (p: ProjectProperty): Doc => {
  const key = bareKey(p.key, 1);
  if (PROJECT_RESERVED_KEYS.includes(key.toLowerCase())) {
    unprintable(
      "bad-key",
      `A Project property can't be keyed ${JSON.stringify(key)}: the body reads that word as an element`,
      p,
    );
  }
  return [key, ": ", string(p.value)];
};

const alias = (a: Ident | null): string => (a === null ? "" : ` as ${name(a)}`);

const printElement = definePrinter<Element>()("type", {
  project: (p) =>
    body(p.name === null ? "Project" : ["Project ", name(p.name)], () =>
      p.items.map((item) => (item.type === "note" ? noteItem(item) : projectProperty(item))),
    ),
  table: (t) =>
    body(["Table ", qualified(t.name), alias(t.alias), settings(t.settings, CONTEXTS.table)], () =>
      t.items.map((item) => tableItem(item, "table")),
    ),
  ref: (r) => {
    const head = r.name === null ? "Ref" : `Ref ${name(r.name)}`;
    const line: Doc = [
      endpoint(r.left, true),
      " ",
      relation(r.relation),
      " ",
      endpoint(r.right, true),
      settings(r.settings, CONTEXTS.ref),
    ];
    if (r.form === "long") return body(head, () => [line]);
    if (r.form !== "short") unprintable("bad-ref", "A Ref's form is short or long", r);
    return [head, ": ", line];
  },
  enum: (e) =>
    body(["Enum ", qualified(e.name), alias(e.alias)], () =>
      e.values.map((v) => [name(v.name), settings(v.settings, CONTEXTS.enumValue)]),
    ),
  tableGroup: (g) =>
    body(["TableGroup ", name(g.name), settings(g.settings, CONTEXTS.tableGroup)], () =>
      g.items.map((item) => (item.type === "note" ? noteItem(item) : qualified(item))),
    ),
  stickyNote: (n) =>
    body(["Note ", qualified(n.name), settings(n.settings, CONTEXTS.stickyNote)], () => [
      string(n.value, { note: true }),
    ]),
  tablePartial: (p) =>
    body(["TablePartial ", name(p.name), settings(p.settings, CONTEXTS.tablePartial)], () =>
      p.items.map((item) => tableItem(item, "partial")),
    ),
  records: (r) => records(r, true),
  dep,
  diagramView,
  metadata,
  use,
});

/** One element. */
export const element = (e: Element): Doc => printElement(e);

/** A document: its elements, a blank line between each; the text ends in a line break. */
export const documentDoc = (d: DbmlDocument): Doc => {
  const docs: Doc[] = [];
  if (d.frontMatter !== undefined) {
    // The parser reads an architecture file's front matter and no elements.
    if (isArchitecture(d.frontMatter) && d.elements.length > 0) {
      unprintable(
        "bad-front-matter",
        "An architecture file (diagram_type: arch) holds no DBML elements",
        d.frontMatter,
      );
    }
    // Written as one text: the block must start the file, and its lines aren't indented.
    docs.push(frontMatter(d.frontMatter));
  }
  for (const e of d.elements) {
    if (docs.length > 0) docs.push(hardline, hardline);
    docs.push(element(e));
  }
  return docs;
};
