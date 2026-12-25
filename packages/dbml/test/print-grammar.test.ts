import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInputStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import type { DbmlDocument, Setting, Value } from "../src/ast";
import { COLUMN_SETTINGS, PARTIAL_COLUMN_SETTINGS } from "../src/grammar/column";
import type { SettingsSpec } from "../src/grammar/common";
import { ENUM_VALUE_SETTINGS } from "../src/grammar/enum";
import { TABLE_GROUP_SETTINGS } from "../src/grammar/group";
import { CHECK_SETTINGS, INDEX_SETTINGS } from "../src/grammar/indexes";
import { STICKY_NOTE_SETTINGS } from "../src/grammar/note";
import { TABLE_PARTIAL_SETTINGS } from "../src/grammar/partial";
import { ELEMENT_KEYS } from "../src/grammar/project";
import { RECORDS_SETTINGS } from "../src/grammar/records";
import { REF_SETTINGS } from "../src/grammar/ref";
import { TABLE_SETTINGS } from "../src/grammar/table";
import { dbml, dbmlLexer } from "../src/index";
import { PROJECT_RESERVED_KEYS } from "../src/print/elements";
import { stringify } from "../src/print/index";
import { CONTEXTS, type SettingsContext } from "../src/print/settings";
import { isBareWord } from "../src/text";
import { NAMES, reasonOf, roundTrip } from "./print-helpers";

// Keeps the printer in step with the grammar it reads only from tests: its
// settings contexts against the grammar's `SettingsSpec`s, which settings and
// values each position takes against what the parser accepts there, the
// Project keys, the bare-word rule against the lexer, and the print entry's
// imports.

type Any = any;

const SPECS: [keyof typeof CONTEXTS, SettingsSpec][] = [
  ["column", COLUMN_SETTINGS],
  ["partialColumn", PARTIAL_COLUMN_SETTINGS],
  ["ref", REF_SETTINGS],
  ["table", TABLE_SETTINGS],
  ["tablePartial", TABLE_PARTIAL_SETTINGS],
  ["enumValue", ENUM_VALUE_SETTINGS],
  ["tableGroup", TABLE_GROUP_SETTINGS],
  ["stickyNote", STICKY_NOTE_SETTINGS],
  ["index", INDEX_SETTINGS],
  ["check", CHECK_SETTINGS],
  ["records", RECORDS_SETTINGS],
];

describe("settings contexts", () => {
  it.each(SPECS)("%s matches its SettingsSpec", (name, spec) => {
    const context: SettingsContext = CONTEXTS[name];
    expect([...context.flags].sort()).toEqual(Object.keys(spec.flags).sort());
    expect([...context.values].sort()).toEqual(Object.keys(spec.values).sort());
    expect(context.custom).toBe(spec.custom);
  });
});

// Where each context's list goes; `S` is the list.
const TEMPLATES: Record<keyof typeof CONTEXTS, [string, (tree: Any) => Setting[]]> = {
  column: ["Table t {\n id int S\n}", (t) => t.elements[0].items[0].settings],
  partialColumn: ["TablePartial p {\n id int S\n}", (t) => t.elements[0].items[0].settings],
  table: ["Table t S {\n id int\n}", (t) => t.elements[0].settings],
  tablePartial: ["TablePartial p S {\n id int\n}", (t) => t.elements[0].settings],
  enumValue: ["Enum e {\n a S\n}", (t) => t.elements[0].values[0].settings],
  ref: ["Ref: a.b > c.d S", (t) => t.elements[0].settings],
  tableGroup: ["TableGroup g S {\n t\n}", (t) => t.elements[0].settings],
  stickyNote: ["Note n S {\n 'x'\n}", (t) => t.elements[0].settings],
  index: ["Table t {\n id int\n indexes {\n  id S\n }\n}", (t) => t.elements[0].items[1].entries[0].settings],
  check: ["Table t {\n id int\n checks {\n  `x` S\n }\n}", (t) => t.elements[0].items[1].entries[0].settings],
  records: ["records t(a) S {\n 1\n}", (t) => t.elements[0].settings],
};

const SAMPLES = [
  "pk",
  "primary key",
  "null",
  "not null",
  "unique",
  "increment",
  "inactive",
  "example",
  "default: 1",
  "note: 'x'",
  "ref: > a.b",
  "dep: -> a.b",
  "delete: cascade",
  "update: no action",
  "check: `x`",
  "headercolor: #fff",
  "color: #fff",
  "color: none",
  "name: 'x'",
  "type: btree",
  "k: 1",
  "k: none",
  "my key: 'x'",
  "HeaderColor: #fff",
];

const parses = (text: string): DbmlDocument | null => {
  try {
    return dbml.parse(text);
  } catch {
    return null;
  }
};

describe("settings each context takes", () => {
  // Every setting node any context gives, transplanted into every context.
  const nodes: Setting[] = [];
  for (const sample of SAMPLES) {
    for (const [template, at] of Object.values(TEMPLATES)) {
      const tree = parses(template.replace("S", `[${sample}]`));
      if (tree !== null) nodes.push(...at(tree));
    }
  }

  it.each(Object.keys(TEMPLATES))("%s prints what the parser reads there, and only what reads back", (name) => {
    const [template, at] = TEMPLATES[name as keyof typeof CONTEXTS];
    const problems: string[] = [];
    for (const sample of SAMPLES) {
      const tree = parses(template.replace("S", `[${sample}]`));
      if (tree === null) continue;
      const reason = reasonOf(() => stringify(tree));
      if (reason !== null && reason !== "not-yet-printable") problems.push(`${sample}: parses, but throws ${reason}`);
    }
    for (const node of nodes) {
      const tree = dbml.parse(template.replace("S", "")) as Any;
      at(tree).push(node);
      const reason = reasonOf(() => stringify(tree));
      if (reason !== null) continue;
      const problem = roundTrip(tree, {});
      if (problem !== null) problems.push(`${JSON.stringify(node)}: prints but ${problem}`);
    }
    expect(problems).toEqual([]);
  });
});

