import { afterEach, describe, expect, it, vi } from "vitest";

// Importing `@parser-kit/sql/mysql` (or `/mysql/parser`) builds nothing: the
// grammar, script reader, lexers and printer of a mode set are built when one
// of its methods is first called, and once. Each factory is wrapped in a call
// counter, and the entry is imported into a fresh module graph.

const calls = { grammar: 0, script: 0, scriptLexer: 0, lexer: 0, printer: 0 };

const counting =
  <A extends unknown[], R>(name: keyof typeof calls, f: (...args: A) => R) =>
  (...args: A): R => {
    calls[name]++;
    return f(...args);
  };

const mockFactories = () => {
  vi.doMock("../../src/mysql/grammar", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/mysql/grammar")>();
    return { ...real, createMysqlGrammar: counting("grammar", real.createMysqlGrammar) };
  });
  vi.doMock("../../src/mysql/script", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/mysql/script")>();
    return {
      ...real,
      createMysqlScript: counting("script", real.createMysqlScript),
      createMysqlScriptLexer: counting("scriptLexer", real.createMysqlScriptLexer),
    };
  });
  vi.doMock("../../src/mysql/lexer", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/mysql/lexer")>();
    return { ...real, createMysqlLexer: counting("lexer", real.createMysqlLexer) };
  });
  vi.doMock("../../src/mysql/print/index", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/mysql/print/index")>();
    return { ...real, createMysqlPrinter: counting("printer", real.createMysqlPrinter) };
  });
};

describe("the MySQL entries build nothing at import", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("../../src/mysql/grammar");
    vi.doUnmock("../../src/mysql/script");
    vi.doUnmock("../../src/mysql/lexer");
    vi.doUnmock("../../src/mysql/print/index");
    for (const key of Object.keys(calls) as (keyof typeof calls)[]) calls[key] = 0;
  });

  it("builds each part on its first use, once", async () => {
    vi.resetModules();
    mockFactories();
    const { mysql } = await import("../../src/mysql/index");
    const { mysql: parser } = await import("../../src/mysql/parser");
    const ansi = mysql.withMode(["ANSI_QUOTES"]);
    expect(parser.withMode(["ANSI_QUOTES"]).parse).toBe(ansi.parse);
    // Importing both entries and making a second mode set's objects built nothing.
    expect(calls).toEqual({ grammar: 0, script: 0, scriptLexer: 0, lexer: 0, printer: 0 });

    // The tool lexer alone builds only a lexer.
    void mysql.lexer.labels;
    expect(calls).toEqual({ grammar: 0, script: 0, scriptLexer: 0, lexer: 1, printer: 0 });
    void mysql.scriptLexer.labels;
    expect(calls.scriptLexer).toBe(1);

    // Parsing builds the grammar once, and no printer.
    mysql.parse("SELECT 1");
    mysql.diagnose("SELECT 1");
    parser.parse("SELECT 2");
    expect(calls.grammar).toBe(1);
    expect(calls.script).toBe(0);
    expect(calls.printer).toBe(0);

    // Scripts build the script reader once (which reuses the grammar, memoised).
    mysql.parseScript("SELECT 1;");
    mysql.diagnoseScript("SELECT 1;");
    expect(calls.script).toBe(1);
    expect(calls.printer).toBe(0);

    // Printing builds the printer once.
    mysql.stringify(mysql.parse("SELECT 1"));
    mysql.format("SELECT 1");
    mysql.stringifyScript([]);
    expect(calls.printer).toBe(1);

    // The other mode set is built only when it is used.
    const before = calls.grammar;
    ansi.parse('SELECT "a"');
    expect(calls.grammar).toBe(before + 1);
  });
});
