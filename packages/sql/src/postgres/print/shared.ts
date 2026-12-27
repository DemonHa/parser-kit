// Printers for AST pieces several statement families share. Each is
// self-contained: a family that needs one imports it from here rather than
// writing its own.
import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import type {
  AlterConfigAction,
  AlterGenericOption,
  ColType,
  DropSignature,
  Expr,
  FunctionArg,
  GenericOption,
  ObjectRef,
  PartitionKey,
  RelationOption,
  RelationOptionValue,
  RoleName,
  SequenceOption,
  TransactionMode,
} from "../ast";
import { CONFIG_RESERVED_WORDS, CONFIG_VALUE_WORDS, RESERVED, ROLE_KEYWORDS } from "../grammar";
import {
  bareAllowed,
  commaList,
  ident,
  isColNameKeyword,
  kw,
  kwWords,
  parenList,
  parens,
  qualified,
  quoted,
  str,
} from "./context";
import { expr } from "./expr";
import { typeName } from "./types";

// --- RelationOption ---

const BARE_WORD = /^[a-z_][a-z0-9_$]*$/;
// PG's reserved words: RESERVED less the words PG doesn't reserve (its
// type_func_name keywords, and SET), which its NonReservedWord admits bare, and
// the two it reads as functions bare. VALUES, which PG doesn't reserve either,
// stays quoted: `EXPLAIN (VALUES …` would open a query.
const reserved = (w: string): boolean =>
  (RESERVED.has(w) && (!CONFIG_VALUE_WORDS.has(w) || w === "values")) || CONFIG_RESERVED_WORDS.has(w);

/**
 * How an option list is spelt.
 * - `eq`: `name = value` (storage parameters) or `name value` (the utility
 *   lists of EXPLAIN, VACUUM, COPY, …, whose grammar in PG takes no `=`).
 * - `keywords`: a bare option name is written as a keyword (`ANALYZE`,
 *   `FORMAT`) rather than as a name.
 * - `reservedNames`: an option name may be a reserved word bare (PG's
 *   ColLabel: storage parameters, COPY); otherwise one is quoted, bar
 *   ANALYZE / ANALYSE (PG's utility_option_name).
 * - `reservedValues`: a word value may be a reserved word bare (PG's def_arg,
 *   storage parameters); otherwise one is quoted, bar ON (PG's
 *   opt_boolean_or_string, the utility lists' values).
 */
export interface OptionStyle {
  eq: boolean;
  keywords: boolean;
  reservedNames: boolean;
  reservedValues: boolean;
}

/** An option's value: a word, a number, a string, a boolean, `*` or a list. */
export const optionValue = (v: RelationOptionValue, style: OptionStyle): Doc => {
  switch (v.kind) {
    case "star":
      return "*";
    case "optionList":
      return parenList(v.items.map((i) => optionValue(i, style)));
    case "name": {
      // `true` / `false` bare would read as booleans.
      const word = v.parts[0]!;
      // PG's def_arg (`reservedValues`) takes a reserved word bare but not a
      // col_name keyword (`between`, `values`), bar NONE, its own keyword there.
      const bare =
        BARE_WORD.test(word) &&
        bareAllowed(word) &&
        word !== "true" &&
        word !== "false" &&
        (style.reservedValues ? word === "none" || !isColNameKeyword(word) : word === "on" || !reserved(word));
      return bare ? word : quoted(word);
    }
    case "number":
      return signedZero(v.value, v.raw) ?? expr(v);
    default:
      return expr(v);
  }
};

/** One `[namespace.]name [[=] value]` entry. */
export const relationOption = (o: RelationOption, style: OptionStyle): Doc => {
  const word = (w: string): string => {
    const bare =
      BARE_WORD.test(w) &&
      bareAllowed(w) &&
      (style.reservedNames || w === "analyze" || w === "analyse" || !reserved(w));
    return !bare ? quoted(w) : style.keywords ? kw(w.toUpperCase()) : w;
  };
  const name = o.namespace !== undefined ? `${word(o.namespace)}.${word(o.name)}` : word(o.name);
  return o.value === null ? name : [name, style.eq ? " = " : " ", optionValue(o.value, style)];
};

