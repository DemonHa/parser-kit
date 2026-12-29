import { readFileSync } from "node:fs";
import { createInputStream, type Lexer, ParseError } from "@parser-kit/core";
import type { Printable } from "@parser-kit/core/print";
import { describe, expect, expectTypeOf, it } from "vitest";
import type * as RootTypes from "../src/index";
import * as entry from "../src/index";
import type * as MysqlTypes from "../src/mysql/index";
import * as mysqlEntry from "../src/mysql/index";
import { MODE_NAMES } from "../src/mysql/modes";
import type * as MysqlParserTypes from "../src/mysql/parser";
import * as mysqlParserEntry from "../src/mysql/parser";
import type * as PostgresTypes from "../src/postgres/index";
import * as postgresEntry from "../src/postgres/index";
import type * as ParserTypes from "../src/postgres/parser";
import * as parserEntry from "../src/postgres/parser";
import type * as SqliteTypes from "../src/sqlite/index";
import * as sqliteEntry from "../src/sqlite/index";
import type * as SqliteParserTypes from "../src/sqlite/parser";
import * as sqliteParserEntry from "../src/sqlite/parser";

// The package's public surface: `src/index.ts` is what `@parser-kit/sql`
// resolves to, `src/<dialect>/index.ts` is `@parser-kit/sql/<dialect>` and
// `src/<dialect>/parser.ts` is `@parser-kit/sql/<dialect>/parser`, for
// PostgreSQL, MySQL and SQLite. A value disappearing from (or appearing in) any of
// them is an API change for npm consumers, so the lists are pinned here.
// The root carries PostgreSQL only; every other dialect is subpath only. The built ESM/CJS entry points are
// checked against a packed tarball in CI's "Package" job.
it("the root exports PostgreSQL's object and the printer's error, and nothing else", () => {
  expect(Object.keys(entry).sort()).toEqual(["NotPrintableError", "postgres"]);
  expect(Object.keys(postgresEntry).sort()).toEqual(["NotPrintableError", "postgres"]);
  expect(entry.postgres).toBe(postgresEntry.postgres);
  expect(entry.NotPrintableError).toBe(postgresEntry.NotPrintableError);
});

// The parse-only entry: the same object less the printer, sharing its methods.
it("exports a parse-only dialect object from /postgres/parser", () => {
  expect(Object.keys(parserEntry).sort()).toEqual(["postgres"]);
  const { postgres: parser } = parserEntry;
  const { postgres } = postgresEntry;
  expect(Object.isFrozen(parser)).toBe(true);
  expect(Object.keys(parser).sort()).toEqual(
    Object.keys(postgres)
      .filter((key) => key !== "stringify" && key !== "stringifyScript" && key !== "format")
      .sort(),
  );
  for (const key of Object.keys(parser) as (keyof typeof parser)[]) expect(parser[key]).toBe(postgres[key]);
  expect(parser.parse("SELECT 1")).toHaveLength(1);
});

// The parse-only entry must not load the printer, or it would weigh as much as
// the full one in a bundle.
it("keeps the printer out of the parse-only entry's imports", () => {
  const imports = (file: string) =>
    [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]);
  expect(imports("../src/postgres/parser.ts").sort()).toEqual([
    "../dialect",
    "./ast",
    "./grammar",
    "./lexer",
    "@parser-kit/core",
  ]);
  for (const file of ["../src/postgres/grammar.ts", "../src/postgres/lexer.ts"]) {
    expect(imports(file).filter((path) => path?.includes("print"))).toEqual([]);
  }
});

describe("postgres", () => {
  const { postgres } = postgresEntry;

  it("has the dialect methods and lexers, and is frozen", () => {
    expect(Object.keys(postgres).sort()).toEqual([
      "diagnose",
      "diagnoseScript",
      "format",
      "lexer",
      "parse",
      "parseScript",
      "scriptLexer",
      "stringify",
      "stringifyScript",
    ]);
    expect(Object.isFrozen(postgres)).toBe(true);
  });

  it("parses SQL strictly and with recovery", () => {
    expect(postgres.parse("SELECT 1; SELECT 2")).toHaveLength(2);
    expect(() => postgres.parse("SELECT FROM WHERE")).toThrow(ParseError);
    const { ast, errors } = postgres.diagnose("SELECT 1;\nSELECT FROM WHERE;\nSELECT 2;");
    expect(ast.map((stmt) => stmt.kind)).toEqual(["select", "select"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ParseError);
  });

  it("keeps psql syntax out of parse and in parseScript", () => {
    const text = "\\connect db\nCOPY t FROM stdin;\n1\n\\.\nSELECT 1;\n";
    expect(() => postgres.parse(text)).toThrow(ParseError);
    const items = postgres.parseScript(text);
    expect(items.map((item) => item.kind)).toEqual(["psqlMeta", "copy", "select"]);
    expect(items[1]).toMatchObject({ kind: "copy", data: "1\n" });
    const { ast, errors } = postgres.diagnoseScript("SELECT f(;\n\\connect db\nSELECT 2;");
    expect(ast.map((item) => item.kind)).toEqual(["psqlMeta", "select"]);
    expect(errors).toHaveLength(1);
  });

  it("works with its methods detached", () => {
    const { parse, diagnose, parseScript, diagnoseScript, stringify, stringifyScript, format } = postgres;
    expect(stringify(parse("select 1"))).toBe("SELECT 1;");
    expect(format("select 1 -- one")).toBe("SELECT 1; -- one\n");
    expect(stringifyScript(parseScript("\\x\nselect 1"))).toBe("\\x\nSELECT 1;");
    expect(["SELECT 1", "SELECT 2"].map(parse)).toHaveLength(2);
    expect(diagnose("SELECT 1").errors).toEqual([]);
    expect(parseScript("\\x\n")).toHaveLength(1);
    expect(diagnoseScript("\\x\n").errors).toEqual([]);
  });

  it("tokenizes with comments kept, and psql lines in scriptLexer only", () => {
    const types = (lexer: Lexer<PostgresTypes.PostgresTokenType>, text: string) => {
      const stream = lexer.tokenize(createInputStream(text));
      const out: string[] = [];
      for (let token = stream.next(); token !== null; token = stream.next()) out.push(token.type);
      return out;
    };
    expect(types(postgres.lexer, "SELECT 1 -- c")).toEqual(["ident", "number", "comment"]);
    expect(types(postgres.scriptLexer, "\\x\nSELECT 1")).toEqual(["psqlmeta", "ident", "number"]);
    expect(() => types(postgres.lexer, "\\x")).toThrow(ParseError);
  });
});

// `src/postgres/ast.ts` lists the AST types explicitly, so the grammar's values
// stay out of the public types. Every type `grammar.ts` exports must be on it.
it("re-exports every AST type the grammar declares", () => {
  const exportedTypes = (file: string) =>
    [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^export (?:type|interface) (\w+)/gm)].map(
      (m) => m[1],
    );
  const listed = (file: string) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const block = /export type \{([^}]*)\} from "\.\/grammar"/.exec(source)?.[1] ?? "";
    return block
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  };
  expect(listed("../src/postgres/ast.ts").sort()).toEqual(exportedTypes("../src/postgres/grammar.ts").sort());
});

