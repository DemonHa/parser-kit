// MySQL's account statements (src/mysql/accounts.ts): trees, spans and
// messages. Acceptance itself is held to the servers by the oracle corpus
// (account-rows.ts); tests marked `// oracle: <note>` point at the corpus row
// with that note.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";

const parse = (text: string, modes: string[] = []) => createMysqlGrammar(modes).statement.parse(text);
const tree = (text: string, modes: string[] = []) => stripSpans(parse(text, modes));
const fails = (text: string, message: RegExp | string, modes: string[] = []) =>
  expect(() => parse(text, modes)).toThrow(message);

const u = (name: string, more: object = {}) => ({ kind: "user", name, ...more });
const secret = (value: string) => ({ value });

describe("CREATE USER", () => {
  it("reads every clause, in MySQL's order", () => {
    expect(
      tree(
        "CREATE USER IF NOT EXISTS 'u'@'%' IDENTIFIED BY 'x' AND IDENTIFIED WITH authentication_fido, v DEFAULT ROLE r, 'r2'@h REQUIRE SUBJECT 's' AND ISSUER 'i' CIPHER 'c' WITH MAX_QUERIES_PER_HOUR 1 MAX_USER_CONNECTIONS 0x10 ACCOUNT LOCK PASSWORD EXPIRE INTERVAL 90 DAY PASSWORD HISTORY DEFAULT PASSWORD REUSE INTERVAL DEFAULT PASSWORD REQUIRE CURRENT OPTIONAL FAILED_LOGIN_ATTEMPTS 3 PASSWORD_LOCK_TIME UNBOUNDED COMMENT 'c'",
      ),
    ).toEqual({
      kind: "createUser",
      ifNotExists: true,
      users: [
        {
          user: u("u", { string: true, host: "%" }),
          auth: { kind: "password", password: secret("x") },
          and: [{ kind: "plugin", plugin: { name: "authentication_fido" } }],
        },
        { user: u("v") },
      ],
      defaultRoles: [u("r"), u("r2", { string: true, host: "h" })],
      require: {
        kind: "items",
        items: [
          { kind: "subject", value: "s" },
          { kind: "issuer", value: "i", and: true },
          { kind: "cipher", value: "c" },
        ],
      },
      resources: [
        { kind: "max_queries_per_hour", value: "1" },
        { kind: "max_user_connections", value: "0x10" },
      ],
      options: [
        { kind: "account", lock: true },
        { kind: "passwordExpire", value: { days: "90" } },
        { kind: "passwordHistory", value: { default: true } },
        { kind: "passwordReuse", value: { default: true } },
        { kind: "passwordRequireCurrent", value: "optional" },
        { kind: "failedLoginAttempts", value: "3" },
        { kind: "passwordLockTime", value: { unbounded: true } },
      ],
      attribute: { kind: "comment", value: "c" },
    });
  });

  it("reads the six IDENTIFIED forms, INITIAL AUTHENTICATION and a leading AND", () => {
    const auth = (clause: string) => (tree(`CREATE USER u ${clause}`) as { users: { auth: unknown }[] }).users[0]!.auth;
    expect(auth("IDENTIFIED BY RANDOM PASSWORD")).toEqual({ kind: "randomPassword" });
    expect(auth("IDENTIFIED WITH 'p' BY 'x'")).toEqual({
      kind: "password",
      plugin: { name: "p", string: true },
      password: secret("x"),
    });
    expect(auth("IDENTIFIED WITH p BY RANDOM PASSWORD")).toEqual({ kind: "randomPassword", plugin: { name: "p" } });
    expect(auth("IDENTIFIED WITH p AS 0x41")).toEqual({ kind: "hash", plugin: { name: "p" }, hash: "41", hex: "0x" });
    expect(auth("IDENTIFIED WITH p AS X'41'")).toMatchObject({ hex: "x'" });
    expect(auth("IDENTIFIED WITH p AS 'h'")).toEqual({ kind: "hash", plugin: { name: "p" }, hash: "h" });
    expect(tree("CREATE USER u IDENTIFIED WITH p INITIAL AUTHENTICATION IDENTIFIED BY RANDOM PASSWORD")).toMatchObject({
      users: [{ auth: { kind: "plugin" }, initial: { kind: "randomPassword" } }],
    });
    // oracle: create user: AND with no first factor
    expect(tree("CREATE USER u AND IDENTIFIED BY 'x'")).toMatchObject({
      users: [{ user: u("u"), and: [{ kind: "password" }] }],
    });
    // A password keeps its span, which the oracle substitutes by.
    const created = parse("CREATE USER u IDENTIFIED BY 'x'") as {
      users: { auth: { password: { span: { start: { col: number }; end: { col: number } } } } }[];
    };
    expect(created.users[0]!.auth.password.span).toMatchObject({ start: { col: 28 }, end: { col: 31 } });
  });

  it("refuses what the servers refuse", () => {
    // oracle: create user: four factors
    fails(
      "CREATE USER u IDENTIFIED BY 'x' AND IDENTIFIED BY 'y' AND IDENTIFIED BY 'z' AND IDENTIFIED BY 'w'",
      /Expected the end of the statement but found "and"/,
    );
    // oracle: create user: N'x'
    fails("CREATE USER u IDENTIFIED BY N'x'", /Expected a password string/);
    // oracle: create user: an introducer
    fails("CREATE USER u IDENTIFIED BY _utf8mb4'x'", /Expected a password string/);
    // oracle: create user: two strings
    fails("CREATE USER u IDENTIFIED BY 'x' 'y'", /Expected the end of the statement but found "y"/);
    // oracle: create user: INITIAL after IDENTIFIED BY
    fails("CREATE USER u IDENTIFIED BY 'x' INITIAL AUTHENTICATION IDENTIFIED BY 'x'", /found "initial"/);
    // oracle: create user: AND after INITIAL AUTHENTICATION
    fails(
      "CREATE USER u IDENTIFIED WITH p INITIAL AUTHENTICATION IDENTIFIED BY 'x' AND IDENTIFIED BY 'y'",
      /found "and"/,
    );
    // oracle: create user: DEFAULT ROLE NONE
    fails("CREATE USER u DEFAULT ROLE NONE", /Expected a role name but found "none"/);
    // oracle: create user: REQUIRE SSL AND X509
    fails("CREATE USER u REQUIRE SSL AND X509", /found "and"/);
    // oracle: create user: a comma between resources
    fails("CREATE USER u WITH MAX_QUERIES_PER_HOUR 1, MAX_UPDATES_PER_HOUR 2", /found ","/);
    // oracle: create user: a negative resource
    fails("CREATE USER u WITH MAX_QUERIES_PER_HOUR -1", /Expected a number/);
    // oracle: create user: WITH GRANT OPTION
    fails("CREATE USER u WITH GRANT OPTION", /found "with"/);
    // oracle: create user: a comma between options
    fails("CREATE USER u PASSWORD EXPIRE, ACCOUNT LOCK", /found ","/);
    // oracle: create user: REQUIRE after DEFAULT ROLE's place
    fails("CREATE USER u REQUIRE SSL DEFAULT ROLE r", /found "default"/);
    // oracle: create user: COMMENT and ATTRIBUTE
    fails("CREATE USER u COMMENT 'c' ATTRIBUTE '{}'", /found "attribute"/);
    // oracle: create user: a fraction for a password option
    fails("ALTER USER u PASSWORD EXPIRE INTERVAL 1.5 DAY", /Expected a whole number/);
    expect(tree("CREATE USER u WITH MAX_QUERIES_PER_HOUR 1.5")).toMatchObject({ resources: [{ value: "1.5" }] });
  });
});