/**
 * Storage parameters, `WITH (fillfactor = 70)`, and the other lists PG reads
 * as def_elem (publication, subscription, tablespace and database options): a
 * reserved word may stand bare as a name or a word value, and `=` is written.
 */
export const STORAGE_PARAMETERS: OptionStyle = { eq: true, keywords: false, reservedNames: true, reservedValues: true };

/** `(option, …)`. */
export const relationOptions = (options: readonly RelationOption[], style: OptionStyle): Doc =>
  parenList(options.map((o) => relationOption(o, style)));

// --- PartitionKey ---

// PG's lexer reads FORMAT before JSON, WITHOUT before TIME and NULLS before
// FIRST / LAST as one token, which no name can be. So a name written where
// one of those words may follow it (a column before its type, an element
// before its operator class) is quoted when it is one of the three.
const LOOKAHEAD_WORDS: ReadonlySet<string> = new Set(["format", "without", "nulls"]);

/** A name another word may follow: a column before its type. */
export const leadName = (name: string): string => (LOOKAHEAD_WORDS.has(name) ? quoted(name) : ident(name));

/** A collation name, which an operator class may follow. */
export const collationName = (parts: readonly string[]): string =>
  parts.map((p, i) => (i === parts.length - 1 && LOOKAHEAD_WORDS.has(p) ? quoted(p) : ident(p))).join(".");

// BETWEEN continues any expression; OVER and FILTER a call when a `(` (the
// operator class's options) follows. The other words that would continue one
// are quoted by `ident` already (reserved words, IS, ISNULL, LIKE, …).
const CONTINUING_WORDS: ReadonlySet<string> = new Set(["between", "over", "filter"]);

/** An operator class, which follows its element's expression. */
export const opclassName = (parts: readonly string[]): string =>
  parts.map((p, i) => (i === 0 && CONTINUING_WORDS.has(p) ? quoted(p) : ident(p))).join(".");

/**
 * What PG's index_elem, part_elem and exclusion element take: a column (one
 * name part) or a call bare, anything else parenthesised, which never changes
 * what PG reads, and which this grammar requires of a partition key and drops
 * again on parsing.
 */
export const keyElement = (e: Expr): Doc =>
  e.kind === "name" && e.parts.length === 1
    ? LOOKAHEAD_WORDS.has(e.parts[0]!)
      ? quoted(e.parts[0]!)
      : expr(e)
    : e.kind === "call"
      ? expr(e)
      : parens(expr(e));

/**
 * A partition key or ON CONFLICT arbiter element: `column | func(…) | (expr)`,
 * then `[COLLATE collation] [opclass]`.
 */
export const partitionKey = (k: PartitionKey): Doc => [
  keyElement(k.expr),
  k.collate !== undefined ? [" ", kw("COLLATE"), " ", collationName(k.collate)] : "",
  k.opclass !== undefined ? [" ", opclassName(k.opclass)] : "",
  k.opclassOptions !== undefined ? [" ", relationOptions(k.opclassOptions, STORAGE_PARAMETERS)] : "",
];

// --- names ---

/**
 * An option or definition name, PG's ColLabel: any word, reserved ones
 * included, so it is quoted only when it isn't a lower-case word (or when
 * `identifierQuote` is "always").
 */
// (`ident("a")` comes back quoted only under identifierQuote: "always".)
export const optionLabel = (name: string): string =>
  BARE_WORD.test(name) && bareAllowed(name) && ident("a") === "a" ? name : quoted(name);

/** A role's name as a plain name: a QuotedRole's own name. */
export const roleNameText = (role: RoleName): string => (typeof role === "string" ? role : role.name);

/**
 * A role where PG takes a role spec: a name, one of the pseudo-role keywords,
 * or a QuotedRole, quoted.
 */
