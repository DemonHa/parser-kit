// MySQL's account statements (slice M7b): CREATE, ALTER, DROP and RENAME USER,
// CREATE and DROP ROLE, GRANT and REVOKE, with their types. Built by
// `grammar.ts` over the token helpers; `oneStatement` sends them here before
// `ddl.ts` sees ALTER, DROP and RENAME.
//
// The parser accepts a text exactly when either server's grammar takes it
// (8.4 or 8.0; their rules for these statements are identical). An account is
// `readUser`'s (a name or a string, `@host`, CURRENT_USER); a role is
// `readRole`'s (MySQL's `role_ident`, which refuses 12 non-reserved keywords,
// and no CURRENT_USER). Spellings the digest keeps are kept as written: ALL or
// ALL PRIVILEGES, the AND between REQUIRE's items, a dynamic privilege written
// as a name or a string. Password literals are `Secret`s, with their spans.
//
// GRANT and REVOKE read their item list once, then the word after it decides
// the form: ON makes it the privilege form (static privileges and dynamic
// ones, a column list on SELECT, INSERT, UPDATE, REFERENCES or a dynamic one,
// no host), TO or FROM the role form (roles only, no column list).

import type { Span } from "@parser-kit/core";
import { readPlainString } from "./select";
import { readOptionNumber } from "./tables";
import {
  type Ctx,
  eatPunc,
  eatWord,
  expected,
  expectPunc,
  expectWord,
  functionTokenAt,
  isOp,
  isPunc,
  isRoleNameToken,
  isWord,
  literalForm,
  readName,
  readPartAfterDot,
  readRole,
  readUser,
  type Tok,
  type User,
} from "./tokens";

const word = (tok: Tok | null, ...words: string[]): boolean => isWord(tok, ...words);
const punc = (tok: Tok | null, value: string): boolean => isPunc(tok, value);

// --- the AST ---

export type AccountStmt =
  | CreateUser
  | AlterUser
  | AlterCurrentUser
  | AlterUserDefaultRole
  | AlterUserRegistration
  | DropUser
  | RenameUser
  | CreateRole
  | DropRole
  | Grant
  | GrantRoles
  | GrantProxy
  | Revoke
  | RevokeAll
  | RevokeRoles
  | RevokeProxy;

/** An account or a role, as written (`readUser`'s shape without CURRENT_USER). */
export type Role = Extract<User, { kind: "user" }>;

/** A password as written, with its span (the oracle replaces it by span before anything runs). */
export interface Secret {
  value: string;
  span: Span;
}

/** An authentication plugin: a name, or a string (`string`). */
export interface Plugin {
  name: string;
  string?: true;
}

/** One `IDENTIFIED …` clause. */
export type Auth =
  /** `IDENTIFIED [WITH plugin] BY 'password'`. */
  | { kind: "password"; plugin?: Plugin; password: Secret }
  /** `IDENTIFIED [WITH plugin] BY RANDOM PASSWORD`. */
  | { kind: "randomPassword"; plugin?: Plugin }
  /** `IDENTIFIED WITH plugin`. */
  | { kind: "plugin"; plugin: Plugin }
  /** `IDENTIFIED WITH plugin AS hash`: a string, or a hex number (`0x41` or `X'41'`, `hex`; `hash` its digits). */
  | { kind: "hash"; plugin: Plugin; hash: string; hex?: "0x" | "x'" };

/** `REQUIRE …`. */
export type Require =
  | { kind: "none" | "ssl" | "x509" }
  /** SUBJECT, ISSUER and CIPHER items; `and`: written after AND. */
  | { kind: "items"; items: { kind: "subject" | "issuer" | "cipher"; value: string; and?: true }[] };

/** One of `WITH`'s resource limits, the number as written. */
export interface Resource {
  kind: "max_queries_per_hour" | "max_updates_per_hour" | "max_connections_per_hour" | "max_user_connections";
  value: string;
}

/** An account or password option, as written. */
export type AccountOption =
  | { kind: "account"; lock: boolean }
  | { kind: "passwordExpire"; value?: "default" | "never" | { days: string } }
  | { kind: "passwordHistory"; value: string | { default: true } }
  | { kind: "passwordReuse"; value: { days: string } | { default: true } }
  | { kind: "passwordRequireCurrent"; value?: "default" | "optional" }
  | { kind: "failedLoginAttempts"; value: string }
  | { kind: "passwordLockTime"; value: string | { unbounded: true } };

/** What CREATE and ALTER USER take after their accounts. */
interface AccountClauses {
  require?: Require;
  resources?: Resource[];
  options?: AccountOption[];
  /** `ATTRIBUTE 'json'` or `COMMENT 'text'`. */
  attribute?: { kind: "attribute" | "comment"; value: string };
}

/** One account of CREATE USER: up to three factors (`auth`, then `and`), or one with INITIAL AUTHENTICATION. */
export interface CreateUserSpec {
  user: User;
  auth?: Auth;
  /** `AND IDENTIFIED …`, once or twice (`u AND IDENTIFIED BY 'x'` has no `auth`). */
  and?: Auth[];
  /** `IDENTIFIED WITH plugin INITIAL AUTHENTICATION …`. */
  initial?: Auth;
  span: Span;
}

