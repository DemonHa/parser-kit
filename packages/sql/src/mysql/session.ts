// MySQL's session statements: SET (variables, NAMES, CHARACTER SET,
// TRANSACTION, and M7b's PASSWORD, ROLE, DEFAULT ROLE and RESOURCE GROUP, each
// a statement of its own kind, which take accounts and roles as `accounts.ts`
// reads them), USE, LOCK and UNLOCK, transactions (START TRANSACTION, BEGIN,
// COMMIT, ROLLBACK, SAVEPOINT, RELEASE SAVEPOINT, XA), PREPARE, EXECUTE and
// DEALLOCATE, SHOW, DESCRIBE and EXPLAIN. Built by `grammar.ts` over its
// expression rules, `select.ts`'s readers and the statements EXPLAIN takes.
//
// The parser accepts a text exactly when either server's grammar takes it (8.4
// or 8.0): what MySQL refuses after parsing (an unknown variable, character
// set, collation or EXPLAIN format, a table locked twice) parses. Spellings the
// digest keeps are kept as written; what MySQL's lexer reads as one token folds
// (CHAR SET is CHARACTER SET, DESCRIBE is EXPLAIN, SCHEMA is DATABASE, FIELDS
// is COLUMNS), and CHARSET folds to CHARACTER SET, as it does in M5's and M6a's
// statements (the digest check's declared rewrite folds both sides).

import type { Span } from "@parser-kit/core";
import type { Role, Secret } from "./accounts";
import type { Delete, Insert, Update } from "./dml";
import type { Expr } from "./grammar";
import {
  type Alias,
  type DefaultKeyword,
  type ExportOption,
  type Limit,
  type Query,
  type QueryRules,
  readPlainString,
  readTableName,
} from "./select";
import { readOptionNumber } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  isNameToken,
  isOp,
  isPunc,
  isWord,
  nameText,
  readCharsetName,
  readName,
  readPartAfterDot,
  readRole,
  readSysVarParts,
  readUser,
  SYSVAR_SCOPES,
  type SysVarScope,
  type Tok,
  type User,
} from "./tokens";

const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);

// --- the AST ---

type UserVar = Extract<Expr, { kind: "userVar" }>;

/** A system variable SET assigns: `[scope] name` (bare) or (`at`) `@@[scope.]name`, one or two parts. */
export interface SystemVariable {
  kind: "systemVariable";
  /** Written `@@…` rather than bare (the digest keeps the difference). */
  at?: true;
  scope?: SysVarScope;
  /** One or two parts. */
  name: string[];
  span: Span;
}

/** A bare word a system variable may be set to: `SET sql_mode = ON` (never a user variable). */
export interface SetWord {
  kind: "setWord";
  word: "on" | "all" | "binary" | "row" | "system";
  span: Span;
}

export type SetItem =
  | {
      kind: "setVariable";
      target: UserVar | SystemVariable;
      /** Written `:=` rather than `=`. */
      assign?: ":=";
      value: Expr | DefaultKeyword | SetWord;
      span: Span;
    }
  /** `NAMES cs [COLLATE c]`, or `NAMES DEFAULT` (no charset). */
  | { kind: "setNames"; charset?: string; collate?: string; span: Span }
  /** `CHARACTER SET cs` (CHARSET and CHAR SET too), or DEFAULT (no charset). */
  | { kind: "setCharset"; charset?: string; span: Span };

/** `SET item, …`. */
export interface SetStatement {
  kind: "set";
  items: SetItem[];
  span: Span;
}

export type TransactionCharacteristic =
  | { kind: "isolation"; level: "read uncommitted" | "read committed" | "repeatable read" | "serializable" }
  | { kind: "access"; mode: "read only" | "read write" };

/** `SET [scope] TRANSACTION characteristic [, characteristic]`: one level and one access mode at most. */
export interface SetTransaction {
  kind: "setTransaction";
  scope?: SysVarScope;
  characteristics: TransactionCharacteristic[];
  span: Span;
}

/** `USE db`. */
export interface Use {
  kind: "use";
  database: string;
  span: Span;
}

export interface LockedTable {
  name: string[];
  alias?: Alias;
  lock: "read" | "read local" | "write" | "low_priority write";
  span: Span;
}

/** `LOCK {TABLES | TABLE} t [[AS] alias] lock_type, …`. */
export interface LockTables {
  kind: "lockTables";
  keyword: "tables" | "table";
  tables: LockedTable[];
  span: Span;
}

/** `LOCK INSTANCE FOR BACKUP`. */
export interface LockInstance {
  kind: "lockInstance";
  span: Span;
}

/** `UNLOCK {TABLES | TABLE | INSTANCE}`. */
export interface Unlock {
  kind: "unlock";
  what: "tables" | "table" | "instance";
  span: Span;
}

/** `START TRANSACTION [characteristic, …]`. */
export interface StartTransaction {
  kind: "startTransaction";
  characteristics: ("with consistent snapshot" | "read only" | "read write")[];
  span: Span;
}

/** `BEGIN [WORK]`. */
export interface Begin {
  kind: "begin";
  work?: true;
  span: Span;
}

/**
 * `{COMMIT | ROLLBACK} [WORK] [AND [NO] CHAIN] [[NO] RELEASE]`: `chain` and `release` are absent
 * where unwritten and false for the NO forms.
 */
export interface EndTransaction {
  kind: "commit" | "rollback";
  work?: true;
  chain?: boolean;
  release?: boolean;
  span: Span;
}

/** `ROLLBACK [WORK] TO [SAVEPOINT] name`. */
export interface RollbackTo {
  kind: "rollbackTo";
  work?: true;
  /** Written with the SAVEPOINT keyword. */
  savepoint?: true;
  name: string;
  span: Span;
}

/** `SAVEPOINT name`. */
export interface Savepoint {
  kind: "savepoint";
  name: string;
  span: Span;
}

/** `RELEASE SAVEPOINT name`. */
export interface ReleaseSavepoint {
  kind: "releaseSavepoint";
  name: string;
  span: Span;
}

/** An XA transaction id: `gtrid [, bqual [, formatID]]`, each string a string, hex or bit literal. */
export interface Xid {
  gtrid: ExportOption["value"];
  bqual?: ExportOption["value"];
  /** A number (a whole number under 2^64, a decimal or a float) or a hex literal. */
  formatId?: Extract<Expr, { kind: "number" | "hexString" }>;
}

