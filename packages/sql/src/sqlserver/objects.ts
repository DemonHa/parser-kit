// SQL Server's object statements, as both servers read them
// (test/sqlserver/objects-rows.ts): DROP (T6a, and T8's kinds), and T8's
// schemas, types, sequences, synonyms, databases, users, roles, logins and
// GRANT / DENY / REVOKE (described above each rule). Unexported until the
// dialect ships.
//
// - DROP TABLE | VIEW | PROC[EDURE] | FUNCTION | TRIGGER [IF EXISTS] name, …:
//   a table's name has at most three parts (117), a module's at most two, or
//   three with an empty first part (`..p`; a database part is 166); a trigger
//   list may end ON DATABASE or ON ALL SERVER.
// - DROP INDEX [IF EXISTS] item, …: `ix ON table [WITH (…)]`, or the legacy
//   `table.ix` (`schema.table.ix`; 159 without a table, 166 past three parts),
//   each with its own options (ALTER TABLE DROP's, and FILESTREAM_ON).

//
// T8's statements, each as both servers answered (the rows pin every rule):
// - CREATE SCHEMA name [AUTHORIZATION owner] | AUTHORIZATION owner, then its
//   elements (CREATE TABLE, CREATE [OR ALTER] VIEW, GRANT, DENY, REVOKE) to the
//   end of the batch; grammar.ts makes it first and alone in its batch (111,
//   156). ALTER SCHEMA s TRANSFER [OBJECT | TYPE | XML SCHEMA COLLECTION ::]
//   name. DROP SCHEMA [IF EXISTS] one one-part name.
// - CREATE TYPE name FROM type [NULL | NOT NULL] | AS TABLE (items) [WITH
//   (options)]: a table type's items are a table's, less named constraints,
//   foreign keys, NOT FOR REPLICATION, FILESTREAM, SPARSE, ENCRYPTED, an index's ON
//   and a trailing comma (102 / 156). EXTERNAL NAME (CLR) croaks.
// - CREATE / ALTER SEQUENCE's options in any order, each once (11712); ALTER
//   takes RESTART and no AS or START (11711, 11710), and needs one (11715).
//   Its numbers are signed decimal literals.
// - CREATE SYNONYM name FOR a target of up to four parts.
// - CREATE DATABASE name [COLLATE c]; the other clauses croak.
// - CREATE / ALTER USER, ROLE and LOGIN, and GRANT / DENY / REVOKE with each
//   permission held to its class (permissions.ts).

import { describeFound, type ParseContext, type Span, type Token } from "@parser-kit/core";
import type { DataType } from "./grammar";
import { rawName, type SqlserverTokenType } from "./lexer";
import { CLASSES, isPermission, permissionTakes } from "./permissions";
import type { ViewStmt } from "./select";
import { RESERVED } from "./server-lists";
import {
  type CreateTable,
  DROP_INDEX_OPTIONS,
  type Option,
  TABLE_OPTIONS,
  type TableItem,
  type TableRules,
} from "./tables";

type Ctx = ParseContext<SqlserverTokenType>;
type Tok = Token<SqlserverTokenType>;
type Pos = ReturnType<Ctx["position"]>;

// --- the AST ---

export type ObjectStmt =
  | DropObjects
  | DropIndex
  | CreateSchema
  | AlterSchema
  | CreateType
  | CreateSequence
  | AlterSequence
  | CreateSynonym
  | CreateDatabase
  | CreateUser
  | AlterUser
  | CreateRole
  | AlterRole
  | CreateLogin
  | AlterLogin
  | Permission;

/** The kinds `DropObjects` drops. */
export type DropKind =
  | "table"
  | "view"
  | "procedure"
  | "function"
  | "trigger"
  | "schema"
  | "type"
  | "sequence"
  | "synonym"
  | "database"
  | "user"
  | "role"
  | "login";

/** `DROP <kind> [IF EXISTS] name, … [ON DATABASE | ON ALL SERVER]`. */
export interface DropObjects {
  kind: "drop";
  object: DropKind;
  /** `PROC` was written for PROCEDURE. */
  proc?: true;
  ifExists?: true;
  /** Each name's parts, `""` for an empty one (`..p`). */
  names: string[][];
  /** A database or server trigger's scope. */
  on?: "database" | "all server";
  span: Span;
}

/** `DROP INDEX [IF EXISTS] item, …`. */
export interface DropIndex {
  kind: "dropIndex";
  ifExists?: true;
  indexes: DropIndexItem[];
  span: Span;
}

/** `ix ON table [WITH (…)]`, or the legacy `table.ix [WITH (…)]` (`dotted`). */
export interface DropIndexItem {
  kind: "dropIndexItem";
  name: string;
  table: string[];
  dotted?: true;
  options: Option[];
  span: Span;
}

/** A schema element: CREATE TABLE, CREATE [OR ALTER] VIEW, GRANT, DENY or REVOKE. */
export type SchemaElement = CreateTable | ViewStmt | Permission;

/** `CREATE SCHEMA [name] [AUTHORIZATION owner] element…` (a name, an owner or both). */
export interface CreateSchema {
  kind: "createSchema";
  name?: string;
  authorization?: string;
  elements: SchemaElement[];
  span: Span;
}

/** `ALTER SCHEMA s TRANSFER [class ::] name`. */
export interface AlterSchema {
  kind: "alterSchema";
  name: string;
  /** `object`, `type` or `xml schema collection`, when written. */
  class?: string;
  securable: string[];
  span: Span;
}

/** `CREATE TYPE name FROM type [NULL | NOT NULL]` or `CREATE TYPE name AS TABLE (items) [WITH (…)]`. */
export interface CreateType {
  kind: "createType";
  name: string[];
  from?: DataType;
  nullability?: "null" | "not null";
  table?: TableItem[];
  options: Option[];
  span: Span;
}

/** One sequence option, told apart by `option` (never `kind`), its numbers as written. */
export type SequenceOption =
  | { option: "as"; type: DataType }
  | { option: "start" | "increment"; value: string }
  | { option: "restart"; value?: string }
  /** `MINVALUE n`, `MAXVALUE n`; `NO MINVALUE` has no value. */
  | { option: "minvalue" | "maxvalue"; value?: string }
  | { option: "cycle"; no?: true }
  /** `CACHE [n]`, or `NO CACHE`. */
  | { option: "cache"; value?: string; no?: true };

