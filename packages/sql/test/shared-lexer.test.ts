// The dialect-neutral lexer pieces in src/shared/lexer/, tested on their own.
// The PostgreSQL lexer's tests (postgres.test.ts, the parity goldens, the
// format tests) cover them as PostgreSQL uses them; these pin the contracts a
// second dialect will rely on.

import { createInputStream, ParseError, type Span, type Token, type TokenStream } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { collectComments, reportComments, skipBlockComment, withoutComments } from "../src/shared/lexer/comments";
import { type QuotedForm, readQuotedBody } from "../src/shared/lexer/quoted";

const span = (col: number): Span => ({ start: { row: 1, col }, end: { row: 1, col: col + 1 } });

const tokenStream = (tokens: Token<string>[]): TokenStream<string> => {
  let index = 0;
  return {
    next: () => tokens[index++] ?? null,
    peek: () => tokens[index] ?? null,
    eof: () => index >= tokens.length,
    croak: (message) => {
      throw new Error(message);
    },
    position: () => span(index).start,
  };
};
const token = (type: string, value: string, offset: number): Token<string> => ({
  type,
  value,
  position: span(offset),
});

describe("collectComments", () => {
  it("collects the comments reported while it runs, and returns the run's result", () => {
    const { result, comments, semicolons } = collectComments(() => {
      reportComments([span(1), span(2)]);
      return 42;
    });
    expect(result).toBe(42);
    expect(comments).toEqual([span(1), span(2)]);
    expect(semicolons).toEqual([]);
  });

  it("drops reports made outside any collection", () => {
    expect(() => reportComments([span(1)])).not.toThrow();
    expect(collectComments(() => 0).comments).toEqual([]);
  });

  it("nests: an inner collection takes its own reports and restores the outer one", () => {
    const outer = collectComments(() => {
      reportComments([span(1)]);
      const inner = collectComments(() => reportComments([span(2)]));
      reportComments([span(3)]);
      return inner.comments;
    });
    expect(outer.result).toEqual([span(2)]);
    expect(outer.comments).toEqual([span(1), span(3)]);
  });

  it("restores the outer collection when the inner run throws", () => {
    const outer = collectComments(() => {
      expect(() =>
        collectComments(() => {
          throw new Error("boom");
        }),
      ).toThrow("boom");
      reportComments([span(4)]);
    });
    expect(outer.comments).toEqual([span(4)]);
  });
});

describe("withoutComments", () => {
  const source = () =>
    tokenStream([
      token("comment", "-- a", 0),
      token("ident", "x", 1),
      token("comment", "/* b */", 2),
      token("comment", "/* c */", 3),
      token("punc", ";", 4),
      token("punc", ",", 5),
      token("comment", "-- d", 6),
    ]);

  it("skips every comment token, on peek as well as next", () => {
    const tokens = withoutComments(source());
    expect(tokens.peek()?.value).toBe("x");
    expect(tokens.next()?.value).toBe("x");
    expect(tokens.next()?.value).toBe(";");
    expect(tokens.next()?.value).toBe(",");
    expect(tokens.eof()).toBe(true);
    expect(tokens.next()).toBeNull();
  });

  it("reports each skipped comment once, and each `;` it hands out", () => {
    const { comments, semicolons } = collectComments(() => {
      const tokens = withoutComments(source());
      while (tokens.peek() !== null) {
        tokens.peek();
        tokens.next();
      }
    });
    expect(comments).toEqual([span(0), span(2), span(3), span(6)]);
    expect(semicolons).toEqual([span(4)]);
  });
});

describe("readQuotedBody", () => {
  const STRING: QuotedForm = { quote: "'", doubling: true, unterminated: "Unterminated string" };
  // Single-line inputs, so a position's column is its offset.
  const read = (input: string, form: QuotedForm) => {
    const stream = createInputStream(input);
    const body = readQuotedBody(stream, form, stream.position());
    return { ...body, rest: input.slice(stream.position().col) };
  };

  it("reads the body between the quotes, with a span over the body alone", () => {
    const body = read("'abc' tail", STRING);
    expect(body.value).toBe("abc");
    expect([body.start.col, body.end.col]).toEqual([1, 4]);
    expect(body.rest).toBe(" tail");
  });

  it("reads a doubled quote as one quote character when the form doubles", () => {
    expect(read("'it''s'", STRING).value).toBe("it's");
    expect(read("`a``b`", { quote: "`", doubling: true, unterminated: "x" }).value).toBe("a`b");
  });

  it("ends at the first closing quote when the form doesn't double", () => {
    const body = read("'1''0'", { ...STRING, doubling: false });
    expect(body.value).toBe("1");
    expect(body.rest).toBe("'0'");
  });

  it("goes on into the next piece while the continuation accepts", () => {
    // A continuation that joins `'a' + 'b'`: it consumes ` + '` and says yes.
    const continuation = (stream: ReturnType<typeof createInputStream>) => {
      if (stream.peek() !== " ") return false;
      for (const _ of " + '") stream.next();
      return true;
    };
    const body = read("'a' + 'b' + 'c'!", { ...STRING, continuation });
    expect(body.value).toBe("abc");
    expect(body.rest).toBe("!");
    expect(body.end.col).toBe(14);
  });

  it("reads a `[…]` body when the closing quote differs from the opener", () => {
    // SQL Server's bracketed names: the opener is skipped, `]` closes and `]]` is one `]`.
    const form: QuotedForm = { quote: "]", doubling: true, unterminated: "Unterminated quoted identifier" };
    const body = read("[a]]b] tail", form);
    expect(body.value).toBe("a]b");
    expect([body.start.col, body.end.col]).toEqual([1, 5]);
    expect(body.rest).toBe(" tail");
    expect(() => read("[ab", form)).toThrow("Unterminated quoted identifier");
  });

  it("croaks with the form's message when the input ends inside the body", () => {
    expect(() => read("'abc", STRING)).toThrow(ParseError);
    expect(() => read("'abc", STRING)).toThrow("Unterminated string");
  });
});

describe("skipBlockComment", () => {
  // Single-line inputs, the cursor starting just past the opener.
  const skip = (body: string) => {
    const stream = createInputStream(body);
    const pieces: string[] = [];
    const closed = skipBlockComment(stream, (text) => pieces.push(text));
    return { closed, pieces, rest: body.slice(stream.position().col) };
  };

  it("stops just past the matching `*/`, nesting at each `/*`", () => {
    const { closed, pieces, rest } = skip(" a /* b /* c */ */ d */ tail");
    expect(closed).toBe(true);
    expect(rest).toBe(" tail");
    // A nested opener or closer is one piece; the outermost closer isn't passed on.
    expect(pieces.join("")).toBe(" a /* b /* c */ */ d ");
    expect(pieces).toContain("/*");
    expect(pieces).toContain("*/");
  });

  it("returns false with the cursor at the end when the input ends inside the comment", () => {
    expect(skip(" a /* b */")).toMatchObject({ closed: false, rest: "" });
    expect(skip("")).toMatchObject({ closed: false, rest: "" });
  });

  it("takes an opener or closer as a pair, so `/*/` opens a level and its `/` closes nothing", () => {
    expect(skip("/*/ */ */!")).toMatchObject({ closed: true, rest: "!" });
    expect(skip("**/!")).toMatchObject({ closed: true, rest: "!" });
  });

  it("works without an onChar callback", () => {
    const stream = createInputStream("x /* y */ */z");
    expect(skipBlockComment(stream)).toBe(true);
    expect(stream.peek()).toBe("z");
  });
});