/** `XA {START | BEGIN | END | PREPARE | COMMIT | ROLLBACK} xid [option]`. */
export interface Xa {
  kind: "xa";
  action: "start" | "begin" | "end" | "prepare" | "commit" | "rollback";
  xid: Xid;
  option?: "join" | "resume" | "suspend" | "suspend for migrate" | "one phase";
  span: Span;
}

/** `XA RECOVER [CONVERT XID]`. */
export interface XaRecover {
  kind: "xaRecover";
  convertXid?: true;
  span: Span;
}

/** `PREPARE name FROM {'text' | @var}`: the text isn't parsed. */
export interface Prepare {
  kind: "prepare";
  name: string;
  source: { kind: "string"; value: string } | UserVar;
  span: Span;
}

/** `EXECUTE name [USING @a, …]`. */
export interface Execute {
  kind: "execute";
  name: string;
  using?: UserVar[];
  span: Span;
}

/** `{DEALLOCATE | DROP} PREPARE name`. */
export interface DeallocatePrepare {
  kind: "deallocatePrepare";
  keyword: "deallocate" | "drop";
  name: string;
  span: Span;
}

/** An account (`readUser` in `tokens.ts`). */
export type { User };

/** SHOW's filter: `LIKE 'pattern'` (one plain string) or `WHERE expr`. */
export type ShowFilter = { kind: "like"; pattern: string } | { kind: "where"; expr: Expr };
/** SHOW's `{FROM | IN} db`. */
export interface ShowFrom {
  keyword: "from" | "in";
  name: string;
}

/** SHOW's `{FROM | IN} t` naming a table: `t` or `db.t`. */
export interface ShowTable {
  keyword: "from" | "in";
  name: string[];
}

/** Every SHOW form, one kind, told apart by `show`. */
export type Show = { kind: "show"; span: Span } & (
  | { show: "databases"; filter?: ShowFilter }
  | { show: "tables"; extended?: true; full?: true; from?: ShowFrom; filter?: ShowFilter }
  | { show: "tableStatus" | "openTables" | "events"; from?: ShowFrom; filter?: ShowFilter }
  | { show: "triggers"; full?: true; from?: ShowFrom; filter?: ShowFilter }
  | {
      show: "columns";
      extended?: true;
      full?: true;
      /** The table: `{FROM | IN} t`. */
      table: ShowTable;
      from?: ShowFrom;
      filter?: ShowFilter;
    }
  | {
      show: "index";
      extended?: true;
      keyword: "index" | "indexes" | "keys";
      table: ShowTable;
      from?: ShowFrom;
      where?: Expr;
    }
  | { show: "create"; object: "table" | "view" | "procedure" | "function" | "trigger" | "event"; name: string[] }
  | { show: "createDatabase"; ifNotExists?: true; name: string }
  | { show: "createUser"; user: User }
  | { show: "variables" | "status"; scope?: "global" | "session" | "local"; filter?: ShowFilter }
  | { show: "processlist"; full?: true }
  | { show: "warnings" | "errors"; limit?: Limit }
  | { show: "count"; what: "warnings" | "errors" }
  | { show: "engines"; storage?: true }
  | { show: "engine"; engine: { name: string; string?: true } | "all"; what: "status" | "mutex" | "logs" }
  | { show: "charset" | "collation"; filter?: ShowFilter }
  | { show: "grants"; user?: User; using?: User[] }
  | { show: "routineStatus"; routine: "procedure" | "function"; filter?: ShowFilter }
  | { show: "routineCode"; routine: "procedure" | "function"; name: string[] }
  | { show: "profile"; types: string[]; forQuery?: string; limit?: Limit }
  | { show: "binlogEvents"; relay?: true; log?: string; from?: string; limit?: Limit; channel?: string }
  | { show: "replicaStatus"; slave?: true; channel?: string }
  | {
      show:
        | "privileges"
        | "plugins"
        | "profiles"
        | "binaryLogs"
        | "masterLogs"
        | "replicas"
        | "slaveHosts"
        | "masterStatus"
        | "binaryLogStatus";
    }
);

/** `{EXPLAIN | DESCRIBE | DESC} t [column | 'pattern']`. DESCRIBE is EXPLAIN (one token). */
export interface Describe {
  kind: "describe";
  keyword: "explain" | "desc";
  table: string[];
  column?: { kind: "name"; name: string } | { kind: "pattern"; value: ExportOption["value"] };
  span: Span;
}

/** What EXPLAIN explains: a query, INSERT, REPLACE, UPDATE or DELETE, or a connection's statement. */
export type ExplainTarget = Query | Insert | Update | Delete | { kind: "forConnection"; id: XidNumber; span: Span };
type XidNumber = Extract<Expr, { kind: "number" | "hexString" }>;

/** `{EXPLAIN | DESCRIBE | DESC} [ANALYZE] [FORMAT = f] [INTO @v] [FOR SCHEMA db] statement`. */
export interface Explain {
  kind: "explain";
  keyword: "explain" | "desc";
  analyze?: true;
  /** A name or (`string`) a string. */
  format?: { value: string; string?: true };
  /** 8.4: `INTO @v`. */
  into?: UserVar;
  /** 8.4: `FOR {SCHEMA | DATABASE} db`. */
  schema?: string;
  target: ExplainTarget;
  span: Span;
}

export type SessionStmt =
  | SetStatement
  | SetTransaction
  | Use
  | LockTables
  | LockInstance
  | Unlock
  | StartTransaction
  | Begin
  | EndTransaction
  | RollbackTo
  | Savepoint
  | ReleaseSavepoint
  | Xa
  | XaRecover
  | Prepare
  | Execute
  | DeallocatePrepare
  | Show
  | Describe
  | Explain
  | SetPassword
  | SetRole
  | SetDefaultRole
  | SetResourceGroup;

/** `SET PASSWORD [FOR user] {= 'p' | TO RANDOM} [REPLACE 'old'] [RETAIN CURRENT PASSWORD]`. */
export interface SetPassword {
  kind: "setPassword";
  for?: User;
  /** The new password (`assign`: written `:=`), or TO RANDOM. */
  value: { kind: "password"; password: Secret; assign?: ":=" } | { kind: "random" };
  replace?: Secret;
  retain?: true;
  span: Span;
}

/** `SET ROLE {DEFAULT | NONE | ALL [EXCEPT roles] | roles}`. */
export interface SetRole {
  kind: "setRole";
  roles: "default" | "none" | { all: true; except?: Role[] } | Role[];
  span: Span;
}