/** `CREATE USER [IF NOT EXISTS] spec, … [DEFAULT ROLE roles] [REQUIRE …] [WITH …] [options] [ATTRIBUTE | COMMENT …]`. */
export interface CreateUser extends AccountClauses {
  kind: "createUser";
  ifNotExists?: true;
  users: CreateUserSpec[];
  defaultRoles?: Role[];
  span: Span;
}

/** A password change: `IDENTIFIED … [REPLACE 'old'] [RETAIN CURRENT PASSWORD]`. */
export interface Identify {
  kind: "identify";
  auth: Auth;
  replace?: Secret;
  retain?: true;
}

/** What ALTER USER changes for one account. */
export type AlterAuth =
  | Identify
  | { kind: "discardOldPassword" }
  /** `{ADD | MODIFY} n FACTOR IDENTIFIED …`, once or twice. */
  | { kind: "factors"; action: "add" | "modify"; factors: { factor: string; auth: Auth }[] }
  /** `DROP n FACTOR`, once or twice. */
  | { kind: "dropFactors"; factors: string[] };

export interface AlterUserSpec {
  user: User;
  change?: AlterAuth;
  span: Span;
}

/** `ALTER USER [IF EXISTS] spec, … [REQUIRE …] [WITH …] [options] [ATTRIBUTE | COMMENT …]`. */
export interface AlterUser extends AccountClauses {
  kind: "alterUser";
  ifExists?: true;
  users: AlterUserSpec[];
  span: Span;
}

/** `ALTER USER [IF EXISTS] USER() {IDENTIFIED BY … [REPLACE …] [RETAIN …] | DISCARD OLD PASSWORD}`. */
export interface AlterCurrentUser {
  kind: "alterCurrentUser";
  ifExists?: true;
  change: Identify | { kind: "discardOldPassword" };
  span: Span;
}

/** `ALTER USER [IF EXISTS] user DEFAULT ROLE {ALL | NONE | roles}`. */
export interface AlterUserDefaultRole {
  kind: "alterUserDefaultRole";
  ifExists?: true;
  user: User;
  roles: "all" | "none" | Role[];
  span: Span;
}

/** `ALTER USER [IF EXISTS] {user | USER()} n FACTOR {INITIATE REGISTRATION | UNREGISTER | FINISH REGISTRATION …}`. */
export interface AlterUserRegistration {
  kind: "alterUserRegistration";
  ifExists?: true;
  /** The account, or USER() (`"user()"`). */
  user: User | "user()";
  factor: string;
  action: "initiate" | "unregister" | { finish: { hash: string; hex?: "0x" | "x'" } };
  span: Span;
}

/** `DROP USER [IF EXISTS] user, …`. */
export interface DropUser {
  kind: "dropUser";
  ifExists?: true;
  users: User[];
  span: Span;
}

/** `RENAME USER user TO user, …`. */
export interface RenameUser {
  kind: "renameUser";
  pairs: { from: User; to: User; span: Span }[];
  span: Span;
}

/** `CREATE ROLE [IF NOT EXISTS] role, …`. */
export interface CreateRole {
  kind: "createRole";
  ifNotExists?: true;
  roles: Role[];
  span: Span;
}

/** `DROP ROLE [IF EXISTS] role, …`. */
export interface DropRole {
  kind: "dropRole";
  ifExists?: true;
  roles: Role[];
  span: Span;
}

/** A static privilege's words, lower case and space-separated. */
export type StaticPrivilegeName =
  | "select"
  | "insert"
  | "update"
  | "references"
  | "delete"
  | "usage"
  | "index"
  | "alter"
  | "create"
  | "drop"
  | "execute"
  | "reload"
  | "shutdown"
  | "process"
  | "file"
  | "grant option"
  | "show databases"
  | "super"
  | "create temporary tables"
  | "lock tables"
  | "replication slave"
  | "replication client"
  | "create view"
  | "show view"
  | "create routine"
  | "alter routine"
  | "create user"
  | "event"
  | "trigger"
  | "create tablespace"
  | "create role"
  | "drop role";

export type Privilege =
  | { kind: "privilege"; name: StaticPrivilegeName; columns?: string[]; span: Span }
  /** A dynamic privilege (`BACKUP_ADMIN`): a name, or a string (`string`). */
  | { kind: "dynamicPrivilege"; name: string; string?: true; columns?: string[]; span: Span };

/** `ALL [PRIVILEGES]`. */
export interface AllPrivileges {
  all: true;
  privileges?: true;
}

/** One part of a grant level: the star, or a name. */
export type GrantPart = { star: true } | { name: string };
/** `*`, `*.*`, `db.*`, `name` or `db.name`. */
export interface GrantLevel {
  database?: GrantPart;
  name: GrantPart;
}

/** `GRANT privileges ON [TABLE | FUNCTION | PROCEDURE] level TO user, … [WITH GRANT OPTION] [AS user [WITH ROLE …]]`. */
export interface Grant {
  kind: "grant";
  privileges: Privilege[] | AllPrivileges;
  type?: "table" | "function" | "procedure";
  level: GrantLevel;
  to: User[];
  grantOption?: true;
  as?: { user: User; roles?: "default" | "none" | { all: true; except?: Role[] } | Role[] };
  span: Span;
}