it("types the results with the AST types", () => {
  type Stmt = PostgresTypes.Stmt;
  type ScriptItem = PostgresTypes.ScriptItem;
  const { postgres } = postgresEntry;
  expectTypeOf(postgres).toEqualTypeOf<PostgresTypes.PostgresDialect>();
  expectTypeOf(postgres.parse).returns.toEqualTypeOf<Stmt[]>();
  expectTypeOf(postgres.diagnose).returns.toEqualTypeOf<PostgresTypes.Diagnosis<Stmt[]>>();
  expectTypeOf(postgres.diagnose).returns.toEqualTypeOf<{ ast: Stmt[]; errors: ParseError[] }>();
  expectTypeOf(postgres.parseScript).returns.toEqualTypeOf<ScriptItem[]>();
  expectTypeOf(postgres.diagnoseScript).returns.toEqualTypeOf<{ ast: ScriptItem[]; errors: ParseError[] }>();
  expectTypeOf(postgres.lexer).toEqualTypeOf<Lexer<PostgresTypes.PostgresTokenType>>();
  expectTypeOf(postgres.stringify).toEqualTypeOf<
    (node: PostgresTypes.StringifyInput, options?: PostgresTypes.StringifyOptions) => string
  >();
  expectTypeOf(postgres.stringifyScript).toEqualTypeOf<
    (items: PostgresTypes.StringifyScriptInput, options?: PostgresTypes.StringifyScriptOptions) => string
  >();
  expectTypeOf(postgres.format).toEqualTypeOf<(text: string, options?: PostgresTypes.FormatOptions) => string>();
  expectTypeOf<PostgresTypes.FormatOptions>().toEqualTypeOf<PostgresTypes.StringifyScriptOptions>();
  expectTypeOf<PostgresTypes.PostgresDialect>().toMatchTypeOf<PostgresTypes.PostgresParser>();
  expectTypeOf(parserEntry.postgres).toEqualTypeOf<ParserTypes.PostgresParser>();
  expectTypeOf<ParserTypes.PostgresParser>().toEqualTypeOf<PostgresTypes.PostgresParser>();
  expectTypeOf<ParserTypes.Stmt>().toEqualTypeOf<PostgresTypes.Stmt>();
  expectTypeOf<ParserTypes.Diagnosis<number>>().toEqualTypeOf<PostgresTypes.Diagnosis<number>>();
  expectTypeOf<ParserTypes.PostgresTokenType>().toEqualTypeOf<PostgresTypes.PostgresTokenType>();
  // @ts-expect-error -- the parse-only object has no printer
  expectTypeOf(parserEntry.postgres.stringify);
  // @ts-expect-error -- nor the formatter
  expectTypeOf(parserEntry.postgres.format);
  expectTypeOf<PostgresTypes.PsqlMeta>().toMatchTypeOf<ScriptItem>();
  expectTypeOf<Extract<Stmt, { kind: "select" }>>().toMatchTypeOf<PostgresTypes.Query>();
  expectTypeOf<Extract<PostgresTypes.Expr, { kind: "number" }>["value"]>().toEqualTypeOf<number>();
  expectTypeOf<Extract<PostgresTypes.Expr, { kind: "number" }>["raw"]>().toEqualTypeOf<string | undefined>();
  // Qualified names keep one element per part.
  expectTypeOf<Extract<PostgresTypes.Expr, { kind: "call" }>["name"]>().toEqualTypeOf<string[]>();
  expectTypeOf<PostgresTypes.ColType["name"]>().toEqualTypeOf<string[]>();
  expectTypeOf<"ident">().toMatchTypeOf<PostgresTypes.PostgresTokenType>();
});

