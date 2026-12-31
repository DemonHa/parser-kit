import { afterEach, describe, expect, it, vi } from "vitest";

// Importing `@parser-kit/prisma` builds nothing: the lexer and the grammar are built on first use, and
// once. core's `defineLexer` and `defineGrammar` are wrapped in call counters, and the entry is
// imported into a fresh module graph. (The ship slice adds the esbuild check of a bare import to
// scripts/verify-packages.sh; this pins what the modules do at import.)

const calls = { lexer: 0, grammar: 0 };

describe("the entry builds nothing at import", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@parser-kit/core");
    calls.lexer = 0;
    calls.grammar = 0;
  });

  it("builds the lexer and the grammar on first use, once each", async () => {
    vi.resetModules();
    vi.doMock("@parser-kit/core", async (importOriginal) => {
      const real = await importOriginal<typeof import("@parser-kit/core")>();
      return {
        ...real,
        defineLexer: ((...args: Parameters<typeof real.defineLexer>) => {
          calls.lexer++;
          return real.defineLexer(...args);
        }) as typeof real.defineLexer,
        defineGrammar: ((...args: Parameters<typeof real.defineGrammar>) => {
          calls.grammar++;
          return (real.defineGrammar as (...a: unknown[]) => unknown)(...args);
        }) as typeof real.defineGrammar,
      };
    });
    const { prismaSchema, prismaLexer } = await import("../src/index");
    expect(calls).toEqual({ lexer: 0, grammar: 0 });

    void prismaLexer.labels;
    expect(calls).toEqual({ lexer: 1, grammar: 0 });

    prismaSchema.parse("generator g {\n}");
    prismaSchema.diagnose("x");
    prismaSchema.parseFiles([{ path: "a.prisma", text: "generator g {\n}" }]);
    prismaSchema.diagnoseFiles([{ path: "a.prisma", text: "x" }]);
    expect(calls).toEqual({ lexer: 1, grammar: 1 });
  });

  it("builds nothing when the resolve entry is imported", async () => {
    vi.resetModules();
    vi.doMock("@parser-kit/core", async (importOriginal) => {
      const real = await importOriginal<typeof import("@parser-kit/core")>();
      return {
        ...real,
        defineLexer: ((...args: Parameters<typeof real.defineLexer>) => {
          calls.lexer++;
          return real.defineLexer(...args);
        }) as typeof real.defineLexer,
        defineGrammar: ((...args: Parameters<typeof real.defineGrammar>) => {
          calls.grammar++;
          return (real.defineGrammar as (...a: unknown[]) => unknown)(...args);
        }) as typeof real.defineGrammar,
      };
    });
    await import("../src/resolve/index");
    expect(calls).toEqual({ lexer: 0, grammar: 0 });
  });
});
