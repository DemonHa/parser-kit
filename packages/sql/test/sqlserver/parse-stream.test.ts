// The parse streams the SQL Server grammar reads (lexer.ts's `parseTokens`,
// script.ts's `ScriptStream`): tokens carry their spelling (`raw`) and batch
// (`origin`) as fields; the one-batch roots lex core's own input stream, with
// the text handed over whole (`withText`), and must read exactly what the
// fallback (the text sliced into a second input stream) reads; a QUOTED_IDENTIFIER
// switch applies through that path as through the script root; a finished
// parse's stream is unreachable from its tokens; and the name checks' ASCII
// tables answer as the regexes they stand in for.

import { createInputStream, makeRule, ParseError, type Token } from "@parser-kit/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { collectComments } from "../../src/shared/lexer/comments";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import {
  createSqlserverLexer,
  isLetter,
  isNamePart,
  labelName,
  rawName,
  type SqlserverTokenType,
} from "../../src/sqlserver/lexer";
import { batchOf, ScriptStream, scriptLexer, switchQuotedIdentifier, withText } from "../../src/sqlserver/script";
import { SQLSERVER_BATTERY } from "../sqlserver-coverage";
import { LEXER_CASES } from "./lexer-cases";
import { MALFORMED_SCRIPT_STATEMENTS, SCRIPT_CASES } from "./script-corpus";

type Tok = Token<SqlserverTokenType>;

const grammar = createSqlserverGrammar();
const grammarOff = createSqlserverGrammar(["QUOTED_IDENTIFIER_OFF"]);

/** Every token a stream hands out (with its fields), its reported comments, and the error that ends it, if any. */
const drain = (stream: { next: () => Tok | null }) =>
  collectComments(() => {
    const tokens: unknown[] = [];
    try {
      for (let token = stream.next(); token !== null; token = stream.next()) {
        tokens.push({ type: token.type, value: token.value, raw: rawName(token), position: token.position });
      }
      return { tokens, error: null };
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      return { tokens, error: { message: error.message, start: error.start, end: error.end } };
    }
  });

/** The one-batch stream over `text` both ways: lexing core's input stream (the roots' path), and the fallback. */
const bothWays = (text: string, quotedIdentifier: boolean) => ({
  direct: drain(new ScriptStream(text, quotedIdentifier, true, createInputStream(text))),
  fallback: drain(new ScriptStream(text, quotedIdentifier, true)),
});

const tokensOf = (stream: { next: () => Tok | null }): Tok[] => {
  const out: Tok[] = [];
  for (let token = stream.next(); token !== null; token = stream.next()) out.push(token);
  return out;
};

describe("parse tokens", () => {
  it("fold bare names' ASCII letters and keep the spelling", () => {
    const tokens = tokensOf(new ScriptStream("SELECT ÉCOLE, $ACTION, [MixedCase], 'ABC', N'XY' FROM Tbl", true, true));
    const pick = (raw: string) => tokens.find((token) => rawName(token) === raw)!;
    expect(pick("SELECT").value).toBe("select");
    expect(pick("ÉCOLE").value).toBe("École");
    expect(pick("$ACTION")).toMatchObject({ type: "dollar", value: "$action" });
    expect(pick("MixedCase")).toMatchObject({ type: "qident", value: "MixedCase" });
    expect(pick("ABC")).toMatchObject({ type: "string", value: "ABC" });
    expect(pick("XY")).toMatchObject({ type: "nstring", value: "XY" });
    expect(pick("Tbl").value).toBe("tbl");
  });

  it("keep a label's spelling", () => {
    const [label] = tokensOf(new ScriptStream("MyLabel: PRINT 1", true, true));
    expect(label).toMatchObject({ type: "label", value: "mylabel:" });
    expect(labelName(label!)).toBe("mylabel");
    expect(labelName(label!, true)).toBe("MyLabel");
  });

  it("give the parse lexer's tokens the same fields", () => {
    const tokens = tokensOf(
      createSqlserverLexer({ quotedIdentifier: true }).parseLexer.tokenize(createInputStream("Abc [Def]")),
    );
    expect(tokens.map((token) => [token.value, rawName(token)])).toEqual([
      ["abc", "Abc"],
      ["Def", "Def"],
    ]);
    expect(batchOf(tokens[0]!)).toBeUndefined();
  });

  it("are one object for a token's peeks and its next", () => {
    const stream = new ScriptStream("SELECT a /* c */ , B FROM t -- x\nGO\nSELECT 2", true, false);
    for (;;) {
      const peeked = stream.peek();
      expect(stream.peek()).toBe(peeked);
      const read = stream.next();
      expect(read).toBe(peeked);
      if (read === null) {
        if (stream.current === null) break;
        stream.advance();
      }
    }
  });
});