describe("ALTER USER", () => {
  it("reads password changes with REPLACE and RETAIN, and the factor forms", () => {
    expect(
      tree(
        "ALTER USER IF EXISTS u IDENTIFIED BY 'x' REPLACE 'y' RETAIN CURRENT PASSWORD, v DISCARD OLD PASSWORD, w REQUIRE SSL",
      ),
    ).toEqual({
      kind: "alterUser",
      ifExists: true,
      users: [
        {
          user: u("u"),
          change: {
            kind: "identify",
            auth: { kind: "password", password: secret("x") },
            replace: secret("y"),
            retain: true,
          },
        },
        { user: u("v"), change: { kind: "discardOldPassword" } },
        { user: u("w") },
      ],
      require: { kind: "ssl" },
    });
    expect(tree("ALTER USER u ADD 2 FACTOR IDENTIFIED BY 'x' ADD 3 FACTOR IDENTIFIED WITH p")).toMatchObject({
      users: [{ change: { kind: "factors", action: "add", factors: [{ factor: "2" }, { factor: "3" }] } }],
    });
    expect(tree("ALTER USER u DROP 2 FACTOR DROP 3 FACTOR")).toMatchObject({
      users: [{ change: { kind: "dropFactors", factors: ["2", "3"] } }],
    });
    // oracle: alter user: an account named user
    expect(tree("ALTER USER user IDENTIFIED BY 'x'")).toMatchObject({
      kind: "alterUser",
      users: [{ user: u("user") }],
    });
  });

  it("reads USER(), DEFAULT ROLE and the registration forms as their own kinds", () => {
    expect(tree("ALTER USER USER ( ) IDENTIFIED BY RANDOM PASSWORD RETAIN CURRENT PASSWORD")).toEqual({
      kind: "alterCurrentUser",
      change: { kind: "identify", auth: { kind: "randomPassword" }, retain: true },
    });
    expect(tree("ALTER USER u DEFAULT ROLE ALL")).toEqual({ kind: "alterUserDefaultRole", user: u("u"), roles: "all" });
    expect(tree("ALTER USER CURRENT_USER DEFAULT ROLE r")).toMatchObject({ roles: [u("r")] });
    expect(tree("ALTER USER u 2 FACTOR FINISH REGISTRATION SET CHALLENGE_RESPONSE AS 0x41")).toEqual({
      kind: "alterUserRegistration",
      user: u("u"),
      factor: "2",
      action: { finish: { hash: "41", hex: "0x" } },
    });
    expect(tree("ALTER USER USER() 2 FACTOR INITIATE REGISTRATION")).toMatchObject({ user: "user()" });
  });

  it("refuses what the servers refuse", () => {
    // oracle: alter user: IDENTIFIED WITH p RETAIN
    fails("ALTER USER u IDENTIFIED WITH p RETAIN CURRENT PASSWORD", /found "retain"/);
    // oracle: alter user: random with a plugin and REPLACE
    fails("ALTER USER u IDENTIFIED WITH p BY RANDOM PASSWORD REPLACE 'y'", /found "replace"/);
    // oracle: alter user: a hash and REPLACE
    fails("ALTER USER u IDENTIFIED WITH p AS 'h' REPLACE 'y'", /found "replace"/);
    // oracle: alter user: IDENTIFIED then DISCARD
    fails("ALTER USER u IDENTIFIED BY 'x' DISCARD OLD PASSWORD", /found "discard"/);
    // oracle: alter user: ADD then DROP
    fails("ALTER USER u ADD 2 FACTOR IDENTIFIED BY 'x' DROP 3 FACTOR", /found "drop"/);
    // oracle: alter user: a hex factor
    fails("ALTER USER u ADD 0x2 FACTOR IDENTIFIED BY 'x'", /Expected a factor number/);
    // oracle: alter user: USER() alone
    fails("ALTER USER USER()", /Expected IDENTIFIED BY, DISCARD OLD PASSWORD or a factor/);
    // oracle: alter user: USER() with a plugin
    fails("ALTER USER USER() IDENTIFIED WITH p", /USER\(\) takes no plugin/);
    // oracle: alter user: two accounts and DEFAULT ROLE
    fails("ALTER USER u, v DEFAULT ROLE r", /found "default"/);
    // oracle: alter user: DEFAULT ROLE then REQUIRE
    fails("ALTER USER u DEFAULT ROLE r REQUIRE SSL", /found "require"/);
    // oracle: alter user: AND
    fails("ALTER USER u IDENTIFIED BY 'x' AND IDENTIFIED BY 'y'", /found "and"/);
  });
});