it("namespaces the AST types at the root and keeps the grammars private", () => {
  expectTypeOf(entry.postgres).toEqualTypeOf<RootTypes.PostgresDialect>();
  expectTypeOf<RootTypes.Postgres.Stmt>().toEqualTypeOf<PostgresTypes.Stmt>();
  expectTypeOf<RootTypes.Diagnosis<number>>().toEqualTypeOf<PostgresTypes.Diagnosis<number>>();
  expectTypeOf<RootTypes.PostgresParser>().toEqualTypeOf<PostgresTypes.PostgresParser>();
  // The printer's types are a dialect's own, so the root leaves them to the subpath.
  // @ts-expect-error -- no unqualified StringifyOptions at the root
  expectTypeOf<RootTypes.StringifyOptions>();
  // A second dialect's `Stmt` would collide with an unqualified one at the root.
  // @ts-expect-error -- the root has no unqualified AST types
  expectTypeOf<RootTypes.Stmt>();
  // @ts-expect-error -- the root grammars are not public, not even as types
  expectTypeOf<typeof PostgresTypes.postgresGrammar>();
  // @ts-expect-error -- the lexer plumbing is not public
  expectTypeOf<typeof PostgresTypes.routineDepth>();
  // @ts-expect-error -- the lexer plumbing is not public
  expectTypeOf<typeof PostgresTypes.ruleParenDepth>();
});

