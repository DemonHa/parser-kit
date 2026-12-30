// The SQL Server oracle's safety layer for T8's statements (logins, users,
// roles, GRANT / DENY / REVOKE, schemas, types, sequences, synonyms and
// databases): the pure parts, each tested without a server in
// oracle-security.test.ts. The objects check in oracle.test.ts runs rows only
// through these.
//
// - Every T8 row (objects-rows.ts's T8_ROWS, the permission sweep and the T8
//   printer cases) names no built-in principal, role or database
//   (`refusedNames`), runnable or not; PARSEONLY-only rows may also grant to
//   `public` and name `dbo` as an owner or a schema securable.
// - A row the objects check runs, and each of its setup batches, is a
//   statement kind the allowlist reads (T8's, CREATE TABLE and views; anything
//   else, USE and SELECT included, is refused, as is a setup the parser can't
//   read) and names only the scratch logins where a login stands, the scratch
//   users and roles where a database principal does, and the scratch schemas
//   and databases where a schema or database stands, a table's and a view's
//   own names included; a view's query and a column's type aren't read (they
//   only read, as a runner that can't reach another database)
//   (`runnableProblems`, `rowProblems`): no server-level permission and no
//   HASHED password. A row it refuses must
//   carry a `parseOnly` reason. EXECUTE AS and REVERT (T9) are refused as
//   kinds the allowlist doesn't read (oracle-security.test.ts pins it), as
//   SETUSER will be once the parser reads it.
// - Committed rows hold only the placeholder password 'pw' (or the dummy hash
//   0x0200) (`passwordProblems`). `prepare` replaces each placeholder with the
//   run's password and gives logins and databases a run suffix, token by
//   token; `masked` takes both back out of any text a failure reports.
// - `securityGate` decides whether the check runs: only on the oracle's own
//   containers (SQLSERVER_ORACLE_SECURITY=1, which scripts/sqlserver-oracle.mjs
//   sets), and it fails under CI when the flag is missing.

import { createInputStream, type Token } from "@parser-kit/core";
import type { Stmt } from "../../src/sqlserver/grammar";
import { createSqlserverLexer, type SqlserverTokenType } from "../../src/sqlserver/lexer";
import { lexFlags } from "../../src/sqlserver/modes";
import type { ObjectStmt, Permission, PrincipalOption } from "../../src/sqlserver/objects";
import { permissionTakes } from "../../src/sqlserver/permissions";

/** The scratch database every runnable row runs in; the runner owns it. */
export const SCRATCH_DB = "parser_kit_objects";
/** The scratch principals and schemas a runnable row may name (compared case-insensitively). */
export const SCRATCH_LOGINS: readonly string[] = ["t8_l1", "t8_l2", "t8_l3"];
export const SCRATCH_USERS: readonly string[] = ["t8_u1", "t8_u2", "t8_u3"];
export const SCRATCH_ROLES: readonly string[] = ["t8_r1", "t8_r2", "t8_r3"];
export const SCRATCH_SCHEMAS: readonly string[] = ["t8_s1", "t8_s2", "t8_s3"];
/** Databases a runnable row may create or drop (server-wide, so they get the run suffix). */
export const SCRATCH_DATABASES: readonly string[] = ["t8_d1", "t8_d2"];
/** The placeholder password every committed row holds, and the dummy hash. */
export const PLACEHOLDER = "pw";
export const DUMMY_HASH = "0200";
/** The runner login's name: run-unique. */
export const RUNNER_NAME = /^parser_kit_t8_[0-9a-f]{12}$/;
/** What a previous, aborted run may have left: matched by these exact shapes only. */
export const LEFTOVER_LOGIN = /^t8_l\d+_[0-9a-f]{6}$/i;
export const LEFTOVER_DATABASE = /^t8_d\d+_[0-9a-f]{6}$/i;

/**
 * The runner's server permissions, as `fn_my_permissions(NULL, 'SERVER')`
 * lists them on each server: its two grants, what every login holds, and
 * (2022) what ALTER ANY LOGIN implies.
 */