export const roleSpec = (role: RoleName): string =>
  typeof role !== "string"
    ? role.quoted
      ? quoted(role.name)
      : ident(role.name)
    : ROLE_KEYWORDS.has(role)
      ? kw(role.toUpperCase())
      : ident(role);

/** `[schema.]op`: an operator's dotted name, its last part the symbol. */
export const operatorName = (parts: readonly string[]): string =>
  [...parts.slice(0, -1).map(ident), parts[parts.length - 1]!].join(".");

// --- generic options ---

/** `OPTIONS (name 'value', …)`: a CREATE's generic options. */
export const genericOptions = (options: readonly GenericOption[]): Doc => [
  kw("OPTIONS"),
  " ",
  parenList(options.map((o) => [optionLabel(o.name), " ", str(o.value)])),
];

/** `OPTIONS ([ADD | SET] name 'value' | DROP name, …)`: an ALTER's generic options. */
export const alterGenericOptions = (options: readonly AlterGenericOption[]): Doc => [
  kw("OPTIONS"),
  " ",
  parenList(
    options.map((o) =>
      o.action === "drop"
        ? [kw("DROP"), " ", optionLabel(o.name)]
        : [o.action !== undefined ? `${kw(o.action.toUpperCase())} ` : "", optionLabel(o.name), " ", str(o.value)],
    ),
  ),
];

// --- routine arguments ---

// Beyond PG's col_name keywords (which its param_name excludes), and the mode
// words IN and VARIADIC (reserved, so `ident` quotes them), `double` is quoted:
// with the type after it, it would read as one type (`double precision`). The
// other mode words and multi-word leads are col_name keywords.
/** A routine argument's or RETURNS TABLE column's name, PG's param_name. */
export const argName = (name: string): string =>
  name === "double" || isColNameKeyword(name) ? quoted(name) : ident(name);

/** `[mode] [name] type [DEFAULT expr]`: one argument of a routine's or aggregate's signature. */
export const functionArg = (a: FunctionArg): Doc => [
  a.mode !== null ? `${kw(a.mode.toUpperCase())} ` : "",
  a.name !== null ? `${argName(a.name)} ` : "",
  typeName(a.type),
  a.defaultValue !== null ? [" ", kw("DEFAULT"), " ", expr(a.defaultValue)] : "",
];

/** `(arg, …)`, an aggregate's `(*)`, or an ordered-set aggregate's `(arg, … ORDER BY arg, …)`. */
export const signature = (s: DropSignature): Doc => {
  if (s.star && s.args.length === 0) return "(*)";
  if (s.orderBy === undefined) return parenList(s.args.map(functionArg));
  const direct = s.args.length > 0 ? [join(", ", s.args.map(functionArg)), " "] : "";
  return ["(", direct, kw("ORDER BY"), " ", join(", ", s.orderBy.map(functionArg)), ")"];
};

// --- object references ---

const operandType = (t: ColType | null): Doc => (t === null ? kw("NONE") : typeName(t));

/** `(left, right)`: an operator's operand types, NONE for a prefix operator's missing side. */
export const operandTypes = (operands: readonly [ColType | null, ColType | null]): Doc => [
  "(",
  operandType(operands[0]),
  ", ",
  operandType(operands[1]),
  ")",
];

/** A cast's `(source AS target)`. */
export const castTypes = (source: ColType, target: ColType): Doc => [
  "(",
  typeName(source),
  ` ${kw("AS")} `,
  typeName(target),
  ")",
];

/**
 * A routine or aggregate named with its argument list: PG's func_name, so a
 * one-part name can't be a col_name keyword (`"coalesce"(int)`).
 */
export const routineWithArgs = (name: readonly string[], sig: DropSignature): Doc => [
  name.length === 1 && isColNameKeyword(name[0]!) ? quoted(name[0]!) : qualified(name),
  signature(sig),
];

/**
 * A type or domain named as DROP, COMMENT ON and SECURITY LABEL name one: PG's
 * Typename, written as a type name is: `int` bare (int4), a col_name keyword
 * that names no type (`"between"`) quoted, and a name the tree marks `quoted`
 * (`"int"`) quoted. A name holding a space came from a quoted name, which stays
 * quoted.
 */
