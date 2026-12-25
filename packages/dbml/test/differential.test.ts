import { describe, expect, it } from "vitest";

import { dbml } from "../src/index";
import { stringify } from "../src/print/index";
import { resolve } from "../src/resolve/index";
import { CORE_CRASHES, CORPUS, MALFORMED, type Sample } from "./corpus";
import {
  accepts,
  canonical,
  coreDiagramViews,
  coreMergesPartials,
  coreParses,
  coreProjection,
  coreVerdict,
  coreWorkspace,
  injectsPartial,
  KNOWN_DIFFERENCES,
  type KnownDifference,
  mutants,
  named,
} from "./differential-shared";

import { OPTIONS, PRINT_PENDING } from "./print-helpers";
import { type ProjectedDocument, projectDocument } from "./projection";
import { WORKSPACE_CORPUS, WORKSPACE_SETS } from "./workspace-corpus";

// --- differential test against @dbml/core ---
//
// `@dbml/core` (pinned to 13.1.1 in the workspace catalog) is the incumbent
// DBML parser and the de facto spec. This file holds this package to it:
//
//   - Every `CORPUS` document, and every `PROJECTION_CASES` document below,
//     parses with both, and both models (this package's from `resolve()`),
//     mapped onto the common shape in `projection.ts`, are equal: tables,
//     columns, types, settings, defaults, notes, indexes, checks, refs (inline
//     ones included), Deps, enums, table groups, sticky notes, records and the
//     project, with table partials merged and Metadata applied the way
//     `@dbml/core` does it.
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
// tables, …) come from its validator; this package's parser leaves those
// checks to `resolve()` and must accept such a document
// (`resolve.differential.test.ts` holds `resolve()` to the validator).
//
// Where the two parsers deliberately disagree, the case is listed in
// `KNOWN_DIFFERENCES` (`differential-shared.ts`) with its reason, and the test checks that the
// difference still holds, so an entry can't go stale. Nothing is skipped
// silently: a new disagreement is either a bug to fix or a new entry (in
// `KNOWN_DIFFERENCES`, or in `CORE_CRASHES` when core crashes on it).

// --- More documents for the projection ---

