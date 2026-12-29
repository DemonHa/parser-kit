// SQL Server expressions as text. The printer takes no mode: names are
// bracket-quoted where they need quoting and strings are always `'…'` or
// `N'…'`, which read the same under QUOTED_IDENTIFIER ON and OFF.

import { type Doc, group, indent, line } from "@parser-kit/core/print";
import { firstChar, parenList, parens } from "../../shared/print/docs";
import type { DataType, Expr } from "../grammar";
import { RESERVED } from "../server-lists";
import { endsInSignPrefix, isPrefix, LEVEL, levelOf } from "./levels";

// --- text ---

/** A bare name the lexer reads back as this one name: a regular identifier that isn't reserved. */
const REGULAR = /^[A-Za-z_#][A-Za-z0-9_@#$]*$/;
/** One-part names the grammar reads as something else bare (`next value for`). */
const SPECIAL_BARE = new Set(["next"]);

/**
 * A backslash before a line break in a decoded value would be read as a line
 * continuation and vanish, so a continuation is written after it: `a\`, line
 * break, `b` prints `a\` `\`⏎ ⏎`b` (both servers read that back as the value).
 */
const keepBackslashes = (text: string): string => text.replace(/\\(?=\r?\n)/g, "\\\\\n");

/** `[…]` with `]` doubled. */
export const bracket = (name: string): string => `[${keepBackslashes(name.replace(/]/g, "]]"))}]`;

/** One name part: bare when it reads back as itself, else bracketed; an empty part prints as nothing. */
export const namePart = (name: string): string => {
  if (name === "") return "";
  if (REGULAR.test(name) && !RESERVED.has(name.toUpperCase())) return name;
  return bracket(name);
};

/** A dotted name. */
export const dotted = (parts: readonly string[]): string => parts.map(namePart).join(".");

/** A one-part name in an expression, where a few words read as something else bare. */
const columnName = (parts: readonly string[]): string =>
  parts.length === 1 && SPECIAL_BARE.has(parts[0]!.toLowerCase()) ? bracket(parts[0]!) : dotted(parts);

/** A string literal. */
export const str = (value: string, national?: boolean): string =>
  `${national ? "N" : ""}'${keepBackslashes(value.replace(/'/g, "''"))}'`;

const kw = (word: string) => word.toUpperCase();

export const dataType = (t: DataType): string => {
  if (t.kind !== "dataType") throw new Error(`Unknown data type kind ${(t as { kind: string }).kind}`);
  let text = t.words ? t.name[0]! : dotted(t.name);
  if (t.xml !== undefined) {
    // A bare one-part `max` with no CONTENT or DOCUMENT is a length: a collection named max stays bracketed.
    const schema =
      t.xml.form === undefined && t.xml.schema.length === 1 && t.xml.schema[0]!.toLowerCase() === "max"
        ? bracket(t.xml.schema[0]!)
        : dotted(t.xml.schema);
    text += `(${t.xml.form !== undefined ? `${kw(t.xml.form)} ` : ""}${schema})`;
  } else if (t.args !== undefined) {
    text += `(${t.args.map((a) => (a === "max" ? "MAX" : a)).join(", ")})`;
  }
  return text;
};

// --- expressions ---

/**
 * One-part names to print bracketed whatever they spell, while a TRIM prints
 * the argument they start (where a bare one would read as its side word);
 * cleared as soon as that print returns, so a tree prints the same anywhere else.
 */
const BRACKETED = new WeakSet<Expr>();

/** The name a node's text starts with, if it starts with a one-part name. */
const leftmostName = (e: Expr): Extract<Expr, { kind: "name" }> | undefined => {
  for (let node: Expr = e; ; ) {
    switch (node.kind) {
      case "name":
        return node.parts.length === 1 ? node : undefined;
      case "binary":
        node = node.left;
        break;
      case "atTimeZone":
      case "collate":
        node = node.operand;
        break;
      default:
        return undefined;
    }
  }
};

const binaryDoc = (left: Doc, op: string, right: Doc): Doc => group([left, " ", op, indent([line, right])]);

/** A child that needs `min`: bare when it reaches it, or when it is a prefix standing where an operand starts. */
const operand = (child: Expr, min: number, start = true): Doc =>
  levelOf(child) >= min || (start && isPrefix(child) && levelOf(child) >= LEVEL.additive)
    ? print(child)
    : parens(print(child));

/** A left operand at `min`, where an operator of level `next` follows. */
const leftOperand = (child: Expr, min: number, next: number): Doc =>
  levelOf(child) < min || (next >= LEVEL.multiplicative && endsInSignPrefix(child))
    ? parens(print(child))
    : print(child);

const callDoc = (name: string, args: readonly Doc[]): Doc => [name, parenList(args)];

const LEVEL_OF_OP = (op: string): number =>
  op === "*" || op === "/" || op === "%" ? LEVEL.multiplicative : LEVEL.additive;

export const print = (e: Expr): Doc => {
  switch (e.kind) {
    case "name":
      return BRACKETED.has(e) ? bracket(e.parts[0]!) : columnName(e.parts);
    case "number":
    case "money":
      return e.raw;
    case "hex":
      return `0x${e.value}`;
    case "string":
      return str(e.value, e.national);
    case "null":
      return "NULL";
    case "variable":
    case "globalVariable":
      return e.name;
    case "dollar":
      return e.qualifier !== undefined ? `${dotted(e.qualifier)}.${e.name}` : e.name;
    case "partition":
      return callDoc(
        `${e.database !== undefined ? `${namePart(e.database)}.` : ""}$PARTITION.${namePart(e.function)}`,
        e.args.map(print),
      );
    case "unary": {
      if (e.op === "not") return group(["NOT ", operand(e.operand, LEVEL.not)]);
      const min = e.op === "~" ? LEVEL.tilde : LEVEL.multiplicative;
      const inner = operand(e.operand, min);
      // `- -1` and `- -x`: never `--`, which starts a comment.
      return [e.op, e.op === "-" && firstChar(inner) === "-" ? " " : "", inner];
    }
    case "binary": {
      const op = e.op === "and" || e.op === "or" ? kw(e.op) : e.op;
      if (e.op === "or" || e.op === "and") {
        const level = e.op === "or" ? LEVEL.or : LEVEL.and;
        return binaryDoc(operand(e.left, level, false), op, operand(e.right, level + 1));
      }
      if (levelOf(e) === LEVEL.predicate) {
        return binaryDoc(operand(e.left, LEVEL.additive, false), op, operand(e.right, LEVEL.additive));
      }
      const level = LEVEL_OF_OP(e.op);
      return binaryDoc(leftOperand(e.left, level, level), op, operand(e.right, level + 1));
    }
    case "atTimeZone":
      return binaryDoc(
        leftOperand(e.operand, LEVEL.additive, LEVEL.additive),
        "AT TIME ZONE",
        operand(e.zone, LEVEL.multiplicative),
      );
    case "collate":
      return [operand(e.operand, LEVEL.primary, false), ` COLLATE ${e.collation}`];
    case "between":
      return group([
        operand(e.operand, LEVEL.additive, false),
        e.not ? " NOT BETWEEN" : " BETWEEN",
        indent([line, print(e.low), line, "AND ", print(e.high)]),
      ]);
    case "in":
      return group([
        operand(e.operand, LEVEL.additive, false),
        e.not ? " NOT IN " : " IN ",
        parenList(e.list.map(print)),
      ]);
    case "like":
      return group([
        operand(e.operand, LEVEL.additive, false),
        e.not ? " NOT LIKE" : " LIKE",
        indent([line, print(e.pattern), ...(e.escape !== undefined ? [line, "ESCAPE ", print(e.escape)] : [])]),
      ]);
    case "isNull":
      return [operand(e.operand, LEVEL.additive, false), e.not ? " IS NOT NULL" : " IS NULL"];
    case "distinctFrom":
      return binaryDoc(
        operand(e.left, LEVEL.additive, false),
        e.not ? "IS NOT DISTINCT FROM" : "IS DISTINCT FROM",
        print(e.right),
      );
    case "call": {
      // A one-part call name prints bare: quoted, it would be no call on the servers.
      const name = e.name.length === 1 ? e.name[0]! : dotted(e.name);
      if (e.star) return `${name}(*)`;
      const args = e.args.map(print);
      if (e.quantifier !== undefined && args.length > 0) args[0] = [kw(e.quantifier), " ", args[0]!];
      return callDoc(name, args);
    }
    case "niladic":
      return e.name;
    case "case": {
      const parts: Doc[] = [];
      for (const { when, result } of e.whens)
        parts.push(line, group(["WHEN ", print(when), indent([line, "THEN ", print(result)])]));
      if (e.else !== undefined) parts.push(line, "ELSE ", print(e.else));
      return group(["CASE", e.operand !== undefined ? [" ", print(e.operand)] : "", indent(parts), line, "END"]);
    }
    case "iif":
      return callDoc("IIF", [print(e.condition), print(e.ifTrue), print(e.ifFalse)]);
    case "cast":
      return [e.try ? "TRY_CAST" : "CAST", parens(group([print(e.expr), " AS ", dataType(e.type)]))];
    case "convert":
      return callDoc(e.try ? "TRY_CONVERT" : "CONVERT", [
        dataType(e.type),
        print(e.expr),
        ...(e.style !== undefined ? [print(e.style)] : []),
      ]);
    case "parse":
      return [
        e.try ? "TRY_PARSE" : "PARSE",
        parens(
          group([
            print(e.expr),
            " AS ",
            dataType(e.type),
            ...(e.culture !== undefined ? [" USING ", print(e.culture)] : []),
          ]),
        ),
      ];
    case "nextValue":
      return `NEXT VALUE FOR ${dotted(e.sequence)}`;
    case "trim": {
      // A column spelled LEADING, TRAILING or BOTH, first in TRIM's argument, would read as the side.
      const first = e.chars ?? e.from;
      const lead = leftmostName(first);
      const marked = lead !== undefined && /^(leading|trailing|both)$/i.test(lead.parts[0]!) && !BRACKETED.has(lead);
      if (marked) BRACKETED.add(lead);
      try {
        return [
          "TRIM",
          parens(
            group([
              e.side !== undefined ? `${kw(e.side)} ` : "",
              e.chars !== undefined ? [print(e.chars), " FROM ", print(e.from)] : print(e.from),
            ]),
          ),
        ];
      } finally {
        if (marked) BRACKETED.delete(lead);
      }
    }
    default: {
      const unknown: never = e;
      throw new Error(`Unknown expression kind ${(unknown as { kind: string }).kind}`);
    }
  }
};