export const RUNNER_PERMISSIONS: Readonly<Record<"v2022" | "v2019", readonly string[]>> = {
  v2022: ["ALTER ANY LOGIN", "CONNECT SQL", "CREATE ANY DATABASE", "CREATE LOGIN", "VIEW ANY DATABASE"],
  v2019: ["ALTER ANY LOGIN", "CONNECT SQL", "CREATE ANY DATABASE", "VIEW ANY DATABASE"],
};

const FIXED_SERVER_ROLES = [
  "sysadmin",
  "serveradmin",
  "securityadmin",
  "processadmin",
  "setupadmin",
  "bulkadmin",
  "diskadmin",
  "dbcreator",
];
const FIXED_DATABASE_ROLES = [
  "db_owner",
  "db_securityadmin",
  "db_accessadmin",
  "db_backupoperator",
  "db_ddladmin",
  "db_datawriter",
  "db_datareader",
  "db_denydatawriter",
  "db_denydatareader",
];
const BUILT_IN = new Set(
  ["sa", "dbo", "guest", "public", "sys", "information_schema", ...FIXED_SERVER_ROLES, ...FIXED_DATABASE_ROLES].map(
    (n) => n.toLowerCase(),
  ),
);
const SYSTEM_DATABASES = new Set(["master", "model", "msdb", "tempdb"]);

/** Whether a name is a built-in principal, role or system database (as the servers compare: case-insensitively). */
export const isBuiltIn = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    BUILT_IN.has(lower) ||
    SYSTEM_DATABASES.has(lower) ||
    /^##.*##$/.test(name) ||
    /^(nt authority|nt service|builtin)\\/i.test(name)
  );
};

/** Where a name stands in a statement. */
type Place =
  | "principal" // a login, user or role the statement creates, alters or drops
  | "owner" // AUTHORIZATION
  | "member" // ADD / DROP MEMBER
  | "rename" // WITH NAME =
  | "grantee"
  | "grantor" // AS
  | "login" // a login's own name, its new name, FOR LOGIN, LOGIN =, LOGIN::
  | "schema" // a schema the statement creates, alters or drops
  | "schema securable" // SCHEMA::s
  | "principal securable" // LOGIN:: / USER:: / ROLE::
  | "default schema"
  | "qualifier" // a schema-qualified name's schema
  | "database" // a database the statement creates or drops, DEFAULT_DATABASE, DATABASE::
  | "database part" // a three-part name's database
  | "server part"; // a four-part name's server

interface Named {
  place: Place;
  name: string;
}

/** Names in `parts` (schema, database and server parts; the last part is the object). */
const qualified = (parts: readonly string[], out: Named[]): void => {
  const n = parts.length;
  if (n >= 2 && parts[n - 2] !== "") out.push({ place: "qualifier", name: parts[n - 2]! });
  if (n >= 3 && parts[n - 3] !== "") out.push({ place: "database part", name: parts[n - 3]! });
  if (n >= 4 && parts[n - 4] !== "") out.push({ place: "server part", name: parts[n - 4]! });
};

const optionNames = (options: readonly PrincipalOption[], out: Named[], ofLogin = false): void => {
  for (const o of options) {
    if (o.value?.form !== "name") continue;
    const place: Place | undefined =
      o.option === "default_schema"
        ? "default schema"
        : o.option === "default_database"
          ? "database"
          : o.option === "name"
            ? ofLogin
              ? "login"
              : "rename"
            : o.option === "login"
              ? "login"
              : undefined;
    if (place !== undefined) out.push({ place, name: o.value.name });
  }
};

const permissionNames = (s: Permission, out: Named[]): void => {
  for (const p of s.principals) out.push({ place: "grantee", name: p });
  if (s.as !== undefined) out.push({ place: "grantor", name: s.as });
  if (s.on === undefined) return;
  const cls = s.on.class;
  if (cls === "schema") out.push({ place: "schema securable", name: s.on.name[s.on.name.length - 1]! });
  else if (cls === "database") out.push({ place: "database", name: s.on.name[s.on.name.length - 1]! });
  else if (cls === "login") out.push({ place: "login", name: s.on.name[s.on.name.length - 1]! });
  else if (cls === "user" || cls === "role" || cls === "server role" || cls === "application role")
    out.push({ place: "principal securable", name: s.on.name[s.on.name.length - 1]! });
  qualified(s.on.name, out);
};