/**
 * Documents beyond the corpus that exercise the model's rules where they are
 * easy to get wrong: how partials merge, when `pk` columns become an index,
 * how a column type naming an enum or its alias is spelled, alias resolution
 * in refs, groups and records, refs a partial injects, Deps and Metadata.
 * Both parsers must accept each and project it the same. Kept out of `CORPUS`
 * so the parity goldens and the benchmarks don't move.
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
  {
    name: "a pk column in each of two partials stays a pk column",
    dbml: "TablePartial p {\n  a int [pk]\n}\n\nTablePartial q {\n  b int [pk]\n}\n\nTable t {\n  x int\n  ~p\n  ~q\n}\n",
  },
  {
    name: "a partial's two pk columns make its index, even when the table shadows one",
    dbml: "TablePartial p {\n  a int [pk]\n  b int [pk]\n}\n\nTable t {\n  a int\n  ~p\n}\n",
  },
  {
    name: "a pk column of the table and one of a partial stay pk columns",
    dbml: "TablePartial p {\n  a int [pk]\n}\n\nTable t {\n  x int [pk]\n  ~p\n}\n",
  },
  {
    name: "a partial's primary key index follows its indexes, before the table's",
    dbml: "TablePartial p {\n  a int [pk]\n  b int [pk]\n  indexes {\n    a\n  }\n}\n\nTable t {\n  x int [pk]\n  y int [pk]\n  ~p\n  indexes {\n    x\n  }\n}\n",
  },
  {
    name: "an alias equal to its own name",
    dbml: "Table a as a {\n  id int\n}\n\nTable b {\n  id int [ref: > a.id]\n}\n\nenum e as e {\n  x\n}\n\nTable c {\n  v e\n}\n",
  },
  {
    name: "an alias written with the public schema",
    dbml: "enum e as E {\n  a\n}\n\nTable s.users as U {\n  id int\n}\n\nTable p {\n  uid int [ref: > public.U.id]\n  kind public.E [default: public.E.a]\n  other int\n}\n\nRef: p.other - public.U.id\n\nrecords public.U(id) {\n  1\n}\n",
  },
  {
    name: "a ref a partial injects is dropped when another ref has its endpoints",
    dbml: "Ref: t.a > u.id\n\nTablePartial p {\n  a int [ref: > u.id]\n}\n\nTable u {\n  id int\n}\n\nTable t {\n  ~p\n}\n",
  },
  {
    name: "a partial's enum default is not checked",
    dbml: "enum e {\n  y\n}\n\nTablePartial p {\n  a int [default: e.x]\n  b int [default: f.x]\n}\n\nTable t {\n  ~p\n}\n",
  },
  {
    name: "deps: arrows, levels, aliases, schemas and inline settings",
    dbml: "Table raw.orders as O {\n  id int\n  total int\n}\n\nTable raw {\n  orders int\n}\n\nTable facts [dep: <- raw.orders] {\n  id int [dep: <- O.id]\n  total int [dep: -> stats.total]\n}\n\nTable stats {\n  total int\n}\n\nDep: raw.orders -> stats\nDep upstream_first [color: #abc, owner: 'data'] {\n  O.total -> facts.total [lag: 2]\n  facts.total <- O.id\n  note: 'derived'\n  materialized: incremental view\n  stale: null\n  hidden: none\n}\n",
  },
  {
    name: "metadata: precedence, case, known keys and every target",
    dbml: "Table s.users as U [Owner: 'inline', headercolor: #111, note: 'inline note'] {\n  id int [note: 'id', PII: false]\n  email text\n}\n\nTableGroup g [color: #222] {\n  U\n}\n\nNote todo [color: #333] {\n  'later'\n}\n\nRef fk: s.users.id - s.users.email [color: #444]\n\nDep d: U.id -> U.email\n\nMetadata Table U {\n  OWNER: 'meta'\n  note: 'meta note'\n  headercolor: #555\n  tier: 1\n}\n\nMetadata Table s.users {\n  tier: 2\n}\n\nMetadata Column U.id {\n  pii: true\n  note: 'meta id'\n}\n\nMetadata TableGroup g {\n  color: #666\n  note: 'group note'\n}\n\nMetadata Note todo {\n  color: none\n  note: 'a property here'\n}\n\nMetadata Ref fk {\n  color: #777\n  k: 'r'\n}\n\nMetadata Dep d {\n  note: 'dep note'\n  k: none\n}\n",
  },
  {
    name: "metadata on a column a partial injects is not applied",
    dbml: "TablePartial p {\n  x int [k: 0]\n}\n\nTable t {\n  id int\n  ~p\n}\n\nMetadata Column t.x {\n  k: 1\n}\n",
  },
  {
    name: "records: values read against their columns' types",
    dbml: `enum status as St {
  active
  banned
}

enum s.kind {
  a
}

Table t {
  i int
  big bigint
  r decimal(10, 2)
  b boolean
  v varchar(20)
  d date
  tm time
  ts timestamp
  e status
  ea St
  es s.kind
  u UUID
  j json
}

records t(i, big, r, b, v, d, tm, ts, e, ea, es, u, j) {
  1, -1.5, 1, true, 'x', '2024-01-01', '10:00:00', '2024-01-01T10:00:00', status.active, 'banned', s.kind.a, 'id', '{}'
  1.9, '3', '2.5', 'Y', 1.50, null, , \`now()\`, 'nope', St.active, 'a', 1, 2
  'x', true, false, 1, true, '', 20240101, '', null, , , , ''
  -2, 0, 'abc', 'no', '', 'x', 'y', 'z', status.banned, 'active', 'b', null, false
  , , , 0, null, 1, 2, 3, , , , ,
  \`a + 1\`, 2, 3, 2, 'q', 'w', 'e', 'r', 'active', 'x', s.kind.a, \`u\`, 1.5
  1, 1, 1, 1, 'a', 'b', 'c', 'd', 2, -1, 3, 4, 5
  1, 1, 1, 1, 'a', 'b', 'c', 'd', true, St.banned, 'a', 'b', 'c'
}
`,
  },
];

// --- Tests ---

const compareProjections = (sample: Pick<Sample, "dbml">, skip: (note?: string) => void) => {
  const ours = canonical(projectDocument(dbml.parse(sample.dbml)));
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

describe("differential: WORKSPACE_SETS load, with syntax errors in the files @dbml/core finds them in", () => {
  it.each(WORKSPACE_SETS.map((sample) => [sample.name, sample] as const))("%s", (_, sample) => {
    const entry = Object.keys(sample.files)[0]!;
    // `@dbml/core` keys its sources with backslashes read as slashes, so the host does too.
    const files = new Map(Object.entries(sample.files).map(([path, text]) => [path.replaceAll("\\", "/"), text]));
    const { workspace, errors } = dbml.diagnoseWorkspace(entry, { read: (path) => files.get(path) });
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
    // A bare drive is a root, and so is a path that reaches one once its . and .. are applied.
    ["C:", "/C:.dbml"],
    ["c:", "/c:.dbml"],
    ["./C:", "/C:.dbml"],
    ["a/../C:", "/C:.dbml"],
    ["./C:/x", "/C:/x.dbml"],
    ["x/../c:/y", "/c:/y.dbml"],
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

// --- DiagramViews ---

/**
 * DiagramViews beyond the corpus: a `*` in the body, repeated blocks, `*`
 * blocks, each category alone and together.
 */
