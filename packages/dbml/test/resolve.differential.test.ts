import { Parser } from "@dbml/core";
import { describe, expect, it } from "vitest";
import { dbml } from "../src/index";
import { resolve } from "../src/resolve/index";
import { type CoreModel, projectCoreModel } from "./core-projection";
import { CORPUS, RECORDS_WARNINGS, type Sample, SEMANTIC } from "./corpus";
import {
  accepts,
  canonical,
  coreCodes,
  coreDiagnostics,
  coreInfos,
  coreMergesPartials,
  injectsPartial,
  KNOWN_DIFFERENCES,
  mutants,
  named,
  RECORDS_WARNING_DIFFERENCES,
  RESOLVE_WORKSPACE_DIFFERENCES,
  tokenize,
  warningKeys,
} from "./differential-shared";
import { projectModel } from "./projection";
import { WORKSPACE_SETS } from "./workspace-corpus";

// --- resolve() against @dbml/core's validator ---
//
// `dbml.parse` + `resolve()` accepts a document exactly when `@dbml/core`'s
// `Parser.parse` (parser, validator and model) does:
//
//   - every `CORPUS` document, and the differential's `PROJECTION_CASES`, is
//     valid for `@dbml/core`, and `resolve()` reports nothing on it (its
//     model is compared with `@dbml/core`'s in `differential.test.ts`, through
//     `projection.ts`, which throws on an error);
//   - every `SEMANTIC` document parses but is invalid for `@dbml/core`, which
//     reports the code the entry is tagged with; `resolve()` reports an error
//     on it too;
//   - every corpus mutant gets the same verdict from both, except the known
//     differences in the parsers' verdicts (`KNOWN_DIFFERENCES`).

const resolved = (sample: Pick<Sample, "dbml">) => resolve(dbml.parse(sample.dbml));

describe("resolve differential: CORPUS resolves with no errors", () => {
  it.for(named(CORPUS))("%s", ([, sample]) => {
    expect(resolved(sample).errors.map((error) => error.message)).toEqual([]);
  });
});