/** Every principal, schema and database name a statement holds, by place. */
export const namesIn = (stmt: Stmt): Named[] => {
  const out: Named[] = [];
  const s = stmt as ObjectStmt;
  switch (s.kind) {
    case "createSchema":
      if (s.name !== undefined) out.push({ place: "schema", name: s.name });
      if (s.authorization !== undefined) out.push({ place: "owner", name: s.authorization });
      for (const e of s.elements) {
        if ("principals" in e) permissionNames(e, out);
        else qualified(e.name, out);
      }
      break;
    case "alterSchema":
      out.push({ place: "schema", name: s.name });
      qualified(s.securable, out);
      break;
    case "drop":
      for (const name of s.names) {
        if (s.object === "schema") out.push({ place: "schema", name: name[0]! });
        else if (s.object === "database") out.push({ place: "database", name: name[0]! });
        else if (s.object === "login") out.push({ place: "login", name: name[0]! });
        else if (s.object === "user" || s.object === "role") out.push({ place: "principal", name: name[0]! });
        else qualified(name, out);
      }
      break;
    case "createType":
    case "createSequence":
    case "alterSequence":
      qualified(s.name, out);
      break;
    case "createSynonym":
      // The target is never resolved when a synonym is created: only the synonym's own name counts.
      qualified(s.name, out);
      break;
    case "createDatabase":
      out.push({ place: "database", name: s.name });
      break;
    case "createUser":
      out.push({ place: "principal", name: s.name });
      if (s.source?.form === "login") out.push({ place: "login", name: s.source.login });
      optionNames(s.options, out);
      break;
    case "alterUser":
      out.push({ place: "principal", name: s.name });
      optionNames(s.options, out);
      break;
    case "createRole":
      out.push({ place: "principal", name: s.name });
      if (s.authorization !== undefined) out.push({ place: "owner", name: s.authorization });
      break;
    case "alterRole":
      out.push({ place: "principal", name: s.name });
      if (s.action.form === "rename") out.push({ place: "rename", name: s.action.name });
      else out.push({ place: "member", name: s.action.member });
      break;
    case "createLogin":
      out.push({ place: "login", name: s.name });
      optionNames(s.options, out, true);
      break;
    case "alterLogin":
      out.push({ place: "login", name: s.name });
      if (s.action.form === "with") optionNames(s.action.options, out, true);
      break;
    case "grant":
    case "deny":
    case "revoke":
      permissionNames(s, out);
      break;
    default: {
      // CREATE TABLE and views, which setups and CREATE SCHEMA's elements hold.
      const other = stmt as { kind: string; name?: string[] };
      if ((other.kind === "createTable" || other.kind === "createView" || other.kind === "alterView") && other.name) {
        qualified(other.name, out);
      }
      break;
    }
  }
  return out;
};

/**
 * Built-in names a T8 row may not hold, wherever it stands. A PARSEONLY-only
 * row may grant to `public` and name `dbo` as an owner or a schema
 * securable; every row may name `dbo` as a schema qualifier or default schema
 * (the scratch database's own).
 */
export const refusedNames = (stmt: Stmt, parseOnly: boolean): string[] => {
  const problems: string[] = [];
  for (const { place, name } of namesIn(stmt)) {
    if (!isBuiltIn(name)) continue;
    const lower = name.toLowerCase();
    if (lower === "dbo" && (place === "qualifier" || place === "default schema")) continue;
    if (parseOnly && lower === "public" && place === "grantee") continue;
    if (parseOnly && lower === "dbo" && (place === "owner" || place === "schema securable")) continue;
    problems.push(`the built-in ${name} as a ${place}`);
  }
  return problems;
};

const has = (list: readonly string[], name: string): boolean =>
  list.some((n) => n.toLowerCase() === name.toLowerCase());
/** Database principals: a login's name never stands for one, nor one for a login (logins are server-wide). */
const SCRATCH_DATABASE_PRINCIPALS = [...SCRATCH_USERS, ...SCRATCH_ROLES];
/**
 * The statement kinds the objects check may run: T8's, and CREATE TABLE and
 * views (setups and CREATE SCHEMA's elements). Any other kind is refused, so
 * no statement the allowlist doesn't read runs. Of a table or view, only its
 * own name is read: not a view's query or a column's type, which can only
 * read (the runner, no sysadmin, can't reach another database's objects).
 */