describe("batches", () => {
  it("are one object per batch, also across a QUOTED_IDENTIFIER switch inside one", () => {
    const stream = new ScriptStream('SELECT 1 SET QUOTED_IDENTIFIER OFF SELECT "a"\nGO\nSELECT 2', true, false);
    const first: Tok[] = [];
    for (let token = stream.next(); token !== null; token = stream.next()) {
      first.push(token);
      if (token.value === "off") switchQuotedIdentifier(token, false);
    }
    expect(first.at(-1)).toMatchObject({ type: "string", value: "a" });
    expect(new Set(first.map(batchOf)).size).toBe(1);
    stream.advance();
    const second = tokensOf(stream);
    expect(new Set(second.map(batchOf)).size).toBe(1);
    expect(batchOf(second[0]!)).not.toBe(batchOf(first[0]!));
  });

  it("move a later batch's tokens, comments and errors into the script's coordinates", () => {
    const { result, comments } = collectComments(() => grammar.script.diagnose("SELECT 1\nGO\n  SELECT /*c*/ 2"));
    expect(result.errors).toEqual([]);
    expect(comments).toEqual([{ start: { row: 3, col: 9 }, end: { row: 3, col: 14 } }]);
    expect(result.ast[1]!.statements[0]!.span).toEqual({ start: { row: 3, col: 2 }, end: { row: 3, col: 16 } });
    const error = grammar.script.diagnose("SELECT 1\nGO\n  SELECT 'x").errors[0]!;
    expect([error.message, error.start]).toEqual(["Unterminated string (3:9)", { row: 3, col: 9 }]);
  });
});

describe("the one-batch roots' direct path", () => {
  const texts = [
    ...SQLSERVER_BATTERY.map((row) => row.sql),
    ...LEXER_CASES,
    ...SCRIPT_CASES,
    ...MALFORMED_SCRIPT_STATEMENTS,
    "",
    "  \n",
    "SELECT 'unterminated",
    "SELECT /* unclosed",
    "SELECT [x",
  ];

  for (const quotedIdentifier of [true, false]) {
    it(`reads what the fallback reads (QUOTED_IDENTIFIER ${quotedIdentifier ? "ON" : "OFF"})`, () => {
      for (const text of texts) {
        const { direct, fallback } = bothWays(text, quotedIdentifier);
        expect(direct, text).toEqual(fallback);
      }
    });

    it(`reads what the fallback reads on generated text (QUOTED_IDENTIFIER ${quotedIdentifier ? "ON" : "OFF"})`, () => {
      const piece = fc.constantFrom(
        "SELECT",
        "Abc",
        "ÉCOLE",
        "$ACTION",
        "lbl:",
        "@v",
        "@@ROWCOUNT",
        "#t",
        "[x]",
        "[a]]b]",
        '"q"',
        "'s'",
        "N'n'",
        "'a''b'",
        "$5",
        "£ -3.5",
        "0x1F",
        "1e+",
        ".5",
        "--c\n",
        "/* a /* b */ */",
        "\n",
        "\r\n",
        " ",
        "\t",
        "(",
        ")",
        ",",
        ";",
        ".",
        "::",
        "!=",
        "<>",
        "GO",
        "go 2",
        "'open",
        "[open",
        "/* open",
        "\\\n",
      );
      fc.assert(
        fc.property(fc.array(piece, { maxLength: 24 }), (pieces) => {
          const text = pieces.join("");
          const { direct, fallback } = bothWays(text, quotedIdentifier);
          expect(direct).toEqual(fallback);
        }),
        { numRuns: 300 },
      );
    });
  }

  it("falls back to reading the input when no text is handed over", () => {
    const stream = scriptLexer(true, true).tokenize(createInputStream("SELECT Ab"));
    expect(tokensOf(stream).map(rawName)).toEqual(["SELECT", "Ab"]);
  });

  it("leaves an outer parse's stream alone when a parse runs inside it, and closes it after", () => {
    const text = "SELECT a, b";
    let first: Tok | null = null;
    withText(text, () => {
      const stream = scriptLexer(true, true).tokenize(createInputStream(text));
      first = stream.next();
      expect(first?.value).toBe("select");
      expect(grammar.statements.parse("SELECT 2")).toHaveLength(1);
      expect(tokensOf(stream).map((token) => token.value)).toEqual(["a", ",", "b"]);
      expect((batchOf(first) as { stream: unknown }).stream).toBeInstanceOf(ScriptStream);
    });
    expect((batchOf(first) as { stream: unknown }).stream).toBeNull();
  });
});