describe("mysql", () => {
  const { mysql } = mysqlEntry;
  const { mysql: parser } = mysqlParserEntry;
  const PARSE_KEYS = ["diagnose", "diagnoseScript", "lexer", "parse", "parseScript", "scriptLexer", "withMode"];

  it("exports the dialect object and the shared printer error from /mysql, the object alone from /mysql/parser", () => {
    expect(Object.keys(mysqlEntry).sort()).toEqual(["NotPrintableError", "mysql"]);
    expect(Object.keys(mysqlParserEntry).sort()).toEqual(["mysql"]);
    // One class for every dialect, so one `instanceof` check catches either printer's.
    expect(mysqlEntry.NotPrintableError).toBe(postgresEntry.NotPrintableError);
    expect(mysqlEntry.NotPrintableError).toBe(entry.NotPrintableError);
  });

  it("has the dialect methods, lexers and withMode, and is frozen", () => {
    expect(Object.keys(mysql).sort()).toEqual([...PARSE_KEYS, "format", "stringify", "stringifyScript"].sort());
    expect(Object.isFrozen(mysql)).toBe(true);
    expect(Object.isFrozen(mysql.lexer)).toBe(true);
  });

  it("is the parse-only object plus the printer, sharing every parsing member but withMode", () => {
    expect(Object.keys(parser).sort()).toEqual(PARSE_KEYS);
    expect(Object.isFrozen(parser)).toBe(true);
    for (const key of PARSE_KEYS.filter((k) => k !== "withMode") as (keyof typeof parser)[]) {
      expect(parser[key]).toBe(mysql[key]);
    }
    // withMode differs on purpose: the parse-only one returns parse-only objects.
    expect(parser.withMode).not.toBe(mysql.withMode);
    const ansi = parser.withMode(["ANSI_QUOTES"]);
    expect("stringify" in ansi || "format" in ansi || "stringifyScript" in ansi).toBe(false);
    expect(Object.keys(ansi).sort()).toEqual(PARSE_KEYS);
    expect(mysql.withMode(["ANSI_QUOTES"]).parse).toBe(ansi.parse);
  });

  it("keeps one object per set of parsing modes", () => {
    expect(mysql.withMode([])).toBe(mysql);
    // A mode that changes no parsing is accepted and gives the default object back.
    expect(mysql.withMode(["STRICT_TRANS_TABLES", "ONLY_FULL_GROUP_BY"])).toBe(mysql);
    expect(parser.withMode(["REAL_AS_FLOAT"])).toBe(parser);
    const pipes = mysql.withMode(["PIPES_AS_CONCAT", "ANSI_QUOTES"]);
    expect(mysql.withMode(["ANSI_QUOTES", "PIPES_AS_CONCAT", "NO_ZERO_DATE"])).toBe(pipes);
    expect(Object.isFrozen(pipes)).toBe(true);
    // It sets the mode, as SET sql_mode does; it doesn't add to the receiver's.
    expect(pipes.withMode(["HIGH_NOT_PRECEDENCE"])).toBe(mysql.withMode(["HIGH_NOT_PRECEDENCE"]));
    expect(pipes.withMode([])).toBe(mysql);
  });

  it("refuses unknown and combined mode names", () => {
    expect(() => mysql.withMode(["ANSI" as MysqlTypes.MysqlSqlMode])).toThrow(
      "Unknown or combined sql_mode name: ANSI",
    );
    expect(() => parser.withMode(["NO_SUCH_MODE" as MysqlTypes.MysqlSqlMode])).toThrow(/NO_SUCH_MODE/);
  });

  it("types the accepted mode names exactly", () => {
    const names = {
      ANSI_QUOTES: true,
      HIGH_NOT_PRECEDENCE: true,
      IGNORE_SPACE: true,
      NO_BACKSLASH_ESCAPES: true,
      PIPES_AS_CONCAT: true,
      ALLOW_INVALID_DATES: true,
      ERROR_FOR_DIVISION_BY_ZERO: true,
      NO_AUTO_VALUE_ON_ZERO: true,
      NO_DIR_IN_CREATE: true,
      NO_ENGINE_SUBSTITUTION: true,
      NO_UNSIGNED_SUBTRACTION: true,
      NO_ZERO_DATE: true,
      NO_ZERO_IN_DATE: true,
      ONLY_FULL_GROUP_BY: true,
      PAD_CHAR_TO_FULL_LENGTH: true,
      REAL_AS_FLOAT: true,
      STRICT_ALL_TABLES: true,
      STRICT_TRANS_TABLES: true,
      TIME_TRUNCATE_FRACTIONAL: true,
    } satisfies Record<MysqlTypes.MysqlSqlMode, true>;
    expect(Object.keys(names).sort()).toEqual([...MODE_NAMES].sort());
  });

  it("parses SQL strictly and with recovery", () => {
    expect(mysql.parse("SELECT 1; SELECT 2")).toHaveLength(2);
    expect(() => mysql.parse("SELECT FROM WHERE")).toThrow(ParseError);
    const { ast, errors } = mysql.diagnose("SELECT 1;\nSELECT FROM WHERE;\nSELECT 2;");
    expect(ast.map((stmt) => stmt.kind)).toEqual(["query", "query"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ParseError);
  });

  it("reads scripts as the mysql client does", () => {
    const text = "DELIMITER ;;\nSELECT 1;;\nSELECT 2\\G\nDELIMITER ;\n";
    expect(() => mysql.parse(text)).toThrow(ParseError);
    expect(mysql.parseScript(text).map((item) => item.kind)).toEqual([
      "clientCommand",
      "query",
      "query",
      "clientCommand",
      "clientCommand",
    ]);
    const { ast, errors } = mysql.diagnoseScript("SELECT f(;\nSELECT 2;");
    expect(ast.map((item) => item.kind)).toEqual(["query"]);
    expect(errors).toHaveLength(1);
  });

  it("parses and prints for its own sql_mode", () => {
    expect(mysql.parse('SELECT "a"')).toMatchObject([{ body: { items: [{ expr: { kind: "string", value: "a" } }] } }]);
    expect(mysql.withMode(["ANSI_QUOTES"]).parse('SELECT "a"')).toMatchObject([
      { body: { items: [{ expr: { kind: "name", parts: ["a"] } }] } },
    ]);
    // `||` is OR by default and concatenation under PIPES_AS_CONCAT; each mode prints its own spelling.
    const pipes = mysql.withMode(["PIPES_AS_CONCAT"]);
    expect(mysql.stringify(mysql.parse("select 'a' || 'b'"))).toBe("SELECT 'a' OR 'b';");
    expect(pipes.stringify(pipes.parse("select 'a' || 'b'"))).toBe("SELECT 'a' || 'b';");
    expect(mysql.stringify(pipes.parse("select 'a' || 'b'"))).toBe("SELECT CONCAT('a', 'b');");
  });

  it("respects IGNORE_SPACE: a spaced builtin is a stored function's call without it", () => {
    const ignoreSpace = mysql.withMode(["IGNORE_SPACE"]);
    // COUNT followed by a space and `(` names a stored function, which takes no `*`.
    expect(() => mysql.parse("SELECT count (*)")).toThrow('Expected an expression but found "*"');
    expect(ignoreSpace.parse("SELECT count (*)")).toMatchObject([
      { body: { items: [{ expr: { kind: "aggregate", name: "count", star: true } }] } },
    ]);
    // `now ()` is a call either way, but without IGNORE_SPACE it is the stored function `now`, marked quoted.
    expect(mysql.parse("SELECT now ()")).toMatchObject([
      { body: { items: [{ expr: { kind: "call", name: ["now"], quoted: true } }] } },
    ]);
    const [builtin] = ignoreSpace.parse("SELECT now ()");
    expect(builtin).toMatchObject({ body: { items: [{ expr: { kind: "call", name: ["now"] } }] } });
    expect(JSON.stringify(builtin)).not.toContain('"quoted"');
  });

  it("stringifies statements, one statement or an expression, and formats with comments", () => {
    const stmts = mysql.parse("select a from t; delete from t where a = 1");
    expect(mysql.stringify(stmts)).toBe("SELECT `a` FROM `t`;\nDELETE FROM `t` WHERE `a` = 1;");
    expect(mysql.stringify(stmts[0]!, { semicolons: "never" })).toBe("SELECT `a` FROM `t`");
    expect(mysql.stringify(stmts, { width: 20 })).toBe("SELECT `a` FROM `t`;\nDELETE FROM `t`\nWHERE `a` = 1;");
    const [query] = mysql.parse("select 1 + 2");
    const item = query?.kind === "query" && query.body.kind === "select" ? query.body.items[0] : undefined;
    expect(mysql.stringify(item!.expr)).toBe("1 + 2");
    expect(mysql.stringifyScript(mysql.parseScript("DELIMITER ;;\nselect 1;;\n"))).toBe("DELIMITER ;;\nSELECT 1;;\n");
    expect(mysql.format("select 1; -- one\n/* two */ select 2")).toBe("SELECT 1; -- one\n/* two */\nSELECT 2;\n");
  });

  it("works with its methods detached", () => {
    const { parse, diagnose, parseScript, diagnoseScript, stringify, stringifyScript, format, withMode } = mysql;
    expect(stringify(parse("select 1"))).toBe("SELECT 1;");
    expect(format("select 1 -- one")).toBe("SELECT 1; -- one\n");
    expect(stringifyScript(parseScript("select 1\\G"))).toBe("SELECT 1\\G\n");
    expect(["SELECT 1", "SELECT 2"].map(parse)).toHaveLength(2);
    expect(diagnose("SELECT 1").errors).toEqual([]);
    expect(diagnoseScript("SELECT 1").errors).toEqual([]);
    expect(withMode(["IGNORE_SPACE"]).parse("SELECT count (*)")).toHaveLength(1);
  });

  it("tokenizes with comments kept, and client commands in scriptLexer only", () => {
    const types = (lexer: Lexer<MysqlTypes.MysqlTokenType>, text: string) => {
      const stream = lexer.tokenize(createInputStream(text));
      const out: string[] = [];
      for (let token = stream.next(); token !== null; token = stream.next()) out.push(token.type);
      return out;
    };
    expect(types(mysql.lexer, "SELECT 1 # c")).toEqual(["ident", "number", "comment"]);
    expect(types(mysql.scriptLexer, "DELIMITER ;;\nSELECT 1;;")).toEqual(["clientcmd", "ident", "number", "delimiter"]);
    expect(types(mysql.withMode(["ANSI_QUOTES"]).lexer, '"a"')).toEqual(["qident"]);
    expect(types(mysql.lexer, '"a"')).toEqual(["string"]);
    expect(typeof mysql.lexer.labels).toBe("object");
    expect(parser.lexer).toBe(mysql.lexer);
  });

  it("throws the shared NotPrintableError for a trigger body printed for another sql_mode", () => {
    const trigger = mysql.parse("CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1");
    expect(() => mysql.withMode(["ANSI_QUOTES"]).stringify(trigger)).toThrow(postgresEntry.NotPrintableError);
  });

  // The README's "Usage (MySQL dialect)" examples, with their outputs as the README prints them.
  it("gives the README's examples", () => {
    expect(
      mysql.parse("SELECT `id`, COUNT(*) FROM `orders` WHERE created_at > NOW() - INTERVAL 7 DAY GROUP BY `id`"),
    ).toHaveLength(1);
    expect(() => mysql.parse("SELECT id FROM users WHERE;")).toThrow('Expected an expression but found ";" (1:26)');
    const ansi = mysql.withMode(["ANSI_QUOTES"]);
    expect(ansi.stringify(ansi.parse('select "col" from "t"'))).toBe("SELECT `col` FROM `t`;");
    const items = mysql.parseScript(`DELIMITER ;;
CREATE TRIGGER t_bi BEFORE INSERT ON t FOR EACH ROW BEGIN
  SET NEW.a = 1;
END;;
DELIMITER ;
SELECT * FROM t\\G
`);
    expect(
      items.map((item) => (item.kind === "clientCommand" ? `${item.command} ${item.args}`.trim() : item.kind)),
    ).toEqual(["delimiter ;;", "createTrigger", "delimiter ;", "query", "ego"]);
    expect(
      mysql.stringify(
        mysql.parse(
          "select o.id, o.total, c.name from orders o join customers c on c.id = o.customer_id where o.status in ('paid', 'shipped') order by o.total desc limit 10",
        ),
        { width: 60 },
      ),
    ).toBe(
      "SELECT `o`.`id`, `o`.`total`, `c`.`name`\nFROM\n  `orders` `o`\n    JOIN `customers` `c` ON `c`.`id` = `o`.`customer_id`\nWHERE `o`.`status` IN ('paid', 'shipped')\nORDER BY `o`.`total` DESC\nLIMIT 10;",
    );
    expect(
      mysql.format(`/*!40101 SET NAMES utf8mb4 */;
-- users
create table t (a int /*!80023 INVISIBLE */, b int) /*!50100 ENGINE=InnoDB */;
select /*!40001 SQL_NO_CACHE */ a from t; # done
`),
    ).toBe(`/*!40101 SET NAMES utf8mb4 */;
-- users
create table t (a int /*!80023 INVISIBLE */, b int) /*!50100 ENGINE=InnoDB */;
SELECT SQL_NO_CACHE \`a\` FROM \`t\`; # done
`);
    const { errors } = mysql.diagnoseScript(
      "DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 1; END;;\nDELIMITER ;\nSELECT 2;\n",
    );
    expect(errors).toHaveLength(1);
  });

  // The parse-only entry must not load the printer, or it would weigh as much as the full one in a bundle.
  it("keeps the printer out of the parse-only entry's imports", () => {
    const imports = (file: string) =>
      [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "([^"]+)";/gm)].map(
        (m) => m[1],
      );
    expect(imports("../src/mysql/parser.ts")).toEqual(["./dialect"]);
    for (const file of ["dialect", "grammar", "script", "lexer", "modes", "split", "body", "tokens", "keywords"]) {
      expect(imports(`../src/mysql/${file}.ts`).filter((path) => path?.includes("print"))).toEqual([]);
    }
  });

  // `src/mysql/ast.ts` lists the AST types explicitly, so the rule files' values and plumbing stay out of the
  // public types. Every type each rule file exports must be on it or on that file's internal list here.
  it("re-exports every AST type the rule files declare", () => {
    const INTERNAL: Record<string, string[]> = {
      grammar: ["MysqlGrammar"],
      tables: ["TableBase", "TableRules", "ColumnOptions", "NumberRule"],
      select: ["QueryBase", "QueryRules"],
      dml: ["DmlBase", "DmlRules"],
      session: ["SessionBase", "SessionRules"],
      ddl: ["DdlBase", "DdlRules"],
      accounts: ["AccountBase", "AccountRules"],
      body: [],
      script: ["MysqlScriptReader"],
      tokens: ["Ctx", "Tok"],
    };
    const source = readFileSync(new URL("../src/mysql/ast.ts", import.meta.url), "utf8");
    for (const [file, internal] of Object.entries(INTERNAL)) {
      const declared = [
        ...readFileSync(new URL(`../src/mysql/${file}.ts`, import.meta.url), "utf8").matchAll(
          /^export (?:type|interface) (\w+)/gm,
        ),
      ].map((m) => m[1]!);
      const block = new RegExp(`export type \\{([^}]*)\\} from "\\./${file}"`).exec(source)?.[1] ?? "";
      const listed = block
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      expect(listed.sort(), file).toEqual(declared.filter((name) => !internal.includes(name)).sort());
    }
    expect([...source.matchAll(/from "\.\/(\w+)"/g)].map((m) => m[1]).sort()).toEqual(Object.keys(INTERNAL).sort());
  });
});

