// SQL Server expressions as text. The printer takes no mode: names are
// bracket-quoted where they need quoting and strings are always `'…'` or
// `N'…'`, which read the same under QUOTED_IDENTIFIER ON and OFF.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { clause, commaList, firstChar, parenList, parens } from "../../shared/print/docs";
import type { DataType, Expr, FulltextColumns, OrderItem, Window } from "../grammar";
import { RESERVED } from "../server-lists";
import { endsInSignPrefix, isPrefix, LEVEL, levelOf } from "./levels";
import { query } from "./query";

// --- text ---

/** A bare name the lexer reads back as this one name: a regular identifier that isn't reserved. */
const REGULAR = /^[A-Za-z_#][A-Za-z0-9_@#$]*$/;
/** One-part names the grammar reads as something else bare (`next value for`). */
const SPECIAL_BARE = new Set(["next"]);
/**
 * Names sqlcmd reads as a command when one stands alone on a line (`GO`, and
 * `exit`, `quit`, `reset`, `ed`), any case: bracketed wherever they stand, so a
 * line break never leaves one bare at a line's start.
 */
const SQLCMD_WORDS = new Set(["go", "exit", "quit", "reset", "ed"]);
/**
 * `using`: inside a MERGE it is a keyword wherever it stands bare (102 on the
 * servers, T7), while elsewhere it is a name; bracketed wherever it stands.
 */
const MERGE_WORDS = new Set(["using"]);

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
  const lower = name.toLowerCase();
  if (REGULAR.test(name) && !RESERVED.has(name.toUpperCase()) && !SQLCMD_WORDS.has(lower) && !MERGE_WORDS.has(lower)) {
    return name;
  }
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
 * The node a TRIM's argument starts with, while that TRIM prints, when a bare
 * spelling of it would read as TRIM's side word: the first part of a name, a
 * qualified call, a static type, a `$` pseudocolumn's qualifier or a
 * `$PARTITION` database is bracketed; a one-part call (which can't be
 * bracketed: a quoted one-part name is never a call) is parenthesised.
 * Cleared as soon as that print returns, so a tree prints the same anywhere else.
 */
const SIDE_SAFE = new WeakSet<Expr>();

const SIDE_WORD = /^(leading|trailing|both)$/i;

/** The node a node's text starts with, if it starts with a word spelled as a TRIM side. */
const leadingSideWord = (e: Expr): Expr | undefined => {
  for (let node: Expr = e; ; ) {
    switch (node.kind) {
      case "name":
        return SIDE_WORD.test(node.parts[0]!) ? node : undefined;
      case "call":
        return SIDE_WORD.test(node.name[0]!) ? node : undefined;
      case "static":
        return SIDE_WORD.test(node.type[0]!) ? node : undefined;
      case "dollar":
        return node.qualifier !== undefined && SIDE_WORD.test(node.qualifier[0]!) ? node : undefined;
      case "partition":
        return node.database !== undefined && SIDE_WORD.test(node.database) ? node : undefined;
      case "member":
      case "method":
        node = node.object;
        break;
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

/**
 * Whether a node's text starts with a `$` word whose qualifier opens with an
 * empty part (`.x.$IDENTITY`, `.$PARTITION.f(1)`): after a TRIM side word it
 * would read as that word's qualifier (as 2019 reads `leading.x.$IDENTITY`),
 * so the side form parenthesises it.
 */
const startsWithEmptyQualifier = (e: Expr): boolean => {
  for (let node: Expr = e; ; ) {
    switch (node.kind) {
      case "dollar":
        return node.qualifier?.[0] === "";
      case "partition":
        return node.database === "";
      case "binary":
        node = node.left;
        break;
      case "atTimeZone":
      case "collate":
        node = node.operand;
        break;
      case "member":
      case "method":
        node = node.object;
        break;
      default:
        return false;
    }
  }
};

/** The first part bracketed, the rest as `dotted` prints them. */
const firstBracketed = (parts: readonly string[]): string =>
  [bracket(parts[0]!), ...parts.slice(1).map(namePart)].join(".");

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

/** Objects that print parenthesised before `.member`, primaries though they are: a dot would join their text. */
const MEMBER_UNSAFE = new Set<Expr["kind"]>(["name", "number", "money", "dollar", "nextValue"]);
const memberObject = (o: Expr): Doc =>
  levelOf(o) === LEVEL.primary && !MEMBER_UNSAFE.has(o.kind) ? print(o) : parens(print(o));

export const orderItems = (items: readonly OrderItem[]): Doc =>
  commaList(
    items.map((item) =>
      item.direction !== undefined ? [print(item.expr), " ", kw(item.direction)] : print(item.expr),
    ),
  );

const frameBound = (b: NonNullable<Window["frame"]>["start"]): string =>
  b.bound === "current" ? "CURRENT ROW" : `${b.bound === "unbounded" ? "UNBOUNDED" : b.offset!} ${kw(b.direction!)}`;

const windowParts = (w: Window): Doc[] => {
  if (w.kind !== "window") throw new Error(`Unknown window kind ${(w as { kind: string }).kind}`);
  const parts: Doc[] = [];
  if (w.name !== undefined) parts.push(namePart(w.name));
  if (w.partitionBy !== undefined) parts.push(clause("PARTITION BY", commaList(w.partitionBy.map(print))));
  if (w.orderBy !== undefined) parts.push(clause("ORDER BY", orderItems(w.orderBy)));
  if (w.frame !== undefined) {
    const { unit, start, end } = w.frame;
    parts.push(
      end !== undefined
        ? `${kw(unit)} BETWEEN ${frameBound(start)} AND ${frameBound(end)}`
        : `${kw(unit)} ${frameBound(start)}`,
    );
  }
  return parts;
};

/** A window specification in parentheses, as the WINDOW clause writes it (`()` when empty). */
export const windowSpec = (w: Window): Doc => {
  const parts = windowParts(w);
  return parts.length === 0 ? "()" : parens(join(line, parts));
};

const windowDoc = (w: Window): Doc => {
  const parts = windowParts(w);
  // A name alone prints bare: `OVER (w)` is 102 on the servers.
  if (w.name !== undefined && parts.length === 1) return ["OVER ", parts[0]!];
  return ["OVER ", parts.length === 0 ? "()" : parens(join(line, parts))];
};

const fulltextColumns = (c: FulltextColumns): Doc => {
  if ("star" in c) return c.star.length === 0 ? "*" : `${dotted(c.star)}.*`;
  if ("property" in c) return callDoc("PROPERTY", [dotted(c.column), print(c.property)]);
  return c.list.length === 1 ? print(c.list[0]!) : parenList(c.list.map(print));
};

/** A JSON_OBJECT key: a literal touches its `:`; anything else is spaced, so no `word:` label can form. */
const jsonKey = (key: Expr): Doc =>
  key.kind === "string" || key.kind === "number" ? [print(key), ":"] : [print(key), " :"];

/** JSON_OBJECT's or JSON_ARRAY's items, the ON NULL clause after the last with no comma. */
const jsonDoc = (name: string, items: Doc[], value: "null" | "absent" | undefined): Doc => {
  if (value === undefined) return callDoc(name, items);
  const clause = `${kw(value)} ON NULL`;
  if (items.length === 0) return callDoc(name, [clause]);
  return callDoc(name, [...items.slice(0, -1), [items.at(-1)!, " ", clause]]);
};

const LEVEL_OF_OP = (op: string): number =>
  op === "*" || op === "/" || op === "%" ? LEVEL.multiplicative : LEVEL.additive;

export const print = (e: Expr): Doc => {
  switch (e.kind) {
    case "name":
      return SIDE_SAFE.has(e) ? firstBracketed(e.parts) : columnName(e.parts);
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
      if (e.qualifier === undefined) return e.name;
      return `${SIDE_SAFE.has(e) ? firstBracketed(e.qualifier) : dotted(e.qualifier)}.${e.name}`;
    case "partition":
      return callDoc(
        `${e.database !== undefined ? `${SIDE_SAFE.has(e) ? bracket(e.database) : namePart(e.database)}.` : ""}$PARTITION.${namePart(e.function)}`,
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
      if (SIDE_SAFE.has(e) && e.name.length === 1) {
        SIDE_SAFE.delete(e);
        try {
          return parens(print(e));
        } finally {
          SIDE_SAFE.add(e);
        }
      }
      // A one-part call name prints bare: quoted, it would be no call on the servers.
      const name = e.name.length === 1 ? e.name[0]! : SIDE_SAFE.has(e) ? firstBracketed(e.name) : dotted(e.name);
      const args = e.args.map(print);
      if (e.quantifier !== undefined && args.length > 0) args[0] = [kw(e.quantifier), " ", args[0]!];
      const head: Doc = e.star ? `${name}(*)` : callDoc(name, args);
      if (e.withinGroup === undefined && e.nulls === undefined && e.over === undefined) return head;
      return group([
        head,
        indent([
          ...(e.withinGroup !== undefined
            ? [line, "WITHIN GROUP ", parens(clause("ORDER BY", orderItems(e.withinGroup)))]
            : []),
          ...(e.nulls !== undefined ? [line, `${kw(e.nulls)} NULLS`] : []),
          ...(e.over !== undefined ? [line, windowDoc(e.over)] : []),
        ]),
      ]);
    }
    case "member":
      return [memberObject(e.object), ".", namePart(e.name)];
    case "method":
      return [memberObject(e.object), ".", callDoc(namePart(e.name), e.args.map(print))];
    case "static": {
      const type = SIDE_SAFE.has(e) ? firstBracketed(e.type) : dotted(e.type);
      const member = `${type}::${namePart(e.name)}`;
      return e.args !== undefined ? callDoc(member, e.args.map(print)) : member;
    }
    case "jsonObject":
      return jsonDoc(
        "JSON_OBJECT",
        e.pairs.map(({ key, value }) => group([jsonKey(key), indent([line, print(value)])])),
        e.onNull,
      );
    case "jsonArray":
      return jsonDoc("JSON_ARRAY", e.items.map(print), e.onNull);
    case "odbcLiteral":
      return `{${e.type} ${str(e.value, e.national)}}`;
    case "odbcCall": {
      if (e.args === undefined) return `{fn ${e.name}}`;
      let inner: Doc;
      if (e.type !== undefined) inner = callDoc(e.name, [print(e.args[0]!), e.type]);
      else if (e.unit !== undefined) inner = [e.name, parens([e.unit, " FROM ", print(e.args[0]!)])];
      else inner = callDoc(e.name, e.args.map(print));
      return ["{fn ", inner, "}"];
    }
    case "fulltext":
      return callDoc(kw(e.predicate), [
        fulltextColumns(e.columns),
        print(e.search),
        ...(e.language !== undefined ? [["LANGUAGE ", print(e.language)]] : []),
      ]);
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
      return e.over !== undefined
        ? group([`NEXT VALUE FOR ${dotted(e.sequence)}`, indent([line, windowDoc(e.over)])])
        : `NEXT VALUE FOR ${dotted(e.sequence)}`;
    case "trim": {
      // A column spelled LEADING, TRAILING or BOTH, first in TRIM's argument, would read as the side.
      const lead = leadingSideWord(e.chars ?? e.from);
      const marked = lead !== undefined && !SIDE_SAFE.has(lead);
      if (marked) SIDE_SAFE.add(lead);
      try {
        return [
          "TRIM",
          parens(
            group([
              e.side !== undefined ? `${kw(e.side)} ` : "",
              e.chars !== undefined
                ? [
                    e.side !== undefined && startsWithEmptyQualifier(e.chars) ? parens(print(e.chars)) : print(e.chars),
                    " FROM ",
                    print(e.from),
                  ]
                : print(e.from),
            ]),
          ),
        ];
      } finally {
        if (marked) SIDE_SAFE.delete(lead);
      }
    }
    case "subquery":
      return parens(query(e.query));
    case "exists":
      return ["EXISTS ", parens(query(e.query))];
    case "updated":
      return `UPDATE(${namePart(e.column)})`;
    case "inSubquery":
      return group([operand(e.operand, LEVEL.additive, false), e.not ? " NOT IN " : " IN ", parens(query(e.query))]);
    case "quantified":
      return group([
        operand(e.left, LEVEL.additive, false),
        " ",
        e.op,
        " ",
        kw(e.quantifier),
        " ",
        parens(query(e.query)),
      ]);
    default: {
      const unknown: never = e;
      throw new Error(`Unknown expression kind ${(unknown as { kind: string }).kind}`);
    }
  }
};