describe("the QUOTED_IDENTIFIER switch through the one-batch roots", () => {
  // What the script root reads for the same text as one batch: the reference.
  const sameAsScript = (g: typeof grammar, text: string) => {
    const viaScript = g.script.diagnose(text);
    const viaStatements = g.statements.diagnose(text);
    expect(viaStatements.ast).toEqual(viaScript.ast[0]?.statements ?? []);
    expect(viaStatements.errors.map((e) => [e.message, e.start, e.end])).toEqual(
      viaScript.errors.map((e) => [e.message, e.start, e.end]),
    );
    return viaStatements;
  };

  it("switches OFF, so a double-quoted text after the SET is a string", () => {
    const { ast, errors } = sameAsScript(grammar, 'SET QUOTED_IDENTIFIER OFF; SELECT "a"');
    expect(errors).toEqual([]);
    expect(JSON.stringify(ast)).toContain('"kind":"string","value":"a"');
    expect(grammar.statement.parse("SET QUOTED_IDENTIFIER OFF")).toMatchObject({ kind: "setOnOff" });
  });

  it("switches ON through ANSI_DEFAULTS under OFF", () => {
    const { ast, errors } = sameAsScript(grammarOff, 'SET ANSI_DEFAULTS ON; SELECT "a"');
    expect(errors).toEqual([]);
    expect(JSON.stringify(ast)).not.toContain('"kind":"string"');
  });

  it("refuses a SET whose following text was already read", () => {
    const { errors } = sameAsScript(grammar, 'SELECT TOP ((1\nSET QUOTED_IDENTIFIER OFF\nSELECT "x"');
    expect(errors.map((e) => e.message)).toEqual([
      'Expected ")" but found "set" (2:0)',
      "The text after this SET was read before its QUOTED_IDENTIFIER setting took effect (2:22)",
    ]);
  });

  it("moves positions after a switch: columns on the SET's row, rows after it", () => {
    const text = 'SELECT 1\nSET QUOTED_IDENTIFIER OFF SELECT "a"\n  , x';
    const { ast, errors } = sameAsScript(grammar, text);
    expect(errors).toEqual([]);
    const json = JSON.stringify(ast);
    // `"a"` after `SET QUOTED_IDENTIFIER OFF SELECT ` (33 columns) on row 2; `x` on row 3.
    expect(json).toContain('"kind":"string","value":"a","span":{"start":{"row":2,"col":33},"end":{"row":2,"col":36}}');
    expect(json).toContain('{"start":{"row":3,"col":4},"end":{"row":3,"col":5}}');
    expect(grammar.statements.parse(text)).toEqual(ast);
  });

  it("reports errors after a switch where they stand", () => {
    const sameRow = sameAsScript(grammar, 'SELECT 1\nSET QUOTED_IDENTIFIER OFF SELECT "a" )');
    expect(sameRow.errors.map((e) => e.start)).toEqual([{ row: 2, col: 37 }]);
    const laterRow = sameAsScript(grammar, 'SELECT 1\nSET QUOTED_IDENTIFIER OFF SELECT "a"\n  , )');
    expect(laterRow.errors.map((e) => e.start)).toEqual([{ row: 3, col: 4 }]);
    const lexical = sameAsScript(grammar, "SELECT 1\nSET QUOTED_IDENTIFIER OFF SELECT 1\n  , 'x");
    expect(lexical.errors.map((e) => e.start)).toEqual([{ row: 3, col: 4 }]);
  });
});

