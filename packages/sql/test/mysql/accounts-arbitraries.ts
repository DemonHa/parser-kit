// fast-check generators of MySQL account text (M7b): CREATE, ALTER, DROP and
// RENAME USER, CREATE and DROP ROLE, GRANT and REVOKE in each form, and SET
// PASSWORD, ROLE, DEFAULT ROLE and RESOURCE GROUP. The text varies the
// spellings the printer keeps as written (ALL or ALL PRIVILEGES, REQUIRE's AND,
// `:=`, the commas between thread ids, a dynamic privilege as a name or a
// string, accounts as names or strings with hosts in every spelling), so R1 and
// the oracle's digest check reach them. Every statement parses on both servers:
// nothing is 8.4- or 8.0-only.

import fc from "fast-check";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);
const list = <T>(item: fc.Arbitrary<T>, max = 3) => fc.array(item, { minLength: 1, maxLength: max });
const opt = (text: fc.Arbitrary<string>) => fc.oneof(fc.constant(""), text);

const user = pick(
  "u",
  "'u'",
  "u@h",
  "'u'@'%'",
  "`u`@`h`",
  "u@'10.0.0.%'",
  "'u'@",
  '"u"@"h"',
  "CURRENT_USER",
  "CURRENT_USER()",
);
const named = pick("u", "'u'", "u@h", "'u'@'%'", "`u`@`h`", "v", "`event`");
const role = pick("r", "'r'", "r@h", "'r2'@'%'", "`event`", "status");
const roles = list(role).map((l) => l.join(", "));
const users = list(user).map((l) => l.join(", "));

const plugin = pick("caching_sha2_password", "'caching_sha2_password'", "authentication_fido");
const identification = fc.oneof(
  pick("IDENTIFIED BY 'x'", "IDENTIFIED BY RANDOM PASSWORD"),
  plugin.chain((p) =>
    pick(
      `IDENTIFIED WITH ${p}`,
      `IDENTIFIED WITH ${p} BY 'x'`,
      `IDENTIFIED WITH ${p} BY RANDOM PASSWORD`,
      `IDENTIFIED WITH ${p} AS 'h'`,
      `IDENTIFIED WITH ${p} AS 0x41`,
    ),
  ),
);
const require = pick(
  " REQUIRE NONE",
  " REQUIRE SSL",
  " REQUIRE X509",
  " REQUIRE SUBJECT 's'",
  " REQUIRE SUBJECT 's' AND ISSUER 'i' CIPHER 'c'",
);
const resources = list(
  pick("MAX_QUERIES_PER_HOUR 1", "MAX_UPDATES_PER_HOUR 0x10", "MAX_CONNECTIONS_PER_HOUR 3", "MAX_USER_CONNECTIONS 4"),
).map((l) => ` WITH ${l.join(" ")}`);
const options = list(
  pick(
    "ACCOUNT LOCK",
    "ACCOUNT UNLOCK",
    "PASSWORD EXPIRE",
    "PASSWORD EXPIRE NEVER",
    "PASSWORD EXPIRE DEFAULT",
    "PASSWORD EXPIRE INTERVAL 90 DAY",
    "PASSWORD HISTORY 5",
    "PASSWORD HISTORY DEFAULT",
    "PASSWORD REUSE INTERVAL 5 DAY",
    "PASSWORD REUSE INTERVAL DEFAULT",
    "PASSWORD REQUIRE CURRENT",
    "PASSWORD REQUIRE CURRENT OPTIONAL",
    "FAILED_LOGIN_ATTEMPTS 3",
    "PASSWORD_LOCK_TIME UNBOUNDED",
  ),
).map((l) => ` ${l.join(" ")}`);
const attribute = pick(" ATTRIBUTE '{\"a\": 1}'", " COMMENT 'c'");
const clauses = fc.tuple(opt(require), opt(resources), opt(options), opt(attribute)).map((parts) => parts.join(""));

const createSpec = fc.oneof(
  fc.tuple(named, opt(identification.map((i) => ` ${i}`))).map(([u, i]) => `${u}${i}`),
  fc
    .tuple(named, pick("IDENTIFIED BY 'x'", ""))
    .map(([u, i]) => `${u}${i === "" ? "" : ` ${i}`} AND IDENTIFIED BY 'y'`),
  fc
    .tuple(named, plugin)
    .map(([u, p]) => `${u} IDENTIFIED WITH ${p} INITIAL AUTHENTICATION IDENTIFIED BY RANDOM PASSWORD`),
);
const createUser = fc
  .tuple(pick("", "IF NOT EXISTS "), list(createSpec), opt(roles.map((r) => ` DEFAULT ROLE ${r}`)), clauses)
  .map(([e, specs, dr, c]) => `CREATE USER ${e}${specs.join(", ")}${dr}${c}`);

const alterSpec = fc
  .tuple(
    named,
    opt(
      pick(
        " IDENTIFIED BY 'x' REPLACE 'y' RETAIN CURRENT PASSWORD",
        " IDENTIFIED BY RANDOM PASSWORD",
        " IDENTIFIED WITH p",
        " IDENTIFIED WITH p AS 'h' RETAIN CURRENT PASSWORD",
        " DISCARD OLD PASSWORD",
        " ADD 2 FACTOR IDENTIFIED BY 'x'",
        " MODIFY 2 FACTOR IDENTIFIED BY 'x' MODIFY 3 FACTOR IDENTIFIED WITH p",
        " DROP 2 FACTOR DROP 3 FACTOR",
      ),
    ),
  )
  .map(([u, c]) => `${u}${c}`);