describe("resolve differential: SEMANTIC is rejected by @dbml/core and by resolve()", () => {
  it("names every entry uniquely, apart from CORPUS", () => {
    const names = [...CORPUS, ...SEMANTIC].map((sample) => sample.name);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  });

  it.for(named(SEMANTIC))("%s", ([, sample], { skip }) => {
    // Each entry parses: its error is semantic.
    const { errors } = resolved(sample);
    expect(errors.length).toBeGreaterThan(0);
    if (!coreMergesPartials && injectsPartial(sample.dbml)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
    expect(coreCodes(sample.dbml)).toContain(sample.code);
  });
});

describe("resolve differential: corpus mutants get the same verdict from parse + resolve() and @dbml/core", () => {
  const all = mutants({ withPartials: coreMergesPartials });
  /** Mutants whose parse verdict is a known difference: the equivalence doesn't apply to them. */
  const parseDifferences = new Set(KNOWN_DIFFERENCES.flatMap((difference) => difference.mutants ?? []));

  it("agrees on every mutant this package parses", () => {
    const disagreements = all.flatMap(({ id, source }) => {
      if (parseDifferences.has(id) || !accepts(source)) return [];
      let ours: string[];
      let core: { code: number; message: string }[];
      try {
        ours = resolve(dbml.parse(source)).errors.map((error) => error.message);
        core = coreDiagnostics(source);
      } catch (error) {
        throw new Error(`mutant ${JSON.stringify(id)} crashed: ${JSON.stringify(source)}`, { cause: error });
      }
      return (ours.length === 0) === (core.length === 0) ? [] : [{ id, ours, core, source }];
    });
    expect(disagreements).toEqual([]);
  });
});

// --- Records warnings ---
//
// `resolve()`'s warnings are what `@dbml/core`'s compiler reports as infos
// about records values: the same kinds at the same positions, wherever both
// find no errors (`coreInfos`), apart from `RECORDS_WARNING_DIFFERENCES`.

/** `resolve()`'s warnings on one document, as `coreInfos` keys. */
const ourWarnings = (source: string) =>
  warningKeys(resolve(dbml.parse(source)).warnings.map((error) => ({ path: "/main.dbml", error })));

/** Core's `MMM` formats follow the machine's locale; this package reads English month names. */
const englishLocale = new Intl.DateTimeFormat().resolvedOptions().locale.startsWith("en");

describe("resolve differential: records warnings are @dbml/core's infos", () => {
  it.for(RECORDS_WARNINGS.map((sample) => [sample.name, sample] as const))("%s", ([name, sample], { skip }) => {
    expect(resolved(sample).errors.map((error) => error.message)).toEqual([]);
    if (!englishLocale && /\b(jan|feb)\b/i.test(sample.dbml)) skip("core reads month names in this machine's locale");
    const ours = ourWarnings(sample.dbml);
    const core = coreInfos({ "/main.dbml": sample.dbml });
    // No warning comes twice: no two share a position and a message.
    const warnings = resolved(sample).warnings;
    expect(new Set(warnings.map(({ start, msg }) => `${start.row}:${start.col}:${msg}`)).size).toBe(warnings.length);
    const pinned = RECORDS_WARNING_DIFFERENCES.filter((difference) => difference.document === name);
    // Each pinned key takes one copy off its side, which must have it, so an entry can't go stale; what's
    // left must then agree copy for copy (a pinned key the other side also has stays, and fails there).
    const left = (keys: string[], side: "ours" | "core") => {
      const rest = [...keys];
      for (const key of pinned.flatMap((difference) => difference[side])) {
        expect(rest, `${side} has pinned ${key}`).toContain(key);
        rest.splice(rest.indexOf(key), 1);
      }
      return rest;
    };
    expect(left(ours, "ours")).toEqual(left(core, "core"));
  });

  it("lists differences only for documents in RECORDS_WARNINGS", () => {
    const names = new Set(RECORDS_WARNINGS.map((sample) => sample.name));
    expect(RECORDS_WARNING_DIFFERENCES.filter((difference) => !names.has(difference.document))).toEqual([]);
  });

  it.for(named(CORPUS).filter(([, sample]) => sample.dbml.includes("records")))(
    "CORPUS: %s",
    ([, sample], { skip }) => {
      if (!coreMergesPartials && injectsPartial(sample.dbml))
        skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
      expect(ourWarnings(sample.dbml)).toEqual(coreInfos({ "/main.dbml": sample.dbml }));
    },
  );

  it("agrees on every corpus mutant with records that both accept", () => {
    const parseDifferences = new Set(KNOWN_DIFFERENCES.flatMap((difference) => difference.mutants ?? []));
    const disagreements = mutants({ withPartials: coreMergesPartials }).flatMap(({ id, source }) => {
      // Only a document with records has warnings on either side.
      if (!source.includes("records") || parseDifferences.has(id) || !accepts(source)) return [];
      if (resolve(dbml.parse(source)).errors.length > 0 || coreDiagnostics(source).length > 0) return [];
      const ours = ourWarnings(source);
      const core = coreInfos({ "/main.dbml": source });
      return JSON.stringify(ours) === JSON.stringify(core) ? [] : [{ id, ours, core, source }];
    });
    expect(disagreements).toEqual([]);
  });
});

// --- Workspaces ---

/** Why the model differs for a table or enum with an own alias that an import makes visible by one name. */
const ONE_NAME =
  "The model names a table or enum that an import makes visible by one name by that name, with no alias; core keeps its own alias, and names it `s.a` through `schema s` but `A` through `schema public`.";

/** Why the model differs for a table that a `schema` import brings from a file that imported it by a list or a table group. */
const THROUGH_SCHEMA =
  "The model names a table that a `schema` import brings from a file that imported it by the name the import makes visible, with no alias; core keeps the name and alias it had in that file.";

/**
 * Workspaces beyond `WORKSPACE_SETS` that exercise what a file sees of its
 * imports: `*` and lists, `use` against `reuse`, aliases, each import kind,
 * what a table brings (its refs and records), conflicts and missing names,
 * errors in an imported file, and Metadata across files.
 */
const RESOLVE_WORKSPACES: {
  name: string;
  files: Record<string, string>;
  /** Why the entry models differ, deliberately: both accept the workspace, but name something differently. */
  differs?: string;
  /** Why the warnings differ, deliberately (the models match). */
  warningsDiffer?: string;
}[] = [
  {
    name: "records warnings in the entry, an imported file and a file reused on, each reported in its own file",
    files: {
      "/main.dbml":
        "use * from './a'\nuse * from './b'\nTable m {\n  id int [not null]\n}\nrecords m(id) {\n  null\n  'x'\n}\n",
      "/a.dbml": "Table a {\n  n varchar(3)\n  d date\n}\nrecords a(n, d) {\n  'abcd', 'soon'\n}\n",
      "/b.dbml": "reuse * from './c'\n",
      "/c.dbml": "Table c {\n  b bool\n}\nrecords c(b) {\n  'maybe'\n}\n",
    },
  },
  {
    name: "a ref in the entry, records in both files: each FK warning in the file of its field",
    files: {
      "/main.dbml":
        "use * from './a'\nTable m {\n  id int [pk]\n  a_id int\n}\nRef: m.a_id > a.id\nrecords m(id, a_id) {\n  1, 9\n}\n",
      "/a.dbml": "Table a {\n  id int [pk]\n}\nrecords a(id) {\n  1\n}\n",
    },
  },
  {
    name: "a primary key left out of the records, in the entry and in an imported file",
    files: {
      "/main.dbml": "use * from './a'\nTable m {\n  id int [pk]\n  v int\n}\nrecords m(v) {\n  1\n}\n",
      "/a.dbml": "Table a {\n  id int [pk]\n  v int\n}\nrecords a(v) {\n  1\n}\n",
    },
  },
  {
    name: "a ref and records in an imported file, records in the entry",
    files: {
      "/main.dbml": "use * from './a'\nrecords t(id, a_id) {\n  1, 9\n}\n",
      "/a.dbml":
        "Table a {\n  id int [pk]\n}\nTable t {\n  id int [pk]\n  a_id int [ref: > a.id]\n}\nrecords a(id) {\n  1\n  1\n}\n",
    },
  },
  {
    name: "records for an imported table in the entry, its ref's other side in the imported file",
    files: {
      "/main.dbml": "use * from './a'\nrecords a(id) {\n  1\n}\n",
      "/a.dbml":
        "Table a {\n  id int [pk]\n}\nTable b {\n  id int [pk]\n  a_id int\n}\nRef: b.a_id > a.id\nrecords b(id, a_id) {\n  1, 1\n  2, 2\n}\n",
    },
  },
  {
    name: "an aliased import with records and a ref",
    files: {
      "/main.dbml":
        "use { table a as x } from './a'\nTable m {\n  id int [pk]\n  x_id int [ref: > x.id]\n}\nrecords m(id, x_id) {\n  1, 9\n}\n",
      "/a.dbml": "Table a {\n  id int [pk]\n}\nrecords a(id) {\n  1\n  1\n}\n",
    },
  },
  {
    name: "records for an imported table whose enum the file doesn't import",
    files: {
      "/main.dbml": "use { table t } from './a'\nrecords t(x) {\n  'a'\n  'z'\n}\n",
      "/a.dbml": "Enum e {\n  a\n}\nTable t {\n  x e\n}\n",
    },
    differs:
      "The importing file doesn't see the enum, so its records value is typed by the column's type name (`e`); " +
      "`@dbml/core` links the column through the table's own file and types it `string`.",
    warningsDiffer:
      "`@dbml/core` links an imported table's column to its enum through the table's own file, and checks the " +
      "value; here the importing file doesn't see the enum, so the column isn't an enum column there (the " +
      "model's `type.enum` is `null`), and the value isn't checked.",
  },
  {
    name: "two imported tables with the same own alias",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\n",
      "/a.dbml": "Table a as A {\n  id int\n}\n",
      "/b.dbml": "Table b as A {\n  id int\n}\n",
    },
  },
  {
    name: "an imported table's own alias clashing with another imported table's name",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\n",
      "/a.dbml": "Table a as A {\n  id int\n}\n",
      "/b.dbml": "Table A {\n  id int\n}\n",
    },
  },
  {
    name: "an import alias clashing with another imported table's own alias",
    files: {
      "/main.dbml": "use {\n  table a as x\n} from './a'\nuse * from './b'\n",
      "/a.dbml": "Table a {\n  id int\n}\n",
      "/b.dbml": "Table b as x {\n  id int\n}\n",
    },
  },
  {
    name: "a reuse of a table group, imported further",
    files: {
      "/main.dbml": "use * from './z'\nTable m {\n  id int [ref: > b.id]\n}\n",
      "/z.dbml": "reuse {\n  tablegroup g\n} from './a'\n",
      "/a.dbml": "Table b {\n  id int\n}\nTableGroup g {\n  b\n}\n",
    },
  },
  {
    name: "a table group listing an imported table",
    files: { "/main.dbml": "use * from './c'\nTableGroup g {\n  c\n}\n", "/c.dbml": "Table c {\n  id int\n}\n" },
  },
  {
    name: "a table imported under two names",
    differs:
      "The model keeps one table for a declaration a file imports under several names, under the first; core makes a table of each name.",
    files: {
      "/main.dbml":
        "use * from './a'\nuse {\n  table a as x\n  table a as y\n} from './a'\nTable m {\n  a int [ref: > a.id]\n  x int [ref: > x.id]\n  y int [ref: > y.id]\n}\n",
      "/a.dbml": "Table a {\n  id int\n}\n",
    },
  },
  {
    name: "the same ref in two imported files",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\n",
      "/a.dbml": "reuse * from './c'\nRef: c.id > d.id\n",
      "/b.dbml": "reuse * from './c'\nRef: c.id > d.id\n",
      "/c.dbml": "Table c {\n  id int\n}\nTable d {\n  id int\n}\n",
    },
  },
  {
    name: "records for one table in two imported files",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\n",
      "/a.dbml": "reuse * from './c'\nrecords c(id) {\n  1\n}\n",
      "/b.dbml": "reuse * from './c'\nrecords c(id) {\n  2\n}\n",
      "/c.dbml": "Table c {\n  id int\n}\n",
    },
  },
  {
    name: "the same Dep in two imported files",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\n",
      "/a.dbml": "reuse * from './c'\nDep: c -> d\n",
      "/b.dbml": "reuse * from './c'\nDep: c -> d\n",
      "/c.dbml": "Table c {\n  id int\n}\nTable d {\n  id int\n}\n",
    },
  },
  {
    name: "a table renamed by an alias in a reuse, seen from a file that imports it",
    differs:
      "The model names a table renamed by a `reuse` alias by that alias in a file that imports it further; core keeps its own name there, though the alias is what that file writes.",
    files: {
      "/main.dbml": "use * from './a'\nTable m {\n  id int [ref: > x.id]\n}\n",
      "/a.dbml": "reuse {\n  table b as x\n} from './b'\n",
      "/b.dbml": "Table b {\n  id int\n}\n",
    },
  },
  {
    name: "a table group imported under an alias, its tables keeping their names",
    differs: "The model names a table group imported under an alias by its alias; core keeps its own name.",
    files: {
      "/main.dbml": "use {\n  tablegroup g as h\n} from './a'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/a.dbml": "Table a {\n  id int\n}\nTable b {\n  id int\n}\nTableGroup g {\n  a\n  b\n}\n",
    },
  },
  {
    name: "a reuse cycle, seen from a file that imports it partway round",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './d'\n",
      "/a.dbml": "reuse * from './b'\nTable a {\n  id int\n}\n",
      "/b.dbml": "reuse * from './a'\nTable b {\n  id int\n}\n",
      "/d.dbml": "use * from './b'\nTable d {\n  id int [ref: > a.id]\n}\n",
    },
  },
  {
    name: "a table's own alias, visible through use *",
    differs:
      "The model keeps a table's name and its own alias apart (`a`, alias `A`); core names the table by its alias when the alias makes it visible in another file.",
    files: {
      "/main.dbml": "use * from './a'\nTable m {\n  id int\n}\nRef: m.id > A.id\nMetadata Table A {\n  k: 1\n}\n",
      "/a.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table imported by its own alias",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  table A\n} from './a'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/a.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table with an own alias, written by its alias",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table with an own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './b'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table with an own alias, written in its schema by its alias",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  schema s\n} from './b'\nTable m {\n  id int [ref: > s.A.id]\n}\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table with an own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table with an own alias, written by its alias",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of an enum with an own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './b'\nTable t {\n  id s.e [default: s.e.y]\n}\n",
      "/b.dbml": "enum s.e as A {\n  y\n}\n",
    },
  },
  {
    name: "a schema import of an enum with an own alias, written in its schema by its alias",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  schema s\n} from './b'\nTable t {\n  id s.A [default: s.A.y]\n}\n",
      "/b.dbml": "enum s.e as A {\n  y\n}\n",
    },
  },
  {
    name: "a schema reuse of a table with an own alias, written by its name further on",
    files: {
      "/main.dbml": "use * from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  schema s\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema reuse of a table with an own alias, listed in its schema by its alias further on",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  table s.A\n} from './z'\nTable m {\n  id int [ref: > s.A.id]\n}\n",
      "/z.dbml": "reuse {\n  schema s\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema reuse of a table with an own alias, listed by its name further on",
    files: {
      "/main.dbml": "use {\n  table s.a\n} from './z'\n",
      "/z.dbml": "reuse {\n  schema s\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table imported by its own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  table A\n} from './b'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "an enum imported by its own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  enum A\n} from './b'\nTable t {\n  id e [default: e.y]\n}\n",
      "/b.dbml": "enum e as A {\n  y\n}\n",
    },
  },
  {
    name: "a table imported by its own alias under an import alias, written by its own alias",
    files: {
      "/main.dbml": "use {\n  table A as X\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table reused by its own alias, written by its name further on",
    files: {
      "/main.dbml": "use * from './z'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/z.dbml": "reuse {\n  table A\n} from './b'\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table reused by its own alias, listed by its name further on",
    files: {
      "/main.dbml": "use {\n  table a\n} from './z'\n",
      "/z.dbml": "reuse {\n  table A\n} from './b'\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table reused by its name, written by its own alias further on",
    files: {
      "/main.dbml": "use * from './z'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/z.dbml": "reuse {\n  table a\n} from './b'\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a table group's table with an own alias, written by its alias",
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a table group's table with an own alias, written by its name",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './b'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a table group listing a table by its own alias, written by its name",
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './b'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\nTableGroup g {\n  A\n}\n",
    },
  },
  {
    name: "a table group listing a table by its own alias, written by its alias",
    differs: ONE_NAME,
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './b'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/b.dbml": "Table a as A {\n  id int\n}\nTableGroup g {\n  A\n}\n",
    },
  },
  {
    name: "a table group listing a table in a schema by its own alias, written in the schema",
    files: {
      "/main.dbml": "use {\n  tablegroup g\n} from './b'\nTable m {\n  id int [ref: > s.A.id]\n}\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\nTableGroup g {\n  A\n}\n",
    },
  },
  {
    name: "a schema import of a table reused by its own alias, from its schema",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\n",
      "/z.dbml": "reuse {\n  table A\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table reused by its own alias, written by it in its schema",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.A.id]\n}\n",
      "/z.dbml": "reuse {\n  table A\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table in a schema reused by its own alias",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/z.dbml": "reuse {\n  table A\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table reused by its name, written by its own alias",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.A.id]\n}\n",
      "/z.dbml": "reuse {\n  table s.a\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table reused by its name, written by its name",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  table s.a\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table reused by its name, written by its own alias",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/z.dbml": "reuse {\n  table a\n} from './b'\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table reused by its name, written by its name",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/z.dbml": "reuse {\n  table a\n} from './b'\n",
      "/b.dbml": "Table a as A {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table reused under an alias, written by its name",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/z.dbml": "reuse {\n  table a as X\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table reused under an alias, written by the alias",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > X.id]\n}\n",
      "/z.dbml": "reuse {\n  table a as X\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\n",
    },
  },
  {
    name: "a public schema import of a table in a schema reused under an alias",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > a.id]\n}\n",
      "/z.dbml": "reuse {\n  table s.a as X\n} from './b'\n",
      "/b.dbml": "Table s.a {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a table in it reused under an alias",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  table s.a as X\n} from './b'\n",
      "/b.dbml": "Table s.a {\n  id int\n}\n",
    },
  },
  {
    name: "a schema import of a reused table group's table in it",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  tablegroup g\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "a public schema import of a reused table group's table in a schema",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  tablegroup g\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "a public schema import of a reused table group's table listed by its own alias",
    differs: THROUGH_SCHEMA,
    files: {
      "/main.dbml": "use {\n  schema public\n} from './z'\nTable m {\n  id int [ref: > A.id]\n}\n",
      "/z.dbml": "reuse {\n  tablegroup g\n} from './b'\n",
      "/b.dbml": "Table s.a as A {\n  id int\n}\nTableGroup g {\n  A\n}\n",
    },
  },
  {
    name: "a public schema import of a file with nothing in public",
    files: { "/main.dbml": "use {\n  schema public\n} from './b'\n", "/b.dbml": "Table s.a {\n  id int\n}\n" },
  },
  {
    name: "a public schema import of a file with a table group and nothing else in public",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\n",
      "/b.dbml": "Table s.a {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "a schema import of a file that reaches no table in it",
    files: { "/main.dbml": "use {\n  schema s\n} from './z'\n", "/z.dbml": "Table zz {\n  id int\n}\n" },
  },
  {
    name: "a public schema import of a file's table group, written by its table in a schema",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/b.dbml": "Table s.a {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "a public schema import of a table group with the name of one of the file's own",
    files: {
      "/main.dbml": "use {\n  schema public\n} from './b'\nTable m {\n  id int\n}\nTableGroup g {\n  m\n}\n",
      "/b.dbml": "Table s.a {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "a list import of a table a reused table group passes on",
    files: {
      "/main.dbml": "use {\n  table a\n} from './c'\n",
      "/c.dbml": "reuse {\n  tablegroup g\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a list import of a table a reused table group passes on through a reuse of everything",
    files: {
      "/main.dbml": "use {\n  table a\n} from './c'\n",
      "/c.dbml": "reuse * from './z'\n",
      "/z.dbml": "reuse {\n  tablegroup g\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a list import of a table a file reuses with its table group, then by name",
    files: {
      "/main.dbml": "use {\n  table a\n} from './c'\n",
      "/c.dbml": "reuse {\n  tablegroup g\n} from './b'\nreuse {\n  table a\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a list import of a table a file reuses with its table group, then with everything",
    files: {
      "/main.dbml": "use {\n  table a\n} from './c'\n",
      "/c.dbml": "reuse {\n  tablegroup g\n} from './b'\nreuse * from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a list import of a table a file reuses with its table group, then by name through another file",
    files: {
      "/main.dbml": "use {\n  table a\n} from './c'\n",
      "/c.dbml": "reuse {\n  tablegroup g\n} from './b'\nreuse {\n  table a\n} from './d'\n",
      "/d.dbml": "reuse {\n  table a\n} from './b'\n",
      "/b.dbml": "Table a {\n  id int\n}\nTableGroup g {\n  a\n}\n",
    },
  },
  {
    name: "a schema import of a reuse listing a table group before its table",
    files: {
      "/main.dbml": "use {\n  schema s\n} from './z'\nTable m {\n  id int [ref: > s.a.id]\n}\n",
      "/z.dbml": "reuse {\n  tablegroup g\n  table s.a\n} from './b'\n",
      "/b.dbml": "Table s.a {\n  id int\n}\nTableGroup g {\n  s.a\n}\n",
    },
  },
  {
    name: "records for an imported table in two files, the import's block further down its file",
    files: {
      "/main.dbml": "use { table a } from './a'\nrecords a(id) {\n  5\n}\n",
      "/a.dbml": "Table a {\n  id int\n}\n\n\n\nrecords a(id) {\n  1\n}\n",
    },
  },
  {
    name: "star",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int [ref: > a.id] }",
      "/a.dbml": "Table a { id int }\nTable a2 { id int }",
    },
  },
  {
    name: "list",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int [ref: > a.id] }",
      "/a.dbml": "Table a { id int }\nTable a2 { id int }",
    },
  },
  {
    name: "list not visible",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int [ref: > a2.id] }",
      "/a.dbml": "Table a { id int }\nTable a2 { id int }",
    },
  },
  {
    name: "not transitive",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int [ref: > b.id] }",
      "/a.dbml": "use * from './b'\nTable a { id int }",
      "/b.dbml": "Table b { id int }",
    },
  },
  {
    name: "reuse transitive",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int [ref: > b.id] }",
      "/a.dbml": "reuse * from './b'\nTable a { id int }",
      "/b.dbml": "Table b { id int }",
    },
  },
  {
    name: "alias",
    files: {
      "/main.dbml": "use { table a as x } from './a'\nTable m { id int [ref: > x.id] }",
      "/a.dbml": "Table a { id int }",
    },
  },
  {
    name: "alias hides",
    files: {
      "/main.dbml": "use { table a as x } from './a'\nTable m { id int [ref: > a.id] }",
      "/a.dbml": "Table a { id int }",
    },
  },
  {
    name: "missing name",
    files: { "/main.dbml": "use { table zz } from './a'\nTable m { id int }", "/a.dbml": "Table a { id int }" },
  },
  {
    name: "conflict",
    files: { "/main.dbml": "use { table a } from './a'\nTable a { id int }", "/a.dbml": "Table a { id int }" },
  },
  {
    name: "unused file content",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable a2 { id int }\nRef: a2.id > a.id\nrecords a(id) { 1 }",
    },
  },
  {
    name: "table brings refs records",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int\n x int }\nRef: a.id > a.x\nrecords a(id, x) { 1, 2 }",
    },
  },
  {
    name: "schema import",
    files: {
      "/main.dbml": "use { schema s } from './a'\nTable m { id int [ref: > s.a.id] }",
      "/a.dbml": "Table s.a { id int }\nTable s.b { id int }\nTable c { id int }",
    },
  },
  {
    name: "tablegroup import",
    files: {
      "/main.dbml": "use { tablegroup g } from './a'\nTable m { id int [ref: > a.id] }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nTableGroup g { a }",
    },
  },
  {
    name: "enum import",
    files: { "/main.dbml": "use { enum e } from './a'\nTable m { id e }", "/a.dbml": "enum e { x }\nenum f { y }" },
  },
  {
    name: "partial import",
    files: {
      "/main.dbml": "use { tablepartial p } from './a'\nTable m { id int\n ~p }",
      "/a.dbml": "TablePartial p { x int }",
    },
  },
  {
    name: "note import",
    files: {
      "/main.dbml": "use { note n } from './a'\nTable m { id int }",
      "/a.dbml": "Note n { 'x' }\nNote o { 'y' }",
    },
  },
  {
    name: "metadata imported",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "use * from './b'\nMetadata Table b { k: 'a' }",
      "/b.dbml": "Table b [k: 'inline'] { id int }",
    },
  },
  {
    name: "metadata precedence",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './c'\nMetadata Table b { k: 'main' }",
      "/a.dbml": "reuse * from './b'\nMetadata Table b { k: 'a'\n j: 'a' }",
      "/c.dbml": "reuse * from './b'\nMetadata Table b { k: 'c'\n j: 'c' }",
      "/b.dbml": "Table b [k: 'inline'] { id int }",
    },
  },
  {
    name: "ref one side imported",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nRef: a.id > b.id",
    },
  },
  {
    name: "inline ref to hidden",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int [ref: > b.id] }\nTable b { id int }",
    },
  },
  {
    name: "alias with ref",
    files: {
      "/main.dbml": "use { table a as x\n table b } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nRef: a.id > b.id",
    },
  },
  {
    name: "enum type hidden",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "enum e { x }\nTable a { id e }",
    },
  },
  {
    name: "partial hidden",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "TablePartial p { x int }\nTable a { id int\n ~p }",
    },
  },
  {
    name: "dep brought",
    files: {
      "/main.dbml": "use { table a\n table b } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nDep: a -> b",
    },
  },
  {
    name: "view brought",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nDiagramView v { * }",
    },
  },
  {
    name: "metadata own file",
    files: {
      "/main.dbml": "use * from './b'\nTable m { id int }",
      "/b.dbml": "Table b [k: 'inline'] { id int }\nMetadata Table b { k: 'b' }",
    },
  },
  {
    name: "error in imported",
    files: { "/main.dbml": "use * from './a'\nTable m { id int }", "/a.dbml": "Table a { id int [ref: > zz.id] }" },
  },
  {
    name: "error in unused imported",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int [ref: > zz.id] }",
    },
  },
  {
    name: "dup in imported",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nTable b { id int }",
    },
  },
  {
    name: "same table imported twice",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\nTable m { id int }",
      "/a.dbml": "reuse * from './c'",
      "/b.dbml": "reuse * from './c'",
      "/c.dbml": "Table c { id int }",
    },
  },
  {
    name: "two files same name",
    files: {
      "/main.dbml": "use * from './a'\nuse * from './b'\nTable m { id int }",
      "/a.dbml": "Table c { id int }",
      "/b.dbml": "Table c { id int }",
    },
  },
  {
    name: "records top imported",
    files: { "/main.dbml": "use { table a } from './a'\nrecords a(id) { 5 }", "/a.dbml": "Table a { id int }" },
  },
  {
    name: "records dup across",
    files: {
      "/main.dbml": "use { table a } from './a'\nrecords a(id) { 5 }",
      "/a.dbml": "Table a { id int }\nrecords a(id) { 1 }",
    },
  },
  {
    name: "group of hidden",
    files: {
      "/main.dbml": "use { tablegroup g } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nTableGroup g { a\n b }",
    },
  },
  {
    name: "project imported",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "Project p { database_type: 'x' }\nTable a { id int }",
    },
  },
  {
    name: "enum used by imported col",
    files: {
      "/main.dbml": "use { table a\n enum e } from './a'\nTable m { id e }",
      "/a.dbml": "enum e { x }\nTable a { id e [default: e.x] }",
    },
  },
  {
    name: "dep star",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTable b { id int }\nDep: a -> b\nDep d: a.id -> b.id",
    },
  },
  {
    name: "view star",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nDiagramView v { * }",
    },
  },
  {
    name: "note star",
    files: { "/main.dbml": "use * from './a'\nTable m { id int }", "/a.dbml": "Note n { 'x' }" },
  },
  {
    name: "note list",
    files: {
      "/main.dbml": "use { note n } from './a'\nTable m { id int }",
      "/a.dbml": "Note n { 'x' }\nNote o { 'y' }",
    },
  },
  {
    name: "schema import enums",
    files: {
      "/main.dbml": "use { schema s } from './a'\nTable m { id s.e }",
      "/a.dbml": "enum s.e { x }\nTable s.t { id int }\nTableGroup g { s.t }",
    },
  },
  {
    name: "group star",
    files: {
      "/main.dbml": "use * from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nTableGroup g { a }",
    },
  },
  {
    name: "partial star",
    files: { "/main.dbml": "use * from './a'\nTable m { id int\n ~p }", "/a.dbml": "TablePartial p { x int }" },
  },
  {
    name: "table alias enum",
    files: { "/main.dbml": "use { enum e as f } from './a'\nTable m { id f }", "/a.dbml": "enum e { x }" },
  },
  {
    name: "alias kind mismatch",
    files: { "/main.dbml": "use { enum a } from './a'\nTable m { id int }", "/a.dbml": "Table a { id int }" },
  },
  {
    name: "use alias of table with records",
    files: {
      "/main.dbml": "use { table a as x } from './a'\nTable m { id int }",
      "/a.dbml": "Table a { id int }\nrecords a(id) { 1 }",
    },
  },
  {
    name: "metadata alias",
    files: {
      "/main.dbml": "use { table a as x } from './a'\nMetadata Table x { k: 1 }",
      "/a.dbml": "Table a { id int }\nMetadata Table a { j: 2 }",
    },
  },
  {
    name: "schema qualified import",
    files: {
      "/main.dbml": "use { table s.a } from './a'\nTable m { id int [ref: > s.a.id] }",
      "/a.dbml": "Table s.a { id int }",
    },
  },
  {
    name: "own alias of imported",
    files: {
      "/main.dbml": "use { table a } from './a'\nTable m { id int [ref: > A.id] }",
      "/a.dbml": "Table a as A { id int }",
    },
  },
];

