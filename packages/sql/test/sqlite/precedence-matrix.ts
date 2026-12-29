// The operator-pair matrix the SQLite oracle checks the grammar's grouping
// against (oracle.test.ts, by bytecode), generated from the grammar's own
// operator table (`BINARY_BP`) and forms: every ordered pair of operators,
// the second attached to the first's last operand, over the fixture table's
// columns `a`, `b` and `c`. A precedence change in the grammar can't regenerate
// it into agreement: the engines' bytecode decides.
//
// Also the span wrapper: an expression's text with every operand the parser
// read wrapped in parentheses by its span, which SQLite compiles to the same
// bytecode exactly when the parser grouped the text as SQLite does.

import type { Position } from "@parser-kit/core";
import { BINARY_BP, type Expr } from "../../src/sqlite/grammar";

interface Op {
  name: string;
  /** Operands it takes, and the text it builds from them. */
  arity: 1 | 2 | 3;
  text: (...operands: string[]) => string;
  prefix?: true;
  postfix?: true;
}

const binaries: Op[] = Object.keys(BINARY_BP).map((op) => ({
  name: op,
  arity: 2,
  text: (x, y) => `${x} ${op.toUpperCase()} ${y}`,
}));
const likes: Op[] = ["like", "glob", "regexp", "match"].flatMap((op) =>
  ["", "NOT "].map(
    (not): Op => ({ name: `${not}${op}`, arity: 2, text: (x, y) => `${x} ${not}${op.toUpperCase()} ${y}` }),
  ),
);
const threes: Op[] = [
  { name: "between", arity: 3, text: (x, y, z) => `${x} BETWEEN ${y} AND ${z}` },
  { name: "not between", arity: 3, text: (x, y, z) => `${x} NOT BETWEEN ${y} AND ${z}` },
  { name: "like escape", arity: 3, text: (x, y, z) => `${x} LIKE ${y} ESCAPE ${z}` },
  { name: "not like escape", arity: 3, text: (x, y, z) => `${x} NOT LIKE ${y} ESCAPE ${z}` },
];
const postfixes: Op[] = [
  "ISNULL",
  "NOTNULL",
  "NOT NULL",
  "COLLATE nocase",
  "IN (1)",
  "NOT IN (1)",
  "IN log",
  "NOT IN log",
].map((tail): Op => ({ name: tail, arity: 1, postfix: true, text: (x) => `${x} ${tail}` }));
const prefixes: Op[] = ["NOT ", "-", "+", "~"].map(
  (op): Op => ({ name: `prefix ${op.trim()}`, arity: 1, prefix: true, text: (x) => `${op}${x}` }),
);

/** Every operator and form the matrix pairs. */
export const MATRIX_OPS: readonly Op[] = [...binaries, ...likes, ...threes, ...postfixes, ...prefixes];

const COLUMNS = ["a", "b", "c"];
const operands = (count: number, from: number) => Array.from({ length: count }, (_, i) => COLUMNS[(from + i) % 3]!);

/** The matrix's texts: each ordered pair, the second operator applied to the first's last operand (a prefix first applies to the whole). */
export const precedenceMatrix = (): { pair: string; text: string }[] => {
  const out: { pair: string; text: string }[] = [];
  for (const first of MATRIX_OPS) {
    for (const second of MATRIX_OPS) {
      if (second.prefix) continue;
      const rest = operands(second.arity - 1, 1);
      let text: string;
      if (first.postfix) text = second.text(first.text("a"), ...rest);
      else if (first.prefix) text = second.text(first.text("a"), ...rest);
      else {
        const own = operands(first.arity, 0);
        text = first.text(...own.slice(0, -1), second.text(own[own.length - 1]!, ...operands(second.arity - 1, 2)));
      }
      out.push({ pair: `${first.name} / ${second.name}`, text });
    }
  }
  return out;
};

/** The operands of a node: the sub-expressions it read, not its names, types or collations. */
const operandsOf = (e: Expr): Expr[] => {
  switch (e.kind) {
    case "unary":
      return [e.operand];
    case "binary":
      return [e.left, e.right];
    case "like":
      return [e.operand, e.pattern, ...(e.escape ? [e.escape] : [])];
    case "between":
      return [e.operand, e.low, e.high];
    case "in":
      return [e.operand, ...e.list];
    case "inTable":
      return [e.operand, ...(e.args ?? [])];
    case "nullTest":
    case "collate":
      return [e.operand];
    case "cast":
      return [e.expr];
    case "case":
      return [
        ...(e.operand ? [e.operand] : []),
        ...e.whens.flatMap(({ when, result }) => [when, result]),
        ...(e.else ? [e.else] : []),
      ];
    case "row":
      return e.items;
    case "raise":
      return e.message ? [e.message] : [];
    case "call":
      return [...e.args, ...(e.orderBy ?? []).map((item) => item.expr), ...(e.filter ? [e.filter] : [])];
    default:
      return [];
  }
};

/** `text` with every node of `tree` (parsed from it) wrapped in parentheses by its span. */
export const wrapBySpans = (text: string, tree: Expr, wrapRaise = true): string => {
  const lines = text.split("\n");
  const index = (p: Position) => lines.slice(0, p.row - 1).reduce((sum, line) => sum + line.length + 1, 0) + p.col;
  const marks: { at: number; open: boolean; size: number }[] = [];
  const visit = (e: Expr) => {
    const [start, end] = [index(e.span.start), index(e.span.end)];
    marks.push({ at: start, open: true, size: end - start }, { at: end, open: false, size: end - start });
    for (const child of e.kind === "raise" && !wrapRaise ? [] : operandsOf(e)) visit(child);
  };
  visit(tree);
  // At one place: closings before openings; the inner closing first, the outer opening first.
  marks.sort(
    (x, y) => x.at - y.at || (x.open === y.open ? (x.open ? y.size - x.size : x.size - y.size) : x.open ? 1 : -1),
  );
  let out = "";
  let at = 0;
  for (const mark of marks) {
    out += text.slice(at, mark.at) + (mark.open ? "(" : ")");
    at = mark.at;
  }
  return out + text.slice(at);
};