export const typeObjectName = (name: readonly string[], marked?: true | null): Doc =>
  name.length === 1 && (marked || /\s/.test(name[0]!))
    ? quoted(name[0]!)
    : typeName({ name: [...name], args: [], array: false } as unknown as ColType);

/**
 * A number the grammar read with `Number`, written so it reads back the same:
 * an overflow is Infinity, and a `-0` keeps its sign.
 */
export const numberText = (n: number): string =>
  n === Number.POSITIVE_INFINITY
    ? "1e999"
    : n === Number.NEGATIVE_INFINITY
      ? "-1e999"
      : Object.is(n, -0)
        ? "-0"
        : String(n);

/**
 * The reference part of an object, as COMMENT ON, SECURITY LABEL, ALTER
 * EXTENSION ADD / DROP and the generic ALTER name it: everything after the
 * object kind's keywords.
 */
export const objectRefName = (ref: ObjectRef): Doc => {
  const parts: Doc[] = [];
  if (ref.source !== undefined && ref.target !== undefined) parts.push(castTypes(ref.source, ref.target));
  // A TYPE's or DOMAIN's `type` is its full type spelling; TRANSFORM's follows FOR.
  if (ref.type !== undefined) {
    const own = ref.objectType === "type" || ref.objectType === "domain";
    parts.push(own ? typeName(ref.type) : [kw("FOR"), " ", typeName(ref.type)]);
  }
  if (ref.language !== undefined) parts.push([kw("LANGUAGE"), " ", ident(ref.language)]);
  if (ref.oid !== undefined) parts.push(numberText(ref.oid));
  if (ref.name !== undefined) {
    if (ref.operands !== undefined) {
      parts.push([operatorName(ref.name), " ", operandTypes(ref.operands)]);
    } else {
      parts.push(
        ref.signature !== undefined
          ? routineWithArgs(ref.name, ref.signature)
          : ref.objectType === "type" || ref.objectType === "domain"
            ? typeObjectName(ref.name, ref.quoted)
            : qualified(ref.name),
      );
    }
  }
  if (ref.using !== undefined) parts.push([kw("USING"), " ", ident(ref.using)]);
  if (ref.table !== undefined) {
    // `DOMAIN` after ON reads as the keyword when a name follows it.
    const table = ref.table.length === 1 && ref.table[0] === "domain" ? quoted("domain") : qualified(ref.table);
    parts.push([kw("ON"), " ", table]);
  }
  if (ref.domain !== undefined) parts.push([kw("ON DOMAIN"), " ", qualified(ref.domain)]);
  return parts.flatMap((p, i) => (i === 0 ? [p] : [" ", p]));
};

/** `kind reference`: an object's kind keywords, then its reference. */
export const objectRef = (ref: ObjectRef): Doc => [kw(ref.objectType.toUpperCase()), " ", objectRefName(ref)];

// --- actions ---

/** RENAME TO, OWNER TO and SET SCHEMA, the actions most ALTER targets share, and [NO] DEPENDS ON EXTENSION. */
export const commonAlterAction = (
  a:
    | { kind: "rename"; to: string }
    | { kind: "ownerTo"; owner: RoleName }
    | { kind: "setSchema"; schema: string }
    | { kind: "dependsOnExtension"; extension: string; no?: true },
): Doc => {
  switch (a.kind) {
    case "rename":
      return [kw("RENAME TO"), " ", ident(a.to)];
    case "ownerTo":
      return [kw("OWNER TO"), " ", roleSpec(a.owner)];
    case "setSchema":
      return [kw("SET SCHEMA"), " ", ident(a.schema)];
    case "dependsOnExtension":
      return [kw(a.no ? "NO DEPENDS ON EXTENSION" : "DEPENDS ON EXTENSION"), " ", ident(a.extension)];
  }
};

// --- parameter defaults ---

