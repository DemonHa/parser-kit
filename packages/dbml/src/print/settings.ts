// Settings lists, `[pk, note: '…']`: what each context takes, mirroring the
// grammar's `SettingsSpec`s (test/print-grammar.test.ts holds them in step),
// and how each setting is written.
import { type Doc, definePrinter } from "@parser-kit/core/print";
import type { Endpoint, Relation, Setting } from "../ast";
import { parenList, settingsList, unprintable } from "./context";
import {
  arrow,
  bareKey,
  dottedPath,
  expression,
  name,
  POSITIONS,
  qualified,
  string,
  type ValuePosition,
  value,
} from "./values";

type Kind = Setting["kind"];

/** What one settings list takes, as the grammar's `SettingsSpec` for it says. */
export interface SettingsContext {
  display: string;
  /** The spec's flag keys (lowercase words). */
  flags: readonly string[];
  /** The spec's value keys (lowercase). */
  values: readonly string[];
  /** Whether other `key: value` settings are custom properties. */
  custom: boolean;
  /** The setting kinds the context produces. */
  kinds: readonly Kind[];
  /** Known keys stored as a `property` with the key lowercased, and what their value is. */
  known?: Readonly<Record<string, ValuePosition>>;
  /** What a custom property's value may be, when not `POSITIONS.custom` (a Dep's). */
  customValue?: ValuePosition;
  /** Whether a `note:` value is dedented (every context but an index). */
  noteDedented: boolean;
  /** A column: `pk` and `unique` may stand bare after the type. */
  bare?: true;
}

const ctx = (c: SettingsContext): SettingsContext => c;

export const CONTEXTS = {
  column: ctx({
    display: "a column",
    flags: ["pk", "primary key", "null", "not null", "unique", "increment"],
    values: ["default", "note", "ref", "check", "dep"],
    custom: true,
    kinds: ["pk", "null", "unique", "increment", "default", "note", "ref", "check", "dep", "property"],
    noteDedented: true,
    bare: true,
  }),
  partialColumn: ctx({
    display: "a table partial's column",
    flags: ["pk", "primary key", "null", "not null", "unique", "increment"],
    values: ["default", "note", "ref", "check"],
    custom: true,
    kinds: ["pk", "null", "unique", "increment", "default", "note", "ref", "check", "property"],
    noteDedented: true,
    bare: true,
  }),
  table: ctx({
    display: "a table",
    flags: [],
    values: ["note", "headercolor", "dep"],
    custom: true,
    kinds: ["note", "dep", "property"],
    known: { headercolor: POSITIONS.color },
    noteDedented: true,
  }),
  tablePartial: ctx({
    display: "a table partial",
    flags: [],
    values: ["note", "headercolor"],
    custom: false,
    kinds: ["note", "property"],
    known: { headercolor: POSITIONS.color },
    noteDedented: true,
  }),
  enumValue: ctx({
    display: "an enum value",
    flags: [],
    values: ["note"],
    custom: false,
    kinds: ["note"],
    noteDedented: true,
  }),
  ref: ctx({
    display: "a Ref",
    flags: ["inactive"],
    values: ["delete", "update", "color", "note"],
    custom: true,
    kinds: ["inactive", "action", "note", "property"],
    known: { color: POSITIONS.color },
    noteDedented: true,
  }),
  tableGroup: ctx({
    display: "a table group",
    flags: [],
    values: ["color", "note"],
    custom: true,
    kinds: ["note", "property"],
    known: { color: POSITIONS.color },
    noteDedented: true,
  }),
  stickyNote: ctx({
    display: "a sticky note",
    flags: [],
    values: ["color"],
    custom: true,
    kinds: ["property"],
    known: { color: POSITIONS.colorOrNone },
    noteDedented: true,
  }),
  index: ctx({
    display: "an index",
    flags: ["pk", "unique"],
    values: ["name", "type", "note"],
    custom: false,
    kinds: ["pk", "unique", "note", "property"],
    known: { name: POSITIONS.string, type: POSITIONS.identifier },
    noteDedented: false,
  }),
  check: ctx({
    display: "a check",
    flags: [],
    values: ["name"],
    custom: false,
    kinds: ["property"],
    known: { name: POSITIONS.string },
    noteDedented: true,
  }),
  dep: ctx({
    display: "a Dep",
    flags: [],
    values: ["note", "color"],
    custom: true,
    kinds: ["note", "property"],
    known: { color: POSITIONS.color },
    customValue: POSITIONS.depValue,
    noteDedented: true,
  }),
  records: ctx({
    display: "a records block",
    flags: ["example"],
    values: [],
    custom: false,
    kinds: ["example"],
    noteDedented: true,
  }),
} as const;

/**
 * A column printed alone (a table item with no body around it) may sit in a
 * table or a table partial: it takes what either takes. A `dep` key is then a
 * custom property, as a partial's column reads it, and a `dep` setting what a
 * table's column reads.
 */
export const ANY_COLUMN: SettingsContext = { ...CONTEXTS.column, values: CONTEXTS.partialColumn.values };

// --- Relations and endpoints (Ref elements and `ref:` settings) ---