/** `@dbml/core`'s `parseDbmlProject` on `files` (the first is the entry): its model on the common shape, or `null` when it rejects them. */
const coreWorkspaceModel = (files: Record<string, string>) => {
  const parser = new Parser();
  for (const [path, text] of Object.entries(files)) parser.setDbmlSource(path, text);
  try {
    return projectCoreModel(parser.parseDbmlProject(Object.keys(files)[0]!).normalize() as unknown as CoreModel);
  } catch (error) {
    if (!(error as { diags?: unknown }).diags) throw error;
    return null;
  }
};

describe("resolve differential: workspaces resolve as @dbml/core's parseDbmlProject resolves them", () => {
  const cases = [...WORKSPACE_SETS.map(({ name, files }) => ({ name, files })), ...RESOLVE_WORKSPACES];

  it.for(cases.map((sample) => [sample.name, sample] as const))("%s", ([, sample], { skip }) => {
    const { files } = sample;
    if (!coreMergesPartials && mayInjectPartial(files)) skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
    const differs = "differs" in sample ? sample.differs : undefined;
    // `@dbml/core` keys its sources with backslashes read as slashes, so the host does too.
    const sources = new Map(Object.entries(files).map(([path, text]) => [path.replaceAll("\\", "/"), text]));
    const { workspace, errors: syntax } = dbml.diagnoseWorkspace(Object.keys(files)[0]!, {
      read: (path) => sources.get(path),
    });
    const core = coreWorkspaceModel(files);
    if (syntax.length > 0) {
      // A syntax error: both reject, and resolve() has nothing more to say about it.
      expect(core).toBeNull();
      return;
    }
    const { model, errors } = resolve(workspace);
    expect(errors.length === 0).toBe(core !== null);
    if (core === null) return;
    // A listed difference must still hold, so the entry can't go stale.
    if (differs) expect(canonical(projectModel(model))).not.toEqual(canonical(core));
    else expect(canonical(projectModel(model))).toEqual(canonical(core));
    // Each file's records warnings, as core's compiler reports them for that file.
    const warnings = warningKeys(resolve(workspace).warnings);
    const infos = coreInfos(Object.fromEntries(sources));
    if ("warningsDiffer" in sample && sample.warningsDiffer) expect(warnings).not.toEqual(infos);
    else if (!differs) expect(warnings).toEqual(infos);
  });
});

