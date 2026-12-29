// The dialect-neutral printer pieces in src/shared/print/, tested on their own.
// The PostgreSQL printer's tests cover them as PostgreSQL uses them (the
// stringify round trips also check `flat` against `render` over every printable
// statement); these pin what a second dialect will rely on and those tests
// can't reach.

import { type Doc, group, hardline, ifBreak, indent, line, render, softline } from "@parser-kit/core/print";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as entry from "../src/index";
import * as postgresEntry from "../src/postgres/index";
import { clause, firstChar, firstText, lastText, mayOpenWithParen, parenList, words } from "../src/shared/print/docs";
import { NotPrintableError } from "../src/shared/print/errors";
import { flat } from "../src/shared/print/flat";
import { layoutFor } from "../src/shared/print/layout";
import { type DefineFamily, defineFamily, handlersOf, type Shared } from "../src/shared/print/registry";

describe("flat", () => {
  it("prints a group's lines as spaces and its soft lines and ifBreaks flat", () => {
    expect(flat(group(["a", line, "b", softline, "c", ifBreak("X", "y"), indent([line, "d"])]))).toBe("a bcy d");
  });

  it("leaves to `render` what it would lay out broken", () => {
    expect(flat(group(["a", hardline, "b"]))).toBeNull();
    expect(flat(group(["a", line, "b"], { shouldBreak: true }))).toBeNull();
    expect(flat(["a", line, "b"])).toBeNull();
    expect(flat(["a", ifBreak("X", "y")])).toBeNull();
  });

  it("drops trailing spaces and tabs, as `render` does", () => {
    expect(flat(group(["a", line]))).toBe("a");
    expect(flat(["a \t"])).toBe("a");
    expect(flat([" \t "])).toBe("");
  });

  it("gives up once its untrimmed output is longer than `max`", () => {
    // The trailing space counts: `render`'s `fits` measures it too.
    expect(flat(group(["ab", line]), 3)).toBe("ab");
    expect(flat(group(["abc", line]), 3)).toBeNull();
    expect(flat(group(["abc", line, "d"]), 4)).toBeNull();
    expect(flat("", 0)).toBe("");
    expect(flat("a", Number.NaN)).toBeNull();
    expect(flat("a", -1)).toBeNull();
  });

  it("leaves to `render` an ifBreak before the first line of a later top-level group", () => {
    // `render` measures the second group in its break mode while deciding the first.
    const doc: Doc = [group(["a", softline, "b"]), group([ifBreak(",xxxxxxxxxxxx", ""), softline, "c"])];
    expect(flat(doc, 10)).toBeNull();
    // At width Infinity too (where `render` gives "abc" all the same).
    expect(flat(doc)).toBeNull();
    expect(layoutFor(undefined)(doc)).toBe("abc");
    // In the first group, or after a later group's first line, it doesn't matter.
    expect(
      flat([group([ifBreak("xxxxxxxxxxxx", ""), "a"]), group(["b", softline, ifBreak("xxxxxxxxxxxx", "")])], 10),
    ).toBe("ab");
  });
});

describe("doc helpers", () => {
  it("lay out lists and clauses flat when they fit, broken when they don't", () => {
    const list = parenList(["aaaa", "bbbb"]);
    expect(render(list, { width: 80 })).toBe("(aaaa, bbbb)");
    expect(render(list, { width: 6 })).toBe("(\n  aaaa,\n  bbbb\n)");
    expect(render(clause("WHERE", "x"), { width: 80 })).toBe("WHERE x");
    expect(render(clause("WHERE", "xxxxxxxx"), { width: 8 })).toBe("WHERE\n  xxxxxxxx");
  });

  it("`words` joins by spaces, leaving out empty parts", () => {
    expect(render(words("a", null, "", false, undefined, "b"), { width: 80 })).toBe("a b");
  });

  it("find the first and last text a doc prints", () => {
    const doc: Doc = ["", group(["", "(x", line, "y)"])];
    expect(firstText(doc)).toBe("(x");
    expect(firstChar(doc)).toBe("(");
    expect(lastText(doc)).toBe("y)");
    expect(firstText(group([line, "x"]))).toBe(" ");
    expect(firstChar([])).toBe("");
  });

  it("`mayOpenWithParen` follows both branches of an ifBreak", () => {
    expect(mayOpenWithParen(ifBreak("(a", "a"))).toBe(true);
    expect(mayOpenWithParen(ifBreak("a", "(a"))).toBe(true);
    expect(firstChar(ifBreak("(a", "a"))).toBe("a");
    expect(mayOpenWithParen(["", "a", "("])).toBe(false);
  });
});