/** `<`, `>`, `-` or `<>`, with a touching `?` for an optional side. */
const RELATIONS: readonly string[] = ["<", ">", "-", "<>"];
const ACTIONS: readonly string[] = ["cascade", "restrict", "set null", "set default", "no action"];

export const relation = (r: Relation): string => {
  if (!RELATIONS.includes(r.op)) unprintable("bad-ref", `${JSON.stringify(r.op)} isn't a relation: <, >, - or <>`, r);
  return `${r.leftOptional === true ? "?" : ""}${r.op}${r.rightOptional === true ? "?" : ""}`;
};

/** `table.column`, `schema.table.column` or `table.(a, b)`. */
export const endpoint = (e: Endpoint, compositeOk: boolean): Doc => {
  if (e.composite) {
    if (!compositeOk) unprintable("bad-endpoint", "An inline ref's target can't be composite", e);
    if (e.columns.length === 0) unprintable("bad-endpoint", "A composite endpoint lists at least one column", e);
    return [qualified(e.table), ".", parenList(e.columns.map(name))];
  }
  if (e.columns.length !== 1) unprintable("bad-endpoint", "An endpoint that isn't composite has exactly one column", e);
  return `${qualified(e.table)}.${name(e.columns[0]!)}`;
};

// --- Settings ---

let context: SettingsContext = CONTEXTS.column;

const property = (s: Extract<Setting, { kind: "property" }>): Doc => {
  const known =
    context.known !== undefined && Object.hasOwn(context.known, s.key.value) ? context.known[s.key.value] : undefined;
  const key = bareKey(s.key);
  if (known !== undefined) return [key, ": ", value(s.value, known)];
  const folded = key.toLowerCase();
  if (context.flags.includes(folded) || context.values.includes(folded)) {
    unprintable(
      "bad-setting",
      `A property keyed ${JSON.stringify(key)} reads back as ${context.display}'s own "${folded}" setting`,
      s,
    );
  }
  if (!context.custom) unprintable("bad-setting", `${context.display} takes no custom properties`, s);
  return [key, ": ", value(s.value, context.customValue ?? POSITIONS.custom)];
};

const printSetting = definePrinter<Setting>()("kind", {
  pk: (s) => {
    if (s.spelling !== "pk" && !context.flags.includes(s.spelling)) {
      unprintable("bad-setting", `${context.display} doesn't take "${s.spelling}"`, s);
    }
    return s.spelling;
  },
  null: (s) => (s.not ? "not null" : "null"),
  unique: () => "unique",
  increment: (s) => s.kind,
  inactive: (s) => s.kind,
  example: () => "example",
  default: (s) => ["default: ", value(s.value, POSITIONS.default)],
  note: (s) => ["note: ", string(s.value, { note: context.noteDedented })],
  ref: (s) => ["ref: ", relation(s.relation), " ", endpoint(s.target, false)],
  dep: (s) => ["dep: ", arrow(s.arrow, s), " ", dottedPath(s.target.path, s.target, "A Dep endpoint")],
  action: (s) => {
    if (s.on !== "delete" && s.on !== "update")
      unprintable("bad-setting", "A referential action is on delete or update", s);
    if (!ACTIONS.includes(s.action))
      unprintable("bad-setting", `${JSON.stringify(s.action)} isn't a referential action`, s);
    return `${s.on}: ${s.action}`;
  },
  property,
  check: (s) => ["check: ", expression(s.expression.value, s.expression)],
});

/** One setting in `at`'s list. */
const setting = (s: Setting, at: SettingsContext): Doc => {
  if (!at.kinds.includes(s.kind)) unprintable("bad-setting", `${at.display} doesn't take a "${s.kind}" setting`, s);
  const saved = context;
  context = at;
  try {
    return printSetting(s);
  } finally {
    context = saved;
  }
};

/** Each setting of a list, printed for `at`. A `bare` flag here throws. */
export const settingItems = (list: readonly Setting[], at: SettingsContext): Doc[] =>
  list.map((s) => {
    if ("bare" in s && s.bare === true)
      unprintable("bad-setting", `A bare "${s.kind}" belongs right after a column's type`, s);
    return setting(s, at);
  });

/** The settings after a space, ` [a, b]`; nothing for none. */
export const settings = (list: readonly Setting[], at: SettingsContext): Doc => settingsList(settingItems(list, at));

/**
 * A column's settings: its leading bare `pk` / `unique` as words after the
 * type, then the list. A bare one after a listed one can't be written.
 */
export const columnSettings = (list: readonly Setting[], at: SettingsContext): Doc => {
  let i = 0;
  const words: string[] = [];
  for (; i < list.length; i++) {
    const s = list[i]!;
    if (!("bare" in s) || s.bare !== true) break;
    if (s.kind === "pk" && s.spelling !== "pk")
      unprintable("bad-setting", 'Only "pk" may stand bare, not "primary key"', s);
    words.push(s.kind === "pk" ? "pk" : "unique");
  }
  return [words.map((w) => ` ${w}`).join(""), settings(list.slice(i), at)];
};
