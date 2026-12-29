// The MySQL statement printer's `accounts` family: CREATE, ALTER, DROP and
// RENAME USER, CREATE and DROP ROLE, GRANT and REVOKE. Spellings are printed as
// the tree keeps them (ALL or ALL PRIVILEGES, REQUIRE's AND, a dynamic
// privilege as a name or a string), so a statement and its printed form digest
// alike; keywords are upper case, names backticked, accounts and roles through
// `printUser` (a host as a string).

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { commaList, parenList } from "../../shared/print/docs";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type {
  AccountOption,
  AllPrivileges,
  AlterAuth,
  Auth,
  CreateUserSpec,
  GrantLevel,
  GrantPart,
  Plugin,
  Privilege,
  Require,
  Role,
} from "../accounts";
import type { Stmt } from "../tables";
import type { User } from "../tokens";
import { printUser } from "./names";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;

/** What the family needs from the other printers. */
export interface AccountsPrintBase {
  str: (value: string) => string;
  name: (name: string) => string;
}

const kw = (word: string) => word.toUpperCase();

export const accountsFamily = (base: AccountsPrintBase) => {
  const { name, str } = base;
  const user = (u: User) => printUser(u, str);
  const users = (list: readonly User[]): Doc => commaList(list.map(user));
  const roles = (list: readonly Role[]): Doc => commaList(list.map(user));
  const ifExists = (on: true | undefined) => (on ? " IF EXISTS" : "");
  const ifNotExists = (on: true | undefined) => (on ? " IF NOT EXISTS" : "");
  /** A statement's head, then its parts, each indented on a line of its own when it breaks. */
  const statement = (head: Doc, parts: readonly Doc[]): Doc =>
    group([head, ...parts.filter((p) => p !== "").map((p) => indent([line, p]))]);

  const plugin = (p: Plugin) => (p.string ? str(p.name) : name(p.name));
  const hex = (hash: string, form: "0x" | "x'" | undefined) =>
    form === undefined ? str(hash) : form === "0x" ? `0x${hash}` : `X'${hash}'`;
  const auth = (a: Auth): string => {
    const withPlugin = (p: Plugin | undefined) => (p === undefined ? "" : `WITH ${plugin(p)} `);
    switch (a.kind) {
      case "password":
        return `IDENTIFIED ${withPlugin(a.plugin)}BY ${str(a.password.value)}`;
      case "randomPassword":
        return `IDENTIFIED ${withPlugin(a.plugin)}BY RANDOM PASSWORD`;
      case "plugin":
        return `IDENTIFIED WITH ${plugin(a.plugin)}`;
      case "hash":
        return `IDENTIFIED WITH ${plugin(a.plugin)} AS ${hex(a.hash, a.hex)}`;
    }
  };
  const createSpec = (s: CreateUserSpec): Doc => {
    const parts: string[] = [user(s.user)];
    if (s.auth !== undefined) parts.push(auth(s.auth));
    if (s.initial !== undefined) parts.push(`INITIAL AUTHENTICATION ${auth(s.initial)}`);
    for (const a of s.and ?? []) parts.push(`AND ${auth(a)}`);
    return parts.join(" ");
  };
  const alterChange = (c: AlterAuth): string => {
    switch (c.kind) {
      case "identify":
        return [
          auth(c.auth),
          c.replace === undefined ? "" : ` REPLACE ${str(c.replace.value)}`,
          c.retain ? " RETAIN CURRENT PASSWORD" : "",
        ].join("");
      case "discardOldPassword":
        return "DISCARD OLD PASSWORD";
      case "factors":
        return c.factors.map((f) => `${kw(c.action)} ${f.factor} FACTOR ${auth(f.auth)}`).join(" ");
      case "dropFactors":
        return c.factors.map((f) => `DROP ${f} FACTOR`).join(" ");
    }
  };
  const require = (r: Require): string =>
    r.kind === "items"
      ? `REQUIRE ${r.items.map((i) => `${i.and ? "AND " : ""}${kw(i.kind)} ${str(i.value)}`).join(" ")}`
      : `REQUIRE ${kw(r.kind)}`;
  const option = (o: AccountOption): string => {
    switch (o.kind) {
      case "account":
        return o.lock ? "ACCOUNT LOCK" : "ACCOUNT UNLOCK";
      case "passwordExpire":
        if (o.value === undefined) return "PASSWORD EXPIRE";
        return typeof o.value === "string"
          ? `PASSWORD EXPIRE ${kw(o.value)}`
          : `PASSWORD EXPIRE INTERVAL ${o.value.days} DAY`;
      case "passwordHistory":
        return `PASSWORD HISTORY ${typeof o.value === "string" ? o.value : o.value.default && "DEFAULT"}`;
      case "passwordReuse":
        return (o.value as { default?: true }).default
          ? "PASSWORD REUSE INTERVAL DEFAULT"
          : `PASSWORD REUSE INTERVAL ${(o.value as { days: string }).days} DAY`;
      case "passwordRequireCurrent":
        return `PASSWORD REQUIRE CURRENT${o.value === undefined ? "" : ` ${kw(o.value)}`}`;
      case "failedLoginAttempts":
        return `FAILED_LOGIN_ATTEMPTS ${o.value}`;
      case "passwordLockTime":
        return `PASSWORD_LOCK_TIME ${typeof o.value === "string" ? o.value : o.value.unbounded && "UNBOUNDED"}`;
    }
  };
  /** REQUIRE, WITH, the options and ATTRIBUTE or COMMENT, each a part. */
  const clauses = (s: Extract<Stmt, { kind: "createUser" | "alterUser" }>): Doc[] => [
    s.require === undefined ? "" : require(s.require),
    s.resources === undefined ? "" : `WITH ${s.resources.map((r) => `${kw(r.kind)} ${r.value}`).join(" ")}`,
    s.options === undefined ? "" : join(line, s.options.map(option)),
    s.attribute === undefined ? "" : `${kw(s.attribute.kind)} ${str(s.attribute.value)}`,
  ];

  const privilege = (p: Privilege): Doc => {
    const head = p.kind === "privilege" ? kw(p.name) : p.string ? str(p.name) : name(p.name);
    return p.columns === undefined ? head : [head, " ", parenList(p.columns.map(name))];
  };
  const privileges = (list: Privilege[] | AllPrivileges): Doc =>
    Array.isArray(list) ? commaList(list.map(privilege)) : list.all && (list.privileges ? "ALL PRIVILEGES" : "ALL");
  const part = (p: GrantPart) => ((p as { star?: true }).star ? "*" : name((p as { name: string }).name));
  const level = (type: string | undefined, l: GrantLevel): string =>
    `ON ${type === undefined ? "" : `${kw(type)} `}${l.database === undefined ? "" : `${part(l.database)}.`}${part(l.name)}`;
  const ignoreUnknown = (on: true | undefined) => (on ? "IGNORE UNKNOWN USER" : "");

  const family = defineFamily(
    "accounts",
    {
      createUser: (s) =>
        statement(`CREATE USER${ifNotExists(s.ifNotExists)}`, [
          join([",", line], s.users.map(createSpec)),
          s.defaultRoles === undefined ? "" : ["DEFAULT ROLE ", roles(s.defaultRoles)],
          ...clauses(s),
        ]),
      alterUser: (s) =>
        statement(`ALTER USER${ifExists(s.ifExists)}`, [
          join(
            [",", line],
            s.users.map((u) => (u.change === undefined ? user(u.user) : `${user(u.user)} ${alterChange(u.change)}`)),
          ),
          ...clauses(s),
        ]),
      alterCurrentUser: (s) => statement(`ALTER USER${ifExists(s.ifExists)} USER()`, [alterChange(s.change)]),
      alterUserDefaultRole: (s) =>
        statement(`ALTER USER${ifExists(s.ifExists)} ${user(s.user)}`, [
          ["DEFAULT ROLE ", typeof s.roles === "string" ? kw(s.roles) : roles(s.roles)],
        ]),
      alterUserRegistration: (s) => {
        const action =
          typeof s.action === "string"
            ? s.action === "initiate"
              ? "INITIATE REGISTRATION"
              : "UNREGISTER"
            : `FINISH REGISTRATION SET CHALLENGE_RESPONSE AS ${hex(s.action.finish.hash, s.action.finish.hex)}`;
        return statement(`ALTER USER${ifExists(s.ifExists)} ${s.user === "user()" ? "USER()" : user(s.user)}`, [
          `${s.factor} FACTOR ${action}`,
        ]);
      },
      dropUser: (s) => statement(`DROP USER${ifExists(s.ifExists)}`, [users(s.users)]),
      renameUser: (s) =>
        statement("RENAME USER", [
          join(
            [",", line],
            s.pairs.map((p) => `${user(p.from)} TO ${user(p.to)}`),
          ),
        ]),
      createRole: (s) => statement(`CREATE ROLE${ifNotExists(s.ifNotExists)}`, [roles(s.roles)]),
      dropRole: (s) => statement(`DROP ROLE${ifExists(s.ifExists)}`, [roles(s.roles)]),
      grant: (s) => {
        let as: Doc = "";
        if (s.as !== undefined) {
          const r = s.as.roles;
          const withRole =
            r === undefined
              ? ""
              : typeof r === "string"
                ? ` WITH ROLE ${kw(r)}`
                : Array.isArray(r)
                  ? [" WITH ROLE ", roles(r)]
                  : [r.all && " WITH ROLE ALL", r.except === undefined ? "" : [" EXCEPT ", roles(r.except)]];
          as = [`AS ${user(s.as.user)}`, withRole];
        }
        return statement(
          ["GRANT ", privileges(s.privileges)],
          [level(s.type, s.level), ["TO ", users(s.to)], s.grantOption ? "WITH GRANT OPTION" : "", as],
        );
      },
      grantRoles: (s) =>
        statement(["GRANT ", roles(s.roles)], [["TO ", users(s.to)], s.adminOption ? "WITH ADMIN OPTION" : ""]),
      grantProxy: (s) =>
        statement(`GRANT PROXY ON ${user(s.on)}`, [["TO ", users(s.to)], s.grantOption ? "WITH GRANT OPTION" : ""]),
      revoke: (s) =>
        statement(
          ["REVOKE", ifExists(s.ifExists), " ", privileges(s.privileges)],
          [level(s.type, s.level), ["FROM ", users(s.from)], ignoreUnknown(s.ignoreUnknownUser)],
        ),
      revokeAll: (s) =>
        statement(`REVOKE${ifExists(s.ifExists)} ${s.privileges ? "ALL PRIVILEGES" : "ALL"}, GRANT OPTION`, [
          ["FROM ", users(s.from)],
          ignoreUnknown(s.ignoreUnknownUser),
        ]),
      revokeRoles: (s) =>
        statement(
          ["REVOKE", ifExists(s.ifExists), " ", roles(s.roles)],
          [["FROM ", users(s.from)], ignoreUnknown(s.ignoreUnknownUser)],
        ),
      revokeProxy: (s) =>
        statement(`REVOKE${ifExists(s.ifExists)} PROXY ON ${user(s.on)}`, [
          ["FROM ", users(s.from)],
          ignoreUnknown(s.ignoreUnknownUser),
        ]),
    },
    [],
  );
  return { family };
};