/** `GRANT role, … TO user, … [WITH ADMIN OPTION]`. */
export interface GrantRoles {
  kind: "grantRoles";
  roles: Role[];
  to: User[];
  adminOption?: true;
  span: Span;
}

/** `GRANT PROXY ON user TO user, … [WITH GRANT OPTION]`. */
export interface GrantProxy {
  kind: "grantProxy";
  on: User;
  to: User[];
  grantOption?: true;
  span: Span;
}

/** `REVOKE [IF EXISTS] privileges ON [type] level FROM user, … [IGNORE UNKNOWN USER]`. */
export interface Revoke {
  kind: "revoke";
  ifExists?: true;
  privileges: Privilege[] | AllPrivileges;
  type?: "table" | "function" | "procedure";
  level: GrantLevel;
  from: User[];
  ignoreUnknownUser?: true;
  span: Span;
}

/** `REVOKE [IF EXISTS] ALL [PRIVILEGES], GRANT OPTION FROM user, … [IGNORE UNKNOWN USER]`. */
export interface RevokeAll {
  kind: "revokeAll";
  ifExists?: true;
  privileges?: true;
  from: User[];
  ignoreUnknownUser?: true;
  span: Span;
}

/** `REVOKE [IF EXISTS] role, … FROM user, … [IGNORE UNKNOWN USER]`. */
export interface RevokeRoles {
  kind: "revokeRoles";
  ifExists?: true;
  roles: Role[];
  from: User[];
  ignoreUnknownUser?: true;
  span: Span;
}

/** `REVOKE [IF EXISTS] PROXY ON user FROM user, … [IGNORE UNKNOWN USER]`. */
export interface RevokeProxy {
  kind: "revokeProxy";
  ifExists?: true;
  on: User;
  from: User[];
  ignoreUnknownUser?: true;
  span: Span;
}

// --- the rules ---

export interface AccountBase {
  /** Whether a name token followed by `(` is MySQL's function token. */
  functionSymbol: (name: Tok, next: Tok | null) => boolean;
}

export interface AccountRules {
  /** Whether the cursor is on a statement this file reads (GRANT, REVOKE, ALTER/DROP/RENAME USER, DROP ROLE). */
  starts: (ctx: Ctx) => boolean;
  statement: (ctx: Ctx) => AccountStmt;
  /** Whether the word after CREATE (at `ctx.peekAhead(1)`) is USER or ROLE. */
  startsCreate: (ctx: Ctx) => boolean;
  /** CREATE USER or CREATE ROLE, the cursor after CREATE (`start` on it). */
  create: (ctx: Ctx, start: Span["start"]) => AccountStmt;
}

/** The static privileges: each one's first word, then the words that may follow it, longest first. */
const STATIC: Readonly<Record<string, readonly (readonly string[])[]>> = {
  select: [[]],
  insert: [[]],
  update: [[]],
  references: [[]],
  delete: [[]],
  usage: [[]],
  index: [[]],
  alter: [["routine"], []],
  create: [["temporary", "tables"], ["view"], ["routine"], ["user"], ["tablespace"], ["role"], []],
  drop: [["role"], []],
  execute: [[]],
  reload: [[]],
  shutdown: [[]],
  process: [[]],
  file: [[]],
  grant: [["option"]],
  show: [["databases"], ["view"]],
  super: [[]],
  lock: [["tables"]],
  replication: [["slave"], ["client"]],
  event: [[]],
  trigger: [[]],
};
/** The static privileges that take a column list. */
const WITH_COLUMNS: ReadonlySet<string> = new Set(["select", "insert", "update", "references"]);
const RESOURCES: ReadonlySet<string> = new Set([
  "max_queries_per_hour",
  "max_updates_per_hour",
  "max_connections_per_hour",
  "max_user_connections",
]);

/** An item of GRANT's or REVOKE's list, before the word after the list decides the form. */
type Item =
  | { static: StaticPrivilegeName; columns?: string[]; span: Span }
  | { role: Role; columns?: string[]; span: Span };

