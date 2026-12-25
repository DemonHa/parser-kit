# @parser-kit/core recipes

Every block below is a complete module that the parser-kit repo type-checks and runs against the current source. A line ending in `// → value` states what the expression on that line evaluates to, and `// throws: message` the `ParseError` message it throws.

## Contents

- [A first grammar](#a-first-grammar)
- [A keyword-led language](#a-keyword-led-language)
- [Expressions with pratt](#expressions-with-pratt)
- [Error recovery with diagnose](#error-recovery-with-diagnose)
- [Testing a grammar](#testing-a-grammar)

## A first grammar

`key: number`, with the AST type read off the rule.

```ts
import { bindTokens, defineGrammar, defineLexer, field, type Infer, readers, seq, skip, stripSpans } from "@parser-kit/core";

const lexer = defineLexer({
  identifier: { type: "ident", start: /[a-z_]/i, part: /[a-z0-9_]/i, display: "an identifier" },
  punctuation: { type: "punc", tokens: [":"], display: "a symbol" },
  readers: [readers.number("num", { display: "a number" })],
});

const { token } = bindTokens<"ident" | "punc" | "num">();

const pair = seq(field("key", token("ident")), skip(token("punc", { values: [":"] })), field("value", token("num")));

type Pair = Infer<typeof pair>;
const grammar = defineGrammar({ lexer, root: pair });

const parsed: Pair = grammar.parse("answer: 42");
parsed.key.value; // → "answer"
stripSpans(parsed); // → { key: { type: "ident", value: "answer" }, value: { type: "num", value: "42" } }
grammar.parse("answer 42"); // throws: Expected ":" but found "42"
```

A token node's `value` is the source text as a string (numbers too). Convert it in a `.map()`.

## A keyword-led language

A tiny config language: `service name` / `port number` statements and `#` comments. The newline is lexed as punctuation (it isn't whitespace by default) and listed, with comments, as trivia *between* statements. Trivia may separate statements but isn't required to, so blank lines are fine and `service api port 80` is two statements too. Keywords get their own token type, and `defineExpression` builds the root loop, the top-level error message and the recovery points.

```ts
import { bindTokens, defineExpression, defineGrammar, defineLexer, field, readers, seq, stripSpans } from "@parser-kit/core";

type TT = "kw" | "ident" | "num" | "punc" | "comment";

const lexer = defineLexer({
  keywords: { type: "kw", words: ["service", "port"], caseInsensitive: true, display: "a keyword" },
  identifier: { type: "ident", start: /[a-z_]/i, part: /[a-z0-9_-]/i, display: "a name" },
  punctuation: { type: "punc", tokens: ["\n"], display: "a new line" },
  readers: [readers.lineComment("comment", "#"), readers.number("num", { decimal: false, display: "a number" })],
  whitespace: " \t\r", // "\r" too, so CRLF line ends work: the "\n" after it ends the statement
});

const { token } = bindTokens<TT>();
const name = token("ident").map((node) => node.value);
const number = token("num").map((node) => Number(node.value));

const service = defineExpression({
  keyword: { type: "kw", value: "service" } as const,
  type: "service",
  display: "service",
  rule: seq(field("name", name)),
});
const port = defineExpression({
  keyword: { type: "kw", value: "port" } as const,
  type: "port",
  display: "port",
  rule: seq(field("number", number)),
});

const config = defineGrammar({
  lexer,
  expressions: [service, port],
  trivia: { between: [{ type: "punc", value: "\n" }, { type: "comment" }] },
});

const ast = config.parse("# web tier\nservice api\n\nPORT 8080\n");
stripSpans(ast.program); // → [{ type: "service", name: "api" }, { type: "port", number: 8080 }]
config.parse("port http"); // throws: Expected a number but found "http"
config.parse("service api port 80").program.length; // → 2
config.parse("service api\r\nport 80\r\n").program.length; // → 2
```

`caseInsensitive` keywords keep the lowercase form, so `PORT` matches `value: "port"`.

## Expressions with pratt

A recursive rule needs one explicit `Rule<T, TT>` annotation, and `lazy()` breaks the forward reference to it. Higher `bp` binds tighter; `assoc: "right"` makes `^` right-associative.

```ts
import { bindTokens, defineGrammar, defineLexer, field, lazy, oneOf, pratt, type Rule, readers, seq, skip, type Span } from "@parser-kit/core";

type TT = "num" | "punc";
type Expr =
  | { kind: "num"; value: number; span: Span }
  | { kind: "neg"; operand: Expr; span: Span }
  | { kind: "bin"; op: string; left: Expr; right: Expr; span: Span };

const lexer = defineLexer({
  punctuation: { type: "punc", tokens: ["+", "-", "*", "/", "^", "(", ")"], display: "an operator" },
  readers: [readers.number("num", { display: "a number" })],
});
const { token } = bindTokens<TT>();
const punc = (value: string) => token("punc", { values: [value] });

const expression: Rule<Expr, TT> = lazy(() => expressionRule);
const number = token("num").map((node, span): Expr => ({ kind: "num", value: Number(node.value), span }));
const parens = seq(skip(punc("(")), field("inner", expression), skip(punc(")"))).map((value) => value.inner);

const binary = (ops: string[], bp: number, assoc?: "right") => ({
  ops,
  bp,
  type: "punc" as const,
  ...(assoc && { assoc }),
  map: (op: string, left: Expr, right: Expr, span: Span): Expr => ({ kind: "bin", op, left, right, span }),
});

const expressionRule: Rule<Expr, TT> = pratt<Expr, TT>({
  atom: oneOf(number, parens),
  prefix: [{ ops: ["-"], bp: 9, type: "punc", map: (_op, operand, span): Expr => ({ kind: "neg", operand, span }) }],
  infix: [binary(["+", "-"], 5), binary(["*", "/"], 7), binary(["^"], 11, "right")],
});

const evaluate = (e: Expr): number => {
  switch (e.kind) {
    case "num":
      return e.value;
    case "neg":
      return -evaluate(e.operand);
    case "bin": {
      const [a, b] = [evaluate(e.left), evaluate(e.right)];
      return e.op === "+" ? a + b : e.op === "-" ? a - b : e.op === "*" ? a * b : e.op === "/" ? a / b : a ** b;
    }
  }
};

const calc = defineGrammar({ lexer, root: expression });
evaluate(calc.parse("1 + 2 * 3")); // → 7
evaluate(calc.parse("2 ^ 3 ^ 2")); // → 512
evaluate(calc.parse("-(1 + 2) * 2")); // → -6
calc.parse("1 + * 2"); // throws: Expected a number or "(" but found "*"
```

For call, member and index postfixes, a ternary with `h.parseRhs`, non-associative comparisons and `when` guards, read the Pratt table in [examples/js-lite/grammar.ts](https://github.com/DemonHa/parser-kit/blob/main/examples/js-lite/grammar.ts).

## Error recovery with diagnose

`diagnose` skips to the next sync point after an error, keeps every statement it could read and never throws. With `defineExpression`, the sync points are the expression keywords; with a `root:` grammar, pass `recovery: { sync: [...] }`.

```ts
import { bindTokens, defineExpression, defineGrammar, defineLexer, field, readers, seq, skip } from "@parser-kit/core";

type TT = "kw" | "ident" | "num" | "punc";
const lexer = defineLexer({
  keywords: { type: "kw", words: ["let"], display: "a keyword" },
  identifier: { type: "ident", start: /[a-z]/, part: /[a-z0-9]/, display: "a name" },
  punctuation: { type: "punc", tokens: ["=", "\n"], display: "a symbol" },
  readers: [readers.number("num", { display: "a number" })],
  whitespace: " ",
});
const { token } = bindTokens<TT>();
const assignment = defineExpression({
  keyword: { type: "kw", value: "let" } as const,
  type: "let",
  rule: seq(field("name", token("ident")), skip(token("punc", { values: ["="] })), field("value", token("num"))),
});
const program = defineGrammar({ lexer, expressions: [assignment], trivia: { between: [{ type: "punc", value: "\n" }] } });

const { ast, errors } = program.diagnose("let a = 1\nlet = 2\nlet c = 3\n");
ast.program.map((statement) => statement.name.value); // → ["a", "c"]
errors.map((error) => error.message); // → ['Expected a name but found "=" (2:4)']
```

`error.msg` is the message alone; `error.message` adds `(row:col)`; `error.start` / `error.end` are positions with a 1-based row and a 0-based column.

## Testing a grammar

Run sub-rules on their own with `parseValue`, compare trees without spans, pin the lexer's tokens and the error text. In a vitest or jest file these become `expect(…).toEqual(…)`.

```ts
import { bindTokens, createInputStream, defineGrammar, defineLexer, delimited, ParseError, readers, stripSpans } from "@parser-kit/core";

type TT = "num" | "punc";
const lexer = defineLexer({
  punctuation: { type: "punc", tokens: ["[", "]", ","], display: "a symbol" },
  readers: [readers.number("num", { display: "a number" })],
});
const { token, match } = bindTokens<TT>();
const item = token("num").map((node) => Number(node.value));
const list = delimited(match("punc", "["), match("punc", "]"), match("punc", ","), item, { interleaved: true });
const grammar = defineGrammar({ lexer, root: list, strictDelimited: true });

// The rule level, spans stripped.
stripSpans(grammar.parseValue(item, "7")); // → 7
grammar.parse("[1, 2, 3]"); // → [1, 2, 3]

// The lexer level.
const tokens: string[] = [];
const stream = lexer.tokenize(createInputStream("[1,2]"));
for (let next = stream.next(); next; next = stream.next()) tokens.push(`${next.type}:${next.value}`);
tokens; // → ["punc:[", "num:1", "punc:,", "num:2", "punc:]"]

// The error contract.
grammar.parse("[1, 2"); // throws: Expected "]" but found end of input
let caught: unknown;
try {
  grammar.parse("[1 2]");
} catch (error) {
  caught = error;
}
caught instanceof ParseError && caught.start; // → { row: 1, col: 3 }
```