/** `SET DEFAULT ROLE {NONE | ALL | roles} TO roles`. */
export interface SetDefaultRole {
  kind: "setDefaultRole";
  roles: "none" | "all" | Role[];
  to: Role[];
  span: Span;
}

/** `SET RESOURCE GROUP name [FOR id [[,] id …]]`: each id as written, `comma` when a comma comes before it. */
export interface SetResourceGroup {
  kind: "setResourceGroup";
  name: string;
  threads?: { id: string; comma?: true }[];
  span: Span;
}

// --- the rules ---

export interface SessionBase {
  /** A whole expression, read directly. */
  readExpr: (ctx: Ctx) => Expr;
  /** A literal at the cursor (a number, a string, a hex or bit string, …), or null. */
  literal: (ctx: Ctx) => Expr | null;
  queries: QueryRules;
  /** The statement EXPLAIN explains, the cursor on its first word or `(`. */
  explainable: (ctx: Ctx) => Query | Insert | Update | Delete;
  /** Whether a statement EXPLAIN explains starts at the cursor. */
  startsExplainable: (ctx: Ctx) => boolean;
  /** Whether a name token followed by `(` is MySQL's function token (COUNT touching `(`). */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
}

export interface SessionRules {
  /** Whether a session statement starts at the cursor. */
  starts: (ctx: Ctx) => boolean;
  /** A session statement, the cursor on its first word. */
  statement: (ctx: Ctx) => SessionStmt;
}

const MAX_ULONGLONG = 2n ** 64n - 1n;
/** Words SET's bare variable name never is: they lead a scope or a NAMES item. */
const NOT_VARIABLES = new Set([...SYSVAR_SCOPES, "names"]);
/** GLOBAL, SESSION and LOCAL are never the first of a two-part name. */
const NOT_FIRST_OF_TWO = new Set(["global", "session", "local"]);
const ISOLATION_LEVELS = [
  ["read", "uncommitted"],
  ["read", "committed"],
  ["repeatable", "read"],
  ["serializable"],
] as const;
const PROFILE_TYPES = [
  ["all"],
  ["block", "io"],
  ["context", "switches"],
  ["cpu"],
  ["ipc"],
  ["memory"],
  ["page", "faults"],
  ["source"],
  ["swaps"],
] as const;
const LEADS = [
  "set",
  "use",
  "lock",
  "unlock",
  "start",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "release",
  "xa",
  "prepare",
  "execute",
  "deallocate",
  "drop",
  "show",
  "describe",
  "desc",
  "explain",
];

