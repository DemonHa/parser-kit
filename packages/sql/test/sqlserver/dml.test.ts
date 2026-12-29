// SQL Server DML (T7): INSERT, UPDATE, DELETE, MERGE, OUTPUT and TRUNCATE
// TABLE: trees, spans, messages, statement boundaries, recovery and nesting.
// What both servers answer is dml-rows.ts's (acceptance.test.ts holds the
// parser to it); the printer is dml-print.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";

const grammar = createSqlserverGrammar();
const tree = (text: string) => stripSpans(grammar.statement.parse(text));
const errorOf = (text: string): string => {
  try {
    grammar.statements.parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};
const n = (raw: string) => ({ kind: "number", raw });
const name = (...parts: string[]) => ({ kind: "name", parts });
const table = (...parts: string[]) => ({ kind: "table", name: parts });

describe("INSERT", () => {
  it("reads TOP, INTO, the target, columns and VALUES rows with DEFAULT", () => {
    expect(tree("INSERT TOP (2) PERCENT INTO dbo.t (a, x.b) VALUES (1, DEFAULT), (NULL, 2)")).toEqual({
      kind: "insert",
      top: { value: n("2"), parenthesised: true, percent: true },
      into: true,
      target: table("dbo", "t"),
      columns: [["a"], ["x", "b"]],
      source: {
        kind: "values",
        rows: [
          [n("1"), { kind: "default" }],
          [{ kind: "null" }, n("2")],
        ],
      },
    });
  });

  it("reads DEFAULT VALUES, a query and OPTION, which is the INSERT's", () => {
    expect(tree("INSERT t DEFAULT VALUES")).toEqual({
      kind: "insert",
      target: table("t"),
      source: { kind: "defaultValues" },
    });
    const q = tree("INSERT t SELECT a FROM u ORDER BY a OPTION (MAXDOP 1)") as unknown as Record<string, unknown>;
    expect(q.option).toEqual([{ hint: "maxdop", value: n("1") }]);
    expect((q.source as { query: Record<string, unknown> }).query.option).toBeUndefined();
    expect((q.source as { query: Record<string, unknown> }).query.orderBy).toBeDefined();
  });

  it("tells a column list from a function target by what the parentheses hold", () => {
    // oracle: insert: `name (a)` is a column list
    expect(tree("INSERT f(a) VALUES (1)")).toMatchObject({ target: table("f"), columns: [["a"]] });
    // oracle: insert: `name ()` is an empty column list
    expect(tree("INSERT dbo.f() VALUES (1)")).toMatchObject({ target: table("dbo", "f"), columns: [] });
    // oracle: insert: a function target, then a column list
    expect(tree("INSERT dbo.f(1) (a) VALUES (1)")).toMatchObject({
      target: { kind: "function", name: ["dbo", "f"], args: [n("1")] },
      columns: [["a"]],
    });
    // oracle: insert: `name (@x)` is a call
    expect(tree("INSERT t (@x) VALUES (1)")).toMatchObject({
      target: { kind: "function", name: ["t"], args: [{ kind: "variable", name: "@x" }] },
    });
    // oracle: insert: a table named openjson and a column list
    expect(tree("INSERT openjson (a) VALUES (1)")).toMatchObject({ target: table("openjson"), columns: [["a"]] });
    // oracle: insert: OPENJSON is a function target
    expect(tree("INSERT INTO OPENJSON(N'[]') VALUES (1)")).toMatchObject({
      target: { kind: "function", name: ["OPENJSON"] },
    });
    // oracle: update: a function target takes no name
    expect(errorOf("UPDATE dbo.f(a) SET a = 1")).toBe("A function target takes only constants and variables (1:13)");
    // oracle: insert: a function target takes no expression
    expect(errorOf("INSERT dbo.f(a + 1) VALUES (1)")).toBe(
      "A function target takes only constants and variables (1:13)",
    );
  });

  it("reads hints on a table target only, and no alias", () => {
    expect(tree("INSERT t WITH (TABLOCK, HOLDLOCK) (a) VALUES (1)")).toMatchObject({
      target: { kind: "table", name: ["t"], hints: { hints: [{ name: "tablock" }, { name: "holdlock" }] } },
      columns: [["a"]],
    });
    // oracle: insert: `(tablock)` is a column list
    expect(tree("INSERT t (tablock) VALUES (1)")).toMatchObject({ columns: [["tablock"]] });
    // oracle: check: insert: a legacy hint after a column list (1018)
    expect(errorOf("INSERT INTO t (a) (TABLOCK) VALUES (1)")).toBe('Expected SELECT or `(` but found "tablock" (1:19)');
    // oracle: check: insert: WITH needs parentheses (1018)
    expect(errorOf("INSERT INTO t WITH TABLOCK VALUES (1)")).toBe(
      'Expected VALUES, SELECT, EXEC or DEFAULT VALUES but found "with" (1:14)',
    );
    // oracle: insert: OPENROWSET takes no alias
    expect(errorOf("INSERT OPENROWSET('SQLNCLI', 'd', 'q') x (a) VALUES (1)")).toBe(
      'Expected VALUES, SELECT, EXEC or DEFAULT VALUES but found "x" (1:39)',
    );
    // oracle: insert: no bare alias
    expect(errorOf("INSERT t x VALUES (1)")).toBe(
      'Expected VALUES, SELECT, EXEC or DEFAULT VALUES but found "x" (1:9)',
    );
  });

  it("refuses what the servers refuse, with messages that say why", () => {
    // oracle: insert: TOP is parenthesised
    expect(errorOf("INSERT TOP 2 INTO t SELECT a FROM u")).toBe(
      'Expected "(" (DML\'s TOP is parenthesised) but found "2" (1:11)',
    );
    // oracle: insert: no WITH TIES
    expect(errorOf("INSERT TOP (2) WITH TIES INTO t SELECT a FROM u ORDER BY a")).toBe(
      "DML's TOP takes no WITH TIES (1:7)",
    );
    // oracle: insert: a parenthesised query needs a column list
    expect(errorOf("INSERT INTO t (SELECT a FROM u)")).toBe(
      "A parenthesised query follows a column list: INSERT t (columns) (SELECT …) (1:14)",
    );
    // oracle: check: insert: its query can't assign to variables (199)
    expect(errorOf("INSERT INTO t SELECT @v = a FROM u")).toBe("An INSERT's query can't assign to variables (1:14)");
    // oracle: insert: no INTO in its query
    expect(errorOf("INSERT INTO t SELECT a INTO #x FROM u")).toBe(
      "INTO stands only in a statement's own query (not in a subquery, CTE or view) (1:23)",
    );
    // oracle: check: insert: a target has at most four parts (117)
    expect(errorOf("INSERT s.d.dbo.x.t VALUES (1)")).toBe("A table name has at most 4 parts (1:7)");
    // oracle: insert: OUTPUT goes before the source
    expect(errorOf("INSERT INTO t VALUES (1) OUTPUT inserted.a")).toBe(
      'Expected ";" or the next statement but found "output" (1:25)',
    );
    // oracle: insert: not OPENROWSET(BULK)
    expect(errorOf("INSERT OPENROWSET(BULK 'x', SINGLE_BLOB) a VALUES (1)")).toBe(
      "OPENROWSET(BULK …) can't be written to (1:18)",
    );
  });

  it("reads INSERT … EXEC, and names the forms later slices add", () => {
    // oracle: insert: EXEC
    expect(tree("INSERT INTO t EXEC p")).toMatchObject({
      source: { kind: "exec", exec: { kind: "exec", procedure: ["p"], arguments: [] } },
    });
    // oracle: check: insert: no OUTPUT with EXEC (483)
    expect(errorOf("INSERT INTO t OUTPUT inserted.a EXEC p")).toBe("INSERT … EXEC takes no OUTPUT clause (1:32)");
    // oracle: insert: no OPTION after EXEC
    expect(errorOf("INSERT t EXEC p OPTION (MAXDOP 1)")).toBe(
      'Expected ";" or the next statement but found "option" (1:16)',
    );
    // oracle: check: nested: MERGE in IF ends with `;` (10713)
    expect(errorOf("IF 1 = 1 MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE ELSE DELETE t")).toBe(
      "A MERGE statement ends with `;` (1:59)",
    );
    // oracle: insert: OPENDATASOURCE, pending T11
    expect(errorOf("INSERT INTO OPENDATASOURCE('SQLNCLI', 'Data Source=x').db.dbo.t VALUES (1)")).toBe(
      "OPENDATASOURCE is not supported yet (1:12)",
    );
    // oracle: update statistics: pending
    expect(errorOf("UPDATE STATISTICS t")).toBe("UPDATE STATISTICS is not supported yet (1:7)");
  });

  it("reads OUTPUT INTO's column list before a parenthesised source", () => {
    // oracle: insert: OUTPUT INTO columns, then a query
    expect(tree("INSERT t (a) OUTPUT inserted.a INTO @t (a) (SELECT 1)")).toMatchObject({
      output: { into: { variable: "@t", columns: [["a"]] } },
      source: { kind: "query", query: { kind: "parenQuery" } },
    });
    // oracle: insert: a `(` after OUTPUT INTO's target is its columns
    expect(errorOf("INSERT t (a) OUTPUT inserted.a INTO @t (SELECT 1)")).toBe(
      'Expected a column name but found "select" (1:40)',
    );
  });
});

describe("UPDATE", () => {
  it("reads every SET item form", () => {
    expect(
      tree("UPDATE t SET a = DEFAULT, b += 1, @v = c = 2, @w -= 3, t.d.e = 4, s.WRITE('x', 0, 1), g.SetX(1)"),
    ).toEqual({
      kind: "update",
      target: table("t"),
      set: [
        { kind: "column", column: ["a"], op: "=", value: { kind: "default" } },
        { kind: "column", column: ["b"], op: "+=", value: n("1") },
        { kind: "variableColumn", variable: "@v", column: ["c"], op: "=", value: n("2") },
        { kind: "variable", variable: "@w", op: "-=", value: n("3") },
        { kind: "column", column: ["t", "d", "e"], op: "=", value: n("4") },
        {
          kind: "write",
          column: "s",
          method: "WRITE",
          args: [{ kind: "string", value: "x" }, n("0"), n("1")],
        },
        { kind: "method", column: "g", method: "SetX", args: [n("1")] },
      ],
    });
  });

  it("reads OUTPUT, FROM, WHERE and OPTION in the servers' order", () => {
    expect(
      tree("UPDATE x SET a = 1 OUTPUT inserted.a FROM t x JOIN u ON x.a = u.a WHERE u.b = 1 OPTION (MAXDOP 1)"),
    ).toMatchObject({
      target: table("x"),
      output: { items: [{ kind: "expr", expr: name("inserted", "a") }] },
      from: [{ kind: "join", type: "inner" }],
      where: { kind: "binary", op: "=" },
      option: [{ hint: "maxdop" }],
    });
    // oracle: update: OUTPUT after FROM
    expect(errorOf("UPDATE t SET a = 1 FROM u OUTPUT inserted.a")).toBe(
      'Expected ";" or the next statement but found "inserted" (1:33)',
    );
  });

  it("reads WHERE CURRENT OF, GLOBAL and a cursor named global", () => {
    expect(tree("UPDATE t SET a = 1 WHERE CURRENT OF c")).toMatchObject({ where: { kind: "currentOf", cursor: "c" } });
    // oracle: update: a cursor named global
    expect(tree("UPDATE t SET a = 1 WHERE CURRENT OF global")).toMatchObject({
      where: { kind: "currentOf", cursor: "global" },
    });
    // oracle: update: a global cursor named global
    expect(tree("UPDATE t SET a = 1 WHERE CURRENT OF GLOBAL global")).toMatchObject({
      where: { kind: "currentOf", global: true, cursor: "global" },
    });
    expect(tree("UPDATE t SET a = 1 WHERE CURRENT OF @c")).toMatchObject({
      where: { kind: "currentOf", cursor: "@c" },
    });
  });

  it("refuses what the servers refuse", () => {
    // oracle: check: update: DEFAULT after a compound operator (10708)
    expect(errorOf("UPDATE t SET a += DEFAULT")).toBe("DEFAULT follows `=` only, never a compound assignment (1:18)");
    // oracle: update: .WRITE on a one-part column only
    expect(errorOf("UPDATE t SET t.s.WRITE('x', 0, 1)")).toBe(
      ".WRITE and a CLR method follow a one-part column (1:22)",
    );
    // oracle: update: no chained variables
    expect(errorOf("UPDATE t SET @v = @w = 1")).toBe(
      "a condition can't be a value here (SQL Server has no boolean values) (1:21)",
    );
    // oracle: update: no legacy hint
    expect(errorOf("UPDATE t (TABLOCK) SET a = 1")).toBe("A function target takes only constants and variables (1:10)");
    // oracle: update: SET $action
    expect(errorOf("UPDATE t SET $action = 1")).toBe('Expected a column or a variable but found "$action" (1:13)');
    // oracle: update: no ORDER BY
    expect(errorOf("UPDATE t SET a = 1 ORDER BY a")).toBe(
      'Expected ";" or the next statement but found "order" (1:19)',
    );
  });
});

describe("DELETE", () => {
  it("reads FROM … FROM, OUTPUT and WHERE", () => {
    expect(tree("DELETE TOP (1) FROM t OUTPUT deleted.* FROM t JOIN u ON t.a = u.a WHERE u.b = 1")).toMatchObject({
      kind: "delete",
      top: { value: n("1"), parenthesised: true },
      fromWritten: true,
      target: table("t"),
      output: { items: [{ kind: "star", qualifier: ["deleted"] }] },
      from: [{ kind: "join" }],
      where: { kind: "binary" },
    });
    expect(tree("DELETE t")).toEqual({ kind: "delete", target: table("t") });
    // oracle: delete: no third FROM
    expect(errorOf("DELETE FROM t FROM u FROM v")).toBe('Expected ";" or the next statement but found "from" (1:21)');
  });
});

describe("OUTPUT", () => {
  it("reads INTO a table or a variable, its columns, and a second OUTPUT", () => {
    expect(tree("DELETE t OUTPUT deleted.a AS x, 1 'y' INTO dbo.u (u.a, b) OUTPUT $action")).toMatchObject({
      output: {
        items: [
          { kind: "expr", alias: "x", aliasForm: "as" },
          { kind: "expr", alias: "y", aliasForm: "bare", aliasString: true },
        ],
        into: { table: ["dbo", "u"], columns: [["u", "a"], ["b"]] },
        next: [{ kind: "expr", expr: { kind: "dollar", name: "$action" } }],
      },
    });
    // oracle: output: an alias spelled output
    expect(tree("DELETE t OUTPUT deleted.a output")).toMatchObject({ output: { items: [{ alias: "output" }] } });
  });

  it("refuses what the servers refuse", () => {
    // oracle: output: no bare star
    expect(errorOf("DELETE t OUTPUT *")).toBe(
      "An OUTPUT item's star is qualified: inserted.*, deleted.* or a table's (1:16)",
    );
    // oracle: output: no assignment
    expect(errorOf("DELETE t OUTPUT @v = deleted.a")).toBe("An OUTPUT item can't assign to variables (1:16)");
    // oracle: output: a second OUTPUT needs INTO in the first
    expect(errorOf("DELETE t OUTPUT deleted.a OUTPUT deleted.b")).toBe(
      'Expected ";" or the next statement but found "deleted" (1:33)',
    );
    // oracle: output: only the first takes INTO
    expect(errorOf("DELETE t OUTPUT deleted.a INTO u OUTPUT deleted.b INTO v")).toBe(
      "Only the first OUTPUT takes INTO (1:55)",
    );
  });
});

describe("MERGE", () => {
  it("reads every WHEN form", () => {
    expect(
      tree(
        "MERGE INTO t WITH (HOLDLOCK) AS x USING u ON x.a = u.a WHEN MATCHED AND u.b = 1 THEN UPDATE SET a = 1 WHEN NOT MATCHED BY TARGET THEN INSERT (a) VALUES (u.a) WHEN NOT MATCHED BY SOURCE THEN DELETE;",
      ),
    ).toMatchObject({
      kind: "merge",
      into: true,
      target: { kind: "table", name: ["t"], hints: { hints: [{ name: "holdlock" }] } },
      alias: { name: "x", as: true },
      source: table("u"),
      when: [
        { match: "matched", and: { kind: "binary" }, action: { type: "update" } },
        { match: "notMatched", byTarget: true, action: { type: "insert", columns: ["a"], values: [name("u", "a")] } },
        { match: "notMatchedBySource", action: { type: "delete" } },
      ],
    });
  });

  it("needs its `;` in every root (10713)", () => {
    // oracle: check: merge: ends with `;` (10713)
    expect(errorOf("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE")).toBe("A MERGE statement ends with `;` (1:49)");
    // oracle: check: merge: `;` before the next statement (10713)
    expect(errorOf("MERGE t USING u ON t.a = u.a WHEN MATCHED THEN DELETE SELECT 1")).toBe(
      "A MERGE statement ends with `;` (1:54)",
    );
    expect(() => grammar.statement.parse("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE")).toThrow(
      "A MERGE statement ends with `;`",
    );
    expect(grammar.statement.parse("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;").kind).toBe("merge");
    expect(() => grammar.script.parse("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE\nGO\nSELECT 1")).toThrow(
      "A MERGE statement ends with `;`",
    );
    expect(grammar.script.parse("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE;\nGO\nSELECT 1")).toHaveLength(2);
  });

  it("makes the servers' WHEN checks", () => {
    // oracle: check: merge: no DELETE when not matched (10710)
    expect(errorOf("MERGE t USING u ON t.a = u.a WHEN NOT MATCHED THEN DELETE;")).toBe(
      "WHEN NOT MATCHED takes INSERT, not DELETE (1:51)",
    );
    // oracle: check: merge: no INSERT when matched (10711)
    expect(errorOf("MERGE t USING u ON t.a = u.a WHEN MATCHED THEN INSERT VALUES (1);")).toBe(
      "WHEN MATCHED takes UPDATE or DELETE, not INSERT (1:47)",
    );
    // oracle: check: merge: a repeated MATCHED DELETE (10714)
    expect(errorOf("MERGE t USING u ON t.a = u.a WHEN MATCHED AND 1 = 1 THEN DELETE WHEN MATCHED THEN DELETE;")).toBe(
      "WHEN MATCHED … THEN DELETE stands once (1:82)",
    );
    // oracle: check: merge: one-part insert columns (10739)
    expect(errorOf("MERGE t USING u ON 1 = 1 WHEN NOT MATCHED THEN INSERT (t.a) VALUES (1);")).toBe(
      "A MERGE's INSERT column list takes one-part names (1:54)",
    );
    // oracle: merge: at least one WHEN
    expect(errorOf("MERGE t USING u ON t.a = u.a;")).toBe('Expected WHEN but found ";" (1:28)');
  });

  it("keeps `using` out of the target's alias and the source's first word", () => {
    // oracle: merge: a bare alias spelled using
    expect(errorOf("MERGE t using USING u ON 1 = 1 WHEN MATCHED THEN DELETE;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:14)",
    );
    // oracle: merge: AS using
    expect(errorOf("MERGE t AS using USING u ON 1 = 1 WHEN MATCHED THEN DELETE;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:11)",
    );
    // oracle: merge: a bare source named using
    expect(errorOf("MERGE t USING using ON 1 = 1 WHEN MATCHED THEN DELETE;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:14)",
    );
    // oracle: merge: an OUTPUT column using
    expect(errorOf("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE OUTPUT deleted.using;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:65)",
    );
    // oracle: check: merge: `;` before a statement that names using (10713)
    expect(errorOf("MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE SELECT using FROM x")).toBe(
      "A MERGE statement ends with `;` (1:50)",
    );
    // oracle: merge: using after a subquery in an expression
    expect(errorOf("MERGE t USING s ON ((SELECT 1) + using.a) = 1 WHEN MATCHED THEN DELETE;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:33)",
    );
    // oracle: merge: using in an IN list after a subquery
    expect(errorOf("MERGE t USING s ON t.a IN ((SELECT 1), using.a) WHEN MATCHED THEN DELETE;")).toBe(
      "Inside MERGE, a bare `using` is the keyword: bracket a name so spelled ([using]) (1:39)",
    );
    // oracle: merge: using in a subquery's later operand
    expect(
      tree("MERGE t USING s ON t.a IN (((SELECT 1)) UNION SELECT using FROM x) WHEN MATCHED THEN DELETE;"),
    ).toMatchObject({ kind: "merge" });
    // oracle: merge: using in a subquery
    expect(tree("MERGE t USING u ON a IN (SELECT using FROM u) WHEN MATCHED THEN DELETE;")).toMatchObject({
      kind: "merge",
    });
    // oracle: merge: a bracketed alias spelled using
    expect(tree("MERGE t [using] USING u ON 1 = 1 WHEN MATCHED THEN DELETE;")).toMatchObject({
      alias: { name: "using" },
    });
    // oracle: names: tables named merge and using
    expect(tree("MERGE [merge] USING [using] ON 1 = 1 WHEN MATCHED THEN DELETE;")).toMatchObject({
      source: table("using"),
    });
  });

  it("reads an alias on every target kind", () => {
    // oracle: merge: an OPENQUERY target's alias
    expect(tree("MERGE OPENQUERY(s, 'q') x USING u ON 1 = 1 WHEN MATCHED THEN DELETE;")).toMatchObject({
      target: { kind: "openquery", server: "s" },
      alias: { name: "x" },
    });
    // oracle: merge: an OPENQUERY target
    expect(tree("MERGE OPENQUERY(srv, 'x') USING u ON 1 = 1 WHEN MATCHED THEN DELETE;")).not.toHaveProperty("alias");
  });
});

describe("TRUNCATE TABLE", () => {
  it("reads the table and its partitions", () => {
    expect(tree("TRUNCATE TABLE db..t WITH (PARTITIONS (1, 2 TO 4))")).toEqual({
      kind: "truncateTable",
      name: ["db", "", "t"],
      partitions: [{ from: n("1") }, { from: n("2"), to: n("4") }],
    });
    // oracle: truncate: TABLE is required
    expect(errorOf("TRUNCATE t")).toBe('Expected TABLE but found "t" (1:9)');
    // oracle: truncate: a `(` after the table starts a statement
    expect(grammar.statements.parse("TRUNCATE TABLE t (SELECT 1)")).toHaveLength(2);
  });
});

describe("DML statements in a batch", () => {
  it("each ends where the next statement starts", () => {
    // oracle: insert: two inserts with no `;`
    expect(grammar.statements.parse("INSERT INTO t DEFAULT VALUES INSERT INTO t DEFAULT VALUES")).toHaveLength(2);
    expect(
      grammar.statements.parse(
        "INSERT t VALUES (1) UPDATE t SET a = 2 DELETE t TRUNCATE TABLE t MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; SELECT 1",
      ),
    ).toHaveLength(6);
    // oracle: check: insert: `;` before WITH (319)
    expect(errorOf("INSERT INTO t VALUES (1) WITH c AS (SELECT 1 a) SELECT 1")).toBe(
      "The statement before WITH needs a `;` (1:25)",
    );
  });

  it("take a WITH before them, and leave a WITH before a query as it was", () => {
    const insert = grammar.statement.parse("WITH XMLNAMESPACES ('u' AS p), c AS (SELECT 1 a) INSERT t SELECT a FROM c");
    expect(insert).toMatchObject({ kind: "insert", xmlNamespaces: [{ prefix: "p" }], with: [{ name: "c" }] });
    expect(insert.span.start).toEqual({ row: 1, col: 0 });
    for (const [text, kind] of [
      ["WITH c AS (SELECT 1 a) SELECT a FROM c", "select"],
      ["WITH c AS (SELECT 1 a) (SELECT a FROM c)", "parenQuery"],
      ["WITH XMLNAMESPACES ('u' AS p) SELECT 1", "select"],
    ] as const) {
      const query = grammar.statement.parse(text);
      expect(query.kind).toBe(kind);
      expect(query.span).toEqual({
        start: { row: 1, col: 0 },
        end: { row: 1, col: text.length },
      });
    }
  });

  it("recover at the next statement word, MERGE's own THEN UPDATE and a MERGE join hint included", () => {
    const { ast, errors } = grammar.statements.diagnose("INSERT t VALUES (1 UPDATE t SET a = 1");
    expect(errors).toHaveLength(1);
    expect(ast!.map((s) => s.kind)).toEqual(["update"]);
    // Inside a MERGE, its own THEN UPDATE is a stop: a second, follow-on error is reported there.
    const merge = grammar.statements.diagnose("MERGE t USING u ON 1 = WHEN MATCHED THEN UPDATE SET a = 1;");
    expect(merge.errors.length).toBeGreaterThanOrEqual(2);
    // A MERGE join hint and OPTION (MERGE …) are stops too, after an earlier error.
    const join = grammar.statements.diagnose("SELECT * FROM t WHERE INNER MERGE JOIN u ON 1 = 1");
    expect(join.errors.length).toBeGreaterThanOrEqual(1);
    const option = grammar.statements.diagnose("SELECT 1 + OPTION (MERGE JOIN)");
    expect(option.errors.length).toBeGreaterThanOrEqual(1);
  });

  it("diagnose a batch of MERGEs with no `;` in linear time", () => {
    const merges = Array.from({ length: 8_000 }, () => "MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE").join("\n");
    const started = Date.now();
    expect(grammar.statements.diagnose(merges).errors.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(2500);
  });

  it("read deep and long inputs in linear time", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => `(${i})`).join(", ");
    expect(grammar.statement.parse(`INSERT t VALUES ${rows}`).kind).toBe("insert");
    const deep = `MERGE t USING u ON a IN (${"(".repeat(20_000)}SELECT 1${")".repeat(20_000)}) WHEN MATCHED THEN DELETE;`;
    const before = Date.now();
    expect(() => grammar.statements.diagnose(deep)).not.toThrow(TypeError);
    expect(Date.now() - before).toBeLessThan(2000);
    const whens = Array.from({ length: 1_000 }, () => "WHEN MATCHED THEN DELETE").join(" ");
    const started = Date.now();
    expect(errorOf(`MERGE t USING u ON 1 = 1 ${whens};`)).toMatch(/stands once/);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