/**
 * Whether a workspace's files may inject a partial (`~p`), which `@dbml/core`
 * 13.1.1 can merge only on Node 20+ (see `coreMergesPartials`). A file with a
 * syntax error can't be parsed to tell, so any `~` counts.
 */
const mayInjectPartial = (files: Record<string, string>) => Object.values(files).some((text) => text.includes("~"));

/**
 * `@dbml/core`'s verdict on a workspace: whether `parseDbmlProject` accepts it.
 * A crash inside it (a diagnostic without a code) propagates.
 */
const coreAcceptsWorkspace = (files: Record<string, string>): boolean => {
  const parser = new Parser();
  for (const [path, text] of Object.entries(files)) parser.setDbmlSource(path, text);
  try {
    parser.parseDbmlProject(Object.keys(files)[0]!);
    return true;
  } catch (error) {
    const diags = (error as { diags?: { code?: unknown; message?: string }[] }).diags;
    if (!diags) throw error;
    for (const diag of diags)
      if (typeof diag.code !== "number" && !(diag instanceof Error))
        throw new Error(`@dbml/core crashed: ${diag.message}`, { cause: diag });
    return false;
  }
};

describe("resolve differential: the workspaces resolve() and @dbml/core give different verdicts, on purpose", () => {
  it.for(RESOLVE_WORKSPACE_DIFFERENCES.map((sample) => [sample.name, sample] as const))(
    "%s",
    ([, sample], { skip }) => {
      if (!coreMergesPartials && mayInjectPartial(sample.files))
        skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
      const sources = new Map(Object.entries(sample.files));
      const { workspace, errors: syntax } = dbml.diagnoseWorkspace(Object.keys(sample.files)[0]!, {
        read: (path) => sources.get(path),
      });
      expect(syntax).toEqual([]);
      expect(resolve(workspace).errors.length === 0 ? "accepts" : "rejects").toBe(sample.ours);
      expect(coreAcceptsWorkspace(sample.files)).toBe(sample.ours === "rejects");
    },
  );
});