const VIEW_CASES: string[] = [
  "*",
  "*\n  *",
  "*\n  Tables {\n    t\n  }",
  "Tables {\n    t\n  }\n  Tables {\n    u\n  }\n  Tables {\n  }",
  "Notes {\n    *\n  }\n  Notes {\n    n\n  }",
  "Notes {\n    n\n  }\n  Notes {\n    *\n  }",
  "Tables {\n    T\n    s.a\n  }\n  TableGroups {\n    g\n  }\n  Schemas {\n    s\n  }",
  "TableGroups {\n    g\n    h\n  }",
  "Schemas {\n    public.s\n  }",
  "Notes {\n    m\n    x.n\n  }",
  "Tables {\n    *\n  }\n  Notes {\n    n\n  }",
].map(
  (body) =>
    `Table t as T {\n  id int\n}\nTable u {\n  id int\n}\nTable s.a {\n  id int\n}\nNote n {\n  'x'\n}\nNote m {\n  'y'\n}\nTableGroup g {\n  t\n}\nTableGroup h {\n  u\n}\nDiagramView v {\n  ${body}\n}\n`,
);

describe("differential: DiagramViews list what @dbml/core lists", () => {
  // The model keeps what a view says; `@dbml/core` also derives one category
  // from another (a `*` in Tables shows every group and schema, a Tables,
  // TableGroups or Schemas list shows `[]`, everything, for the others of the
  // three left out). So the three are compared only when none is `*`, and a
  // category the view leaves out may be `[]` in core.
  const sources = [
    ...CORPUS.map((sample) => sample.dbml),
    ...PROJECTION_CASES.map((sample) => sample.dbml),
    ...VIEW_CASES,
  ];
  const withViews = sources.filter((source) => dbml.parse(source).elements.some((e) => e.type === "diagramView"));

  it("has views to compare", () => {
    expect(withViews.length).toBeGreaterThan(VIEW_CASES.length);
  });

  it.each(withViews.map((source) => [JSON.stringify(source).slice(0, 80), source] as const))("%s", (_, source) => {
    const core = coreDiagramViews(source);
    for (const view of resolve(dbml.parse(source)).model.diagramViews) {
      const theirs = core.get(view.name)!;
      if (view.all) {
        expect(theirs).toEqual({ tables: [], stickyNotes: [], tableGroups: [], schemas: [] });
        continue;
      }
      const notes = view.stickyNotes;
      expect(theirs.stickyNotes?.map((note) => note.name) ?? null).toEqual(
        notes === null ? null : notes.all ? [] : notes.names,
      );
      if (view.tables?.all || view.tableGroups?.all || view.schemas?.all) continue;
      const derived = (ours: unknown[] | null, core: unknown[] | null) =>
        expect(core).toEqual(ours ?? (core === null ? null : []));
      derived(
        view.tables?.names.map((table) => `${table.schema}.${table.name}`) ?? null,
        theirs.tables?.map((table) => `${table.schemaName}.${table.name}`) ?? null,
      );
      derived(view.tableGroups?.names ?? null, theirs.tableGroups?.map((group) => group.name) ?? null);
      derived(view.schemas?.names ?? null, theirs.schemas?.map((schema) => schema.name) ?? null);
    }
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
  // A colour token whose digits aren't 3 or 6 hex: `resolve()` checks it.
  { code: 3076, dbml: "Table t [headercolor: #3a5x] {\n  id int\n}\n" },
  { code: 3076, dbml: "Table t [headercolor: #11223344] {\n  id int\n}\n" },
  { code: 3037, dbml: "Table a {\n  id int\n}\nTable b {\n  id int\n}\nRef: a.id > b.id [color: #12]\n" },
  { code: 5011, dbml: "Table a {\n  id int\n}\nMetadata Table a {\n  headercolor: #ffff\n}\n" },
];

describe("differential: semantic-only errors are accepted here", () => {
  it.each(SEMANTIC_ONLY.map((sample) => [sample.code, sample.dbml] as const))("%i: %j", (_, source) => {
    expect(accepts(source)).toBe(true);
    expect(coreVerdict(source)).toBe("invalid");
  });

  it("still counts a value that isn't a colour at all as a syntax error, rejected by both", () => {
    for (const source of [
      "Table t [headercolor: red] {\n  id int\n}\n",
      "Table t [headercolor: 1] {\n  id int\n}\n",
      "Table a {\n  id int\n}\nTable b {\n  id int\n}\nRef: a.id > b.id [color: red]\n",
    ]) {
      expect(accepts(source)).toBe(false);
      expect(coreVerdict(source)).toBe("rejects");
    }
  });
});

/** Project property keys: `@dbml/core` reads an element keyword other than `note` before a `:` as a nested element. */
const PROJECT_KEYS = {
  rejected: [
    ...["table", "ref", "dep", "project", "enum", "tablegroup", "tablepartial", "records", "diagramview", "metadata"],
    ...["checks", "indexes", "TABLE", "Project"],
  ],
  accepted: ["use", "reuse", "tables", "schemas", "as", "default", "pk", "null", "owner"],
};

describe("differential: Project keys get @dbml/core's verdict", () => {
  const project = (key: string) => `Project p {\n  ${key}: 'x'\n}\n`;
  it.each(PROJECT_KEYS.rejected)("rejects %s", (key) => {
    expect(accepts(project(key))).toBe(false);
    expect(coreParses(project(key))).toBe(false);
  });
  it.each(PROJECT_KEYS.accepted)("accepts %s", (key) => {
    expect(accepts(project(key))).toBe(true);
    expect(coreParses(project(key))).toBe(true);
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

describe("differential: @dbml/core reads the printed corpus", () => {
  // A layout choice (a width break inside a list, the space before a line of
  // index settings alone, the indented ''' note block, indent 0) that
  // @dbml/core binds differently shows up here.
  it.each(OPTIONS.map((options) => [JSON.stringify(options), options] as const))("under %s", (_label, options) => {
    const rejected = CORPUS.filter(
      ({ name, dbml: source }) =>
        !PRINT_PENDING.has(name) && (coreMergesPartials || !injectsPartial(source)) && coreParses(source),
    ).flatMap(({ name, dbml: source }) => {
      const text = stringify(dbml.parse(source), options);
      return coreParses(text) ? [] : [{ name, text }];
    });
    expect(rejected).toEqual([]);
  });
});