/** `CREATE SEQUENCE name option…`. */
export interface CreateSequence {
  kind: "createSequence";
  name: string[];
  options: SequenceOption[];
  span: Span;
}

/** `ALTER SEQUENCE name option…` (RESTART, no AS or START). */
export interface AlterSequence {
  kind: "alterSequence";
  name: string[];
  options: SequenceOption[];
  span: Span;
}

/** `CREATE SYNONYM name FOR target`. */
export interface CreateSynonym {
  kind: "createSynonym";
  name: string[];
  target: string[];
  span: Span;
}

/** `CREATE DATABASE name [COLLATE c]`. */
export interface CreateDatabase {
  kind: "createDatabase";
  name: string;
  collation?: string;
  span: Span;
}

/** A principal option's value, told apart by `form`. */
export type PrincipalValue =
  | { form: "name"; name: string }
  | { form: "string"; value: string; national?: true }
  /** Hex digits, without `0x`. */
  | { form: "binary"; value: string }
  | { form: "number"; value: string }
  /** A keyword value: `ON`, `OFF`, `NONE`, `NULL`. */
  | { form: "word"; word: string };

/**
 * One `WITH` option of a USER or LOGIN statement: `name = value`, or
 * `NO CREDENTIAL` (no value). PASSWORD keeps what follows it: HASHED,
 * MUST_CHANGE and UNLOCK in the order written, or `OLD_PASSWORD = '…'`.
 */
export interface PrincipalOption {
  /** Lower case, as the servers spell it (`default_schema`, `no credential`). */
  option: string;
  value?: PrincipalValue;
  flags?: ("hashed" | "must_change" | "unlock")[];
  oldPassword?: { value: string; national?: true };
}

/** Where a user comes from. */
export type UserSource =
  | { form: "login"; login: string; for?: true }
  | { form: "without login" }
  | { form: "certificate" | "asymmetric key"; name: string; for?: true }
  | { form: "external provider" };

/** `CREATE USER name [source] [WITH option, …]`. */
export interface CreateUser {
  kind: "createUser";
  name: string;
  source?: UserSource;
  options: PrincipalOption[];
  span: Span;
}

/** `ALTER USER name WITH option, …`. */
export interface AlterUser {
  kind: "alterUser";
  name: string;
  options: PrincipalOption[];
  span: Span;
}

/** `CREATE ROLE name [AUTHORIZATION owner]`. */
export interface CreateRole {
  kind: "createRole";
  name: string;
  authorization?: string;
  span: Span;
}

/** `ALTER ROLE name ADD | DROP MEMBER m`, or `… WITH NAME = n`. */
export interface AlterRole {
  kind: "alterRole";
  name: string;
  action: { form: "add member" | "drop member"; member: string } | { form: "rename"; name: string };
  span: Span;
}

/** Where a login comes from: a password (`WITH PASSWORD …` first), Windows, a certificate, a key or Entra. */
export type LoginSource =
  | { form: "password" }
  | { form: "windows" }
  | { form: "certificate" | "asymmetric key"; name: string }
  | { form: "external provider" };

/** `CREATE LOGIN name {WITH PASSWORD … | FROM source} [WITH option, …]`. */
export interface CreateLogin {
  kind: "createLogin";
  name: string;
  source: LoginSource;
  options: PrincipalOption[];
  span: Span;
}

/** `ALTER LOGIN name ENABLE | DISABLE | WITH option, … | ADD | DROP CREDENTIAL c`. */
export interface AlterLogin {
  kind: "alterLogin";
  name: string;
  action:
    | { form: "enable" | "disable" }
    | { form: "with"; options: PrincipalOption[] }
    | { form: "add credential" | "drop credential"; credential: string };
  span: Span;
}

/** One permission: its words, upper case, single spaces (`VIEW DEFINITION`, `ALL`), and its columns. */
export interface PermissionItem {
  name: string;
  /** `ALL PRIVILEGES` was written for ALL. */
  privileges?: true;
  columns?: string[];
}

/** `GRANT | DENY | REVOKE permission, … [ON [class ::] securable [(columns)]] TO | FROM principal, … …`. */
export interface Permission {
  kind: "grant" | "deny" | "revoke";
  /** REVOKE's `GRANT OPTION FOR`. */
  grantOptionFor?: true;
  permissions: PermissionItem[];
  on?: { class?: string; name: string[]; columns?: string[] };
  /** REVOKE's `FROM` (or `TO`, as written). */
  from?: true;
  principals: string[];
  /** GRANT's `WITH GRANT OPTION`. */
  withGrantOption?: true;
  /** DENY's and REVOKE's `CASCADE`. */
  cascade?: true;
  as?: string;
  span: Span;
}

// --- tokens ---

const isWord = (tok: Tok | null, ...words: string[]): boolean =>
  tok !== null && tok.type === "ident" && words.includes(tok.value);
const isPunc = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "punc" && tok.value === value;
const isOp = (tok: Tok | null, value: string): boolean => tok !== null && tok.type === "op" && tok.value === value;
const isReserved = (tok: Tok): boolean => tok.type === "ident" && RESERVED.has(tok.value.toUpperCase());
const isNameToken = (tok: Tok | null): boolean =>
  tok !== null && (tok.type === "qident" || (tok.type === "ident" && !isReserved(tok)));
const nameText = (tok: Tok): string => (tok.type === "ident" ? rawName(tok) : tok.value);
const expected = (ctx: Ctx, what: string): never =>
  ctx.croak(`Expected ${what} but found ${describeFound(ctx.peek())}`);
const eatPunc = (ctx: Ctx, value: string): boolean => {
  if (!isPunc(ctx.peek(), value)) return false;
  ctx.next();
  return true;
};
const eatWord = (ctx: Ctx, word: string): boolean => {
  if (!isWord(ctx.peek(), word)) return false;
  ctx.next();
  return true;
};
const eatWords = (ctx: Ctx, ...words: string[]): boolean => {
  if (!words.every((w, i) => isWord(ctx.peekAhead(i), w))) return false;
  for (const _ of words) ctx.next();
  return true;
};
const expectWord = (ctx: Ctx, word: string): void => {
  if (!eatWord(ctx, word)) expected(ctx, word.toUpperCase());
};
const expectPunc = (ctx: Ctx, value: string): void => {
  if (!eatPunc(ctx, value)) expected(ctx, `"${value}"`);
};
const expectEquals = (ctx: Ctx): void => {
  if (!isOp(ctx.peek(), "=")) expected(ctx, '"="');
  ctx.next();
};
/** A one-part name: bare (not reserved) or quoted. */
const oneName = (ctx: Ctx, what: string): string => {
  if (!isNameToken(ctx.peek())) return expected(ctx, what);
  return nameText(ctx.next()!);
};
const ifExists = (ctx: Ctx): boolean => eatWords(ctx, "if", "exists");