it("types the MySQL results with the AST types", () => {
  type Stmt = MysqlTypes.Stmt;
  type ScriptItem = MysqlTypes.ScriptItem;
  const { mysql } = mysqlEntry;
  expectTypeOf(mysql).toEqualTypeOf<MysqlTypes.MysqlDialect>();
  expectTypeOf(mysql.parse).returns.toEqualTypeOf<Stmt[]>();
  expectTypeOf(mysql.diagnose).returns.toEqualTypeOf<{ ast: Stmt[]; errors: ParseError[] }>();
  expectTypeOf(mysql.parseScript).returns.toEqualTypeOf<ScriptItem[]>();
  expectTypeOf(mysql.diagnoseScript).returns.toEqualTypeOf<MysqlTypes.Diagnosis<ScriptItem[]>>();
  expectTypeOf(mysql.lexer).toEqualTypeOf<Lexer<MysqlTypes.MysqlTokenType>>();
  expectTypeOf(mysql.withMode).returns.toEqualTypeOf<MysqlTypes.MysqlDialect>();
  expectTypeOf(mysql.withMode).parameter(0).toEqualTypeOf<readonly MysqlTypes.MysqlSqlMode[]>();
  expectTypeOf(mysql.stringify).toEqualTypeOf<
    (node: MysqlTypes.StringifyInput, options?: MysqlTypes.StringifyOptions) => string
  >();
  expectTypeOf(mysql.stringifyScript).toEqualTypeOf<
    (items: MysqlTypes.StringifyScriptInput, options?: MysqlTypes.StringifyScriptOptions) => string
  >();
  expectTypeOf(mysql.format).toEqualTypeOf<(text: string, options?: MysqlTypes.FormatOptions) => string>();
  expectTypeOf<MysqlTypes.FormatOptions>().toEqualTypeOf<MysqlTypes.StringifyScriptOptions>();
  expectTypeOf<MysqlTypes.MysqlScriptPrintOptions>().toEqualTypeOf<MysqlTypes.StringifyScriptOptions>();
  // Hand-built trees print without spans.
  expectTypeOf<Printable<Stmt>>().toMatchTypeOf<MysqlTypes.StringifyInput>();
  expectTypeOf<readonly Printable<Stmt>[]>().toMatchTypeOf<MysqlTypes.StringifyInput>();
  expectTypeOf<Printable<MysqlTypes.Expr>>().toMatchTypeOf<MysqlTypes.StringifyInput>();
  expectTypeOf<readonly Printable<ScriptItem>[]>().toEqualTypeOf<MysqlTypes.StringifyScriptInput>();
  expectTypeOf<MysqlTypes.ClientCommand>().toMatchTypeOf<ScriptItem>();
  expectTypeOf<MysqlTypes.LockingTable>().toEqualTypeOf<{ name: string[]; wild?: true }>();
  expectTypeOf<MysqlTypes.LockedTable["lock"]>().toEqualTypeOf<
    "read" | "read local" | "write" | "low_priority write"
  >();
  expectTypeOf<MysqlTypes.MysqlDialect>().toMatchTypeOf<MysqlTypes.MysqlParser>();
  expectTypeOf(mysqlParserEntry.mysql).toEqualTypeOf<MysqlParserTypes.MysqlParser>();
  expectTypeOf(mysqlParserEntry.mysql.withMode).returns.toEqualTypeOf<MysqlParserTypes.MysqlParser>();
  expectTypeOf<MysqlParserTypes.Stmt>().toEqualTypeOf<Stmt>();
  // @ts-expect-error -- the parse-only object has no printer
  expectTypeOf(mysqlParserEntry.mysql.stringify);
  // @ts-expect-error -- the factories are not public, not even as types
  expectTypeOf<typeof MysqlTypes.createMysqlGrammar>();
  // @ts-expect-error -- nor the rule plumbing
  expectTypeOf<MysqlTypes.TableRules>();
  // @ts-expect-error -- the root has no MySQL types: MySQL is subpath only
  expectTypeOf<RootTypes.Mysql.Stmt>();
  // @ts-expect-error -- nor MySQL's prefixed types
  expectTypeOf<RootTypes.MysqlDialect>();
});