describe("values each position takes", () => {
  // Where a value goes; `V` is the value.
  const POSITIONS: Record<string, [string, (tree: Any) => { value: Value }]> = {
    default: ["Table t {\n id int [default: V]\n}", (t) => t.elements[0].items[0].settings[0]],
    custom: ["Table t {\n id int [k: V]\n}", (t) => t.elements[0].items[0].settings[0]],
    headercolor: ["Table t [headercolor: V] {\n id int\n}", (t) => t.elements[0].settings[0]],
    refColor: ["Ref: a.b > c.d [color: V]", (t) => t.elements[0].settings[0]],
    stickyColor: ["Note n [color: V] {\n 'x'\n}", (t) => t.elements[0].settings[0]],
    indexName: [
      "Table t {\n id int\n indexes {\n  id [name: V]\n }\n}",
      (t) => t.elements[0].items[1].entries[0].settings[0],
    ],
    indexType: [
      "Table t {\n id int\n indexes {\n  id [type: V]\n }\n}",
      (t) => t.elements[0].items[1].entries[0].settings[0],
    ],
    checkName: [
      "Table t {\n id int\n checks {\n  `x` [name: V]\n }\n}",
      (t) => t.elements[0].items[1].entries[0].settings[0],
    ],
    typeArg: ["Table t {\n id varchar(V)\n}", (t) => ({ value: t.elements[0].items[0].dataType.args[0] })],
  };
  const VALUES = [
    "'s'",
    '"s"',
    "'''s'''",
    "1",
    "-1.5",
    "true",
    "null",
    "`e`",
    "#fff",
    "none",
    "NONE",
    "word",
    "e.v",
    "s.e.v",
  ];

  const nodes: Value[] = [];
  for (const sample of VALUES) {
    for (const [template, at] of Object.values(POSITIONS)) {
      const tree = parses(template.replace("V", sample));
      if (tree !== null) nodes.push(at(tree).value);
    }
  }

  it.each(Object.keys(POSITIONS))("%s prints what the parser reads there, and only what reads back", (name) => {
    const [template, at] = POSITIONS[name]!;
    const problems: string[] = [];
    for (const sample of VALUES) {
      const tree = parses(template.replace("V", sample));
      if (tree !== null && reasonOf(() => stringify(tree)) !== null)
        problems.push(`${sample}: parses, but doesn't print`);
    }
    const base = parses(
      template.replace(
        "V",
        name.toLowerCase().includes("color") ? "#fff" : name === "indexType" || name === "typeArg" ? "x" : "'x'",
      ),
    )!;
    for (const node of nodes) {
      const tree = structuredClone(base) as Any;
      if (name === "typeArg") tree.elements[0].items[0].dataType.args[0] = node;
      else at(tree).value = node;
      if (reasonOf(() => stringify(tree)) !== null) continue;
      const problem = roundTrip(tree, {});
      if (problem !== null) problems.push(`${JSON.stringify(node)}: prints but ${problem}`);
    }
    expect(problems).toEqual([]);
  });
});

it("reserves the Project body's element keywords and note", () => {
  expect([...PROJECT_RESERVED_KEYS].sort()).toEqual([...ELEMENT_KEYS, "note"].sort());
});

it("reserves the Project keys the Project body doesn't read as a property", () => {
  const words = [...PROJECT_RESERVED_KEYS, "database_type", "name", "tables", "data"];
  const rejected = words.filter((word) => {
    const tree = parses(`Project {\n ${word}: 'v'\n}`);
    return tree === null || (tree.elements[0] as Any).items[0].type !== "property";
  });
  expect(rejected.sort()).toEqual([...PROJECT_RESERVED_KEYS].sort());
});

it("calls a word bare exactly when the lexer reads it as one identifier", () => {
  const extra = ["1e", "1e+", "1.", "1.5e3", "0x1", "_", "a_", "é1", "1é"];
  const wrong = [...NAMES, ...extra].filter((word) => {
    let oneIdent = false;
    try {
      const stream = dbmlLexer.tokenize(createInputStream(word));
      const first = stream.next();
      oneIdent = first?.type === "ident" && first.value === word && stream.next() === null;
    } catch {
      oneIdent = false;
    }
    return oneIdent !== isBareWord(word);
  });
  expect(wrong).toEqual([]);
});

it("imports nothing from the lexer or the grammar at run time in src/print", () => {
  const dir = resolve(import.meta.dirname, "../src/print");
  const allowed = /^(@parser-kit\/core\/print|\.\/[a-z-]+|\.\.\/text)$/;
  const bad: string[] = [];
  for (const file of readdirSync(dir)) {
    const source = readFileSync(resolve(dir, file), "utf8");
    for (const match of source.matchAll(/^import (?!type )[^;]*? from "([^"]+)";/gms)) {
      if (!allowed.test(match[1]!)) bad.push(`${file}: ${match[1]}`);
    }
  }
  expect(bad).toEqual([]);
});