const KINDS: Readonly<Record<string, DropKind>> = {
  table: "table",
  view: "view",
  procedure: "procedure",
  proc: "procedure",
  function: "function",
  trigger: "trigger",
  schema: "schema",
  type: "type",
  sequence: "sequence",
  synonym: "synonym",
  database: "database",
  user: "user",
  role: "role",
  login: "login",
};

/** DROP kinds the servers read that later slices add. */
const DROP_LATER: readonly string[] = [
  "aggregate",
  "application",
  "assembly",
  "asymmetric",
  "availability",
  "broker",
  "certificate",
  "column",
  "contract",
  "credential",
  "cryptographic",
  "default",
  "endpoint",
  "event",
  "external",
  "fulltext",
  "master",
  "message",
  "partition",
  "queue",
  "remote",
  "resource",
  "route",
  "rule",
  "search",
  "security",
  "selective",
  "sensitivity",
  "server",
  "service",
  "signature",
  "spatial",
  "statistics",
  "symmetric",
  "workload",
  "xml",
];

/** `DATABASE x y` pairs that name another object (DATABASE SCOPED CREDENTIAL and kin): later slices. */
const DATABASE_LATER: readonly (readonly [string, string])[] = [
  ["scoped", "credential"],
  ["audit", "specification"],
  ["encryption", "key"],
];

/** For each kind DROP reads beyond T6a's: whether it takes a list, IF EXISTS, and its most name parts. */
const DROP_RULES: Readonly<Record<string, { list: boolean; ifExists: boolean; parts: number }>> = {
  schema: { list: false, ifExists: true, parts: 1 },
  type: { list: false, ifExists: true, parts: 2 },
  sequence: { list: true, ifExists: true, parts: 2 },
  synonym: { list: true, ifExists: true, parts: 2 },
  database: { list: true, ifExists: true, parts: 1 },
  user: { list: false, ifExists: true, parts: 1 },
  role: { list: false, ifExists: true, parts: 1 },
  login: { list: false, ifExists: false, parts: 1 },
};

/** The kinds CREATE and ALTER send here (grammar.ts asks `owns` first). */
const CREATE_KINDS = ["schema", "type", "sequence", "synonym", "database", "user", "role", "login"];
const ALTER_KINDS = ["schema", "sequence", "database", "user", "role", "login"];
/** Two-word kinds that croak "… not supported yet" after CREATE, ALTER or DROP. */
const ROLE_LATER = ["server", "application"];

/** Classes ALTER SCHEMA … TRANSFER names. */
const TRANSFER_CLASSES = ["object", "type", "xml schema collection"];

/** Permissions a column list may follow (1020 for the others: a check, made here). */
const COLUMN_PERMISSIONS = new Set(["SELECT", "UPDATE", "REFERENCES", "ALL"]);
/** The longest class name, in words. */
const CLASS_WORDS = Math.max(...CLASSES.map((c) => c.split(" ").length));

/** Which principal options each statement takes, and what each one's value is. */
type ValueKind = "name" | "nameOrNull" | "string" | "password" | "binary" | "onOff" | "language" | "loginLanguage";
const USER_OPTIONS: Readonly<Record<string, ValueKind>> = {
  default_schema: "name",
  default_language: "language",
  sid: "binary",
  password: "string",
  allow_encrypted_value_modifications: "onOff",
};
const ALTER_USER_OPTIONS: Readonly<Record<string, ValueKind>> = {
  name: "name",
  default_schema: "nameOrNull",
  login: "name",
  password: "password",
  default_language: "language",
  allow_encrypted_value_modifications: "onOff",
};
const LOGIN_OPTIONS: Readonly<Record<string, ValueKind>> = {
  password: "password",
  sid: "binary",
  default_database: "name",
  default_language: "loginLanguage",
  check_expiration: "onOff",
  check_policy: "onOff",
  credential: "name",
};
const WINDOWS_OPTIONS: Readonly<Record<string, ValueKind>> = {
  default_database: "name",
  default_language: "loginLanguage",
};
const KEY_LOGIN_OPTIONS: Readonly<Record<string, ValueKind>> = { credential: "name" };
const ALTER_LOGIN_OPTIONS: Readonly<Record<string, ValueKind>> = {
  password: "password",
  default_database: "name",
  default_language: "loginLanguage",
  name: "name",
  check_policy: "onOff",
  check_expiration: "onOff",
  credential: "name",
};

// --- the rules ---

export interface ObjectDeps {
  /** A data type, as CAST reads it. */
  dataType: (ctx: Ctx) => DataType;
  /** CREATE [OR ALTER] VIEW, the cursor on CREATE. */
  view: (ctx: Ctx) => ViewStmt;
}

export interface ObjectRules {
  /** A DROP statement, the cursor on DROP. */
  drop(ctx: Ctx, tables: TableRules): ObjectStmt;
  /** Whether a CREATE or ALTER at the cursor is one of this file's (or one it croaks on). */
  owns(ctx: Ctx): boolean;
  /** CREATE or ALTER of one of this file's kinds, the cursor on CREATE or ALTER. */
  createOrAlter(ctx: Ctx, tables: TableRules): ObjectStmt;
  /** GRANT, DENY or REVOKE, the cursor on its word. */
  permission(ctx: Ctx): Permission;
}