const RUNNABLE_KINDS = new Set([
  "createSchema",
  "alterSchema",
  "createType",
  "createSequence",
  "alterSequence",
  "createSynonym",
  "createDatabase",
  "createUser",
  "alterUser",
  "createRole",
  "alterRole",
  "createLogin",
  "alterLogin",
  "grant",
  "deny",
  "revoke",
  "drop",
  "createTable",
  "createView",
  "alterView",
]);
/** DROP's kinds the objects check may run (no table, view, module or index: T8's own kinds only). */
const RUNNABLE_DROPS = new Set(["schema", "type", "sequence", "synonym", "database", "user", "role", "login"]);
/** Classes whose securables are server-level. */
const SERVER_CLASSES = new Set(["login", "server role", "endpoint", "availability group", "server"]);

/** Why the objects check may not run a statement (empty when it may). */
export const runnableProblems = (stmt: Stmt): string[] => {
  const problems: string[] = [];
  const kind = (stmt as { kind: string }).kind;
  if (!RUNNABLE_KINDS.has(kind)) problems.push(`a ${kind} statement, which the allowlist doesn't read`);
  if (kind === "drop" && !RUNNABLE_DROPS.has((stmt as { object: string }).object)) {
    problems.push(`a DROP ${(stmt as { object: string }).object.toUpperCase()}, which the allowlist doesn't read`);
  }
  for (const { place, name } of namesIn(stmt)) {
    switch (place) {
      case "login":
        if (!has(SCRATCH_LOGINS, name)) problems.push(`${name} as a ${place} isn't a scratch login`);
        break;
      case "principal":
      case "owner":
      case "member":
      case "rename":
      case "grantee":
      case "grantor":
      case "principal securable":
        if (!has(SCRATCH_DATABASE_PRINCIPALS, name)) {
          problems.push(`${name} as a ${place} isn't a scratch user or role`);
        }
        break;
      case "schema":
      case "schema securable":
        if (!has(SCRATCH_SCHEMAS, name)) problems.push(`${name} as a ${place} isn't a scratch schema`);
        break;
      case "qualifier":
      case "default schema":
        if (!has(SCRATCH_SCHEMAS, name) && name.toLowerCase() !== "dbo") {
          problems.push(`${name} as a ${place} isn't a scratch schema or dbo`);
        }
        break;
      case "database":
      case "database part":
        if (!has(SCRATCH_DATABASES, name) && name.toLowerCase() !== SCRATCH_DB) {
          problems.push(`${name} as a ${place} isn't a scratch database`);
        }
        break;
      case "server part":
        problems.push(`${name} names a server`);
        break;
    }
  }
  const permissions = [
    stmt,
    ...(kind === "createSchema" ? (stmt as Extract<ObjectStmt, { kind: "createSchema" }>).elements : []),
  ].filter((s): s is Permission => ["grant", "deny", "revoke"].includes((s as { kind: string }).kind));
  for (const p of permissions) {
    if (p.on?.class !== undefined && SERVER_CLASSES.has(p.on.class))
      problems.push(`a server-level class (${p.on.class})`);
    if (p.on === undefined) {
      for (const item of p.permissions) {
        // A server permission (SERVER's, and no database's) changes the whole server.
        if (item.name !== "ALL" && permissionTakes(item.name, "SERVER") && !permissionTakes(item.name, "DATABASE")) {
          problems.push(`a server permission (${item.name})`);
        }
      }
    }
  }
  for (const option of principalOptionsOf(stmt)) {
    if (option.option === "password" && (option.value?.form === "binary" || option.flags?.includes("hashed"))) {
      problems.push("a HASHED password would set a known password");
    }
  }
  return problems;
};

/** Why the objects check may not run a row: its own problems and its setup's (a setup the parser can't read included). */
export const rowProblems = (
  row: { stmt: string; setup?: string | string[] },
  read: (text: string) => Stmt[],
): string[] => {
  const own = read(row.stmt).flatMap(runnableProblems);
  const setups = [row.setup ?? []].flat().flatMap((batch) => {
    const tree = read(batch);
    return tree.length === 0
      ? [`its setup ${batch} doesn't parse`]
      : tree.flatMap((s) => runnableProblems(s).map((p) => `its setup: ${p}`));
  });
  return [...own, ...setups];
};

