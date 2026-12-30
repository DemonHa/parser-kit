// The SQL Server oracle's safety layer for T8 (oracle-security.ts), without a
// server: every T8 row and printer case names no built-in, holds only the
// placeholder password, and runs only when the allowlist admits it (a row it
// refuses carries a `parseOnly` reason); and each rule refuses what it must.

import { describe, expect, it } from "vitest";
import { createSqlserverGrammar, type Stmt } from "../../src/sqlserver/grammar";
import { T8_ROWS } from "./objects-rows";
import {
  isBuiltIn,
  masked,
  passwordProblems,
  prepare,
  refusedNames,
  rowProblems,
  runnableProblems,
  securityGate,
} from "./oracle-security";
import { permissionRows } from "./permission-rows";
import { OBJECT_PRINTER_CASES } from "./script-corpus";

const grammar = createSqlserverGrammar();
/** A text's statements, or none when the parser refuses it (a row the servers refuse too). */
const read = (text: string): Stmt[] => {
  try {
    return grammar.statements.parse(text);
  } catch {
    return [];
  }
};
const one = (text: string): Stmt => grammar.statement.parse(text);

describe("the T8 rows and printer cases", () => {
  it("name no built-in principal, role or database", () => {
    const problems = [
      ...T8_ROWS.flatMap((row) =>
        read(row.stmt).flatMap((s) => refusedNames(s, row.parseOnly !== undefined).map((p) => `${row.note}: ${p}`)),
      ),
      ...permissionRows().flatMap((row) => read(row.stmt).flatMap((s) => refusedNames(s, true))),
      // Printer cases are sent under PARSEONLY only (the round-trip test).
      ...OBJECT_PRINTER_CASES.flatMap((text) =>
        read(text).flatMap((s) => refusedNames(s, true).map((p) => `${text}: ${p}`)),
      ),
    ];
    expect(problems).toEqual([]);
  });

  it("hold only the placeholder password", () => {
    const texts = [...T8_ROWS.flatMap((row) => [row.stmt, ...[row.setup ?? []].flat()]), ...OBJECT_PRINTER_CASES];
    expect(
      texts.flatMap((text) =>
        read(text)
          .flatMap(passwordProblems)
          .map((p) => `${text}: ${p}`),
      ),
    ).toEqual([]);
  });

  it("run only where the allowlist admits the row and its setup, or carry a parseOnly reason", () => {
    const problems = T8_ROWS.flatMap((row) =>
      row.parseOnly !== undefined || row.expect !== "accepted"
        ? []
        : rowProblems(row, read).map((p) => `${row.note}: ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it("give each parse-only row a reason, and each snapshot reason the servers' error number", () => {
    for (const row of T8_ROWS) {
      if (row.parseOnly !== undefined) expect(row.parseOnly.trim().length, row.note).toBeGreaterThan(10);
      if (typeof row.snapshot === "string") expect(row.snapshot, row.note).toMatch(/^\d+( and \d+)*: /);
    }
  });
});

describe("the built-in check", () => {
  it("knows the built-in principals, roles and databases, however they're spelled", () => {
    for (const name of [
      "sa",
      "SA",
      "dbo",
      "DBO",
      "guest",
      "public",
      "sys",
      "INFORMATION_SCHEMA",
      "##MS_PolicyEventProcessingLogin##",
      "##MS_ServerStateReader##",
      "NT AUTHORITY\\SYSTEM",
      "nt service\\MSSQLSERVER",
      "BUILTIN\\Administrators",
      "sysadmin",
      "SecurityAdmin",
      "dbcreator",
      "db_owner",
      "DB_DATAREADER",
      "master",
      "tempdb",
      "msdb",
      "model",
    ]) {
      expect(isBuiltIn(name), name).toBe(true);
    }
    for (const name of ["t8_u1", "t8_l1", "app_user", "sa2", "dbo_x"]) expect(isBuiltIn(name), name).toBe(false);
  });

  it("refuses a built-in in every principal position, bracketed or not", () => {
    for (const text of [
      "ALTER LOGIN sa DISABLE",
      "ALTER LOGIN [SA] WITH PASSWORD = 'pw'",
      "DROP LOGIN [sa]",
      "CREATE USER t8_u1 FOR LOGIN sa",
      "ALTER ROLE db_owner ADD MEMBER t8_u1",
      "ALTER ROLE t8_r1 ADD MEMBER [dbo]",
      "CREATE ROLE t8_r1 AUTHORIZATION [db_owner]",
      "GRANT CONTROL TO [guest]",
      "GRANT SELECT ON t TO t8_u1 AS dbo",
      "GRANT IMPERSONATE ON LOGIN::sa TO t8_l1",
      "GRANT CONTROL ON USER::dbo TO t8_u1",
      "ALTER USER t8_u1 WITH NAME = [sys]",
      "ALTER USER t8_u1 WITH LOGIN = [##MS_PolicyEventProcessingLogin##]",
      "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', DEFAULT_DATABASE = master",
      "DROP DATABASE msdb",
      "CREATE DATABASE tempdb",
      "GRANT CONNECT ON DATABASE::master TO t8_u1",
      "DROP SCHEMA sys",
      "DROP USER [INFORMATION_SCHEMA]",
      "CREATE LOGIN [NT AUTHORITY\\SYSTEM] FROM WINDOWS",
    ]) {
      expect(refusedNames(one(text), true), text).not.toEqual([]);
    }
  });

  it("lets PARSEONLY-only rows grant to public and name dbo as an owner or a schema securable, and no other row", () => {
    for (const text of [
      "GRANT SELECT ON t TO public",
      "CREATE SCHEMA s AUTHORIZATION dbo",
      "GRANT SELECT ON SCHEMA::dbo TO t8_u1",
    ]) {
      expect(refusedNames(one(text), true), text).toEqual([]);
      expect(refusedNames(one(text), false), text).not.toEqual([]);
    }
    // dbo as a schema qualifier or default schema is the scratch database's own, in any row.
    expect(refusedNames(one("GRANT SELECT ON dbo.t TO t8_u1"), false)).toEqual([]);
    expect(refusedNames(one("CREATE USER t8_u1 WITHOUT LOGIN WITH DEFAULT_SCHEMA = dbo"), false)).toEqual([]);
  });
});

describe("the runnable-row allowlist", () => {
  it("admits the scratch names", () => {
    for (const text of [
      "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', DEFAULT_DATABASE = t8_d1",
      "CREATE USER T8_U1 FOR LOGIN t8_l1 WITH DEFAULT_SCHEMA = t8_s1",
      "ALTER ROLE t8_r1 ADD MEMBER t8_u2",
      "GRANT SELECT ON dbo.t TO t8_u1 WITH GRANT OPTION AS t8_u2",
      "GRANT CONNECT ON DATABASE::parser_kit_objects TO t8_u1",
      "CREATE SCHEMA t8_s1 AUTHORIZATION t8_u1 CREATE TABLE t (a int) GRANT SELECT ON t TO t8_r1",
      "CREATE SYNONYM sy FOR srv.db.s.t",
      "DROP DATABASE t8_d1, t8_d2",
    ]) {
      expect(runnableProblems(one(text)), text).toEqual([]);
    }
  });

  it("refuses any other principal, schema or database, server-level permissions, hashes and USE", () => {
    for (const text of [
      "CREATE LOGIN app WITH PASSWORD = 'pw'",
      "ALTER LOGIN t8_l1 WITH NAME = app",
      "CREATE USER t8_u1 FOR LOGIN app",
      "ALTER USER t8_u1 WITH LOGIN = app",
      "ALTER ROLE t8_r1 ADD MEMBER app",
      "GRANT SELECT ON t TO app",
      "GRANT SELECT ON t TO t8_u1 AS app",
      "GRANT SELECT ON t TO public",
      "CREATE SCHEMA app",
      "DROP SCHEMA app",
      "GRANT SELECT ON SCHEMA::app TO t8_u1",
      "CREATE SEQUENCE app.q",
      "CREATE DATABASE app",
      "DROP DATABASE t8_d1, app",
      "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw', DEFAULT_DATABASE = app",
      "GRANT SELECT ON otherdb.dbo.t TO t8_u1",
      "GRANT CONNECT ON DATABASE::otherdb TO t8_u1",
      "GRANT VIEW SERVER STATE TO t8_l1",
      "GRANT CONTROL SERVER TO t8_l1",
      "GRANT IMPERSONATE ON LOGIN::t8_l2 TO t8_l1",
      "GRANT VIEW DEFINITION ON ENDPOINT::e TO t8_l1",
      "CREATE LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED",
      "CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' HASHED",
      "ALTER LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED",
      "USE master",
      "USE parser_kit_objects",
    ]) {
      expect(runnableProblems(one(text)), text).not.toEqual([]);
    }
  });
});

describe("passwords and the run's names", () => {
  const secrets = { suffix: "a1b2c3", password: "Aa1-0123456789abcdef" };

  it("finds every password that isn't the placeholder", () => {
    expect(passwordProblems(one("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' MUST_CHANGE"))).toEqual([]);
    expect(passwordProblems(one("CREATE LOGIN t8_l1 WITH PASSWORD = 0x0200 HASHED"))).toEqual([]);
    expect(passwordProblems(one("CREATE LOGIN t8_l1 WITH PASSWORD = 'Secret1!'"))).not.toEqual([]);
    expect(passwordProblems(one("CREATE LOGIN t8_l1 WITH PASSWORD = 0x02001234 HASHED"))).not.toEqual([]);
    expect(passwordProblems(one("ALTER LOGIN t8_l1 WITH PASSWORD = 'pw' OLD_PASSWORD = 'old'"))).not.toEqual([]);
    expect(passwordProblems(one("ALTER USER t8_u1 WITH PASSWORD = N'other'"))).not.toEqual([]);
  });

  it("gives logins and databases the run's suffix and placeholders the run's password, token by token", () => {
    expect(
      prepare(
        "CREATE LOGIN [t8_l1] WITH PASSWORD = 'pw', DEFAULT_DATABASE = t8_d1\nCREATE USER t8_u1 FOR LOGIN T8_L1",
        secrets,
      ),
    ).toBe(
      "CREATE LOGIN [t8_l1_a1b2c3] WITH PASSWORD = 'Aa1-0123456789abcdef', DEFAULT_DATABASE = t8_d1_a1b2c3\nCREATE USER t8_u1 FOR LOGIN T8_L1_a1b2c3",
    );
    expect(prepare("ALTER USER t8_u1 WITH PASSWORD = N'pw'", secrets)).toBe(
      "ALTER USER t8_u1 WITH PASSWORD = N'Aa1-0123456789abcdef'",
    );
    // Not a scratch login or database: left as written.
    expect(prepare("SELECT 'pwd', t8_u1, t8_lx, [t8_l1 x]", secrets)).toBe("SELECT 'pwd', t8_u1, t8_lx, [t8_l1 x]");
  });

  it("takes the run's secrets back out of what a failure reports", () => {
    const runner = { name: "parser_kit_t8_0123456789ab", password: "Aa1-runnerpassword" };
    expect(
      masked(
        "CREATE LOGIN t8_l1_a1b2c3 WITH PASSWORD = 'Aa1-0123456789abcdef' failed for parser_kit_t8_0123456789ab (Aa1-runnerpassword)",
        secrets,
        runner,
      ),
    ).toBe("CREATE LOGIN t8_l1 WITH PASSWORD = 'pw' failed for <runner> (<runner password>)");
  });
});

describe("the security gate", () => {
  it("runs the objects check only on the oracle's own containers, and fails under CI without the flag", () => {
    expect(securityGate({ SQLSERVER_ORACLE_SECURITY: "1" })).toEqual({ run: true });
    expect(securityGate({ SQLSERVER_ORACLE_SECURITY: "1", CI: "true" })).toEqual({ run: true });
    expect(securityGate({})).toMatchObject({ run: false, fail: false });
    expect(securityGate({ SQLSERVER_ORACLE_SECURITY: "0" })).toMatchObject({ run: false, fail: false });
    expect(securityGate({ CI: "true" })).toMatchObject({ run: false, fail: true });
    expect(securityGate({ CI: "false" })).toMatchObject({ run: false, fail: false });
  });
});

describe("the allowlist's places", () => {
  it("admits only scratch logins where a login stands, and only scratch users and roles elsewhere", () => {
    for (const text of [
      "CREATE LOGIN t8_u1 WITH PASSWORD = 'pw'",
      "ALTER LOGIN t8_l1 WITH NAME = t8_r2",
      "DROP LOGIN t8_r1",
      "CREATE USER t8_u1 FOR LOGIN t8_u2",
      "ALTER USER t8_u1 WITH LOGIN = t8_r1",
      "CREATE USER t8_l1 WITHOUT LOGIN",
      "CREATE ROLE t8_l1",
      "ALTER ROLE t8_r1 ADD MEMBER t8_l1",
      "GRANT SELECT ON t TO t8_l1",
    ]) {
      expect(runnableProblems(one(text)), text).not.toEqual([]);
    }
  });

  it("refuses EXECUTE AS and REVERT (T9), which change the session's security context", () => {
    for (const text of [
      "EXECUTE AS USER = 't8_u1'",
      "EXEC AS LOGIN = 't8_l1' WITH NO REVERT",
      "EXECUTE AS CALLER",
      "REVERT",
      "DECLARE @c varbinary(8000); REVERT WITH COOKIE = @c",
    ]) {
      const statements = grammar.statements.parse(text);
      const last = statements[statements.length - 1]!;
      expect(["executeAsStatement", "revert"]).toContain(last.kind);
      expect(runnableProblems(last), text).toEqual([`a ${last.kind} statement, which the allowlist doesn't read`]);
    }
  });

  it("refuses statement kinds it doesn't read, and other databases in table and view names", () => {
    for (const text of [
      "CREATE TABLE master.dbo.t (a int)",
      "CREATE TABLE otherdb..t (a int)",
      "SELECT a INTO otherdb..x FROM t",
      "ALTER TABLE master.dbo.t ADD b int",
      "CREATE INDEX ix ON master.dbo.t (a)",
      "DROP TABLE master.dbo.t",
      "SET NOCOUNT ON",
      "SELECT 1",
      "SELECT name FROM otherdb.sys.sql_logins",
    ]) {
      expect(runnableProblems(one(text)), text).not.toEqual([]);
    }
    for (const text of ["CREATE TABLE t (a int)", "CREATE TABLE t8_s1.t (a int)"]) {
      expect(runnableProblems(one(text)), text).toEqual([]);
    }
  });

  it("refuses a row whose setup the allowlist refuses", () => {
    expect(
      rowProblems({ stmt: "GRANT SELECT ON t TO t8_u1", setup: ["CREATE LOGIN sa2 WITH PASSWORD = 'pw'"] }, read),
    ).not.toEqual([]);
    expect(rowProblems({ stmt: "GRANT SELECT ON t TO t8_u1", setup: ["SELECT ("] }, read)).not.toEqual([]);
    expect(
      rowProblems({ stmt: "GRANT SELECT ON t TO t8_u1", setup: ["CREATE USER t8_u1 WITHOUT LOGIN"] }, read),
    ).toEqual([]);
  });
});
