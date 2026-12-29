// `layoutFor` at a finite width: a doc that fits on one line is printed by
// `flat`, without `render`; one that doesn't goes through `render`. Output
// equality is held by the shared-layout.<dialect>.test.ts sweeps and the
// random docs below; this file pins that the shortcut is taken, and that
// options `render` refuses are still refused where they used to be.
import * as print from "@parser-kit/core/print";
import { type Doc, group, ifBreak, indent, line, softline } from "@parser-kit/core/print";
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { postgres } from "../src/postgres/index";
import { layoutFor } from "../src/shared/print/layout";

vi.mock("@parser-kit/core/print", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@parser-kit/core/print")>();
  return { ...actual, render: vi.fn(actual.render) };
});

const render = vi.mocked(print.render);
beforeEach(() => {
  render.mockClear();
});

describe("layoutFor's one-line shortcut", () => {
  const fits = group(["SELECT", indent([line, "a,", line, "b"])]);

  it("prints a doc that fits without `render`, at a finite width as at width Infinity", () => {
    expect(layoutFor({ width: 80 })(fits)).toBe("SELECT a, b");
    expect(layoutFor(undefined)(fits)).toBe("SELECT a, b");
    expect(render).not.toHaveBeenCalled();
  });

  it("goes through `render` for a doc that doesn't fit", () => {
    expect(layoutFor({ width: 8 })(fits)).toBe("SELECT\n  a,\n  b");
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("prints a one-line statement without `render` at width 80", () => {
    expect(postgres.stringify(postgres.parse("select a from t"), { width: 80 })).toBe("SELECT a FROM t;");
    expect(render).not.toHaveBeenCalled();
  });
});

describe("an invalid indent", () => {
  const stmt = postgres.parse("select a from t");

  it("still throws at a finite width, as `render` did, for a statement that fits", () => {
    expect(() => postgres.stringify(stmt, { width: 80, indent: -1 })).toThrow(RangeError);
    expect(() => postgres.stringify(stmt, { width: 80, indent: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });

  it("doesn't throw where nothing is laid out, or at width Infinity", () => {
    expect(postgres.stringify([], { width: 80, indent: -1 })).toBe("");
    expect(postgres.stringify(stmt, { indent: -1 })).toBe("SELECT a FROM t;");
  });

  it("leaves the printer's own error first", () => {
    const bad = { kind: "nonsense" } as unknown as Parameters<typeof postgres.stringify>[0];
    let thrown: unknown;
    try {
      postgres.stringify(bad, { width: 80, indent: -1 });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(RangeError);
  });
});

// Random docs of every shape the builders make, beyond what the dialects build today.
const docs: fc.Arbitrary<Doc> = fc.letrec<{ doc: Doc }>((tie) => ({
  doc: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    fc.constantFrom<Doc>("a", "bb", "ccc", " ", "\t", "d\ne", "", line, softline),
    fc.array(tie("doc"), { maxLength: 4 }),
    tie("doc").map((d) => group(d)),
    tie("doc").map((d) => indent(d)),
    fc.tuple(tie("doc"), tie("doc")).map(([b, f]) => ifBreak(b, f)),
  ),
})).doc;

describe("layoutFor on random docs", () => {
  it("equals `render` at every width and indent", () => {
    fc.assert(
      fc.property(
        docs,
        fc.integer({ min: 0, max: 24 }),
        fc.constantFrom<number | string>(2, "\t"),
        (doc, width, unit) => {
          expect(layoutFor({ width, indent: unit })(doc)).toBe(print.render(doc, { width, indent: unit }));
        },
      ),
      { numRuns: 2000, seed: 20261229 },
    );
  });
});