describe("sqlite", () => {
  const { sqlite } = sqliteEntry;
  const { sqlite: parser } = sqliteParserEntry;
  const PARSE_KEYS = ["complete", "diagnose", "diagnoseScript", "lexer", "parse", "parseScript", "scriptLexer"];

  it("exports the dialect object and the shared printer error from /sqlite, the object alone from /sqlite/parser", () => {
    expect(Object.keys(sqliteEntry).sort()).toEqual(["NotPrintableError", "sqlite"]);
    expect(Object.keys(sqliteParserEntry).sort()).toEqual(["sqlite"]);
    // One class for every dialect, so one `instanceof` check catches any printer's.
    expect(sqliteEntry.NotPrintableError).toBe(postgresEntry.NotPrintableError);
    expect(sqliteEntry.NotPrintableError).toBe(mysqlEntry.NotPrintableError);
    expect(sqliteEntry.NotPrintableError).toBe(entry.NotPrintableError);
    // The root stays PostgreSQL's alone.
    expect(Object.keys(entry).sort()).toEqual(["NotPrintableError", "postgres"]);
  });

  it("has the dialect methods, complete and the lexers, and is frozen", () => {
    expect(Object.keys(sqlite).sort()).toEqual([...PARSE_KEYS, "format", "stringify", "stringifyScript"].sort());
    expect(Object.isFrozen(sqlite)).toBe(true);
    expect(Object.isFrozen(sqlite.lexer)).toBe(true);
    expect(Object.isFrozen(sqlite.scriptLexer)).toBe(true);
  });

  it("is the parse-only object plus the printer, sharing every parsing member", () => {
    expect(Object.keys(parser).sort()).toEqual(PARSE_KEYS);
    expect(Object.isFrozen(parser)).toBe(true);
    for (const key of PARSE_KEYS as (keyof typeof parser)[]) expect(parser[key]).toBe(sqlite[key]);
  });

  it("parses strictly, and recovers per statement", () => {
    expect(sqlite.parse("SELECT 1; SELECT 2")).toHaveLength(2);
    expect(() => sqlite.parse("SELECT FROM WHERE")).toThrow(ParseError);
    const { ast, errors } = sqlite.diagnose("SELECT 1;\nSELECT FROM WHERE;\nSELECT 2;\nselec 3;");
    expect(ast.map((stmt) => stmt.kind)).toEqual(["select", "select"]);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeInstanceOf(ParseError);
  });

  it("reads sqlite3 CLI scripts and says when a statement is complete", () => {
    const items = sqlite.parseScript(".mode csv\n# a comment\nselect 1;\n");
    expect(items.map((item) => item.kind)).toEqual(["dotCommand", "select"]);
    expect(sqlite.stringifyScript(items)).toBe(".mode csv\nSELECT 1;");
    expect(sqlite.diagnoseScript("select (;\n.print x\nselect 2;").errors).toHaveLength(1);
    expect(sqlite.complete("select 1")).toBe(false);
    expect(sqlite.complete("select 1;")).toBe(true);
    expect(sqlite.complete("create trigger t after insert on x begin select 1;")).toBe(false);
    expect(sqlite.complete("create trigger t after insert on x begin select 1; end;")).toBe(true);
  });

  it("prints statements and expressions, and formats with comments kept", () => {
    const stmts = sqlite.parse("select a,b from t where x=1; delete from t");
    expect(sqlite.stringify(stmts)).toBe("SELECT a, b FROM t WHERE x = 1;\nDELETE FROM t;");
    expect(sqlite.stringify(stmts[0]!, { semicolons: "never" })).toBe("SELECT a, b FROM t WHERE x = 1");
    const [query] = sqlite.parse("select 1 + 2");
    const item = query?.kind === "select" && query.query.body.kind === "select" ? query.query.body.items[0] : null;
    expect(item?.kind === "expr" ? sqlite.stringify(item.expr) : null).toBe("1 + 2");
    expect(sqlite.format("select 1; -- one\n/* two */ select 2")).toBe("SELECT 1; -- one\n/* two */\nSELECT 2;\n");
  });

  it("works with its methods detached", () => {
    const { parse, diagnose, parseScript, diagnoseScript, complete, stringify, stringifyScript, format } = sqlite;
    expect(stringify(parse("select 1"))).toBe("SELECT 1;");
    expect(format("select 1 -- one")).toBe("SELECT 1; -- one\n");
    expect(stringifyScript(parseScript(".print x\nselect 1;"))).toBe(".print x\nSELECT 1;");
    expect(["SELECT 1", "SELECT 2"].map(parse)).toHaveLength(2);
    expect(diagnose("SELECT 1").errors).toEqual([]);
    expect(diagnoseScript("SELECT 1").errors).toEqual([]);
    expect(["select 1", "select 1;"].map(complete)).toEqual([false, true]);
  });

  it("tokenizes with comments kept, and dot-commands in scriptLexer only", () => {
    const types = (lexer: Lexer<SqliteTypes.SqliteTokenType>, text: string) => {
      const stream = lexer.tokenize(createInputStream(text));
      const out: string[] = [];
      for (let token = stream.next(); token !== null; token = stream.next()) out.push(token.type);
      return out;
    };
    expect(types(sqlite.lexer, "SELECT 1 -- c")).toEqual(["ident", "number", "comment"]);
    expect(types(sqlite.scriptLexer, ".mode csv\nSELECT 1;")).toEqual(["dotcommand", "ident", "number", "punc"]);
    expect(typeof sqlite.lexer.labels).toBe("object");
    expect(parser.lexer).toBe(sqlite.lexer);
  });

  it("throws the shared NotPrintableError for a tree it can't print", () => {
    expect(() => sqlite.stringifyScript([{ kind: "dotCommand", text: "no dot" }])).toThrow(
      postgresEntry.NotPrintableError,
    );
  });

  // The parse-only entry must not load the printer, or it would weigh as much as the full one in a bundle.
  it("keeps the printer out of the parse-only entry's imports", () => {
    const imports = (file: string) =>
      [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "([^"]+)";/gm)].map(
        (m) => m[1],
      );
    expect(imports("../src/sqlite/parser.ts")).toEqual([
      "@parser-kit/core",
      "../dialect",
      "./ast",
      "./grammar",
      "./lexer",
      "./script",
    ]);
    for (const file of ["grammar", "lexer", "script", "tables", "select", "dml", "session", "tokens", "keywords"]) {
      expect(imports(`../src/sqlite/${file}.ts`).filter((path) => path?.includes("print"))).toEqual([]);
    }
  });

  // `src/sqlite/ast.ts` lists the AST types explicitly, so the rule files' values and plumbing stay out of the
  // public types. Every type each rule file exports must be on it or on that file's internal list here.
  it("re-exports every AST type the rule files declare", () => {
    const INTERNAL: Record<string, string[]> = {
      dml: ["DmlKit", "Dml"],
      grammar: ["SqliteGrammar"],
      lexer: ["SqliteTokenType", "SqliteLexers"],
      script: ["CliLine", "ScriptScan"],
      select: ["QueryKit", "Queries"],
      session: ["SessionKit", "Session"],
      tables: ["ExprKit", "Statements"],
    };
    const source = readFileSync(new URL("../src/sqlite/ast.ts", import.meta.url), "utf8");
    for (const [file, internal] of Object.entries(INTERNAL)) {
      const declared = [
        ...readFileSync(new URL(`../src/sqlite/${file}.ts`, import.meta.url), "utf8").matchAll(
          /^export (?:type|interface) (\w+)/gm,
        ),
      ].map((m) => m[1]!);
      const block = new RegExp(`export type \\{([^}]*)\\} from "\\./${file}"`).exec(source)?.[1] ?? "";
      const listed = block
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      expect(listed.sort(), file).toEqual(declared.filter((name) => !internal.includes(name)).sort());
    }
    expect([...source.matchAll(/from "\.\/(\w+)"/g)].map((m) => m[1]).sort()).toEqual(Object.keys(INTERNAL).sort());
  });
});