export const accountRules = (base: AccountBase): AccountRules => {
  // --- small readers ---

  const ifExists = (ctx: Ctx): boolean => {
    if (!word(ctx.peek(), "if")) return false;
    ctx.next();
    expectWord(ctx, "exists");
    return true;
  };
  const ifNotExists = (ctx: Ctx): boolean => {
    if (!word(ctx.peek(), "if")) return false;
    ctx.next();
    expectWord(ctx, "not");
    expectWord(ctx, "exists");
    return true;
  };
  const users = (ctx: Ctx): User[] => {
    const list = [readUser(ctx)];
    while (eatPunc(ctx, ",")) list.push(readUser(ctx));
    return list;
  };
  const roles = (ctx: Ctx): Role[] => {
    const list = [readRole(ctx)];
    while (eatPunc(ctx, ",")) list.push(readRole(ctx));
    return list;
  };
  /** A password: one plain string (MySQL's TEXT_STRING: no N prefix, no introducer, no join). */
  const secret = (ctx: Ctx): Secret => {
    const start = ctx.position();
    const tok = ctx.peek();
    if (tok?.type !== "string") return expected(ctx, "a password string");
    ctx.next();
    return { value: tok.value, span: ctx.spanFrom(start) };
  };
  /** A hash: a plain string, or a hex number. */
  const hash = (ctx: Ctx): { hash: string; hex?: "0x" | "x'" } => {
    const tok = ctx.peek();
    if (tok?.type === "string") {
      ctx.next();
      return { hash: tok.value };
    }
    if (tok?.type === "hexstring") {
      ctx.next();
      return { hash: tok.value, hex: literalForm(tok) === "prefixed" ? "0x" : "x'" };
    }
    return expected(ctx, "a string or a hex number");
  };
  const plugin = (ctx: Ctx): Plugin => {
    const tok = ctx.peek();
    if (tok?.type === "string") {
      ctx.next();
      return { name: tok.value, string: true };
    }
    return { name: readName(ctx, "a plugin name") };
  };
  /** `IDENTIFIED {BY {'s' | RANDOM PASSWORD} | WITH plugin [BY {'s' | RANDOM PASSWORD} | AS hash]}`. */
  const identification = (ctx: Ctx): Auth => {
    expectWord(ctx, "identified");
    const by = (p: Plugin | undefined): Auth => {
      if (eatWord(ctx, "random")) {
        expectWord(ctx, "password");
        return p === undefined ? { kind: "randomPassword" } : { kind: "randomPassword", plugin: p };
      }
      const password = secret(ctx);
      return p === undefined ? { kind: "password", password } : { kind: "password", plugin: p, password };
    };
    if (eatWord(ctx, "by")) return by(undefined);
    if (!eatWord(ctx, "with")) return expected(ctx, "BY or WITH");
    const p = plugin(ctx);
    if (eatWord(ctx, "by")) return by(p);
    if (eatWord(ctx, "as")) return { kind: "hash", plugin: p, ...hash(ctx) };
    return { kind: "plugin", plugin: p };
  };
  /** A whole number for an option (MySQL's `real_ulong_num`: a number or a hex number, no fraction). */
  const whole = (ctx: Ctx): string => readOptionNumber(ctx, "real").text;
  /** A factor's number: a plain decimal number (MySQL's NUM). */
  const factor = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^\d+$/.test(tok.value)) return expected(ctx, "a factor number");
    ctx.next();
    expectWord(ctx, "factor");
    return tok.value;
  };

  // --- CREATE and ALTER USER's clauses ---

  const require = (ctx: Ctx): Require | undefined => {
    if (!eatWord(ctx, "require")) return undefined;
    const tok = ctx.peek();
    if (word(tok, "none", "ssl", "x509")) return { kind: ctx.next()!.value as "none" | "ssl" | "x509" };
    const items: Extract<Require, { kind: "items" }>["items"] = [];
    let and = false;
    for (;;) {
      const at = ctx.peek();
      if (!word(at, "subject", "issuer", "cipher")) return expected(ctx, "SUBJECT, ISSUER or CIPHER");
      ctx.next();
      const kind = at!.value as "subject" | "issuer" | "cipher";
      items.push({ kind, value: readPlainString(ctx), ...(and && { and: true as const }) });
      and = eatWord(ctx, "and");
      if (!and && !word(ctx.peek(), "subject", "issuer", "cipher")) break;
    }
    return { kind: "items", items };
  };
  const resources = (ctx: Ctx): Resource[] | undefined => {
    if (!word(ctx.peek(), "with") || !RESOURCES.has(ctx.peekAhead(1)?.value ?? "")) return undefined;
    ctx.next();
    const list: Resource[] = [];
    while (ctx.peek()?.type === "ident" && RESOURCES.has(ctx.peek()!.value)) {
      const kind = ctx.next()!.value as Resource["kind"];
      list.push({ kind, value: readOptionNumber(ctx, "ulong").text });
    }
    return list;
  };
  const accountOption = (ctx: Ctx): AccountOption | null => {
    const tok = ctx.peek();
    if (word(tok, "account")) {
      ctx.next();
      if (!word(ctx.peek(), "lock", "unlock")) return expected(ctx, "LOCK or UNLOCK");
      return { kind: "account", lock: ctx.next()!.value === "lock" };
    }
    if (word(tok, "failed_login_attempts")) {
      ctx.next();
      return { kind: "failedLoginAttempts", value: whole(ctx) };
    }
    if (word(tok, "password_lock_time")) {
      ctx.next();
      return { kind: "passwordLockTime", value: eatWord(ctx, "unbounded") ? { unbounded: true } : whole(ctx) };
    }
    if (!word(tok, "password")) return null;
    ctx.next();
    const days = (): { days: string } => {
      expectWord(ctx, "interval");
      const n = whole(ctx);
      expectWord(ctx, "day");
      return { days: n };
    };
    if (eatWord(ctx, "expire")) {
      if (word(ctx.peek(), "default", "never")) {
        return { kind: "passwordExpire", value: ctx.next()!.value as "default" | "never" };
      }
      return word(ctx.peek(), "interval") ? { kind: "passwordExpire", value: days() } : { kind: "passwordExpire" };
    }
    if (eatWord(ctx, "history")) {
      return { kind: "passwordHistory", value: eatWord(ctx, "default") ? { default: true } : whole(ctx) };
    }
    if (eatWord(ctx, "reuse")) {
      if (word(ctx.peek(), "interval") && word(ctx.peekAhead(1), "default")) {
        ctx.next();
        ctx.next();
        return { kind: "passwordReuse", value: { default: true } };
      }
      return { kind: "passwordReuse", value: days() };
    }
    if (eatWord(ctx, "require")) {
      expectWord(ctx, "current");
      if (word(ctx.peek(), "default", "optional")) {
        return { kind: "passwordRequireCurrent", value: ctx.next()!.value as "default" | "optional" };
      }
      return { kind: "passwordRequireCurrent" };
    }
    return expected(ctx, "EXPIRE, HISTORY, REUSE or REQUIRE");
  };
  /** REQUIRE, WITH, the account options and ATTRIBUTE or COMMENT, in that order. */
  const clauses = (ctx: Ctx): AccountClauses => {
    const out: AccountClauses = {};
    const r = require(ctx);
    if (r !== undefined) out.require = r;
    const w = resources(ctx);
    if (w !== undefined) out.resources = w;
    const options: AccountOption[] = [];
    for (let o = accountOption(ctx); o !== null; o = accountOption(ctx)) options.push(o);
    if (options.length > 0) out.options = options;
    if (word(ctx.peek(), "attribute", "comment")) {
      const kind = ctx.next()!.value as "attribute" | "comment";
      out.attribute = { kind, value: readPlainString(ctx) };
    }
    return out;
  };

  // --- CREATE USER ---

  const createUserSpec = (ctx: Ctx): CreateUserSpec => {
    const start = ctx.position();
    const user = readUser(ctx);
    const spec: Omit<CreateUserSpec, "span"> = { user };
    if (word(ctx.peek(), "identified")) {
      const auth = identification(ctx);
      spec.auth = auth;
      // INITIAL AUTHENTICATION follows `IDENTIFIED WITH plugin` alone, and nothing follows it.
      if (auth.kind === "plugin" && word(ctx.peek(), "initial")) {
        ctx.next();
        expectWord(ctx, "authentication");
        const at = ctx.position();
        const initial = identification(ctx);
        if (initial.kind === "plugin" || (initial.kind !== "hash" && initial.plugin !== undefined)) {
          return ctx.croak(
            "Expected IDENTIFIED BY RANDOM PASSWORD, IDENTIFIED WITH … AS or IDENTIFIED BY a string",
            at,
            ctx.position(),
          );
        }
        spec.initial = initial;
        return { ...spec, span: ctx.spanFrom(start) };
      }
    }
    const and: Auth[] = [];
    while (and.length < 2 && word(ctx.peek(), "and")) {
      ctx.next();
      and.push(identification(ctx));
    }
    if (and.length > 0) spec.and = and;
    return { ...spec, span: ctx.spanFrom(start) };
  };

  const createUser = (ctx: Ctx, start: Span["start"]): CreateUser => {
    expectWord(ctx, "user");
    const exists = ifNotExists(ctx);
    const list = [createUserSpec(ctx)];
    while (eatPunc(ctx, ",")) list.push(createUserSpec(ctx));
    let defaultRoles: Role[] | undefined;
    if (word(ctx.peek(), "default")) {
      ctx.next();
      expectWord(ctx, "role");
      defaultRoles = roles(ctx);
    }
    return {
      kind: "createUser",
      ...(exists && { ifNotExists: true as const }),
      users: list,
      ...(defaultRoles !== undefined && { defaultRoles }),
      ...clauses(ctx),
      span: ctx.spanFrom(start),
    };
  };

  // --- ALTER USER ---

  /** `[REPLACE 'old'] [RETAIN CURRENT PASSWORD]` after a password change (`replace`: REPLACE allowed). */
  const identify = (ctx: Ctx, auth: Auth, replace: boolean): Identify => {
    const node: Identify = { kind: "identify", auth };
    if (replace && eatWord(ctx, "replace")) node.replace = secret(ctx);
    if (word(ctx.peek(), "retain")) {
      ctx.next();
      expectWord(ctx, "current");
      expectWord(ctx, "password");
      node.retain = true;
    }
    return node;
  };
  const discardOldPassword = (ctx: Ctx): { kind: "discardOldPassword" } => {
    expectWord(ctx, "discard");
    expectWord(ctx, "old");
    expectWord(ctx, "password");
    return { kind: "discardOldPassword" };
  };
  const alterChange = (ctx: Ctx): AlterAuth | undefined => {
    const tok = ctx.peek();
    if (word(tok, "identified")) {
      const auth = identification(ctx);
      switch (auth.kind) {
        case "plugin":
          return { kind: "identify", auth };
        case "hash":
          return identify(ctx, auth, false);
        case "randomPassword":
          return identify(ctx, auth, auth.plugin === undefined);
        default:
          return identify(ctx, auth, true);
      }
    }
    if (word(tok, "discard")) return discardOldPassword(ctx);
    if (word(tok, "add", "modify")) {
      const action = tok!.value as "add" | "modify";
      const factors: { factor: string; auth: Auth }[] = [];
      while (factors.length < 2 && word(ctx.peek(), action)) {
        ctx.next();
        factors.push({ factor: factor(ctx), auth: identification(ctx) });
      }
      return { kind: "factors", action, factors };
    }
    if (word(tok, "drop")) {
      const factors: string[] = [];
      while (factors.length < 2 && word(ctx.peek(), "drop")) {
        ctx.next();
        factors.push(factor(ctx));
      }
      return { kind: "dropFactors", factors };
    }
    return undefined;
  };
  /** `n FACTOR {INITIATE REGISTRATION | UNREGISTER | FINISH REGISTRATION SET CHALLENGE_RESPONSE AS hash}`. */
  const registration = (ctx: Ctx): Pick<AlterUserRegistration, "factor" | "action"> => {
    const n = factor(ctx);
    if (eatWord(ctx, "initiate")) {
      expectWord(ctx, "registration");
      return { factor: n, action: "initiate" };
    }
    if (eatWord(ctx, "unregister")) return { factor: n, action: "unregister" };
    if (!eatWord(ctx, "finish")) return expected(ctx, "INITIATE, UNREGISTER or FINISH");
    expectWord(ctx, "registration");
    expectWord(ctx, "set");
    expectWord(ctx, "challenge_response");
    expectWord(ctx, "as");
    return { factor: n, action: { finish: hash(ctx) } };
  };
  const factorAhead = (ctx: Ctx): boolean => ctx.peek()?.type === "number" && word(ctx.peekAhead(1), "factor");

  const alterUser = (ctx: Ctx, start: Span["start"]): AccountStmt => {
    expectWord(ctx, "alter");
    expectWord(ctx, "user");
    const exists = ifExists(ctx);
    const flag = exists ? { ifExists: true as const } : {};
    // USER(): the session's own account.
    if (word(ctx.peek(), "user") && punc(ctx.peekAhead(1), "(")) {
      ctx.next();
      ctx.next();
      expectPunc(ctx, ")");
      if (factorAhead(ctx)) {
        return {
          kind: "alterUserRegistration",
          ...flag,
          user: "user()",
          ...registration(ctx),
          span: ctx.spanFrom(start),
        };
      }
      if (word(ctx.peek(), "discard")) {
        return { kind: "alterCurrentUser", ...flag, change: discardOldPassword(ctx), span: ctx.spanFrom(start) };
      }
      const at = ctx.position();
      if (!word(ctx.peek(), "identified")) return expected(ctx, "IDENTIFIED BY, DISCARD OLD PASSWORD or a factor");
      const auth = identification(ctx);
      if (auth.kind !== "password" && auth.kind !== "randomPassword") {
        return ctx.croak("Expected IDENTIFIED BY: USER() takes no plugin", at, ctx.position());
      }
      if (auth.plugin !== undefined)
        return ctx.croak("Expected IDENTIFIED BY: USER() takes no plugin", at, ctx.position());
      return { kind: "alterCurrentUser", ...flag, change: identify(ctx, auth, true), span: ctx.spanFrom(start) };
    }
    const first = ctx.position();
    const user = readUser(ctx);
    if (word(ctx.peek(), "default") && word(ctx.peekAhead(1), "role")) {
      ctx.next();
      ctx.next();
      const value: AlterUserDefaultRole["roles"] = eatWord(ctx, "all")
        ? "all"
        : eatWord(ctx, "none")
          ? "none"
          : roles(ctx);
      return { kind: "alterUserDefaultRole", ...flag, user, roles: value, span: ctx.spanFrom(start) };
    }
    if (factorAhead(ctx)) {
      return { kind: "alterUserRegistration", ...flag, user, ...registration(ctx), span: ctx.spanFrom(start) };
    }
    const spec = (u: User, from: Span["start"]): AlterUserSpec => {
      const change = alterChange(ctx);
      return { user: u, ...(change !== undefined && { change }), span: ctx.spanFrom(from) };
    };
    const list = [spec(user, first)];
    while (punc(ctx.peek(), ",")) {
      ctx.next();
      const at = ctx.position();
      list.push(spec(readUser(ctx), at));
    }
    return { kind: "alterUser", ...flag, users: list, ...clauses(ctx), span: ctx.spanFrom(start) };
  };

  // --- GRANT and REVOKE ---

  /** One item of GRANT's or REVOKE's list: a static privilege, or a role or dynamic privilege. */
  const item = (ctx: Ctx): Item => {
    const start = ctx.position();
    const tok = ctx.peek();
    const forms = tok?.type === "ident" ? STATIC[tok.value] : undefined;
    if (forms !== undefined) {
      const form = forms.find((rest) => rest.every((w, i) => word(ctx.peekAhead(i + 1), w)));
      if (form === undefined)
        return expected(ctx, forms.map((rest) => [tok!.value, ...rest].join(" ").toUpperCase()).join(" or "));
      ctx.next();
      for (let i = 0; i < form.length; i++) ctx.next();
      const name = [tok!.value, ...form].join(" ") as StaticPrivilegeName;
      if (WITH_COLUMNS.has(name) && punc(ctx.peek(), "(")) {
        return { static: name, columns: columnList(ctx), span: ctx.spanFrom(start) };
      }
      return { static: name, span: ctx.spanFrom(start) };
    }
    // A function word touching `(` is MySQL's function token, never a role or privilege name.
    if (functionTokenAt(ctx, base.functionSymbol)) return expected(ctx, "a privilege or a role");
    if (tok?.type !== "string" && !isRoleNameToken(tok)) return expected(ctx, "a privilege or a role");
    const role = readRole(ctx);
    if (role.host === undefined && punc(ctx.peek(), "(")) {
      return { role, columns: columnList(ctx), span: ctx.spanFrom(start) };
    }
    return { role, span: ctx.spanFrom(start) };
  };
  /** A privilege's column list: plain names, at least one. */
  const columnList = (ctx: Ctx): string[] => {
    expectPunc(ctx, "(");
    const names = [readName(ctx, "a column name")];
    while (eatPunc(ctx, ",")) names.push(readName(ctx, "a column name"));
    expectPunc(ctx, ")");
    return names;
  };
  const items = (ctx: Ctx): Item[] => {
    const list = [item(ctx)];
    while (eatPunc(ctx, ",")) list.push(item(ctx));
    return list;
  };
  /** The items as privileges (ON followed): no host. */
  const asPrivileges = (ctx: Ctx, list: readonly Item[]): Privilege[] =>
    list.map((i) => {
      if ("static" in i) {
        return { kind: "privilege", name: i.static, ...(i.columns && { columns: i.columns }), span: i.span };
      }
      if (i.role.host !== undefined) {
        return ctx.croak("Expected a privilege: a role with a host takes no ON", i.span.start, i.span.end);
      }
      return {
        kind: "dynamicPrivilege",
        name: i.role.name,
        ...(i.role.string && { string: true as const }),
        ...(i.columns && { columns: i.columns }),
        span: i.span,
      };
    });
  /** The items as roles (TO or FROM followed): no static privilege, no column list. */
  const asRoles = (ctx: Ctx, list: readonly Item[]): Role[] =>
    list.map((i) => {
      if ("static" in i) return ctx.croak("Expected ON: a static privilege needs ON", i.span.start, i.span.end);
      if (i.columns !== undefined) return ctx.croak("Expected ON: a column list needs ON", i.span.start, i.span.end);
      return i.role;
    });
  /** `[TABLE | FUNCTION | PROCEDURE] level`, the cursor after ON. */
  const level = (ctx: Ctx): Pick<Grant, "type" | "level"> => {
    let type: Grant["type"];
    if (word(ctx.peek(), "table", "function", "procedure")) type = ctx.next()!.value as Grant["type"];
    const star = (): GrantPart | null => {
      if (!isOp(ctx.peek(), "*")) return null;
      ctx.next();
      return { star: true };
    };
    const at: GrantLevel = { name: { star: true } };
    const first = star();
    if (first !== null) {
      if (eatPunc(ctx, ".")) {
        if (star() === null) return expected(ctx, '"*"');
        at.database = first;
      }
    } else {
      const name = readName(ctx, 'a name or "*"');
      if (eatPunc(ctx, ".")) {
        at.database = { name };
        at.name = star() ?? { name: readPartAfterDot(ctx) };
      } else at.name = { name };
    }
    return { ...(type !== undefined && { type }), level: at };
  };
  /** `[IGNORE UNKNOWN USER]`. */
  const ignoreUnknown = (ctx: Ctx): { ignoreUnknownUser?: true } => {
    if (!word(ctx.peek(), "ignore")) return {};
    ctx.next();
    expectWord(ctx, "unknown");
    expectWord(ctx, "user");
    return { ignoreUnknownUser: true };
  };
  const withOption = (ctx: Ctx, what: "grant" | "admin"): boolean => {
    if (!word(ctx.peek(), "with") || !word(ctx.peekAhead(1), what)) return false;
    ctx.next();
    ctx.next();
    expectWord(ctx, "option");
    return true;
  };
  /** `ALL [PRIVILEGES]` at the cursor, or null. */
  const all = (ctx: Ctx): AllPrivileges | null => {
    if (!eatWord(ctx, "all")) return null;
    return eatWord(ctx, "privileges") ? { all: true, privileges: true } : { all: true };
  };

  const grant = (ctx: Ctx, start: Span["start"]): AccountStmt => {
    expectWord(ctx, "grant");
    if (word(ctx.peek(), "proxy") && word(ctx.peekAhead(1), "on")) {
      ctx.next();
      ctx.next();
      const on = readUser(ctx);
      expectWord(ctx, "to");
      const to = users(ctx);
      const option = withOption(ctx, "grant");
      return { kind: "grantProxy", on, to, ...(option && { grantOption: true as const }), span: ctx.spanFrom(start) };
    }
    const everything = all(ctx);
    const list = everything === null ? items(ctx) : null;
    if (list !== null && word(ctx.peek(), "to")) {
      const granted = asRoles(ctx, list);
      ctx.next();
      const to = users(ctx);
      const option = withOption(ctx, "admin");
      return {
        kind: "grantRoles",
        roles: granted,
        to,
        ...(option && { adminOption: true as const }),
        span: ctx.spanFrom(start),
      };
    }
    if (!word(ctx.peek(), "on")) return expected(ctx, list === null ? "ON" : "ON or TO");
    const privileges = everything ?? asPrivileges(ctx, list!);
    ctx.next();
    const target = level(ctx);
    expectWord(ctx, "to");
    const to = users(ctx);
    const option = withOption(ctx, "grant");
    let as: Grant["as"];
    if (eatWord(ctx, "as")) {
      const user = readUser(ctx);
      as = { user };
      if (word(ctx.peek(), "with")) {
        ctx.next();
        expectWord(ctx, "role");
        if (eatWord(ctx, "default")) as.roles = "default";
        else if (eatWord(ctx, "none")) as.roles = "none";
        else if (eatWord(ctx, "all"))
          as.roles = eatWord(ctx, "except") ? { all: true, except: roles(ctx) } : { all: true };
        else as.roles = roles(ctx);
      }
    }
    return {
      kind: "grant",
      privileges,
      ...target,
      to,
      ...(option && { grantOption: true as const }),
      ...(as !== undefined && { as }),
      span: ctx.spanFrom(start),
    };
  };

  const revoke = (ctx: Ctx, start: Span["start"]): AccountStmt => {
    expectWord(ctx, "revoke");
    const flag = ifExists(ctx) ? { ifExists: true as const } : {};
    if (word(ctx.peek(), "proxy") && word(ctx.peekAhead(1), "on")) {
      ctx.next();
      ctx.next();
      const on = readUser(ctx);
      expectWord(ctx, "from");
      const from = users(ctx);
      return { kind: "revokeProxy", ...flag, on, from, ...ignoreUnknown(ctx), span: ctx.spanFrom(start) };
    }
    const everything = all(ctx);
    if (everything !== null && punc(ctx.peek(), ",")) {
      ctx.next();
      expectWord(ctx, "grant");
      expectWord(ctx, "option");
      expectWord(ctx, "from");
      const from = users(ctx);
      return {
        kind: "revokeAll",
        ...flag,
        ...(everything.privileges && { privileges: true as const }),
        from,
        ...ignoreUnknown(ctx),
        span: ctx.spanFrom(start),
      };
    }
    const list = everything === null ? items(ctx) : null;
    if (list !== null && word(ctx.peek(), "from")) {
      const revoked = asRoles(ctx, list);
      ctx.next();
      const from = users(ctx);
      return { kind: "revokeRoles", ...flag, roles: revoked, from, ...ignoreUnknown(ctx), span: ctx.spanFrom(start) };
    }
    if (!word(ctx.peek(), "on")) return expected(ctx, list === null ? 'ON or ","' : "ON or FROM");
    const privileges = everything ?? asPrivileges(ctx, list!);
    ctx.next();
    const target = level(ctx);
    expectWord(ctx, "from");
    const from = users(ctx);
    return { kind: "revoke", ...flag, privileges, ...target, from, ...ignoreUnknown(ctx), span: ctx.spanFrom(start) };
  };

  // --- the rest ---

  const statement = (ctx: Ctx): AccountStmt => {
    const start = ctx.position();
    const tok = ctx.peek()!;
    switch (tok.value) {
      case "grant":
        return grant(ctx, start);
      case "revoke":
        return revoke(ctx, start);
      case "alter":
        return alterUser(ctx, start);
      case "rename": {
        ctx.next();
        expectWord(ctx, "user");
        const pairs: RenameUser["pairs"] = [];
        do {
          const at = ctx.position();
          const from = readUser(ctx);
          expectWord(ctx, "to");
          pairs.push({ from, to: readUser(ctx), span: ctx.spanFrom(at) });
        } while (eatPunc(ctx, ","));
        return { kind: "renameUser", pairs, span: ctx.spanFrom(start) };
      }
      default: {
        expectWord(ctx, "drop");
        if (eatWord(ctx, "user")) {
          const exists = ifExists(ctx);
          return {
            kind: "dropUser",
            ...(exists && { ifExists: true as const }),
            users: users(ctx),
            span: ctx.spanFrom(start),
          };
        }
        expectWord(ctx, "role");
        const exists = ifExists(ctx);
        return {
          kind: "dropRole",
          ...(exists && { ifExists: true as const }),
          roles: roles(ctx),
          span: ctx.spanFrom(start),
        };
      }
    }
  };

  const create = (ctx: Ctx, start: Span["start"]): AccountStmt => {
    if (word(ctx.peek(), "user")) return createUser(ctx, start);
    expectWord(ctx, "role");
    const exists = ifNotExists(ctx);
    return {
      kind: "createRole",
      ...(exists && { ifNotExists: true as const }),
      roles: roles(ctx),
      span: ctx.spanFrom(start),
    };
  };

  return {
    starts: (ctx) => {
      const tok = ctx.peek();
      const next = ctx.peekAhead(1);
      return (
        word(tok, "grant", "revoke") ||
        (word(tok, "alter", "rename") && word(next, "user")) ||
        (word(tok, "drop") && word(next, "user", "role"))
      );
    },
    statement,
    startsCreate: (ctx) => word(ctx.peekAhead(1), "user", "role"),
    create,
  };
};
