// T7's sources, shared by the printer's round trips (P1–P4), the parity
// goldens, cross-mode.test.ts, format.test.ts and the oracle's PARSEONLY
// pairs: INSERT, UPDATE, DELETE, MERGE and TRUNCATE TABLE. The list is the
// printer cases, then every accepted `stmt` row of dml-rows.ts that the parser
// reads under both QUOTED_IDENTIFIER settings (a row read under ON alone goes
// to DML_ON_ONLY). No source here changes the oracle's session (sessionChange).

import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { DML_ROWS } from "./dml-rows";

const readsUnder = (modes: string[], text: string): boolean => {
  try {
    createSqlserverGrammar(modes).statements.parse(text);
    return true;
  } catch {
    return false;
  }
};
const accepted = DML_ROWS.flatMap((row) =>
  row.expect === "accepted" && (row.modes ?? ["DEFAULT"]).includes("DEFAULT") ? [row.stmt] : [],
);

/** DML statements for the printer's layout and spellings, one or more per node kind and field. */
export const DML_PRINTER_CASES: readonly string[] = [
  // INSERT
  "INSERT t VALUES (1)",
  "INSERT INTO dbo.t (a, b, c) VALUES (1, DEFAULT, NULL), (-2, N'x', 0x0F)",
  "INSERT TOP (5) PERCENT INTO t (a) SELECT a FROM u WHERE b > 1 ORDER BY a",
  "INSERT TOP ((SELECT 1)) t SELECT 1",
  "INSERT INTO t WITH (TABLOCK, KEEPIDENTITY) (a) DEFAULT VALUES",
  "INSERT t WITH (TABLOCK HOLDLOCK) VALUES (1)",
  "INSERT INTO t (a) (SELECT a FROM u) UNION (SELECT 2) ORDER BY 1",
  "INSERT INTO t SELECT a FROM u FOR XML AUTO",
  "INSERT INTO t () VALUES (1)",
  "INSERT INTO t (t.a, x.y.z.a) VALUES (1, 2)",
  "INSERT @t VALUES (1)",
  "INSERT #t VALUES (1)",
  "INSERT OPENQUERY(srv, 'SELECT a FROM t') VALUES (1)",
  "INSERT OPENROWSET('SQLNCLI', 'Server=x;', 'SELECT a FROM t') (a) VALUES (1)",
  "INSERT INTO OPENROWSET('SQLNCLI', 'x'; 'user'; 'pw', dbo.t) VALUES (1)",
  "INSERT INTO dbo.f(1, -2, @x, DEFAULT, 'a', NULL) (a) VALUES (1)",
  "INSERT t (@x) VALUES (1)",
  "INSERT [OPENJSON](N'[]') VALUES (1)",
  "INSERT [openjson] (a) VALUES (1)",
  "INSERT openjson (a) VALUES (1)",
  "INSERT t OUTPUT inserted.a, inserted.* INTO @log (a, b) OUTPUT inserted.b AS [output] VALUES (1)",
  "INSERT t (a) OUTPUT 1 x INTO u (a) (SELECT 1)",
  "INSERT t (a) OUTPUT inserted.a AS 'quoted', inserted.b N'national' SELECT 1 OPTION (MAXDOP 1, RECOMPILE)",
  "INSERT t VALUES (1) OPTION (MAXDOP 1)",
  "INSERT INTO t (a) EXECUTE dbo.p;2 1, @s OUTPUT, DEFAULT",
  "INSERT t EXEC (N'SELECT 1' + @sql)",
  "IF 1 = 1 MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; ELSE DELETE t",
  "BEGIN INSERT t (a) VALUES (1) MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; END",
  "WITH c AS (SELECT 1 a), d (x) AS (SELECT 2) INSERT INTO t SELECT a FROM c",
  "WITH XMLNAMESPACES ('urn:a' AS p, DEFAULT 'urn:b') INSERT t SELECT 1",
  // UPDATE
  "UPDATE t SET a = 1",
  "UPDATE TOP (10) PERCENT dbo.t WITH (ROWLOCK, UPDLOCK) SET a = DEFAULT, b += 1, c = NULL WHERE a > 2",
  "UPDATE t SET @v = a = 1, @w += 2, @x = b *= 3, t.a.b.c.d = 4",
  "UPDATE t SET s.WRITE(N'x', 0, NULL), s.[WRITE]('y', 1, 2), g.SetXY(1, DEFAULT), g.Reset()",
  "UPDATE x SET a = u.b OUTPUT inserted.a, deleted.a INTO @t OUTPUT $action FROM t x JOIN u ON x.a = u.a WHERE u.b = 1 OPTION (LOOP JOIN)",
  "UPDATE t SET a = 1 WHERE CURRENT OF c",
  "UPDATE t SET a = 1 WHERE CURRENT OF GLOBAL global",
  "UPDATE t SET a = 1 WHERE CURRENT OF [global]",
  "UPDATE t SET a = 1 WHERE CURRENT OF @c",
  "UPDATE @t SET a = 1",
  "UPDATE OPENQUERY(srv, 'SELECT a FROM t') SET a = 1",
  "UPDATE dbo.f() SET a = 1",
  "WITH c AS (SELECT a FROM t) UPDATE c SET a = 1",
  // DELETE
  "DELETE t",
  "DELETE TOP (1) FROM t WITH (READPAST) OUTPUT deleted.* WHERE a = 1",
  "DELETE x FROM t AS x INNER JOIN u ON x.a = u.a, v WHERE CURRENT OF GLOBAL c",
  "DELETE FROM t OUTPUT deleted.a INTO u OPTION (MAXDOP 1)",
  "DELETE OPENROWSET('SQLNCLI', 'd', 'q')",
  "DELETE dbo.f(1)",
  "WITH XMLNAMESPACES ('u' AS p), c AS (SELECT 1 a) DELETE t",
  // MERGE
  "MERGE t USING u ON t.a = u.a WHEN MATCHED THEN DELETE;",
  "MERGE TOP (1) PERCENT INTO dbo.t WITH (HOLDLOCK) AS x USING (SELECT a FROM u) AS s (a) ON x.a = s.a WHEN MATCHED AND s.a > 1 THEN UPDATE SET a = s.a, @v = b = 2 WHEN NOT MATCHED BY TARGET THEN INSERT (a, b) VALUES (s.a, DEFAULT) WHEN NOT MATCHED BY SOURCE AND x.a < 0 THEN DELETE OUTPUT $action, inserted.*, deleted.a INTO @log OUTPUT 1 OPTION (MAXDOP 1);",
  "MERGE t x USING u ON 1 = 1 WHEN NOT MATCHED THEN INSERT DEFAULT VALUES WHEN NOT MATCHED BY SOURCE THEN UPDATE SET a = 0;",
  "MERGE t [using] USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
  "MERGE t AS [Using] USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
  "MERGE @t AS x USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
  "MERGE OPENQUERY(s, 'q') x USING u JOIN v ON u.a = v.a ON 1 = 1 WHEN MATCHED THEN DELETE;",
  "MERGE dbo.f() USING (VALUES (1), (2)) s (a) ON 1 = 1 WHEN NOT MATCHED THEN INSERT (a) DEFAULT VALUES;",
  "WITH c AS (SELECT 1 a) MERGE t USING c ON t.a = c.a WHEN MATCHED THEN DELETE;",
  // TRUNCATE TABLE
  "TRUNCATE TABLE t",
  "TRUNCATE TABLE srv.db..t WITH (PARTITIONS (1, 2 TO 4, $PARTITION.pf(1) TO -1))",
  // Names a bare spelling would misread.
  "INSERT [select] ([from], [1a], [a b], [x]]y], [go]) VALUES (1, 2, 3, 4, 5)",
  "UPDATE [update] SET [set] = 1 OUTPUT inserted.a [output], inserted.b AS [select] WHERE [where] = 1",
  // Statements in a row, with no `;` (a MERGE ends with its own).
  "INSERT t VALUES (1) UPDATE t SET a = 2 DELETE t TRUNCATE TABLE t MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE; SELECT 1",
  // Long enough to break.
  "UPDATE dbo.a_table_with_a_long_name SET a_column_with_a_long_name = another_column_with_a_long_name + 1, b = 2 WHERE a_column_with_a_long_name > 100",
];