describe("resolve differential: workspace mutants get the same verdict from parse + resolve() and @dbml/core", () => {
  // Each token of each file of each workspace, dropped or repeated; one test
  // per workspace, so each stays inside the default timeout.
  let compared = 0;
  it.for(named([...WORKSPACE_SETS, ...RESOLVE_WORKSPACES]))(
    "agrees on every mutant of %s the loader reads without a syntax error",
    ([, sample], { skip }) => {
      if (!coreMergesPartials && mayInjectPartial(sample.files))
        skip("@dbml/core 13.1.1 needs Node 20+ to merge partials");
      const disagreements: unknown[] = [];
      for (const [path, text] of Object.entries(sample.files))
        for (const token of tokenize(text)) {
          const before = text.slice(0, token.start);
          const word = text.slice(token.start, token.end);
          for (const variant of [before + text.slice(token.end), `${before}${word} ${text.slice(token.start)}`]) {
            const files = { ...sample.files, [path]: variant };
            const sources = new Map(Object.entries(files).map(([key, value]) => [key.replaceAll("\\", "/"), value]));
            const loaded = dbml.diagnoseWorkspace(Object.keys(files)[0]!, { read: (key) => sources.get(key) });
            if (loaded.errors.length > 0) continue;
            compared++;
            const ours = resolve(loaded.workspace).errors;
            if ((ours.length === 0) !== coreAcceptsWorkspace(files))
              disagreements.push({ path, variant, ours: ours.map((error) => error.error.msg) });
          }
        }
      expect(disagreements).toEqual([]);
    },
  );
  it("compares more than 400 mutants in all", () => {
    expect(compared).toBeGreaterThan(400);
  });
});