describe("NotPrintableError", () => {
  it("is the class the package exports, from the root and from ./postgres", () => {
    expect(NotPrintableError).toBe(entry.NotPrintableError);
    expect(NotPrintableError).toBe(postgresEntry.NotPrintableError);
  });
});

describe("families", () => {
  type Node = { kind: "a"; x: number } | { kind: "b" } | { kind: "c" };
  const define = defineFamily as DefineFamily<Node>;

  it("prints a family's kinds through its handlers and throws NotPrintableError for its pending ones", () => {
    const family = define("toy", { a: (node) => `a${node.x}` }, ["b"] as const);
    const handlers = handlersOf(family);
    expect(handlers.a({ kind: "a", x: 1 }, () => "")).toBe("a1");
    expect(() => handlers.b({ kind: "b" })).toThrow(NotPrintableError);
    expect(() => handlers.b({ kind: "b" })).toThrow('A "b" statement is not yet printable');
  });

  it("types a handler's node from its key, and rejects keys that are no kind", () => {
    define("toy", { a: (node) => String(node.x) }, []);
    // @ts-expect-error: "d" is no kind of Node.
    define("toy", { d: () => "" }, []);
    // @ts-expect-error: a kind both printed and pending.
    define("toy", { a: () => "" }, ["a"]);
  });

  it("finds the kinds two families share", () => {
    const one = define("one", { a: () => "" }, ["b"] as const);
    const two = define("two", { c: () => "" }, [] as const);
    const three = define("three", { b: () => "" }, [] as const);
    expectTypeOf<Shared<[typeof one, typeof two]>>().toEqualTypeOf<never>();
    expectTypeOf<Shared<[typeof one, typeof two, typeof three]>>().toEqualTypeOf<"b">();
  });
});

describe("layoutFor", () => {
  const doc = group(["SELECT", indent([line, "a,", line, "b"])]);

  // At width Infinity `flat` and `render` print the same text (stringify.test.ts
  // checks that over every printable statement), so which one ran isn't
  // observable here; these pin the output.
  it("prints one line at width Infinity, the default", () => {
    expect(layoutFor(undefined)(doc)).toBe("SELECT a, b");
    expect(layoutFor({ width: Number.POSITIVE_INFINITY })(doc)).toBe("SELECT a, b");
  });

  it("goes through `render` for a doc `flat` declines, at width Infinity", () => {
    expect(layoutFor(undefined)(["a", hardline, "b"])).toBe("a\nb");
  });

  it("lays out to a number width with the indent given", () => {
    expect(layoutFor({ width: 8 })(doc)).toBe("SELECT\n  a,\n  b");
    expect(layoutFor({ width: 8, indent: "\t" })(doc)).toBe("SELECT\n\ta,\n\tb");
    expect(layoutFor({ width: 8, indent: 4 })(doc)).toBe("SELECT\n    a,\n    b");
  });

  // The one-line shortcut at a finite width must print what `render` prints.
  it.each([
    [
      "an ifBreak before a later group's first line",
      [group(["a", softline, "b"]), group([ifBreak(",xxxxxxxxxxxx", ""), softline, "c"])],
    ],
    [
      "an ifBreak in the first group",
      [group([ifBreak(",xxxxxxxxxxxx", ""), "a", softline, "b"]), group(["c", softline, "d"])],
    ],
    ["a newline inside text", [group(["aaaa\nbb", line, "c"]), group(["d", line, "e"])]],
    ["text between top-level groups", [group(["a", line, "b"]), " x ", group(["c", line, "d"]), " "]],
  ] as [string, Doc][])("equals `render` at every width on %s", (_, d) => {
    for (let width = 0; width <= 20; width++) {
      for (const indent of [2, "\t"]) expect(layoutFor({ width, indent })(d)).toBe(render(d, { width, indent }));
    }
  });
});
