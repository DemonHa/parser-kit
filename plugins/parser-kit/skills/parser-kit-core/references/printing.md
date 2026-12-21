# Printing an AST: @parser-kit/core/print

The opt-in `@parser-kit/core/print` entry goes the other way, AST → text. It holds:

- a prettier-style document IR and a renderer that lays a document out for a line width;
- typed, exhaustive printers (`definePrinter`);
- parentheses derived from the same Pratt table the parser uses (`precedence`);
- a quoting policy for names and strings (`quoting`).

It is about 3 KB min+gz, and nothing in the parsing API imports it. Its test helper, `fieldCoverage`, lives in `@parser-kit/core/print/testing` so it never reaches a printer's bundle.

The full reference is the "Printing" section of `node_modules/@parser-kit/core/README.md` ([on GitHub](https://github.com/DemonHa/parser-kit/blob/main/packages/core/README.md#printing-parser-kitcoreprint)). Read it before writing a printer: it states the exact layout rules. A complete printer built this way is `@parser-kit/sql`'s (`postgres.stringify`); its source is in `node_modules/@parser-kit/sql/src/postgres/print/`.

Rules that matter:

- **Build docs, not strings.** A `Doc` is a string, an array of docs (concatenation), or a command (`group`, `indent`, `line`, `softline`, `hardline`, `ifBreak`). The helpers `nbsp` (an unbreakable space), `join`, `block` and `list` build docs from those. Every builder is on the `doc` namespace and is also a named export.
- **`render(doc, { width, indent })`.** It lays the doc out for the width (default 80). `width: Infinity` is the fast path for one-line output. A `line` outside every `group` always breaks, so wrap a doc in `group()` to keep it on one line.
- **One printer per discriminated union.** `definePrinter<T>()(key, handlers)` needs a handler for every variant, so a missing one is a compile error. Recurse through the `print` argument, not the printer's name, so `extendPrinter(base, overrides)` applies its overrides all the way down.
- **Spans are optional.** Take `T` as `Printable<Ast>`, which makes every `span` optional, so hand-built trees print too. Printers never read spans.
- **Parentheses come from the Pratt table, not by hand.** Pull the operator groups out of the `pratt()` call so the parser and `precedence(table, { key, print })` share them. `prec.child(parent, child, side)` wraps the child only when the parser needs it.
  - `key` maps a node to its table entry: the operator for an `ops` group, `{ prefix: op }` for a prefix operator, `null` for an atom.
  - Optional `nodes` / `rhs` fields on Pratt groups are printer metadata (`PrattPrintMeta`).
  - The README also covers context tables (`Context`), `PrecedenceKey`, `Side` and `prec.operand`.
- **Quote from the value.** `quoting(rules)` returns `(text, mode?, wasQuoted?) => string`, deciding bare or quoted from the grammar's lexical rules (`QuotingRules`: `quote`, `close`, `escape`, `start`, `part`, `reserved`, `fold`). The modes (`QuoteMode`) are `"minimal"`, `"always"` and `"preserve-if-valid"`.
- **Prove fields aren't dropped.** Exhaustive handlers prove every variant prints, not that every field does. `fieldCoverage({ key })` tracks what a printer read over a corpus, and `report()` lists unprinted variants and unread fields.

## A printer with parentheses from the Pratt table

```ts
import { bindTokens, defineGrammar, defineLexer, field, lazy, oneOf, type PrattDef, pratt, type Rule, readers, seq, skip, type Span } from "@parser-kit/core";
import { type Doc, definePrinter, group, indent, line, type NodePrinter, type Printable, precedence, render } from "@parser-kit/core/print";

type TT = "num" | "punc";
type Expr =
  | { kind: "num"; value: number; span: Span }
  | { kind: "neg"; operand: Expr; span: Span }
  | { kind: "bin"; op: string; left: Expr; right: Expr; span: Span };

const lexer = defineLexer({
  punctuation: { type: "punc", tokens: ["+", "-", "*", "/", "(", ")"], display: "an operator" },
  readers: [readers.number("num", { display: "a number" })],
});
const { token } = bindTokens<TT>();
const punc = (value: string) => token("punc", { values: [value] });
const expression: Rule<Expr, TT> = lazy(() => expressionRule);
const number = token("num").map((node, span): Expr => ({ kind: "num", value: Number(node.value), span }));
const parens = seq(skip(punc("(")), field("inner", expression), skip(punc(")"))).map((value) => value.inner);
const bin = (op: string, left: Expr, right: Expr, span: Span): Expr => ({ kind: "bin", op, left, right, span });

// The operator table, shared by the parser and the printer.
const table: Omit<PrattDef<Expr, TT>, "atom"> = {
  prefix: [{ ops: ["-"], bp: 9, type: "punc", map: (_op, operand, span): Expr => ({ kind: "neg", operand, span }) }],
  infix: [
    { ops: ["+", "-"], bp: 5, type: "punc", map: bin },
    { ops: ["*", "/"], bp: 7, type: "punc", map: bin },
  ],
};
const expressionRule: Rule<Expr, TT> = pratt<Expr, TT>({ atom: oneOf(number, parens), ...table });
const grammar = defineGrammar({ lexer, root: expression });

type P = Printable<Expr>;
const prec = precedence<P>(table, {
  key: (n) => (n.kind === "bin" ? n.op : n.kind === "neg" ? { prefix: "-" } : null),
  print: (n): Doc => printExpr(n),
});
const printExpr: NodePrinter<P, "kind"> = definePrinter<P>()("kind", {
  num: (n) => String(n.value),
  neg: (n) => ["-", prec.child(n, n.operand, "right")],
  bin: (n) => group([prec.child(n, n.left, "left"), " ", n.op, indent([line, prec.child(n, n.right, "right")])]),
});

const print = (text: string, width = 80) => render(printExpr(grammar.parse(text)), { width });
print("(1+2)*3"); // → "(1 + 2) * 3"
print("1+(2*3)"); // → "1 + 2 * 3"
print("1-(2-3)"); // → "1 - (2 - 3)"
print("-(1+2)"); // → "-(1 + 2)"
print("(1+2)*3", 6); // → "(1 +\n  2) *\n  3"

// A hand-built tree, with no spans, prints too.
render(printExpr({ kind: "bin", op: "*", left: { kind: "num", value: 2 }, right: { kind: "neg", operand: { kind: "num", value: 3 } } })); // → "2 * -3"
```

## Quoting and field coverage

```ts
import { quoting } from "@parser-kit/core/print";
import { fieldCoverage } from "@parser-kit/core/print/testing";

const ident = quoting({ quote: '"', start: /[a-z_]/, part: /[a-z0-9_]/, reserved: ["select", "from"], fold: "lower" });
ident("users"); // → "users"
ident("MyTable"); // → '"MyTable"'
ident("select"); // → '"select"'
ident('say "hi"'); // → '"say ""hi"""'

type Node = { kind: "num"; value: number } | { kind: "pair"; left: Node; right: Node; note?: string };
const printNode = (n: Node): string => (n.kind === "num" ? String(n.value) : `(${printNode(n.left)}, ${printNode(n.right)})`);

const coverage = fieldCoverage({ key: "kind", kinds: ["num", "pair"] });
printNode(coverage.track({ kind: "pair", left: { kind: "num", value: 1 }, right: { kind: "num", value: 2 }, note: "x" }));
coverage.report(); // → { kinds: [], fields: ["pair.note"] }
```

`report()` names fields as `variant.field`. Here it shows that the printer never reads `note`. In a test, assert `expect(coverage.report()).toEqual({ kinds: [], fields: [] })` over a corpus. `FieldCoverage` is the tracker's type, `CoverageOptions` its options (`key`, `kinds`, `ignore`) and `CoverageReport` what `report()` returns.

Other exports, for typing your own helpers: `DocCommand`, `Group`, `GroupOptions`, `IfBreak`, `Indent`, `Line`, `BlockOptions`, `ListOptions`, `RenderOptions`, `Handlers`, `CheckedHandlers`, `Precedence`, `PrecedenceGroup`, `PrecedenceOptions`, `PrecedenceTable`, `Quote`.