// The parameters PG spells as a form of their own, keyword words and no TO.
// The tree holds a form's name as one part (`["time zone"]`), as it does a
// quoted generic name of the same text (`SET "time zone" TO …`), so a form is
// written only where the value is one the form reads; anything else is written
// as the generic, quoted name, which reads back the same. ROLE is a form of
// the SET statement only (`statement`); a routine's or role's `SET role TO x`
// is the generic parameter.
type Values = readonly Expr[] | "default" | "fromCurrent";
const one = (values: Values): Expr | null => (Array.isArray(values) && values.length === 1 ? values[0]! : null);
const isWord = (v: Expr | null): boolean =>
  v !== null && (v.kind === "string" || (v.kind === "name" && v.parts.length === 1));
// A word or string value, a word written as a name: `ident` keeps a quoted
// `"on"` quoted, where ON would not read back.
const word = (values: Values): Doc | null => {
  const v = one(values);
  return v !== null && isWord(v) ? (v.kind === "name" ? ident(v.parts[0]!) : expr(v)) : null;
};
const string = (values: Values): Doc | null => (one(values)?.kind === "string" ? expr(one(values)!) : null);
const ZONE_VALUES: ReadonlySet<string> = new Set(["number", "unary", "interval"]);
const SET_FORMS: Record<string, (values: Values, statement?: true) => Doc | null> = {
  // PG's zone_value takes a name only as a plain identifier, no keyword of any
  // kind (and a bare LOCAL reads as DEFAULT), so a zone name is always quoted.
  "time zone": (values) => {
    if (values === "default") return kw("DEFAULT");
    const v = one(values);
    if (v === null || !(isWord(v) || ZONE_VALUES.has(v.kind))) return null;
    return v.kind === "name" ? quoted(v.parts[0]!) : expr(v);
  },
  "session authorization": (values) => (values === "default" ? kw("DEFAULT") : word(values)),
  role: (values, statement) => (statement ? word(values) : null),
  "xml option": (values) => {
    const v = one(values);
    return v?.kind === "name" && v.parts.length === 1 && (v.parts[0] === "document" || v.parts[0] === "content")
      ? kw(v.parts[0].toUpperCase())
      : null;
  },
  "transaction snapshot": string,
  // SCHEMA and NAMES are PG's search_path and client_encoding: a parameter
  // written `schema` or `names` would be another one.
  schema: string,
  names: (values) => (values === "default" ? kw("DEFAULT") : string(values)),
};
// The forms SHOW and RESET take.
const RESET_FORMS: ReadonlySet<string> = new Set(["time zone", "transaction isolation level", "session authorization"]);

// ON is reserved but a SET value all the same, as OFF is; the SET statement
// writes it as it always has, `on`. Any other word is a name, quoted when it
// must be: `expr` would write the words PG reads as functions (`system_user`)
// bare, which no value may be.
const parameterValue = (v: Expr, statement?: true): Doc =>
  v.kind !== "name" || v.parts.length !== 1
    ? expr(v)
    : v.parts[0] === "on"
      ? statement
        ? "on"
        : kw("ON")
      : ident(v.parts[0]!);

/**
 * `name {TO value[, …] | TO DEFAULT | FROM CURRENT}`, the SET of a parameter
 * (after the SET keyword), or one of PG's own forms (`TIME ZONE 'UTC'`,
 * `SCHEMA 'x'`). `statement` is the SET statement's own spelling: its ROLE
 * form, `on` as written, and a TO DEFAULT that never breaks.
 */
export const parameterSet = (name: readonly string[], values: Values, generic?: true, statement?: true): Doc => {
  const form =
    name.length === 1 && !generic && Object.hasOwn(SET_FORMS, name[0]!)
      ? SET_FORMS[name[0]!]!(values, statement)
      : null;
  if (form !== null) return [kw(name[0]!.toUpperCase()), " ", form];
  if (values === "fromCurrent") return [qualified(name), " ", kw("FROM CURRENT")];
  if (values === "default" && statement) return [qualified(name), " ", kw("TO DEFAULT")];
  const value = values === "default" ? kw("DEFAULT") : commaList(values.map((v) => parameterValue(v, statement)));
  return group([qualified(name), " ", kw("TO"), indent([line, value])]);
};