export const sessionRules = (base: SessionBase): SessionRules => {
  const q = base.queries;
  const expr = base.readExpr;

  /** Whether the next words are `words`, in order. */
  const ahead = (ctx: Ctx, ...words: string[]): boolean => words.every((w, i) => word(ctx.peekAhead(i), w));
  /** Reads `words` if they come next. */
  const eatWords = (ctx: Ctx, ...words: string[]): boolean => {
    if (!ahead(ctx, ...words)) return false;
    for (const _ of words) ctx.next();
    return true;
  };
  const isAssign = (tok: Tok | null) => isOp(tok, "=", ":=");
  /** Whether the token after a word makes the word a variable (`= 1`, `:= 1`, or `.x`, a first part). */
  const variableNext = (tok: Tok | null) => isAssign(tok) || punc(tok, ".");

  /** MySQL's NUM: a whole number up to 2^31 - 1, as written. */
  const smallWhole = (ctx: Ctx, what: string): string => {
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^\d+$/.test(tok.value) || BigInt(tok.value) > 2147483647n) {
      return expected(ctx, what);
    }
    return ctx.next()!.value;
  };
  /** MySQL's ulong_num (XA's formatID): a whole number under 2^64, a decimal, a float or a hex literal. */
  const ulongNum = (ctx: Ctx, what: string): XidNumber => {
    const tok = ctx.peek();
    const integer = tok?.type === "number" && /^\d+$/.test(tok.value);
    const ok =
      (tok?.type === "number" && (!integer || BigInt(tok.value) <= MAX_ULONGLONG)) || tok?.type === "hexstring";
    if (!ok) return expected(ctx, what);
    return base.literal(ctx) as XidNumber;
  };
  /** MySQL's real_ulong_num (EXPLAIN FOR CONNECTION): a whole number under 2^64 or a hex literal. */
  const connectionId = (ctx: Ctx): XidNumber => {
    const tok = ctx.peek();
    const ok =
      (tok?.type === "number" && /^\d+$/.test(tok.value) && BigInt(tok.value) <= MAX_ULONGLONG) ||
      tok?.type === "hexstring";
    if (!ok) return expected(ctx, "a connection id");
    return base.literal(ctx) as XidNumber;
  };
  const userVar = (ctx: Ctx, what = "a user variable"): UserVar => {
    const tok = ctx.peek();
    if (tok?.type !== "uservar") return expected(ctx, what);
    ctx.next();
    return { kind: "userVar", name: tok.value, span: tok.position };
  };

  // --- SET ---

  /** Whether a scope word leads here: one followed by `.` is a variable's first part (`SET persist.x`). */
  const scopeHere = (ctx: Ctx): boolean => word(ctx.peek(), ...SYSVAR_SCOPES) && !punc(ctx.peekAhead(1), ".");

  /** Whether `[scope] TRANSACTION` (not a variable named or starting with transaction) starts at the cursor. */
  const startsSetTransaction = (ctx: Ctx): boolean => {
    const scoped = scopeHere(ctx) ? 1 : 0;
    return word(ctx.peekAhead(scoped), "transaction") && !variableNext(ctx.peekAhead(scoped + 1));
  };

  const readSetTransaction = (ctx: Ctx, start: Span["start"]): SetTransaction => {
    let scope: SysVarScope | undefined;
    if (scopeHere(ctx)) scope = ctx.next()!.value as SysVarScope;
    expectWord(ctx, "transaction");
    const characteristics: TransactionCharacteristic[] = [];
    do {
      const has = (kind: string) => characteristics.some((c) => c.kind === kind);
      if (!has("isolation") && ahead(ctx, "isolation", "level")) {
        ctx.next();
        ctx.next();
        const level = ISOLATION_LEVELS.find((words) => ahead(ctx, ...words));
        if (level === undefined) return expected(ctx, "an isolation level");
        for (const _ of level) ctx.next();
        characteristics.push({ kind: "isolation", level: level.join(" ") as never });
      } else if (!has("access") && (ahead(ctx, "read", "only") || ahead(ctx, "read", "write"))) {
        ctx.next();
        characteristics.push({ kind: "access", mode: `read ${ctx.next()!.value}` as "read only" | "read write" });
      } else {
        // One isolation level and one access mode at most: name what may still come.
        const left = [!has("isolation") && "ISOLATION LEVEL", !has("access") && "READ ONLY or READ WRITE"];
        return expected(ctx, left.filter((x) => x).join(", "));
      }
    } while (characteristics.length < 2 && eatPunc(ctx, ","));
    return { kind: "setTransaction", ...(scope && { scope }), characteristics, span: ctx.spanFrom(start) };
  };

  /** A bare system variable name: one or two parts, the first no scope word, NAMES, or (`first`) PASSWORD. */
  const bareVariable = (ctx: Ctx, first: boolean): string[] => {
    const tok = ctx.peek();
    const two = punc(ctx.peekAhead(1), ".");
    let head: string;
    if (two && word(tok, "default")) {
      // MySQL's `DEFAULT . name` (a structured variable: `SET DEFAULT.key_buffer_size = 1`).
      ctx.next();
      head = nameText(tok!);
    } else {
      // Alone, no scope word, NAMES or (first) PASSWORD; first of two, no scope word. A word a dot and
      // a name touch is a name, not a keyword (a `qident` here): `SET persist.x` is the two parts,
      // `SET persist .x` the scope keyword, and a syntax error.
      const refused =
        tok?.type === "ident" &&
        (two
          ? NOT_FIRST_OF_TWO.has(tok.value) || tok.value === "persist" || tok.value === "persist_only"
          : NOT_VARIABLES.has(tok.value) || (first && tok.value === "password"));
      // GLOBAL, SESSION and LOCAL are never the first of two parts, backticked or touching the dot.
      const scopeFirst = two && isNameToken(tok) && NOT_FIRST_OF_TWO.has(nameText(tok).toLowerCase());
      if (!isNameToken(tok) || refused || scopeFirst) return expected(ctx, "a variable");
      ctx.next();
      head = nameText(tok);
    }
    if (!eatPunc(ctx, ".")) return [head];
    if (NOT_FIRST_OF_TWO.has(head.toLowerCase())) return expected(ctx, "a variable");
    return [head, readPartAfterDot(ctx)];
  };

  /** A system variable's value: an expression, DEFAULT, or a bare ON, ALL, BINARY, ROW or SYSTEM. */
  const systemValue = (ctx: Ctx): Expr | DefaultKeyword | SetWord => {
    const tok = ctx.peek();
    const alone = (next: Tok | null) => next === null || punc(next, ",") || punc(next, ";");
    if (word(tok, "on", "all", "system") || (word(tok, "binary", "row") && alone(ctx.peekAhead(1)))) {
      ctx.next();
      return { kind: "setWord", word: tok!.value as SetWord["word"], span: tok!.position };
    }
    if (word(tok, "default") && alone(ctx.peekAhead(1))) {
      ctx.next();
      return { kind: "default", span: tok!.position };
    }
    return expr(ctx);
  };

  const setItem = (ctx: Ctx, first: boolean): SetItem => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (word(tok, "names") && !variableNext(ctx.peekAhead(1))) {
      ctx.next();
      if (eatWord(ctx, "default")) return { kind: "setNames", span: ctx.spanFrom(start) };
      const charset = readCharsetName(ctx);
      const item: Extract<SetItem, { kind: "setNames" }> = { kind: "setNames", charset, span: tok!.position };
      if (eatWord(ctx, "collate")) item.collate = readCharsetName(ctx);
      return { ...item, span: ctx.spanFrom(start) };
    }
    const charsetWords =
      word(tok, "character", "char") && word(ctx.peekAhead(1), "set")
        ? 2
        : word(tok, "charset") && !variableNext(ctx.peekAhead(1))
          ? 1
          : 0;
    if (charsetWords > 0) {
      for (let i = 0; i < charsetWords; i++) ctx.next();
      if (eatWord(ctx, "default")) return { kind: "setCharset", span: ctx.spanFrom(start) };
      return { kind: "setCharset", charset: readCharsetName(ctx), span: ctx.spanFrom(start) };
    }
    let target: UserVar | SystemVariable;
    if (tok?.type === "uservar") target = userVar(ctx);
    else if (tok?.type === "sysvar" || tok?.type === "qsysvar") {
      const { scope, parts: name } = readSysVarParts(ctx, true);
      target = { kind: "systemVariable", at: true, ...(scope && { scope }), name, span: ctx.spanFrom(start) };
    } else {
      let scope: SysVarScope | undefined;
      if (scopeHere(ctx)) scope = ctx.next()!.value as SysVarScope;
      const name = bareVariable(ctx, first && scope === undefined);
      target = { kind: "systemVariable", ...(scope && { scope }), name, span: ctx.spanFrom(start) };
    }
    const op = ctx.peek();
    if (!isAssign(op)) return expected(ctx, '"=" or ":="');
    ctx.next();
    const value = target.kind === "userVar" ? expr(ctx) : systemValue(ctx);
    return {
      kind: "setVariable",
      target,
      ...(op!.value === ":=" && { assign: ":=" as const }),
      value,
      span: ctx.spanFrom(start),
    };
  };

  // --- SET's account forms ---

  const secret = (ctx: Ctx): Secret => {
    const at = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "string") return expected(ctx, "a password string");
    ctx.next();
    return { value: tok.value, span: ctx.spanFrom(at) };
  };
  const roleList = (ctx: Ctx): Role[] => {
    const list = [readRole(ctx)];
    while (eatPunc(ctx, ",")) list.push(readRole(ctx));
    return list;
  };
  /**
   * SET PASSWORD, ROLE, DEFAULT ROLE or RESOURCE GROUP at the cursor (after SET), or null. Each stands
   * alone. PASSWORD leads only before `=`, `:=`, FOR or TO; ROLE before anything but `=`, `:=` or `.`
   * (`SET role = 1` and `SET role .x = 1` set variables, as on both servers); RESOURCE before GROUP.
   */
  const setAccountForm = (ctx: Ctx, start: Span["start"]): SessionStmt | null => {
    const tok = ctx.peek();
    const next = ctx.peekAhead(1);
    if (word(tok, "password") && (isAssign(next) || word(next, "for", "to"))) {
      ctx.next();
      const node: Omit<SetPassword, "span" | "value" | "kind"> = {};
      if (eatWord(ctx, "for")) node.for = readUser(ctx);
      let value: SetPassword["value"];
      if (eatWord(ctx, "to")) {
        expectWord(ctx, "random");
        value = { kind: "random" };
      } else {
        const op = ctx.peek();
        if (!isAssign(op)) return expected(ctx, '"=", ":=" or TO RANDOM');
        ctx.next();
        value = { kind: "password", password: secret(ctx), ...(op!.value === ":=" && { assign: ":=" as const }) };
      }
      if (eatWord(ctx, "replace")) node.replace = secret(ctx);
      if (word(ctx.peek(), "retain")) {
        ctx.next();
        expectWord(ctx, "current");
        expectWord(ctx, "password");
        node.retain = true;
      }
      return { ...node, kind: "setPassword", value, span: ctx.spanFrom(start) };
    }
    if (word(tok, "role") && !isAssign(next) && !punc(next, ".")) {
      ctx.next();
      let roles: SetRole["roles"];
      if (eatWord(ctx, "default")) roles = "default";
      else if (eatWord(ctx, "none")) roles = "none";
      else if (eatWord(ctx, "all"))
        roles = eatWord(ctx, "except") ? { all: true, except: roleList(ctx) } : { all: true };
      else roles = roleList(ctx);
      return { kind: "setRole", roles, span: ctx.spanFrom(start) };
    }
    if (word(tok, "default") && word(next, "role")) {
      ctx.next();
      ctx.next();
      const roles: SetDefaultRole["roles"] = eatWord(ctx, "none")
        ? "none"
        : eatWord(ctx, "all")
          ? "all"
          : roleList(ctx);
      expectWord(ctx, "to");
      return { kind: "setDefaultRole", roles, to: roleList(ctx), span: ctx.spanFrom(start) };
    }
    if (word(tok, "resource") && word(next, "group")) {
      ctx.next();
      ctx.next();
      const name = readName(ctx, "a resource group name");
      const node: SetResourceGroup = { kind: "setResourceGroup", name, span: undefined as unknown as Span };
      if (eatWord(ctx, "for")) {
        const threads: NonNullable<SetResourceGroup["threads"]> = [{ id: readOptionNumber(ctx, "real").text }];
        for (;;) {
          const comma = punc(ctx.peek(), ",");
          if (comma) ctx.next();
          else if (ctx.peek()?.type !== "number" && ctx.peek()?.type !== "hexstring") break;
          threads.push({ id: readOptionNumber(ctx, "real").text, ...(comma && { comma: true as const }) });
        }
        node.threads = threads;
      }
      return { ...node, span: ctx.spanFrom(start) };
    }
    return null;
  };

  const readSet = (ctx: Ctx, start: Span["start"]): SessionStmt => {
    expectWord(ctx, "set");
    const form = setAccountForm(ctx, start);
    if (form !== null) return form;
    if (startsSetTransaction(ctx)) return readSetTransaction(ctx, start);
    const items = [setItem(ctx, true)];
    while (eatPunc(ctx, ",")) items.push(setItem(ctx, false));
    return { kind: "set", items, span: ctx.spanFrom(start) };
  };

  // --- LOCK and UNLOCK ---

  const lockedTable = (ctx: Ctx): LockedTable => {
    const start = ctx.position();
    const name = readTableName(ctx);
    const node: Omit<LockedTable, "span" | "lock"> = { name };
    if (eatWord(ctx, "as")) {
      const at = ctx.position();
      node.alias = { name: readName(ctx, "an alias"), as: true, span: ctx.spanFrom(at) };
    } else if (isNameToken(ctx.peek())) {
      const tok = ctx.next()!;
      node.alias = { name: nameText(tok), span: tok.position };
    }
    let lock: LockedTable["lock"];
    if (eatWord(ctx, "read")) lock = eatWord(ctx, "local") ? "read local" : "read";
    else if (eatWord(ctx, "write")) lock = "write";
    else if (eatWords(ctx, "low_priority", "write")) lock = "low_priority write";
    else return expected(ctx, "READ or WRITE");
    return { ...node, lock, span: ctx.spanFrom(start) };
  };

  const readLock = (ctx: Ctx, start: Span["start"]): LockTables | LockInstance => {
    expectWord(ctx, "lock");
    if (eatWord(ctx, "instance")) {
      expectWord(ctx, "for");
      expectWord(ctx, "backup");
      return { kind: "lockInstance", span: ctx.spanFrom(start) };
    }
    const keyword = eatWord(ctx, "tables") ? "tables" : eatWord(ctx, "table") ? "table" : null;
    if (keyword === null) return expected(ctx, "TABLES, TABLE or INSTANCE");
    const tables = [lockedTable(ctx)];
    while (eatPunc(ctx, ",")) tables.push(lockedTable(ctx));
    return { kind: "lockTables", keyword, tables, span: ctx.spanFrom(start) };
  };

  const readUnlock = (ctx: Ctx, start: Span["start"]): Unlock => {
    expectWord(ctx, "unlock");
    const tok = ctx.peek();
    if (!word(tok, "tables", "table", "instance")) return expected(ctx, "TABLES, TABLE or INSTANCE");
    ctx.next();
    return { kind: "unlock", what: tok!.value as Unlock["what"], span: ctx.spanFrom(start) };
  };

  // --- transactions ---

  const readStart = (ctx: Ctx, start: Span["start"]): StartTransaction => {
    expectWord(ctx, "start");
    expectWord(ctx, "transaction");
    const characteristics: StartTransaction["characteristics"] = [];
    const characteristic = (): void => {
      const access = characteristics.some((c) => c !== "with consistent snapshot");
      if (eatWords(ctx, "with", "consistent", "snapshot")) characteristics.push("with consistent snapshot");
      else if (!access && ahead(ctx, "read", "only")) {
        eatWords(ctx, "read", "only");
        characteristics.push("read only");
      } else if (!access && eatWords(ctx, "read", "write")) characteristics.push("read write");
      else expected(ctx, access ? "WITH CONSISTENT SNAPSHOT" : "WITH CONSISTENT SNAPSHOT, READ ONLY or READ WRITE");
    };
    if (word(ctx.peek(), "with", "read")) {
      characteristic();
      while (eatPunc(ctx, ",")) characteristic();
    }
    return { kind: "startTransaction", characteristics, span: ctx.spanFrom(start) };
  };

  const readEnd = (ctx: Ctx, start: Span["start"]): EndTransaction | RollbackTo => {
    const kind = ctx.next()!.value as "commit" | "rollback";
    const work = eatWord(ctx, "work");
    if (kind === "rollback" && eatWord(ctx, "to")) {
      const savepoint = eatWord(ctx, "savepoint");
      const name = readName(ctx, "a savepoint name");
      return {
        kind: "rollbackTo",
        ...(work && { work: true as const }),
        ...(savepoint && { savepoint: true as const }),
        name,
        span: ctx.spanFrom(start),
      };
    }
    const node: Omit<EndTransaction, "span"> = { kind };
    if (work) node.work = true;
    if (eatWord(ctx, "and")) {
      node.chain = !eatWord(ctx, "no");
      expectWord(ctx, "chain");
    }
    if (eatWords(ctx, "no", "release")) node.release = false;
    // AND CHAIN RELEASE contradicts itself: a syntax error on both servers.
    else if (node.chain !== true && eatWord(ctx, "release")) node.release = true;
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- XA ---

  const readXid = (ctx: Ctx): Xid => {
    const xid: Xid = { gtrid: q.exportValue(ctx) };
    if (eatPunc(ctx, ",")) {
      xid.bqual = q.exportValue(ctx);
      if (eatPunc(ctx, ",")) xid.formatId = ulongNum(ctx, "a format id");
    }
    return xid;
  };

  const readXa = (ctx: Ctx, start: Span["start"]): Xa | XaRecover => {
    expectWord(ctx, "xa");
    if (eatWord(ctx, "recover")) {
      const convert = eatWords(ctx, "convert", "xid");
      return { kind: "xaRecover", ...(convert && { convertXid: true as const }), span: ctx.spanFrom(start) };
    }
    const tok = ctx.peek();
    if (!word(tok, "start", "begin", "end", "prepare", "commit", "rollback")) {
      return expected(ctx, "START, BEGIN, END, PREPARE, COMMIT, ROLLBACK or RECOVER");
    }
    ctx.next();
    const action = tok!.value as Xa["action"];
    const node: Omit<Xa, "span"> = { kind: "xa", action, xid: readXid(ctx) };
    if (action === "start" || action === "begin") {
      if (word(ctx.peek(), "join", "resume")) node.option = ctx.next()!.value as "join" | "resume";
    } else if (action === "end") {
      if (eatWord(ctx, "suspend")) node.option = eatWords(ctx, "for", "migrate") ? "suspend for migrate" : "suspend";
    } else if (action === "commit" && eatWords(ctx, "one", "phase")) node.option = "one phase";
    return { ...node, span: ctx.spanFrom(start) };
  };

  // --- PREPARE, EXECUTE, DEALLOCATE ---

  const readPrepare = (ctx: Ctx, start: Span["start"]): Prepare => {
    expectWord(ctx, "prepare");
    const name = readName(ctx, "a statement name");
    expectWord(ctx, "from");
    const tok = ctx.peek();
    const source: Prepare["source"] =
      tok?.type === "uservar"
        ? userVar(ctx)
        : { kind: "string", value: readPlainString(ctx, "a string or a user variable") };
    return { kind: "prepare", name, source, span: ctx.spanFrom(start) };
  };

  const readExecute = (ctx: Ctx, start: Span["start"]): Execute => {
    expectWord(ctx, "execute");
    const node: Omit<Execute, "span"> = { kind: "execute", name: readName(ctx, "a statement name") };
    if (eatWord(ctx, "using")) {
      const using = [userVar(ctx)];
      while (eatPunc(ctx, ",")) using.push(userVar(ctx));
      node.using = using;
    }
    return { ...node, span: ctx.spanFrom(start) };
  };

  const readDeallocate = (ctx: Ctx, start: Span["start"]): DeallocatePrepare => {
    const keyword = ctx.next()!.value as "deallocate" | "drop";
    expectWord(ctx, "prepare");
    return { kind: "deallocatePrepare", keyword, name: readName(ctx, "a statement name"), span: ctx.spanFrom(start) };
  };

  // --- users ---

  // --- SHOW ---

  const filter = (ctx: Ctx): ShowFilter | undefined => {
    if (eatWord(ctx, "like")) return { kind: "like", pattern: readPlainString(ctx) };
    if (eatWord(ctx, "where")) return { kind: "where", expr: expr(ctx) };
    return undefined;
  };
  const fromDb = (ctx: Ctx): ShowFrom | undefined => {
    const tok = ctx.peek();
    if (!word(tok, "from", "in")) return undefined;
    ctx.next();
    return { keyword: tok!.value as "from" | "in", name: readName(ctx, "a database name") };
  };
  /** `[{FROM | IN} db] [filter]` (and the filter alone where `db` is false). */
  const dbAndFilter = (ctx: Ctx, db = true) => {
    const node: { from?: ShowFrom; filter?: ShowFilter } = {};
    const from = db ? fromDb(ctx) : undefined;
    if (from) node.from = from;
    const f = filter(ctx);
    if (f) node.filter = f;
    return node;
  };
  const limit = (ctx: Ctx): { limit?: Limit } => (eatWord(ctx, "limit") ? { limit: q.readLimit(ctx) } : {});
  const channel = (ctx: Ctx): { channel?: string } =>
    eatWords(ctx, "for", "channel") ? { channel: readPlainString(ctx, "a channel name") } : {};

  type ShowBody = Show extends infer S ? (S extends Show ? Omit<S, "kind" | "span"> : never) : never;

  const showBody = (ctx: Ctx): ShowBody => {
    const tok = ctx.peek();
    if (eatWord(ctx, "databases") || eatWord(ctx, "schemas")) return { show: "databases", ...dbAndFilter(ctx, false) };
    // [EXTENDED] [FULL] TABLES | COLUMNS; [EXTENDED] INDEX; [FULL] TRIGGERS | PROCESSLIST.
    const extended = eatWord(ctx, "extended");
    const full = eatWord(ctx, "full");
    const flags = { ...(extended && { extended: true as const }), ...(full && { full: true as const }) };
    if (eatWord(ctx, "tables")) return { show: "tables", ...flags, ...dbAndFilter(ctx) };
    if (word(ctx.peek(), "columns", "fields")) {
      ctx.next();
      const at = ctx.peek();
      if (!word(at, "from", "in")) return expected(ctx, "FROM or IN");
      ctx.next();
      const table = { keyword: at!.value as "from" | "in", name: readTableName(ctx) };
      return { show: "columns", ...flags, table, ...dbAndFilter(ctx) };
    }
    if (!full && word(ctx.peek(), "index", "indexes", "keys")) {
      const keyword = ctx.next()!.value as "index" | "indexes" | "keys";
      const at = ctx.peek();
      if (!word(at, "from", "in")) return expected(ctx, "FROM or IN");
      ctx.next();
      const table = { keyword: at!.value as "from" | "in", name: readTableName(ctx) };
      const node: Extract<ShowBody, { show: "index" }> = { show: "index", ...flags, keyword, table };
      const from = fromDb(ctx);
      if (from) node.from = from;
      if (eatWord(ctx, "where")) node.where = expr(ctx);
      return node;
    }
    if (extended) return expected(ctx, full ? "TABLES or COLUMNS" : "TABLES, COLUMNS or INDEX");
    if (full) {
      if (eatWord(ctx, "triggers")) return { show: "triggers", full: true, ...dbAndFilter(ctx) };
      if (eatWord(ctx, "processlist")) return { show: "processlist", full: true };
      return expected(ctx, "TABLES, COLUMNS, TRIGGERS or PROCESSLIST");
    }
    if (eatWord(ctx, "triggers")) return { show: "triggers", ...dbAndFilter(ctx) };
    if (eatWord(ctx, "processlist")) return { show: "processlist" };
    if (eatWords(ctx, "table", "status")) return { show: "tableStatus", ...dbAndFilter(ctx) };
    if (eatWords(ctx, "open", "tables")) return { show: "openTables", ...dbAndFilter(ctx) };
    if (eatWord(ctx, "events")) return { show: "events", ...dbAndFilter(ctx) };
    if (eatWord(ctx, "create")) {
      const object = ctx.peek();
      if (word(object, "database", "schema")) {
        ctx.next();
        const ifNotExists = eatWords(ctx, "if", "not", "exists");
        return {
          show: "createDatabase",
          ...(ifNotExists && { ifNotExists: true as const }),
          name: readName(ctx, "a database name"),
        };
      }
      if (eatWord(ctx, "user")) return { show: "createUser", user: readUser(ctx) };
      if (!word(object, "table", "view", "procedure", "function", "trigger", "event")) {
        return expected(ctx, "TABLE, VIEW, DATABASE, PROCEDURE, FUNCTION, TRIGGER, EVENT or USER");
      }
      ctx.next();
      return { show: "create", object: object!.value as never, name: readTableName(ctx, "a name") };
    }
    const scope = word(tok, "global", "session", "local")
      ? (ctx.next()!.value as "global" | "session" | "local")
      : undefined;
    if (word(ctx.peek(), "variables", "status")) {
      const what = ctx.next()!.value as "variables" | "status";
      return { show: what, ...(scope && { scope }), ...dbAndFilter(ctx, false) };
    }
    if (scope !== undefined) return expected(ctx, "VARIABLES or STATUS");
    if (word(ctx.peek(), "warnings", "errors"))
      return { show: ctx.next()!.value as "warnings" | "errors", ...limit(ctx) };
    if (word(tok, "count") && base.functionSymbol(tok!, ctx.peekAhead(1))) {
      ctx.next();
      expectPunc(ctx, "(");
      if (!isOp(ctx.peek(), "*")) return expected(ctx, '"*"');
      ctx.next();
      expectPunc(ctx, ")");
      const what = ctx.peek();
      if (!word(what, "warnings", "errors")) return expected(ctx, "WARNINGS or ERRORS");
      ctx.next();
      return { show: "count", what: what!.value as "warnings" | "errors" };
    }
    if (eatWord(ctx, "engines")) return { show: "engines" };
    if (eatWords(ctx, "storage", "engines")) return { show: "engines", storage: true };
    if (eatWord(ctx, "engine")) {
      let engine: Extract<ShowBody, { show: "engine" }>["engine"];
      const name = ctx.peek();
      if (eatWord(ctx, "all")) engine = "all";
      else if (name?.type === "string") {
        ctx.next();
        engine = { name: name.value, string: true };
      } else engine = { name: readName(ctx, "an engine name") };
      const what = ctx.peek();
      if (!word(what, "status", "mutex", "logs")) return expected(ctx, "STATUS, MUTEX or LOGS");
      ctx.next();
      return { show: "engine", engine, what: what!.value as "status" | "mutex" | "logs" };
    }
    if (eatWords(ctx, "character", "set") || eatWords(ctx, "char", "set") || eatWord(ctx, "charset")) {
      return { show: "charset", ...dbAndFilter(ctx, false) };
    }
    if (eatWord(ctx, "collation")) return { show: "collation", ...dbAndFilter(ctx, false) };
    if (eatWord(ctx, "grants")) {
      if (!eatWord(ctx, "for")) return { show: "grants" };
      const node: Extract<ShowBody, { show: "grants" }> = { show: "grants", user: readUser(ctx) };
      if (eatWord(ctx, "using")) {
        const using = [readUser(ctx)];
        while (eatPunc(ctx, ",")) using.push(readUser(ctx));
        node.using = using;
      }
      return node;
    }
    if (word(tok, "procedure", "function")) {
      ctx.next();
      const routine = tok!.value as "procedure" | "function";
      if (eatWord(ctx, "status")) return { show: "routineStatus", routine, ...dbAndFilter(ctx, false) };
      if (eatWord(ctx, "code")) return { show: "routineCode", routine, name: readTableName(ctx, "a routine name") };
      return expected(ctx, "STATUS or CODE");
    }
    if (eatWord(ctx, "privileges")) return { show: "privileges" };
    if (eatWord(ctx, "plugins")) return { show: "plugins" };
    if (eatWord(ctx, "profiles")) return { show: "profiles" };
    if (eatWord(ctx, "profile")) {
      const types: string[] = [];
      const type = () => {
        const found = PROFILE_TYPES.find((words) => ahead(ctx, ...words));
        if (found === undefined) return expected(ctx, "a profile type");
        for (const _ of found) ctx.next();
        types.push(found.join(" "));
      };
      if (PROFILE_TYPES.some((words) => word(ctx.peek(), words[0]))) {
        type();
        while (eatPunc(ctx, ",")) type();
      }
      const node: Extract<ShowBody, { show: "profile" }> = { show: "profile", types };
      // MySQL's NUM: a whole number up to 2^31 - 1 (a larger one is another token there).
      if (eatWords(ctx, "for", "query")) node.forQuery = smallWhole(ctx, "a query number");
      return { ...node, ...limit(ctx) };
    }
    if (eatWords(ctx, "binary", "logs")) return { show: "binaryLogs" };
    if (eatWords(ctx, "binary", "log", "status")) return { show: "binaryLogStatus" };
    if (eatWords(ctx, "master", "logs")) return { show: "masterLogs" };
    if (eatWords(ctx, "master", "status")) return { show: "masterStatus" };
    if (word(tok, "binlog", "relaylog") && word(ctx.peekAhead(1), "events")) {
      ctx.next();
      ctx.next();
      const relay = tok!.value === "relaylog";
      const node: Extract<ShowBody, { show: "binlogEvents" }> = { show: "binlogEvents" };
      if (relay) node.relay = true;
      if (eatWord(ctx, "in")) node.log = readPlainString(ctx, "a log name");
      // MySQL's ulonglong_num: any whole number, decimal or float (no hex).
      if (eatWord(ctx, "from")) {
        const tok = ctx.peek();
        if (tok?.type !== "number") return expected(ctx, "a log position");
        node.from = ctx.next()!.value;
      }
      Object.assign(node, limit(ctx));
      return relay ? { ...node, ...channel(ctx) } : node;
    }
    if (word(tok, "replica", "slave") && word(ctx.peekAhead(1), "status")) {
      ctx.next();
      ctx.next();
      return { show: "replicaStatus", ...(tok!.value === "slave" && { slave: true as const }), ...channel(ctx) };
    }
    if (eatWord(ctx, "replicas")) return { show: "replicas" };
    if (eatWords(ctx, "slave", "hosts")) return { show: "slaveHosts" };
    return expected(ctx, "something to show");
  };

  const readShow = (ctx: Ctx, start: Span["start"]): Show => {
    expectWord(ctx, "show");
    const body = showBody(ctx);
    return { kind: "show", ...body, span: ctx.spanFrom(start) } as Show;
  };

  // --- DESCRIBE and EXPLAIN ---

  const readExplain = (ctx: Ctx, start: Span["start"]): Describe | Explain => {
    const lead = ctx.next()!.value;
    const keyword = lead === "desc" ? "desc" : "explain";
    const statementForm =
      word(ctx.peek(), "analyze", "into", "for") ||
      (word(ctx.peek(), "format") && isOp(ctx.peekAhead(1), "=")) ||
      base.startsExplainable(ctx);
    if (!statementForm) {
      if (word(ctx.peek(), "load", "call")) return expected(ctx, "a query, INSERT, REPLACE, UPDATE or DELETE");
      const node: Omit<Describe, "span"> = { kind: "describe", keyword, table: readTableName(ctx) };
      const tok = ctx.peek();
      if (tok !== null && ["string", "hexstring", "bitstring"].includes(tok.type)) {
        node.column = { kind: "pattern", value: q.exportValue(ctx) };
      } else if (isNameToken(tok)) {
        ctx.next();
        node.column = { kind: "name", name: nameText(tok) };
      }
      return { ...node, span: ctx.spanFrom(start) };
    }
    const node: Omit<Explain, "span" | "target"> = { kind: "explain", keyword };
    if (eatWord(ctx, "analyze")) node.analyze = true;
    if (word(ctx.peek(), "format") && isOp(ctx.peekAhead(1), "=")) {
      ctx.next();
      ctx.next();
      const tok = ctx.peek();
      if (tok?.type === "string") {
        ctx.next();
        node.format = { value: tok.value, string: true };
      } else node.format = { value: readName(ctx, "a format name") };
    }
    // ANALYZE takes no INTO: a syntax error on both servers.
    if (!node.analyze && eatWord(ctx, "into")) node.into = userVar(ctx);
    if (eatWords(ctx, "for", "connection")) {
      const at = ctx.position();
      const id = connectionId(ctx);
      return { ...node, target: { kind: "forConnection", id, span: ctx.spanFrom(at) }, span: ctx.spanFrom(start) };
    }
    if (word(ctx.peek(), "for") && word(ctx.peekAhead(1), "schema", "database")) {
      ctx.next();
      ctx.next();
      node.schema = readName(ctx, "a database name");
    }
    if (!base.startsExplainable(ctx)) return expected(ctx, "a query, INSERT, REPLACE, UPDATE or DELETE");
    const target = base.explainable(ctx);
    return { ...node, target, span: ctx.spanFrom(start) };
  };

  return {
    // DROP leads only DROP PREPARE here; `ddl.ts` takes every other DROP.
    starts: (ctx) => word(ctx.peek(), ...LEADS),
    statement: (ctx) => {
      const start = ctx.position();
      const tok = ctx.peek()!;
      switch (tok.value) {
        case "set":
          return readSet(ctx, start);
        case "use": {
          ctx.next();
          return { kind: "use", database: readName(ctx, "a database name"), span: ctx.spanFrom(start) };
        }
        case "lock":
          return readLock(ctx, start);
        case "unlock":
          return readUnlock(ctx, start);
        case "start":
          return readStart(ctx, start);
        case "begin": {
          ctx.next();
          const work = eatWord(ctx, "work");
          return { kind: "begin", ...(work && { work: true as const }), span: ctx.spanFrom(start) };
        }
        case "commit":
        case "rollback":
          return readEnd(ctx, start);
        case "savepoint": {
          ctx.next();
          return { kind: "savepoint", name: readName(ctx, "a savepoint name"), span: ctx.spanFrom(start) };
        }
        case "release": {
          ctx.next();
          expectWord(ctx, "savepoint");
          return { kind: "releaseSavepoint", name: readName(ctx, "a savepoint name"), span: ctx.spanFrom(start) };
        }
        case "xa":
          return readXa(ctx, start);
        case "prepare":
          return readPrepare(ctx, start);
        case "execute":
          return readExecute(ctx, start);
        case "deallocate":
        case "drop":
          return readDeallocate(ctx, start);
        case "show":
          return readShow(ctx, start);
        default:
          return readExplain(ctx, start);
      }
    },
  };
};
