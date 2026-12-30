import { afterEach, describe, expect, it, vi } from "vitest";

// Importing `@parser-kit/sql/sqlserver` (or `/sqlserver/parser`) builds
// nothing: the grammar, lexers and printer of a QUOTED_IDENTIFIER setting are
// built when one of its methods is first called. Each factory is wrapped in a
// call counter, and the entry is imported into a fresh module graph. The lexer
// factory is also called from inside the grammar build and from script.ts's
// script lexer, and `format` calls the grammar and printer factories itself,
// so the counts below check what is built, not how many calls a step makes.

const calls = { grammar: 0, lexer: 0, printer: 0 };

const counting =
  <A extends unknown[], R>(name: keyof typeof calls, f: (...args: A) => R) =>
  (...args: A): R => {
    calls[name]++;
    return f(...args);
  };

const MODULES = [
  "../../src/sqlserver/grammar",
  "../../src/sqlserver/lexer",
  "../../src/sqlserver/print/index",
] as const;

const mockFactories = () => {
  vi.doMock("../../src/sqlserver/grammar", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlserver/grammar")>();
    return { ...real, createSqlserverGrammar: counting("grammar", real.createSqlserverGrammar) };
  });
  vi.doMock("../../src/sqlserver/lexer", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlserver/lexer")>();
    return { ...real, createSqlserverLexer: counting("lexer", real.createSqlserverLexer) };
  });
  vi.doMock("../../src/sqlserver/print/index", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlserver/print/index")>();
    return { ...real, createSqlserverPrinter: counting("printer", real.createSqlserverPrinter) };
  });
};

describe("the SQL Server entries build nothing at import", () => {
  afterEach(() => {
    vi.resetModules();
    for (const path of MODULES) vi.doUnmock(path);
    for (const key of Object.keys(calls) as (keyof typeof calls)[]) calls[key] = 0;
  });

  it("builds each part on its first use", async () => {
    vi.resetModules();
    mockFactories();
    const { sqlserver } = await import("../../src/sqlserver/index");
    const { sqlserver: parser } = await import("../../src/sqlserver/parser");
    const off = sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"]);
    expect(parser.withMode(["QUOTED_IDENTIFIER_OFF"]).parse).toBe(off.parse);
    // Importing both entries and making the OFF objects built nothing.
    expect(calls).toEqual({ grammar: 0, lexer: 0, printer: 0 });

    // The tool lexer alone builds no grammar and no printer.
    void sqlserver.lexer.labels;
    void sqlserver.scriptLexer.labels;
    expect(calls.lexer).toBeGreaterThan(0);
    expect(calls).toMatchObject({ grammar: 0, printer: 0 });

    // Parsing builds the grammar once per setting (each object keeps its own), and no printer.
    sqlserver.parse("SELECT 1");
    sqlserver.diagnose("SELECT 1");
    parser.parse("SELECT 2");
    sqlserver.parseScript("SELECT 1\nGO");
    sqlserver.diagnoseScript("SELECT 1");
    expect(calls.grammar).toBe(1);
    expect(calls.printer).toBe(0);

    // Printing builds the printer.
    sqlserver.stringify(sqlserver.parse("SELECT 1"));
    sqlserver.stringifyScript([]);
    expect(calls.printer).toBeGreaterThan(0);

    // The OFF setting's grammar is built only when it is used.
    const before = calls.grammar;
    off.parse('SELECT "a"');
    expect(calls.grammar).toBe(before + 1);
  });
});