describe("a finished parse", () => {
  /** Whether anything reachable from `value` is a ScriptStream. */
  const reachesStream = (value: unknown): boolean => {
    const seen = new Set<unknown>();
    const walk = (v: unknown): boolean => {
      if (v === null || typeof v !== "object" || seen.has(v)) return false;
      seen.add(v);
      if (v instanceof ScriptStream) return true;
      return Object.values(v).some(walk);
    };
    return walk(value);
  };

  it("keeps no stream in its result", () => {
    for (const text of [...SCRIPT_CASES, ...MALFORMED_SCRIPT_STATEMENTS.slice(0, 20)]) {
      expect(reachesStream(grammar.statements.diagnose(text)), text).toBe(false);
      expect(reachesStream(grammar.script.diagnose(text)), text).toBe(false);
    }
    expect(reachesStream(grammar.statements.parse("SELECT a FROM t; SET NOCOUNT ON"))).toBe(false);
  });

  it("leaves its tokens their batch and nothing more", () => {
    let kept: Tok | null = null;
    const keep = makeRule<null, SqlserverTokenType>({
      parse: (ctx) => {
        kept = ctx.next();
        while (!ctx.eof()) ctx.next();
        return null;
      },
      first: () => [],
      expected: () => "anything",
    });
    grammar.statements.parseValue(keep, "SET QUOTED_IDENTIFIER OFF");
    const token = kept as unknown as Tok;
    const batch = batchOf(token) as { stream: unknown };
    expect(batch).toBeDefined();
    expect(batch.stream).toBeNull();
    expect(() => switchQuotedIdentifier(token, false)).not.toThrow();
    expect(reachesStream(token)).toBe(false);

    let direct: Tok | null = null;
    withText("SELECT 1", () => {
      direct = scriptLexer(true, true).tokenize(createInputStream("SELECT 1")).next();
      expect((batchOf(direct) as { stream: unknown }).stream).toBeInstanceOf(ScriptStream);
    });
    expect(reachesStream(direct)).toBe(false);
  });
});

describe("the name checks' ASCII tables", () => {
  // `main`'s regex-only checks, verbatim.
  const letterRegex = (char: string) => /^[\p{L}\p{Nl}_\uff3f]$/u.test(char);
  const namePartRegex = (char: string) =>
    char !== "\u00ad" && char !== "\u200b" && /^[\p{L}\p{Nl}\p{M}\p{Nd}\p{Pc}\p{Cf}\uff3f@$#]$/u.test(char);

  it("answer as the regexes for every UTF-16 code unit and the empty string", () => {
    const differs: number[] = [];
    for (let code = 0; code <= 0xffff; code++) {
      const char = String.fromCharCode(code);
      if (isLetter(char) !== letterRegex(char) || isNamePart(char) !== namePartRegex(char)) differs.push(code);
    }
    expect(differs).toEqual([]);
    expect([isLetter(""), isNamePart("")]).toEqual([letterRegex(""), namePartRegex("")]);
  });
});