it("types the SQLite results with the AST types", () => {
  type Stmt = SqliteTypes.Stmt;
  type ScriptItem = SqliteTypes.ScriptItem;
  const { sqlite } = sqliteEntry;
  expectTypeOf(sqlite).toEqualTypeOf<SqliteTypes.SqliteDialect>();
  expectTypeOf(sqlite.parse).returns.toEqualTypeOf<Stmt[]>();
  expectTypeOf(sqlite.diagnose).returns.toEqualTypeOf<{ ast: Stmt[]; errors: ParseError[] }>();
  expectTypeOf(sqlite.parseScript).returns.toEqualTypeOf<ScriptItem[]>();
  expectTypeOf(sqlite.diagnoseScript).returns.toEqualTypeOf<{ ast: ScriptItem[]; errors: ParseError[] }>();
  expectTypeOf(sqlite.complete).toEqualTypeOf<(text: string) => boolean>();
  expectTypeOf(sqlite.lexer).toEqualTypeOf<Lexer<SqliteTypes.SqliteTokenType>>();
  expectTypeOf(sqlite.stringify).toEqualTypeOf<
    (node: SqliteTypes.StringifyInput, options?: SqliteTypes.StringifyOptions) => string
  >();
  expectTypeOf(sqlite.stringifyScript).toEqualTypeOf<
    (items: SqliteTypes.StringifyScriptInput, options?: SqliteTypes.StringifyScriptOptions) => string
  >();
  expectTypeOf(sqlite.format).toEqualTypeOf<(text: string, options?: SqliteTypes.FormatOptions) => string>();
  expectTypeOf<SqliteTypes.FormatOptions>().toEqualTypeOf<SqliteTypes.StringifyScriptOptions>();
  expectTypeOf<SqliteTypes.SqliteFormatOptions>().toEqualTypeOf<SqliteTypes.FormatOptions>();
  expectTypeOf<SqliteTypes.SqliteScriptPrintOptions>().toEqualTypeOf<SqliteTypes.StringifyScriptOptions>();
  // Hand-built trees print without spans.
  expectTypeOf<Printable<Stmt>>().toMatchTypeOf<SqliteTypes.StringifyInput>();
  expectTypeOf<readonly Printable<Stmt>[]>().toMatchTypeOf<SqliteTypes.StringifyInput>();
  expectTypeOf<Printable<SqliteTypes.Expr>>().toMatchTypeOf<SqliteTypes.StringifyInput>();
  expectTypeOf<readonly Printable<ScriptItem>[]>().toEqualTypeOf<SqliteTypes.StringifyScriptInput>();
  expectTypeOf<SqliteTypes.DotCommand>().toMatchTypeOf<ScriptItem>();
  expectTypeOf<SqliteTypes.TableStmt>().toMatchTypeOf<Stmt>();
  expectTypeOf<SqliteTypes.DmlStmt>().toMatchTypeOf<Stmt>();
  expectTypeOf<SqliteTypes.SessionStmt>().toMatchTypeOf<Stmt>();
  expectTypeOf<SqliteTypes.SqliteDialect>().toMatchTypeOf<SqliteTypes.SqliteParser>();
  expectTypeOf(sqliteParserEntry.sqlite).toEqualTypeOf<SqliteParserTypes.SqliteParser>();
  expectTypeOf<SqliteParserTypes.Stmt>().toEqualTypeOf<Stmt>();
  // @ts-expect-error -- the parse-only object has no printer
  expectTypeOf(sqliteParserEntry.sqlite.stringify);
  // @ts-expect-error -- the factories are not public, not even as types
  expectTypeOf<typeof SqliteTypes.createSqliteGrammar>();
  // @ts-expect-error -- nor the rule plumbing
  expectTypeOf<SqliteTypes.QueryKit>();
  // @ts-expect-error -- the root has no SQLite types: SQLite is subpath only
  expectTypeOf<RootTypes.Sqlite.Stmt>();
  // @ts-expect-error -- nor SQLite's prefixed types
  expectTypeOf<RootTypes.SqliteDialect>();
});