describe("DROP and RENAME USER, CREATE and DROP ROLE", () => {
  it("reads their lists", () => {
    expect(tree("DROP USER IF EXISTS u, 'v'@'h', CURRENT_USER()")).toEqual({
      kind: "dropUser",
      ifExists: true,
      users: [u("u"), u("v", { string: true, host: "h" }), { kind: "currentUser", parens: true }],
    });
    expect(tree("RENAME USER u TO v, 'a'@'h' TO CURRENT_USER")).toEqual({
      kind: "renameUser",
      pairs: [
        { from: u("u"), to: u("v") },
        { from: u("a", { string: true, host: "h" }), to: { kind: "currentUser" } },
      ],
    });
    expect(tree("CREATE ROLE IF NOT EXISTS r, 'r2'@'%', `event`")).toEqual({
      kind: "createRole",
      ifNotExists: true,
      roles: [u("r"), u("r2", { string: true, host: "%" }), u("event")],
    });
    expect(tree("DROP ROLE IF EXISTS r")).toEqual({ kind: "dropRole", ifExists: true, roles: [u("r")] });
  });

  it("reads role names by MySQL's role rule: 12 keywords names take are refused", () => {
    // oracle: create role: a role keyword
    fails("CREATE ROLE event", /Expected a role name but found "event"/);
    // oracle: keyword (create role): CURRENT_USER
    fails("CREATE ROLE CURRENT_USER", /Expected a role name but found "current_user"/);
    // oracle: drop role: NONE
    fails("DROP ROLE none", /Expected a role name but found "none"/);
    expect(tree("CREATE ROLE status")).toMatchObject({ roles: [u("status")] });
    // oracle: create user: a role keyword as a user
    expect(tree("CREATE USER event")).toMatchObject({ users: [{ user: u("event") }] });
    // oracle: rename user: no TO
    fails("RENAME USER u v", /Expected TO/);
    // oracle: rename user: IF EXISTS
    fails("RENAME USER IF EXISTS u TO v", /Expected a user name but found "if"/);
  });

  it("reads 10,000 dropped accounts without running out of stack", () => {
    const names = Array.from({ length: 10_000 }, (_, i) => `u${i}`).join(", ");
    expect((parse(`DROP USER ${names}`) as { users: unknown[] }).users).toHaveLength(10_000);
  });
});