export const objectRules = ({ dataType, view }: ObjectDeps): ObjectRules => {
  /** A dotted name, `""` for an empty leading or middle part. */
  const parts = (ctx: Ctx, what: string): string[] => {
    const out: string[] = [];
    for (;;) {
      if (isPunc(ctx.peek(), ".")) out.push("");
      else {
        if (!isNameToken(ctx.peek())) return expected(ctx, what);
        out.push(nameText(ctx.next()!));
        if (!isPunc(ctx.peek(), ".")) return out;
      }
      ctx.next();
    }
  };

  /** A module's name: two parts, or three with an empty first (error 166 on the servers otherwise, a check made here). */
  const moduleName = (ctx: Ctx, what: string): string[] => {
    const start = ctx.position();
    const name = parts(ctx, what);
    if (name.length > 3 || (name.length === 3 && name[0] !== "")) {
      ctx.croak("A module's name can't name a database", start, ctx.lastEnd());
    }
    return name;
  };

  /** A schema-scoped object's name of at most two parts: 117 (types) or 166 (the others) past that, checks made here. */
  const objectName = (ctx: Ctx, what: string, max: number, error: string): string[] => {
    const start = ctx.position();
    const name = parts(ctx, what);
    if (name.length > max) ctx.croak(error, start, ctx.lastEnd());
    return name;
  };

  // --- DROP ---

  const dropIndex = (ctx: Ctx, tables: TableRules, start: Pos): DropIndex => {
    const exists = ifExists(ctx);
    const indexes: DropIndexItem[] = [];
    do {
      const istart = ctx.position();
      if (isNameToken(ctx.peek()) && isWord(ctx.peekAhead(1), "on")) {
        const name = nameText(ctx.next()!);
        ctx.next();
        const table = tables.tableName(ctx);
        const options = tables.withList(ctx, DROP_INDEX_OPTIONS);
        indexes.push({ kind: "dropIndexItem", name, table, options, span: ctx.spanFrom(istart) });
        continue;
      }
      const name = parts(ctx, "an index name");
      // Errors 159 (no table) and 166 (a database part) on the servers: checks made here.
      if (name.length < 2 || name[name.length - 2] === "") {
        ctx.croak("The legacy DROP INDEX form names the table: table.index", istart, ctx.lastEnd());
      }
      if (name.length > 3) ctx.croak("An index name has at most three parts here", istart, ctx.lastEnd());
      // The legacy form takes no options (102).
      indexes.push({
        kind: "dropIndexItem",
        name: name[name.length - 1]!,
        table: name.slice(0, -1),
        dotted: true,
        options: [],
        span: ctx.spanFrom(istart),
      });
    } while (eatPunc(ctx, ","));
    return { kind: "dropIndex", ...(exists && { ifExists: true as const }), indexes, span: ctx.spanFrom(start) };
  };

  /** Croaks on the two-word kinds a later slice reads (`SERVER ROLE`, `DATABASE SCOPED CREDENTIAL`, …), the cursor on the kind. */
  const croakLater = (ctx: Ctx, verb: string): void => {
    const tok = ctx.peek();
    const next = ctx.peekAhead(1);
    if (isWord(tok, "database")) {
      for (const [a, b] of DATABASE_LATER) {
        if (isWord(next, a) && isWord(ctx.peekAhead(2), b)) {
          ctx.croak(`${verb} DATABASE ${a.toUpperCase()} ${b.toUpperCase()} is not supported yet`);
        }
      }
    }
    if (tok?.type === "ident" && ROLE_LATER.includes(tok.value) && isWord(next, "role")) {
      ctx.croak(`${verb} ${tok.value.toUpperCase()} ROLE is not supported yet`);
    }
  };

  const drop = (ctx: Ctx, tables: TableRules): ObjectStmt => {
    const start = ctx.position();
    ctx.next();
    const tok = ctx.peek();
    if (isWord(tok, "index")) {
      ctx.next();
      return dropIndex(ctx, tables, start);
    }
    croakLater(ctx, "DROP");
    const object = tok?.type === "ident" && Object.hasOwn(KINDS, tok.value) ? KINDS[tok.value] : undefined;
    if (object === undefined) {
      if (tok?.type === "ident" && DROP_LATER.includes(tok.value)) {
        return ctx.croak(`DROP ${tok.value.toUpperCase()} is not supported yet`);
      }
      return expected(
        ctx,
        "TABLE, INDEX, VIEW, PROCEDURE, FUNCTION, TRIGGER, SCHEMA, TYPE, SEQUENCE, SYNONYM, DATABASE, USER, ROLE or LOGIN",
      );
    }
    const proc = isWord(tok, "proc");
    ctx.next();
    const rule = DROP_RULES[object];
    // DROP LOGIN takes no IF EXISTS (156).
    const exists = (rule === undefined || rule.ifExists) && ifExists(ctx);
    const what = `a ${object === "procedure" ? "procedure" : object} name`;
    const names: string[][] = [];
    const one = (): string[] => {
      if (object === "table") return tables.tableName(ctx);
      if (rule === undefined) return moduleName(ctx, what);
      if (rule.parts === 1) return [oneName(ctx, what)];
      // 117 for a type, 166 for a sequence or synonym (checks made here).
      return objectName(ctx, what, rule.parts, `A ${object} name can't name a database`);
    };
    do names.push(one());
    while ((rule === undefined || rule.list) && eatPunc(ctx, ","));
    let on: DropObjects["on"];
    if (object === "trigger" && eatWord(ctx, "on")) {
      if (eatWord(ctx, "database")) on = "database";
      else if (eatWord(ctx, "all")) {
        if (!eatWord(ctx, "server")) expected(ctx, "SERVER");
        on = "all server";
      } else expected(ctx, "DATABASE or ALL SERVER");
    }
    return {
      kind: "drop",
      object,
      ...(proc && { proc: true as const }),
      ...(exists && { ifExists: true as const }),
      names,
      ...(on !== undefined && { on }),
      span: ctx.spanFrom(start),
    };
  };

  // --- CREATE / ALTER dispatch ---

  const owns = (ctx: Ctx): boolean => {
    const verb = ctx.peek();
    const tok = ctx.peekAhead(1);
    if (tok?.type !== "ident") return false;
    if (ROLE_LATER.includes(tok.value) && isWord(ctx.peekAhead(2), "role")) return true;
    return isWord(verb, "create") ? CREATE_KINDS.includes(tok.value) : ALTER_KINDS.includes(tok.value);
  };

  const createOrAlter = (ctx: Ctx, tables: TableRules): ObjectStmt => {
    const start = ctx.position();
    const create = isWord(ctx.peek(), "create");
    ctx.next();
    croakLater(ctx, create ? "CREATE" : "ALTER");
    const kind = ctx.next()!.value;
    switch (kind) {
      case "schema":
        return create ? createSchema(ctx, tables, start) : alterSchema(ctx, start);
      case "type":
        return createType(ctx, tables, start);
      case "sequence":
        return sequence(ctx, create, start);
      case "synonym":
        return createSynonym(ctx, start);
      case "database":
        if (!create) return ctx.croak("ALTER DATABASE is not supported yet", start, ctx.lastEnd());
        return createDatabase(ctx, start);
      case "user":
        return create ? createUser(ctx, start) : alterUser(ctx, start);
      case "role":
        return create ? createRole(ctx, start) : alterRole(ctx, start);
      default:
        return create ? createLogin(ctx, start) : alterLogin(ctx, start);
    }
  };

  // --- schemas ---

  /** A principal's name: one part, bare (not reserved) or quoted (`public` bare is 156 here). */
  const principal = (ctx: Ctx, what = "a principal name"): string => oneName(ctx, what);

  const createSchema = (ctx: Ctx, tables: TableRules, start: Pos): CreateSchema => {
    let name: string | undefined;
    if (!isWord(ctx.peek(), "authorization")) name = oneName(ctx, "a schema name");
    const authorization = eatWord(ctx, "authorization") ? principal(ctx, "an owner name") : undefined;
    const elements: SchemaElement[] = [];
    for (;;) {
      const tok = ctx.peek();
      if (isWord(tok, "grant", "deny", "revoke")) elements.push(permission(ctx));
      else if (
        isWord(tok, "create") &&
        (isWord(ctx.peekAhead(1), "view") || (isWord(ctx.peekAhead(1), "or") && isWord(ctx.peekAhead(2), "alter")))
      ) {
        elements.push(view(ctx));
      } else if (isWord(tok, "create") && isWord(ctx.peekAhead(1), "table")) {
        elements.push(tables.create(ctx) as CreateTable);
      } else if (isWord(tok, "create") && isWord(ctx.peekAhead(1), "unique", "clustered", "nonclustered", "index")) {
        // 1018 on the servers (a check, made here): no index among a schema's elements.
        return ctx.croak("CREATE SCHEMA's elements are tables, views and permissions, not indexes");
      } else break;
    }
    return {
      kind: "createSchema",
      ...(name !== undefined && { name }),
      ...(authorization !== undefined && { authorization }),
      elements,
      span: ctx.spanFrom(start),
    };
  };

  const alterSchema = (ctx: Ctx, start: Pos): AlterSchema => {
    const name = oneName(ctx, "a schema name");
    expectWord(ctx, "transfer");
    let cls: string | undefined;
    const k = classAhead(ctx);
    if (k > 0) {
      const words: string[] = [];
      for (let i = 0; i < k; i++) words.push(ctx.next()!.value);
      cls = words.join(" ");
      if (!TRANSFER_CLASSES.includes(cls))
        ctx.croak(`TRANSFER takes OBJECT, TYPE or XML SCHEMA COLLECTION, not ${cls.toUpperCase()}`);
      ctx.next();
    }
    const securable = objectName(ctx, "a name", 2, "TRANSFER's name has at most two parts");
    return {
      kind: "alterSchema",
      name,
      ...(cls !== undefined && { class: cls }),
      securable,
      span: ctx.spanFrom(start),
    };
  };

  // --- types ---

  const createType = (ctx: Ctx, tables: TableRules, start: Pos): CreateType => {
    const name = objectName(ctx, "a type name", 2, "A type name has at most two parts");
    if (isWord(ctx.peek(), "external"))
      return ctx.croak("CREATE TYPE … EXTERNAL NAME (CLR types) is not supported yet");
    if (eatWord(ctx, "from")) {
      const from = dataType(ctx);
      let nullability: CreateType["nullability"];
      if (eatWord(ctx, "null")) nullability = "null";
      else if (eatWords(ctx, "not", "null")) nullability = "not null";
      return {
        kind: "createType",
        name,
        from,
        ...(nullability !== undefined && { nullability }),
        options: [],
        span: ctx.spanFrom(start),
      };
    }
    if (!eatWords(ctx, "as", "table")) expected(ctx, "FROM or AS TABLE");
    const open = ctx.position();
    expectPunc(ctx, "(");
    const table: TableItem[] = [];
    do table.push(tableTypeItem(ctx, tables));
    while (eatPunc(ctx, ","));
    expectPunc(ctx, ")");
    if (!table.some((item) => item.kind === "column")) {
      // 102 on the servers: a table type needs a column that isn't computed.
      ctx.croak("A table type needs a column with a data type", open, ctx.position());
    }
    const options = tables.withList(ctx, TABLE_OPTIONS);
    return { kind: "createType", name, table, options, span: ctx.spanFrom(start) };
  };

  /** One item of a table type: a table's item, less what the servers refuse there (102 or 156). */
  const tableTypeItem = (ctx: Ctx, tables: TableRules): TableItem => {
    const start = ctx.position();
    const item = tables.tableItem(ctx);
    const refuse = (what: string): never => ctx.croak(`A table type's ${what}`, start, ctx.lastEnd());
    const check = (c: { kind: string; name?: string; notForReplication?: true; on?: unknown }): void => {
      if (
        "name" in c &&
        c.name !== undefined &&
        c.kind !== "column" &&
        c.kind !== "computedColumn" &&
        c.kind !== "index"
      )
        refuse("constraints are unnamed");
      if (c.kind === "foreignKey") refuse("columns take no foreign key");
      if (c.notForReplication) refuse("columns take no NOT FOR REPLICATION");
      if (c.kind === "filestream" || c.kind === "encrypted" || c.kind === "sparse")
        refuse(`columns take no ${c.kind.toUpperCase()}`);
      if (c.kind === "index" && c.on !== undefined) refuse("indexes take no ON");
    };
    check(item);
    if (item.kind === "column" || item.kind === "computedColumn") for (const a of item.attributes) check(a);
    return item;
  };

  // --- sequences ---

  /** A sequence number: a signed decimal literal (`(1)`, `@v`, `1e3`, `0x10` and `$5` are 102). */
  const sequenceNumber = (ctx: Ctx, signed = true): string => {
    let sign = "";
    if (signed && (isOp(ctx.peek(), "-") || isOp(ctx.peek(), "+"))) sign = ctx.next()!.value;
    const tok = ctx.peek();
    if (tok?.type !== "number" || !/^(\d+\.?\d*|\.\d+)$/.test(tok.value)) return expected(ctx, "a number");
    ctx.next();
    return sign + tok.value;
  };

  const sequence = (ctx: Ctx, create: boolean, start: Pos): CreateSequence | AlterSequence => {
    const name = objectName(ctx, "a sequence name", 2, "A sequence name can't name a database");
    const options: SequenceOption[] = [];
    const seen = new Set<string>();
    for (;;) {
      const ostart = ctx.position();
      const tok = ctx.peek();
      let option: SequenceOption;
      if (create && isWord(tok, "as")) {
        ctx.next();
        option = { option: "as", type: dataType(ctx) };
      } else if (create && isWord(tok, "start")) {
        ctx.next();
        expectWord(ctx, "with");
        option = { option: "start", value: sequenceNumber(ctx) };
      } else if (!create && isWord(tok, "restart")) {
        ctx.next();
        option = eatWord(ctx, "with") ? { option: "restart", value: sequenceNumber(ctx) } : { option: "restart" };
      } else if (isWord(tok, "increment")) {
        ctx.next();
        expectWord(ctx, "by");
        option = { option: "increment", value: sequenceNumber(ctx) };
      } else if (isWord(tok, "minvalue", "maxvalue")) {
        ctx.next();
        option = { option: tok!.value as "minvalue", value: sequenceNumber(ctx) };
      } else if (isWord(tok, "cycle")) {
        ctx.next();
        option = { option: "cycle" };
      } else if (isWord(tok, "cache")) {
        ctx.next();
        option =
          ctx.peek()?.type === "number" ? { option: "cache", value: sequenceNumber(ctx, false) } : { option: "cache" };
      } else if (isWord(tok, "no") && isWord(ctx.peekAhead(1), "minvalue", "maxvalue", "cycle", "cache")) {
        ctx.next();
        const word = ctx.next()!.value as "minvalue" | "maxvalue" | "cycle" | "cache";
        option = word === "minvalue" || word === "maxvalue" ? { option: word } : { option: word, no: true };
      } else if (!create && isWord(tok, "as", "start")) {
        // 11711 and 11710 on the servers (checks, made here).
        return ctx.croak(`ALTER SEQUENCE takes no ${tok!.value.toUpperCase()}`);
      } else break;
      // 11712 on the servers (a check, made here): each option once.
      if (seen.has(option.option)) ctx.croak(`${option.option.toUpperCase()} is written once`, ostart, ctx.lastEnd());
      seen.add(option.option);
      options.push(option);
    }
    if (!create) {
      // 11715 on the servers (a check, made here): ALTER SEQUENCE changes something.
      if (options.length === 0) return expected(ctx, "a sequence option");
      return { kind: "alterSequence", name, options, span: ctx.spanFrom(start) };
    }
    return { kind: "createSequence", name, options, span: ctx.spanFrom(start) };
  };

  // --- synonyms and databases ---

  const createSynonym = (ctx: Ctx, start: Pos): CreateSynonym => {
    const name = objectName(ctx, "a synonym name", 2, "A synonym name can't name a database");
    expectWord(ctx, "for");
    // 117 on the servers (a check, made here): at most four parts.
    const target = objectName(ctx, "a name", 4, "A synonym's target has at most four parts");
    return { kind: "createSynonym", name, target, span: ctx.spanFrom(start) };
  };

  /** A collation name: a bare word. */
  const collation = (ctx: Ctx): string => {
    const tok = ctx.peek();
    if (tok?.type !== "ident" || isReserved(tok)) return expected(ctx, "a collation name");
    ctx.next();
    return rawName(tok);
  };

  const createDatabase = (ctx: Ctx, start: Pos): CreateDatabase => {
    const name = oneName(ctx, "a database name");
    const coll = eatWord(ctx, "collate") ? collation(ctx) : undefined;
    const tok = ctx.peek();
    if (isWord(tok, "on", "containment", "with", "for", "as", "log")) {
      return ctx.croak(`CREATE DATABASE … ${tok!.value.toUpperCase()} is not supported yet`);
    }
    return {
      kind: "createDatabase",
      name,
      ...(coll !== undefined && { collation: coll }),
      span: ctx.spanFrom(start),
    };
  };

  // --- users, roles, logins ---

  /** A string literal, `'…'` or `N'…'`. */
  const stringValue = (ctx: Ctx, what: string): { value: string; national?: true } => {
    const tok = ctx.peek();
    if (tok?.type !== "string" && tok?.type !== "nstring") return expected(ctx, what);
    ctx.next();
    return { value: tok.value, ...(tok.type === "nstring" && { national: true as const }) };
  };

  /** `option = value, …` from `specs`, each once, the cursor after WITH (or after PASSWORD's own option for a login). */
  const principalOptions = (ctx: Ctx, specs: Readonly<Record<string, ValueKind>>, out: PrincipalOption[] = []) => {
    const seen = new Set(out.map((o) => o.option));
    do {
      const ostart = ctx.position();
      const tok = ctx.peek();
      if ("credential" in specs && isWord(tok, "no") && isWord(ctx.peekAhead(1), "credential")) {
        ctx.next();
        ctx.next();
        out.push({ option: "no credential" });
        continue;
      }
      if (tok?.type !== "ident" || !Object.hasOwn(specs, tok.value)) return expected(ctx, "an option");
      const option = tok.value;
      ctx.next();
      if (seen.has(option)) ctx.croak(`${option.toUpperCase()} is written once`, ostart, ctx.lastEnd());
      seen.add(option);
      expectEquals(ctx);
      out.push(principalOption(ctx, option, specs[option]!));
    } while (eatPunc(ctx, ","));
    return out;
  };

  const principalOption = (ctx: Ctx, option: string, kind: ValueKind): PrincipalOption => {
    const tok = ctx.peek();
    const word = (w: string): PrincipalOption => {
      ctx.next();
      return { option, value: { form: "word", word: w } };
    };
    switch (kind) {
      case "onOff":
        if (isWord(tok, "on", "off")) return word(tok!.value);
        return expected(ctx, "ON or OFF");
      case "binary":
        if (tok?.type !== "binary") return expected(ctx, "a binary value");
        ctx.next();
        return { option, value: { form: "binary", value: tok.value } };
      case "nameOrNull":
        if (isWord(tok, "null")) return word("null");
        return { option, value: { form: "name", name: oneName(ctx, "a name") } };
      case "name":
        return { option, value: { form: "name", name: oneName(ctx, "a name") } };
      case "language":
        if (isWord(tok, "none")) return word("none");
        if (tok?.type === "number") {
          ctx.next();
          return { option, value: { form: "number", value: tok.value } };
        }
        return { option, value: { form: "name", name: oneName(ctx, "a language") } };
      case "loginLanguage":
        return { option, value: { form: "name", name: oneName(ctx, "a language") } };
      case "string": {
        const s = stringValue(ctx, "a password string");
        return { option, value: { form: "string", ...s } };
      }
      default: {
        // PASSWORD: a string (or a hash, with HASHED), then HASHED, MUST_CHANGE and UNLOCK, or OLD_PASSWORD.
        const out: PrincipalOption = { option };
        if (tok?.type === "binary") {
          ctx.next();
          out.value = { form: "binary", value: tok.value };
        } else out.value = { form: "string", ...stringValue(ctx, "a password") };
        if (eatWord(ctx, "old_password")) {
          expectEquals(ctx);
          out.oldPassword = stringValue(ctx, "a password");
          return out;
        }
        const flags: ("hashed" | "must_change" | "unlock")[] = [];
        while (
          isWord(ctx.peek(), "hashed", "must_change", "unlock") &&
          !flags.includes(ctx.peek()!.value as "hashed")
        ) {
          flags.push(ctx.next()!.value as "hashed");
        }
        // A hash needs HASHED (102 otherwise).
        if (out.value.form === "binary" && !flags.includes("hashed")) return expected(ctx, "HASHED");
        if (flags.length > 0) out.flags = flags;
        return out;
      }
    }
  };

  const createUser = (ctx: Ctx, start: Pos): CreateUser => {
    const name = principal(ctx, "a user name");
    let source: UserSource | undefined;
    const tok = ctx.peek();
    if (isWord(tok, "for", "from")) {
      const forWord = tok!.value === "for";
      ctx.next();
      if (eatWord(ctx, "login"))
        source = { form: "login", login: principal(ctx, "a login name"), ...(forWord && { for: true as const }) };
      else if (eatWord(ctx, "certificate"))
        source = {
          form: "certificate",
          name: oneName(ctx, "a certificate name"),
          ...(forWord && { for: true as const }),
        };
      else if (eatWords(ctx, "asymmetric", "key"))
        source = { form: "asymmetric key", name: oneName(ctx, "a key name"), ...(forWord && { for: true as const }) };
      else if (!forWord && eatWords(ctx, "external", "provider")) source = { form: "external provider" };
      else expected(ctx, "LOGIN, CERTIFICATE or ASYMMETRIC KEY");
    } else if (eatWords(ctx, "without", "login")) source = { form: "without login" };
    const options = eatWord(ctx, "with") ? principalOptions(ctx, USER_OPTIONS) : [];
    return { kind: "createUser", name, ...(source !== undefined && { source }), options, span: ctx.spanFrom(start) };
  };

  const alterUser = (ctx: Ctx, start: Pos): AlterUser => {
    const name = principal(ctx, "a user name");
    expectWord(ctx, "with");
    return { kind: "alterUser", name, options: principalOptions(ctx, ALTER_USER_OPTIONS), span: ctx.spanFrom(start) };
  };

  const createRole = (ctx: Ctx, start: Pos): CreateRole => {
    const name = principal(ctx, "a role name");
    const authorization = eatWord(ctx, "authorization") ? principal(ctx, "an owner name") : undefined;
    return {
      kind: "createRole",
      name,
      ...(authorization !== undefined && { authorization }),
      span: ctx.spanFrom(start),
    };
  };

  const alterRole = (ctx: Ctx, start: Pos): AlterRole => {
    const name = principal(ctx, "a role name");
    let action: AlterRole["action"];
    if (isWord(ctx.peek(), "add", "drop")) {
      const form = ctx.next()!.value === "add" ? "add member" : "drop member";
      expectWord(ctx, "member");
      action = { form, member: principal(ctx, "a member name") };
    } else {
      expectWord(ctx, "with");
      expectWord(ctx, "name");
      expectEquals(ctx);
      action = { form: "rename", name: principal(ctx, "a role name") };
    }
    return { kind: "alterRole", name, action, span: ctx.spanFrom(start) };
  };

  const createLogin = (ctx: Ctx, start: Pos): CreateLogin => {
    const name = principal(ctx, "a login name");
    let source: LoginSource;
    let options: PrincipalOption[] = [];
    if (eatWord(ctx, "from")) {
      let specs: Readonly<Record<string, ValueKind>> | undefined;
      if (eatWord(ctx, "windows")) {
        source = { form: "windows" };
        specs = WINDOWS_OPTIONS;
      } else if (eatWord(ctx, "certificate")) {
        source = { form: "certificate", name: oneName(ctx, "a certificate name") };
        specs = KEY_LOGIN_OPTIONS;
      } else if (eatWords(ctx, "asymmetric", "key")) {
        source = { form: "asymmetric key", name: oneName(ctx, "a key name") };
        specs = KEY_LOGIN_OPTIONS;
      } else if (eatWords(ctx, "external", "provider")) source = { form: "external provider" };
      else return expected(ctx, "WINDOWS, CERTIFICATE, ASYMMETRIC KEY or EXTERNAL PROVIDER");
      if (specs !== undefined && eatWord(ctx, "with")) options = principalOptions(ctx, specs);
    } else {
      // WITH PASSWORD comes first (102 otherwise).
      expectWord(ctx, "with");
      if (!isWord(ctx.peek(), "password")) expected(ctx, "PASSWORD");
      ctx.next();
      expectEquals(ctx);
      const password = principalOption(ctx, "password", "password");
      if (password.oldPassword !== undefined || password.flags?.includes("unlock")) {
        ctx.croak("CREATE LOGIN's password takes HASHED and MUST_CHANGE only");
      }
      source = { form: "password" };
      options = [password];
      if (eatPunc(ctx, ",")) principalOptions(ctx, LOGIN_OPTIONS, options);
    }
    return { kind: "createLogin", name, source, options, span: ctx.spanFrom(start) };
  };

  const alterLogin = (ctx: Ctx, start: Pos): AlterLogin => {
    const name = principal(ctx, "a login name");
    let action: AlterLogin["action"];
    const tok = ctx.peek();
    if (isWord(tok, "enable", "disable")) {
      ctx.next();
      action = { form: tok!.value as "enable" };
    } else if (isWord(tok, "add", "drop")) {
      ctx.next();
      expectWord(ctx, "credential");
      action = {
        form: tok!.value === "add" ? "add credential" : "drop credential",
        credential: oneName(ctx, "a credential name"),
      };
    } else {
      expectWord(ctx, "with");
      action = { form: "with", options: principalOptions(ctx, ALTER_LOGIN_OPTIONS) };
    }
    return { kind: "alterLogin", name, action, span: ctx.spanFrom(start) };
  };

  // --- GRANT, DENY, REVOKE ---

  /** How many bare words before a `::` start a class name here (0 when none does). */
  const classAhead = (ctx: Ctx): number => {
    for (let i = 0; i <= CLASS_WORDS; i++) {
      const tok = ctx.peekAhead(i);
      if (isOp(tok, "::")) return i;
      if (tok?.type !== "ident") return 0;
    }
    return 0;
  };

  const columnList = (ctx: Ctx): string[] => {
    expectPunc(ctx, "(");
    const out = [oneName(ctx, "a column name")];
    while (eatPunc(ctx, ",")) out.push(oneName(ctx, "a column name"));
    expectPunc(ctx, ")");
    return out;
  };

  /** Where a permission's words end. */
  const endsPermission = (tok: Tok | null, revoke: boolean): boolean =>
    tok === null || tok.type !== "ident" || isWord(tok, "on", "to") || (revoke && isWord(tok, "from"));

  const permission = (ctx: Ctx): Permission => {
    const start = ctx.position();
    const kind = ctx.next()!.value as Permission["kind"];
    const revoke = kind === "revoke";
    const grantOptionFor = revoke && eatWords(ctx, "grant", "option", "for");
    const permissions: PermissionItem[] = [];
    const starts: Pos[] = [];
    do {
      const pstart = ctx.position();
      starts.push(pstart);
      const words: string[] = [];
      while (!endsPermission(ctx.peek(), revoke)) words.push(ctx.next()!.value.toUpperCase());
      if (words.length === 0) return expected(ctx, "a permission");
      let item: PermissionItem;
      if (words[0] === "ALL" && words.length <= 2 && (words.length === 1 || words[1] === "PRIVILEGES")) {
        item = { name: "ALL", ...(words.length === 2 && { privileges: true as const }) };
      } else {
        const name = words.join(" ");
        if (!isPermission(name)) ctx.croak(`${name} is not a permission`, pstart, ctx.lastEnd());
        item = { name };
      }
      if (isPunc(ctx.peek(), "(")) item.columns = columnList(ctx);
      permissions.push(item);
    } while (eatPunc(ctx, ","));
    let on: Permission["on"];
    if (eatWord(ctx, "on")) {
      let cls: string | undefined;
      const k = classAhead(ctx);
      if (k > 0) {
        const cstart = ctx.position();
        const words: string[] = [];
        for (let i = 0; i < k; i++) words.push(ctx.next()!.value.toUpperCase());
        cls = words.join(" ");
        if (!CLASSES.includes(cls)) ctx.croak(`${cls} is not a securable class`, cstart, ctx.lastEnd());
        ctx.next();
      }
      // 117 on the servers (a check, made here): at most three parts.
      const name = objectName(ctx, "a securable name", 3, "A securable's name has at most three parts");
      on = { ...(cls !== undefined && { class: cls.toLowerCase() }), name };
      if (isPunc(ctx.peek(), "(")) on.columns = columnList(ctx);
    }
    const cls = on === undefined ? null : (on.class?.toUpperCase() ?? "");
    for (const [i, p] of permissions.entries()) {
      if (!permissionTakes(p.name, cls)) {
        ctx.croak(
          cls === null
            ? `${p.name} needs ON`
            : `${p.name} doesn't apply to ${cls === "" ? "an object" : `the class ${cls}`}`,
          starts[i],
        );
      }
    }
    // 1020 on the servers (a check, made here): columns only on an object, and only with SELECT, UPDATE,
    // REFERENCES or ALL: the permission they follow, or every permission when they follow the object.
    const onObject = cls === "" || cls === "OBJECT";
    for (const [i, p] of permissions.entries()) {
      if (p.columns !== undefined && (!onObject || !COLUMN_PERMISSIONS.has(p.name))) {
        ctx.croak(
          COLUMN_PERMISSIONS.has(p.name) ? `${p.name} takes columns only on an object` : `${p.name} takes no columns`,
          starts[i],
        );
      }
    }
    if (on?.columns !== undefined && (!onObject || permissions.some((p) => !COLUMN_PERMISSIONS.has(p.name)))) {
      ctx.croak(
        "Columns after the object need an object, and SELECT, UPDATE, REFERENCES or ALL only",
        start,
        ctx.lastEnd(),
      );
    }
    let from = false;
    if (revoke && eatWord(ctx, "from")) from = true;
    else expectWord(ctx, "to");
    const principals: string[] = [];
    do {
      const tok = ctx.peek();
      if (isWord(tok, "public")) {
        ctx.next();
        principals.push("public");
      } else principals.push(principal(ctx));
    } while (eatPunc(ctx, ","));
    const withGrantOption = kind === "grant" && eatWords(ctx, "with", "grant", "option");
    const cascade = kind !== "grant" && eatWord(ctx, "cascade");
    const as = eatWord(ctx, "as") ? principal(ctx) : undefined;
    return {
      kind,
      ...(grantOptionFor && { grantOptionFor: true as const }),
      permissions,
      ...(on !== undefined && { on }),
      ...(from && { from: true as const }),
      principals,
      ...(withGrantOption && { withGrantOption: true as const }),
      ...(cascade && { cascade: true as const }),
      ...(as !== undefined && { as }),
      span: ctx.spanFrom(start),
    };
  };

  return { drop, owns, createOrAlter, permission };
};

/** Every node kind the object statements add. */
export type ObjectKind = ObjectStmt["kind"] | DropIndexItem["kind"];
