// Every public export of a package, and every method of its dialect object, is
// covered by that package's skill, or listed below with a reason. A new export
// or method can't land without someone deciding whether the skill should teach
// it. The AST node types are exempt as a group: the skills send agents to the
// README's AST sections and the type declarations instead.
//
// "Covered" means named in inline code (`name`) or used in a code block, so an
// export that happens to be an English word (`token`, `field`) doesn't count
// as covered by prose.

import { join } from "node:path";
import { readers } from "@parser-kit/core";
import { dbml } from "@parser-kit/dbml";
import { prismaSchema } from "@parser-kit/prisma";
import * as sqlRoot from "@parser-kit/sql";
import * as sqlMysql from "@parser-kit/sql/mysql";
import * as sqlMysqlParser from "@parser-kit/sql/mysql/parser";
import * as sqlPostgres from "@parser-kit/sql/postgres";
import * as sqlParser from "@parser-kit/sql/postgres/parser";
import * as sqlSqlite from "@parser-kit/sql/sqlite";
import * as sqlSqliteParser from "@parser-kit/sql/sqlite/parser";
import * as sqlSqlserver from "@parser-kit/sql/sqlserver";
import * as sqlSqlserverParser from "@parser-kit/sql/sqlserver/parser";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { codeBlocks, inlineCode, ROOT, type Skill, skills } from "./markdown";

const src = (path: string) => join(ROOT, "packages", path);