const all = [...new Set([...DML_PRINTER_CASES, ...accepted])];

/** Every DML source both QUOTED_IDENTIFIER settings read. */
export const DML_STATEMENTS: readonly string[] = all.filter((text) => readsUnder(["QUOTED_IDENTIFIER_OFF"], text));
/** DML sources only QUOTED_IDENTIFIER ON reads (a `"x"` name). */
export const DML_ON_ONLY: readonly string[] = all.filter((text) => !readsUnder(["QUOTED_IDENTIFIER_OFF"], text));

/** Malformed DML, whose diagnostics the parity golden pins. */
export const MALFORMED_DML_STATEMENTS: readonly string[] = [
  "INSERT",
  "INSERT TOP 1 t VALUES (1)",
  "INSERT t VALUES ()",
  "INSERT t (SELECT 1)",
  "INSERT t SELECT @v = 1",
  "UPDATE t SET",
  "UPDATE t SET a += DEFAULT",
  "UPDATE STATISTICS t",
  "DELETE",
  "DELETE t OUTPUT *",
  "MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE",
  "MERGE t USING u ON 1 = 1 WHEN NOT MATCHED THEN DELETE;",
  "MERGE t USING u ON 1 = 1 WHEN MATCHED THEN DELETE WHEN MATCHED THEN DELETE;",
  "MERGE t using USING u ON 1 = 1 WHEN MATCHED THEN DELETE;",
  "TRUNCATE t",
  // Recovery at the next statement word, and inside a MERGE (its own THEN UPDATE is a stop).
  "INSERT t VALUES (1 UPDATE t SET a = 1",
  "MERGE t USING u ON 1 = WHEN MATCHED THEN UPDATE SET a = 1;",
];