const alterUser = fc.oneof(
  fc
    .tuple(pick("", "IF EXISTS "), list(alterSpec), clauses)
    .map(([e, specs, c]) => `ALTER USER ${e}${specs.join(", ")}${c}`),
  pick(
    "ALTER USER USER() IDENTIFIED BY 'x' REPLACE 'y'",
    "ALTER USER IF EXISTS USER() DISCARD OLD PASSWORD",
    "ALTER USER u DEFAULT ROLE ALL",
    "ALTER USER CURRENT_USER DEFAULT ROLE NONE",
    "ALTER USER u 2 FACTOR INITIATE REGISTRATION",
    "ALTER USER USER() 2 FACTOR FINISH REGISTRATION SET CHALLENGE_RESPONSE AS 'x'",
  ),
  roles.map((r) => `ALTER USER u DEFAULT ROLE ${r}`),
);

const others = fc.oneof(
  fc.tuple(pick("", "IF EXISTS "), users).map(([e, u]) => `DROP USER ${e}${u}`),
  list(fc.tuple(user, user)).map((pairs) => `RENAME USER ${pairs.map(([a, b]) => `${a} TO ${b}`).join(", ")}`),
  fc.tuple(pick("", "IF NOT EXISTS "), roles).map(([e, r]) => `CREATE ROLE ${e}${r}`),
  fc.tuple(pick("", "IF EXISTS "), roles).map(([e, r]) => `DROP ROLE ${e}${r}`),
);

const privilege = pick(
  "SELECT",
  "SELECT (a, b)",
  "INSERT (a)",
  "UPDATE",
  "REFERENCES (c)",
  "DELETE",
  "CREATE TEMPORARY TABLES",
  "LOCK TABLES",
  "REPLICATION SLAVE",
  "SHOW VIEW",
  "ALTER ROUTINE",
  "DROP ROLE",
  "GRANT OPTION",
  "EVENT",
  "BACKUP_ADMIN",
  "'x_admin'",
  "`status`",
);
const privileges = fc.oneof(
  list(privilege).map((l) => l.join(", ")),
  pick("ALL", "ALL PRIVILEGES"),
);
const level = fc
  .tuple(pick("", "TABLE ", "FUNCTION ", "PROCEDURE "), pick("*", "*.*", "db.*", "t", "db.t", "`*`.*", "db . *"))
  .map(([type, l]) => `${type}${l}`);
const asClause = opt(
  fc
    .tuple(
      user,
      opt(
        pick(" WITH ROLE DEFAULT", " WITH ROLE NONE", " WITH ROLE ALL", " WITH ROLE ALL EXCEPT r", " WITH ROLE r, s"),
      ),
    )
    .map(([u, w]) => ` AS ${u}${w}`),
);
const ignore = pick("", " IGNORE UNKNOWN USER");
const exists = pick("", "IF EXISTS ");
const grants = fc.oneof(
  fc
    .tuple(privileges, level, users, pick("", " WITH GRANT OPTION"), asClause)
    .map(([p, l, u, g, a]) => `GRANT ${p} ON ${l} TO ${u}${g}${a}`),
  fc.tuple(roles, users, pick("", " WITH ADMIN OPTION")).map(([r, u, a]) => `GRANT ${r} TO ${u}${a}`),
  fc.tuple(user, users, pick("", " WITH GRANT OPTION")).map(([on, u, g]) => `GRANT PROXY ON ${on} TO ${u}${g}`),
  fc.tuple(exists, privileges, level, users, ignore).map(([e, p, l, u, i]) => `REVOKE ${e}${p} ON ${l} FROM ${u}${i}`),
  fc
    .tuple(exists, pick("ALL", "ALL PRIVILEGES"), users, ignore)
    .map(([e, a, u, i]) => `REVOKE ${e}${a}, GRANT OPTION FROM ${u}${i}`),
  fc.tuple(exists, roles, users, ignore).map(([e, r, u, i]) => `REVOKE ${e}${r} FROM ${u}${i}`),
  fc.tuple(exists, user, users, ignore).map(([e, on, u, i]) => `REVOKE ${e}PROXY ON ${on} FROM ${u}${i}`),
);

const setForms = fc.oneof(
  fc
    .tuple(
      opt(user.map((u) => ` FOR ${u}`)),
      pick(" = 'x'", " := 'x'", " TO RANDOM"),
      pick("", " REPLACE 'y'"),
      pick("", " RETAIN CURRENT PASSWORD"),
    )
    .map(([f, v, r, k]) => `SET PASSWORD${f}${v}${r}${k}`),
  fc.oneof(pick("DEFAULT", "NONE", "ALL", "ALL EXCEPT r, `none`"), roles).map((r) => `SET ROLE ${r}`),
  fc.tuple(fc.oneof(pick("NONE", "ALL"), roles), roles).map(([r, t]) => `SET DEFAULT ROLE ${r} TO ${t}`),
  fc
    .tuple(
      pick("g", "`g`", "event"),
      fc.array(fc.tuple(pick(", ", " "), pick("1", "2", "0x10")), { maxLength: 4 }),
      fc.boolean(),
    )
    .map(([g, ids, threads]) =>
      threads
        ? `SET RESOURCE GROUP ${g} FOR 7${ids.map(([sep, id]) => `${sep}${id}`).join("")}`
        : `SET RESOURCE GROUP ${g}`,
    ),
);

/** Any M7b account statement or SET form. */
export const accounts = (): fc.Arbitrary<string> => fc.oneof(createUser, alterUser, others, grants, setForms);