/** Each public entry: its source file and the skill that covers it. */
const ENTRIES = [
  { entry: "@parser-kit/core", file: src("core/src/index.ts"), skill: "parser-kit-core" },
  { entry: "@parser-kit/core/print", file: src("core/src/print/index.ts"), skill: "parser-kit-core" },
  { entry: "@parser-kit/core/print/testing", file: src("core/src/print/testing.ts"), skill: "parser-kit-core" },
  { entry: "@parser-kit/sql", file: src("sql/src/index.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/postgres", file: src("sql/src/postgres/index.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/postgres/parser", file: src("sql/src/postgres/parser.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/mysql", file: src("sql/src/mysql/index.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/mysql/parser", file: src("sql/src/mysql/parser.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/sqlite", file: src("sql/src/sqlite/index.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/sqlite/parser", file: src("sql/src/sqlite/parser.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/sqlserver", file: src("sql/src/sqlserver/index.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/sql/sqlserver/parser", file: src("sql/src/sqlserver/parser.ts"), skill: "parser-kit-sql" },
  { entry: "@parser-kit/dbml", file: src("dbml/src/index.ts"), skill: "parser-kit-dbml" },
  { entry: "@parser-kit/dbml/resolve", file: src("dbml/src/resolve/index.ts"), skill: "parser-kit-dbml" },
  { entry: "@parser-kit/dbml/print", file: src("dbml/src/print/index.ts"), skill: "parser-kit-dbml" },
  { entry: "@parser-kit/prisma", file: src("prisma/src/index.ts"), skill: "parser-kit-prisma" },
  { entry: "@parser-kit/prisma/resolve", file: src("prisma/src/resolve/index.ts"), skill: "parser-kit-prisma" },
  { entry: "@parser-kit/prisma/print", file: src("prisma/src/print/index.ts"), skill: "parser-kit-prisma" },
];

/** Modules whose exports are the AST node types (and the DBML and Prisma models'), exempt as a group. */
const AST_MODULES = [
  src("sql/src/postgres/ast.ts"),
  src("sql/src/mysql/ast.ts"),
  src("sql/src/sqlite/ast.ts"),
  src("sql/src/sqlserver/ast.ts"),
  src("dbml/src/ast.ts"),
  src("dbml/src/resolve/model.ts"),
  src("prisma/src/ast.ts"),
  src("prisma/src/resolve/model.ts"),
];

/** Exports a skill deliberately doesn't teach, per entry, with the reason. */
const NOT_COVERED: Record<string, Record<string, string>> = {
  "@parser-kit/core": {
    FieldRule: "the type `field()` returns; inferred, never written by users",
    SkipRule: "the type `skip()` returns; inferred, never written by users",
    TokenNode: "the type `token()` produces; reached through Infer",
    ExpressionsGrammarDef: "defineGrammar's option type",
    RootGrammarDef: "defineGrammar's option type",
    LexerDef: "defineLexer's option type",
    ModeDef: "a lexer-mode option type; the README covers modes",
    ModeTransition: "a lexer-mode option type; the README covers modes",
    ReaderResult: "a custom reader's return type; the README covers it",
    PrattGuard: "a Pratt `when` guard's type",
    PrattInfix: "a Pratt infix group's type",
    FirstEntry: "engine internals for custom() first sets",
    SyncPoint: "engine internals for recovery sync points",
    TokenStream: "the lexer's stream type; reached through lexer.tokenize",
    createParseContext: "engine internals",
    makeRule: "engine internals for building rule values by hand",
    matchesFirst: "engine internals",
    matchesToken: "engine internals",
    charClassToPredicate: "engine internals",
    createTree: "the punctuation trie, engine internals",
    extractTokenByTree: "the punctuation trie, engine internals",
    Trie: "the punctuation trie, engine internals",
  },
};

/** The names a module exports, read by the TypeScript checker. */
function exportNames(program: ts.Program, file: string): string[] {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(file);
  const symbol = source && checker.getSymbolAtLocation(source);
  if (!symbol) throw new Error(`no module symbol for ${file}`);
  return checker.getExportsOfModule(symbol).map((exported) => exported.getName());
}

const program = ts.createProgram([...ENTRIES.map((entry) => entry.file), ...AST_MODULES], {
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  baseUrl: ROOT,
  paths: { "@parser-kit/core": ["packages/core/src/index.ts"] },
});
const astTypes = new Set(AST_MODULES.flatMap((file) => exportNames(program, file)));

/** Inline code and code-block text of a skill, where a name counts as covered. */
const codeText = (skill: Skill) =>
  skill.files
    .flatMap((file) => [...inlineCode(file.text), ...codeBlocks(file.text).map((block) => block.code)])
    .join("\n");

const skillByName = new Map(skills().map((skill) => [skill.name, skill]));
const word = (name: string) => new RegExp(`(^|[^A-Za-z0-9_$])${name.replace(/\$/g, "\\$")}($|[^A-Za-z0-9_$])`);

describe.each(ENTRIES.map((entry) => [entry.entry, entry] as const))("%s", (entry, { file, skill: skillName }) => {
  const skill = skillByName.get(skillName)!;
  const text = codeText(skill);
  const names = exportNames(program, file).filter((name) => !astTypes.has(name));
  const allowed = NOT_COVERED[entry] ?? {};

  it("has exports outside the AST group", () => {
    expect(names.length).toBeGreaterThan(0);
  });

  it(`each export is covered by ${skillName} or listed as not covered`, () => {
    expect(names.filter((name) => !(name in allowed) && !word(name).test(text))).toEqual([]);
  });

  it("the not-covered list holds only real, uncovered exports", () => {
    const stale = Object.keys(allowed).filter((name) => !names.includes(name) || word(name).test(text));
    expect(stale).toEqual([]);
  });
});

/** Whether `text` names `object.member` as a whole word (`postgres.parseScript` doesn't name `parse`). */
const namesMember = (text: string, object: string, member: string) => word(`${object}\\.${member}`).test(text);

describe("dialect object and namespace members", () => {
  const all = skills().map(codeText).join("\n");

  it("a longer member name doesn't count as a mention", () => {
    expect(namesMember("`postgres.parseScript(text)`", "postgres", "parse")).toBe(false);
    expect(namesMember("`postgres.parse(text)`", "postgres", "parse")).toBe(true);
    expect(namesMember("`dbml.diagnose`", "dbml", "diagnose")).toBe(true);
  });

  it.each([
    ["@parser-kit/sql", "postgres", Object.keys(sqlRoot.postgres)],
    ["@parser-kit/sql/postgres", "postgres", Object.keys(sqlPostgres.postgres)],
    ["@parser-kit/sql/postgres/parser", "postgres", Object.keys(sqlParser.postgres)],
    ["@parser-kit/sql/mysql", "mysql", Object.keys(sqlMysql.mysql)],
    ["@parser-kit/sql/mysql/parser", "mysql", Object.keys(sqlMysqlParser.mysql)],
    ["@parser-kit/sql/sqlite", "sqlite", Object.keys(sqlSqlite.sqlite)],
    ["@parser-kit/sql/sqlite/parser", "sqlite", Object.keys(sqlSqliteParser.sqlite)],
    ["@parser-kit/sql/sqlserver", "sqlserver", Object.keys(sqlSqlserver.sqlserver)],
    ["@parser-kit/sql/sqlserver/parser", "sqlserver", Object.keys(sqlSqlserverParser.sqlserver)],
    ["@parser-kit/dbml", "dbml", Object.keys(dbml)],
    ["@parser-kit/prisma", "prismaSchema", Object.keys(prismaSchema)],
    ["@parser-kit/core", "readers", Object.keys(readers)],
  ])("%s: every %s member is named as object.member", (_entry, object, members) => {
    expect(members.length).toBeGreaterThan(0);
    expect(members.filter((member) => !namesMember(all, object, member))).toEqual([]);
  });
});