const principalOptionsOf = (stmt: Stmt): PrincipalOption[] => {
  const s = stmt as ObjectStmt;
  if (s.kind === "createUser" || s.kind === "alterUser" || s.kind === "createLogin") return s.options;
  if (s.kind === "alterLogin" && s.action.form === "with") return s.action.options;
  return [];
};

/** Passwords in a committed row that aren't the placeholder (or the dummy hash). */
export const passwordProblems = (stmt: Stmt): string[] => {
  const problems: string[] = [];
  for (const option of principalOptionsOf(stmt)) {
    if (option.option !== "password") continue;
    const v = option.value;
    if (v?.form === "string" && v.value !== PLACEHOLDER) problems.push(`a password other than '${PLACEHOLDER}'`);
    if (v?.form === "binary" && v.value !== DUMMY_HASH) problems.push(`a hash other than 0x${DUMMY_HASH}`);
    if (option.oldPassword !== undefined && option.oldPassword.value !== PLACEHOLDER) {
      problems.push(`an OLD_PASSWORD other than '${PLACEHOLDER}'`);
    }
  }
  return problems;
};

/** What one run substitutes: a suffix for server-wide scratch names, and its password. */
export interface RunSecrets {
  /** Six hex digits. */
  suffix: string;
  /** A password meeting SQL Server's complexity rule, made for the run. */
  password: string;
}

const toOffsets = (text: string) => {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (pos: { row: number; col: number }) => starts[pos.row - 1]! + pos.col;
};

/**
 * A row's (or setup's) text for one run: every scratch login and database name
 * (bare or bracketed) gets the run's suffix, and every placeholder password
 * string becomes the run's password, token by token. The printed form is
 * printed from the prepared text's tree, so it holds the same names and password.
 */
export const prepare = (text: string, secrets: RunSecrets): string => {
  const offset = toOffsets(text);
  const stream = createSqlserverLexer(lexFlags([])).lexer.tokenize(createInputStream(text));
  const edits: { start: number; end: number; text: string }[] = [];
  for (let token: Token<SqlserverTokenType> | null = stream.next(); token !== null; token = stream.next()) {
    const start = offset(token.position.start);
    const end = offset(token.position.end);
    const value = token.value;
    if ((token.type === "ident" || token.type === "qident") && /^t8_[ld]\d+$/i.test(value)) {
      // As written: the suffix inside a quoted name's closing bracket or quote.
      const written = text.slice(start, end);
      const cut = token.type === "qident" ? end - start - 1 : end - start;
      edits.push({ start, end, text: `${written.slice(0, cut)}_${secrets.suffix}${written.slice(cut)}` });
    } else if ((token.type === "string" || token.type === "nstring") && value === PLACEHOLDER) {
      edits.push({ start, end, text: `${token.type === "nstring" ? "N" : ""}'${secrets.password}'` });
    }
  }
  let out = text;
  for (const edit of edits.reverse()) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
};

/** A text a failure reports, with the run's secrets taken back out: the passwords as 'pw', the suffix and the runner's name gone. */
export const masked = (text: string, secrets: RunSecrets, runner?: { name: string; password: string }): string => {
  let out = text.replaceAll(secrets.password, PLACEHOLDER).replaceAll(`_${secrets.suffix}`, "");
  if (runner !== undefined)
    out = out.replaceAll(runner.password, "<runner password>").replaceAll(runner.name, "<runner>");
  return out;
};

/** Whether the objects check runs, given the environment: on the oracle's own containers only. */
export const securityGate = (
  env: Readonly<Record<string, string | undefined>>,
): { run: true } | { run: false; reason: string; fail: boolean } => {
  if (env.SQLSERVER_ORACLE_SECURITY === "1") return { run: true };
  const reason =
    "SQLSERVER_ORACLE_SECURITY=1 is unset: the objects check creates logins and databases, so it runs only on the " +
    "oracle's own containers (scripts/sqlserver-oracle.mjs sets it)";
  return { run: false, reason, fail: env.CI !== undefined && env.CI !== "" && env.CI !== "false" };
};
