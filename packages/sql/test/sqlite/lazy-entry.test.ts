import { afterEach, describe, expect, it, vi } from "vitest";

// Importing `@parser-kit/sql/sqlite` (or `/sqlite/parser`) builds nothing: the
// grammar, the lexers and the printer are built when a method is first called,
// and once. Each factory is wrapped in a call counter, and the entry is
// imported into a fresh module graph. The esbuild check in
// scripts/verify-packages.sh pins only the published `sideEffects` flag; this
// pins what the modules do at import.

const calls = { grammar: 0, lexer: 0, printer: 0 };

const counting =
  <A extends unknown[], R>(name: keyof typeof calls, f: (...args: A) => R) =>
  (...args: A): R => {
    calls[name]++;
    return f(...args);
  };

const MODULES = ["../../src/sqlite/grammar", "../../src/sqlite/lexer", "../../src/sqlite/print/index"] as const;

const mockFactories = () => {
  vi.doMock("../../src/sqlite/grammar", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlite/grammar")>();
    return { ...real, createSqliteGrammar: counting("grammar", real.createSqliteGrammar) };
  });
  vi.doMock("../../src/sqlite/lexer", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlite/lexer")>();
    return { ...real, createSqliteLexer: counting("lexer", real.createSqliteLexer) };
  });
  vi.doMock("../../src/sqlite/print/index", async (importOriginal) => {
    const real = await importOriginal<typeof import("../../src/sqlite/print/index")>();
    return { ...real, createSqlitePrinter: counting("printer", real.createSqlitePrinter) };
  });
};

describe("the SQLite entries build nothing at import", () => {
  afterEach(() => {
    vi.resetModules();
    for (const path of MODULES) vi.doUnmock(path);
    for (const key of Object.keys(calls) as (keyof typeof calls)[]) calls[key] = 0;
  });

  it("builds each part on its first use", async () => {
    vi.resetModules();
    mockFactories();
    const { sqlite } = await import("../../src/sqlite/index");
    const { sqlite: parser } = await import("../../src/sqlite/parser");
    expect(parser.parse).toBe(sqlite.parse);
    // Importing both entries built nothing.
    expect(calls).toEqual({ grammar: 0, lexer: 0, printer: 0 });

    // `complete` needs none of them.
    expect(sqlite.complete("select 1;")).toBe(true);
    expect(calls).toEqual({ grammar: 0, lexer: 0, printer: 0 });

    // The tool lexer alone builds only the lexers.
    void sqlite.lexer.labels;
    expect(calls).toEqual({ grammar: 0, lexer: 1, printer: 0 });

    // Parsing builds the grammar, and no printer.
    sqlite.parse("SELECT 1");
    sqlite.diagnose("SELECT 1");
    parser.parseScript("SELECT 2;");
    expect(calls.grammar).toBeGreaterThan(0);
    expect(calls.printer).toBe(0);

    // Printing builds the printer.
    sqlite.stringify(sqlite.parse("SELECT 1"));
    sqlite.stringifyScript([]);
    expect(calls.printer).toBeGreaterThan(0);
  });
});