/** SHOW's and RESET's target: ALL, a form, or a parameter's (generic) name. */
export const configTarget = (name: readonly string[], generic?: true): Doc =>
  name.length === 1 && !generic && (name[0] === "all" || RESET_FORMS.has(name[0]!))
    ? kw(name[0]!.toUpperCase())
    : qualified(name);

/** `SET name …`, `RESET name` or `SET [SESSION CHARACTERISTICS AS] TRANSACTION modes`: a role's or database's parameter default. */
export const alterConfig = (a: AlterConfigAction): Doc => {
  switch (a.kind) {
    case "set":
      return [kw("SET"), " ", parameterSet(a.name, a.values, a.generic)];
    case "reset":
      return [kw("RESET"), " ", configTarget(a.name, a.generic)];
    case "setTransaction":
      return [kw("SET"), " ", transactionHead(a.characteristics), transactionModes(a.modes)];
  }
};

// --- transaction modes ---

/** One mode of BEGIN, SET TRANSACTION and their kin. */
export const transactionMode = (m: TransactionMode): string => {
  switch (m.kind) {
    case "isolation":
      return `${kw("ISOLATION LEVEL")} ${kwWords(m.level)}`;
    case "readWrite":
      return kw(m.value ? "READ WRITE" : "READ ONLY");
    case "deferrable":
      return kw(m.value ? "DEFERRABLE" : "NOT DEFERRABLE");
  }
};

/** A mode list, after a space; empty when there are none. */
export const transactionModes = (list: TransactionMode[]): Doc =>
  list.length > 0 ? group(indent([line, commaList(list.map(transactionMode))])) : "";

/** SET's `TRANSACTION` or `SESSION CHARACTERISTICS AS TRANSACTION`. */
export const transactionHead = (characteristics: boolean): string =>
  kw(characteristics ? "SESSION CHARACTERISTICS AS TRANSACTION" : "TRANSACTION");

// --- sequence options ---

/** One sequence option, as CREATE / ALTER SEQUENCE and an identity column take it. */
export const sequenceOption = (o: SequenceOption): Doc => {
  switch (o.kind) {
    case "as":
      return [kw("AS"), " ", typeName(o.type)];
    case "increment":
      return [kw("INCREMENT BY"), " ", expr(o.value)];
    case "minValue":
      return o.value === null ? kw("NO MINVALUE") : [kw("MINVALUE"), " ", expr(o.value)];
    case "maxValue":
      return o.value === null ? kw("NO MAXVALUE") : [kw("MAXVALUE"), " ", expr(o.value)];
    case "start":
      return [kw("START WITH"), " ", expr(o.value)];
    case "restart":
      return o.value === null ? kw("RESTART") : [kw("RESTART WITH"), " ", expr(o.value)];
    case "cache":
      return [kw("CACHE"), " ", expr(o.value)];
    case "cycle":
      return kw(o.value ? "CYCLE" : "NO CYCLE");
    case "ownedBy":
      // A one-part `none` is quoted: bare, it is OWNED BY NONE.
      return [
        kw("OWNED BY"),
        " ",
        o.owner === null
          ? kw("NONE")
          : o.owner.length === 1 && o.owner[0] === "none"
            ? quoted("none")
            : qualified(o.owner),
      ];
    case "sequenceName":
      return [kw("SEQUENCE NAME"), " ", qualified(o.name)];
  }
};

/** `(option option …)`: sequence options, which PG separates with spaces, not commas. */
export const sequenceOptions = (options: readonly SequenceOption[]): Doc =>
  parens(join(line, options.map(sequenceOption)));

/** `-0` for a negative zero with no text of its own, which the number printer would write as `0`. */
export const signedZero = (value: number, raw?: string): string | null =>
  Object.is(value, -0) && raw === undefined ? "-0" : null;