describe("GRANT and REVOKE", () => {
  it("reads the privilege form: static and dynamic privileges, columns, levels, GRANT OPTION and AS", () => {
    expect(
      tree(
        "GRANT SELECT (a, b), CREATE TEMPORARY TABLES, REPLICATION SLAVE, backup_admin, 'x_admin' ON TABLE db.* TO u, CURRENT_USER WITH GRANT OPTION AS 'v'@'h' WITH ROLE ALL EXCEPT r",
      ),
    ).toEqual({
      kind: "grant",
      privileges: [
        { kind: "privilege", name: "select", columns: ["a", "b"] },
        { kind: "privilege", name: "create temporary tables" },
        { kind: "privilege", name: "replication slave" },
        { kind: "dynamicPrivilege", name: "backup_admin" },
        { kind: "dynamicPrivilege", name: "x_admin", string: true },
      ],
      type: "table",
      level: { database: { name: "db" }, name: { star: true } },
      to: [u("u"), { kind: "currentUser" }],
      grantOption: true,
      as: { user: u("v", { string: true, host: "h" }), roles: { all: true, except: [u("r")] } },
    });
    const level = (text: string) => (tree(`GRANT SELECT ON ${text} TO u`) as { level: unknown }).level;
    expect(level("*")).toEqual({ name: { star: true } });
    expect(level("*.*")).toEqual({ database: { star: true }, name: { star: true } });
    expect(level("db . *")).toEqual({ database: { name: "db" }, name: { star: true } });
    expect(level("`*`.*")).toEqual({ database: { name: "*" }, name: { star: true } });
    expect(level("select.t")).toEqual({ database: { name: "select" }, name: { name: "t" } });
    expect(tree("GRANT ALL PRIVILEGES ON *.* TO u")).toMatchObject({ privileges: { all: true, privileges: true } });
    expect(tree("GRANT ALL ON *.* TO u")).toMatchObject({ privileges: { all: true } });
    // oracle: grant: a dynamic privilege with a column list
    expect(tree("GRANT r(a) ON t TO u")).toMatchObject({ privileges: [{ kind: "dynamicPrivilege", columns: ["a"] }] });
  });

  it("reads the role and PROXY forms", () => {
    expect(tree("GRANT r, 'r2'@'%' TO u, v WITH ADMIN OPTION")).toEqual({
      kind: "grantRoles",
      roles: [u("r"), u("r2", { string: true, host: "%" })],
      to: [u("u"), u("v")],
      adminOption: true,
    });
    expect(tree("GRANT PROXY ON 'u'@'h' TO v WITH GRANT OPTION")).toEqual({
      kind: "grantProxy",
      on: u("u", { string: true, host: "h" }),
      to: [u("v")],
      grantOption: true,
    });
  });

  it("decides the form after the list, holding each item to it", () => {
    // oracle: grant: a static privilege in the role form
    fails("GRANT r, SELECT TO u", /Expected ON: a static privilege needs ON/);
    // oracle: grant: EVENT in the role form
    fails("GRANT event TO u", /Expected ON: a static privilege needs ON/);
    // oracle: grant: a column list in the role form
    fails("GRANT r(a) TO u", /Expected ON: a column list needs ON/);
    // oracle: grant: a role with a host and ON
    fails("GRANT r@h ON t TO u", /a role with a host takes no ON/);
    // oracle: grant: ALL in the role form
    fails("GRANT ALL TO u", /Expected ON but found "to"/);
    // oracle: grant: ALL with another privilege
    fails("GRANT ALL, SELECT ON t TO u", /Expected ON but found ","/);
    // oracle: grant: a column list on CREATE
    fails("GRANT CREATE (a) ON t TO u", /Expected ON or TO but found "\("/);
    // oracle: keyword (grant item): SHOW
    fails("GRANT SHOW ON *.* TO u", /Expected SHOW DATABASES or SHOW VIEW/);
    // oracle: grant: NONE
    fails("GRANT none ON *.* TO u", /Expected a privilege or a role/);
    // oracle: grant: a function word touching (
    fails("GRANT count(a) ON t TO u", /Expected a privilege or a role/);
    expect(tree("GRANT count (a) ON t TO u")).toMatchObject({ privileges: [{ name: "count", columns: ["a"] }] });
    // oracle: grant: a function word spaced before ( under IGNORE_SPACE
    fails("GRANT count (a) ON t TO u", /Expected a privilege or a role/, ["IGNORE_SPACE"]);
  });

  it("refuses the levels and tails the servers refuse", () => {
    // oracle: grant: *.t
    fails("GRANT SELECT ON *.t TO u", /Expected "\*"/);
    // oracle: grant: three parts
    fails("GRANT SELECT ON a.b.c TO u", /Expected TO but found "\."/);
    // oracle: grant: a string database
    fails("GRANT SELECT ON 'db'.t TO u", /Expected a name or "\*"/);
    // oracle: grant: ON table
    fails("GRANT SELECT ON table TO u", /Expected a name or "\*"/);
    // oracle: grant: a string column
    fails("GRANT SELECT (`a`, 'b') ON t TO u", /Expected a column name/);
    // oracle: grant: AS USER()
    fails("GRANT SELECT ON t TO u AS USER()", /found "\("/);
    // oracle: grant: WITH ADMIN OPTION in the privilege form
    fails("GRANT SELECT ON t TO u WITH ADMIN OPTION", /found "with"/);
    // oracle: grant: IDENTIFIED after TO
    fails("GRANT SELECT ON t TO u IDENTIFIED BY 'x'", /found "identified"/);
    // oracle: grant: AS in the role form
    fails("GRANT r TO u AS v", /found "as"/);
    // oracle: grant: two PROXY accounts
    fails("GRANT PROXY ON u, v TO w", /Expected TO but found ","/);
  });

  it("reads REVOKE's forms", () => {
    expect(tree("REVOKE IF EXISTS SELECT (a) ON db.t FROM u, v IGNORE UNKNOWN USER")).toEqual({
      kind: "revoke",
      ifExists: true,
      privileges: [{ kind: "privilege", name: "select", columns: ["a"] }],
      level: { database: { name: "db" }, name: { name: "t" } },
      from: [u("u"), u("v")],
      ignoreUnknownUser: true,
    });
    expect(tree("REVOKE ALL PRIVILEGES, GRANT OPTION FROM u")).toEqual({
      kind: "revokeAll",
      privileges: true,
      from: [u("u")],
    });
    expect(tree("REVOKE r@h FROM u")).toEqual({ kind: "revokeRoles", roles: [u("r", { host: "h" })], from: [u("u")] });
    expect(tree("REVOKE PROXY ON u FROM v")).toEqual({ kind: "revokeProxy", on: u("u"), from: [u("v")] });
    // oracle: revoke: GRANT OPTION without ON
    fails("REVOKE GRANT OPTION FROM u", /Expected ON: a static privilege needs ON/);
    // oracle: revoke: ALL PRIVILEGES without GRANT OPTION or ON
    fails("REVOKE ALL PRIVILEGES FROM u", /Expected ON or ","/);
    // oracle: revoke: ALL, GRANT OPTION ON
    fails("REVOKE ALL PRIVILEGES, GRANT OPTION ON t FROM u", /Expected FROM but found "on"/);
    // oracle: revoke: TO
    fails("REVOKE SELECT ON t TO u", /Expected FROM but found "to"/);
    // oracle: revoke: IGNORE UNKNOWN without USER
    fails("REVOKE SELECT ON t FROM u IGNORE UNKNOWN", /Expected USER/);
  });

  it("reads 10,000 privileges and grantees without running out of stack", () => {
    const grantees = Array.from({ length: 10_000 }, (_, i) => `u${i}`).join(", ");
    const privileges = Array.from({ length: 10_000 }, () => "SELECT").join(", ");
    const grant = parse(`GRANT ${privileges} ON t TO ${grantees}`) as { privileges: unknown[]; to: unknown[] };
    expect([grant.privileges.length, grant.to.length]).toEqual([10_000, 10_000]);
  });
});
