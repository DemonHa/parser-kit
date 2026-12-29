// SQL Server object statements (DROP, T6a; T8's schemas, types, sequences,
// synonyms, databases, users, roles, logins and permissions): trees, spans and
// messages. What both
// servers answer is objects-rows.ts's (acceptance.test.ts holds the parser to
// it); the printer is objects-print.test.ts's.

import { ParseError, stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";

const grammar = createSqlserverGrammar();
const tree = (text: string) => stripSpans(grammar.statement.parse(text));
const errorOf = (text: string): string => {
  try {
    grammar.statements.parse(text);
  } catch (error) {
    if (error instanceof ParseError) return error.message;
    throw error;
  }
  throw new Error(`parsed: ${text}`);
};

describe("DROP TABLE, VIEW, PROCEDURE, FUNCTION and TRIGGER", () => {
  it("reads the kind, IF EXISTS, a list of names and a trigger's scope", () => {
    expect(tree("DROP TABLE IF EXISTS t, db..u")).toEqual({
      kind: "drop",
      object: "table",
      ifExists: true,
      names: [["t"], ["db", "", "u"]],
    });
    expect(tree("DROP PROC ..p")).toEqual({ kind: "drop", object: "procedure", proc: true, names: [["", "", "p"]] });
    expect(tree("DROP TRIGGER tr, tr2 ON ALL SERVER")).toEqual({
      kind: "drop",
      object: "trigger",
      names: [["tr"], ["tr2"]],
      on: "all server",
    });
  });

  it("makes the servers' name-part checks", () => {
    // oracle: check: drop table: a table name has at most three parts (117)
    expect(errorOf("DROP TABLE a.b.c.d")).toBe("A table name has at most 3 parts (1:11)");
    // oracle: check: drop view: no database part (166)
    expect(errorOf("DROP VIEW a.b.c")).toBe("A module's name can't name a database (1:10)");
    // oracle: drop table: a local temp table name of 117 characters
    expect(errorOf(`DROP TABLE #${"t".repeat(116)}`)).toBe("A local temp table name has at most 116 characters (1:11)");
  });

  it("names the kinds later slices add", () => {
    expect(errorOf("DROP AGGREGATE a")).toBe("DROP AGGREGATE is not supported yet (1:5)");
    // oracle: drop role: SERVER ROLE
    expect(errorOf("DROP SERVER ROLE r")).toBe("DROP SERVER ROLE is not supported yet (1:5)");
    expect(errorOf("DROP SERVER AUDIT a")).toBe("DROP SERVER is not supported yet (1:5)");
    expect(errorOf("DROP APPLICATION ROLE r")).toBe("DROP APPLICATION ROLE is not supported yet (1:5)");
    // oracle: drop database: DATABASE SCOPED CREDENTIAL
    expect(errorOf("DROP DATABASE SCOPED CREDENTIAL c")).toBe(
      "DROP DATABASE SCOPED CREDENTIAL is not supported yet (1:5)",
    );
    // oracle: drop database: DATABASE AUDIT SPECIFICATION
    expect(errorOf("DROP DATABASE AUDIT SPECIFICATION s")).toBe(
      "DROP DATABASE AUDIT SPECIFICATION is not supported yet (1:5)",
    );
    // oracle: drop database: DATABASE ENCRYPTION KEY
    expect(errorOf("DROP DATABASE ENCRYPTION KEY")).toBe("DROP DATABASE ENCRYPTION KEY is not supported yet (1:5)");
    expect(errorOf("DROP FOO x")).toBe(
      'Expected TABLE, INDEX, VIEW, PROCEDURE, FUNCTION, TRIGGER, SCHEMA, TYPE, SEQUENCE, SYNONYM, DATABASE, USER, ROLE or LOGIN but found "foo" (1:5)',
    );
  });

  it("ends where the next statement starts", () => {
    // oracle: drop table: two statements with no `;`
    expect(grammar.statements.parse("DROP TABLE t DROP TABLE u")).toHaveLength(2);
    // oracle: check: drop table: takes no options; WITH starts a statement there (319)
    expect(errorOf("DROP TABLE t WITH (ONLINE = ON)")).toBe(
      'Expected ";" or the next statement but found "with" (1:13)',
    );
  });
});

describe("DROP INDEX", () => {
  it("reads `ix ON table` with options, and the legacy `table.ix`", () => {
    expect(tree("DROP INDEX IF EXISTS ix ON dbo.t WITH (FILESTREAM_ON 'default'), s.t.ix2")).toEqual({
      kind: "dropIndex",
      ifExists: true,
      indexes: [
        {
          kind: "dropIndexItem",
          name: "ix",
          table: ["dbo", "t"],
          options: [{ kind: "option", name: "FILESTREAM_ON", value: { filegroup: "default" } }],
        },
        { kind: "dropIndexItem", name: "ix2", table: ["s", "t"], dotted: true, options: [] },
      ],
    });
  });

  it("makes the servers' checks on the legacy form", () => {
    // oracle: check: drop index: a one-part name needs ON (159)
    expect(errorOf("DROP INDEX ix")).toBe("The legacy DROP INDEX form names the table: table.index (1:11)");
    // oracle: check: drop index: the legacy form names its table (159)
    expect(errorOf("DROP INDEX t..ix")).toBe("The legacy DROP INDEX form names the table: table.index (1:11)");
    // oracle: check: drop index: the legacy form has at most three parts (166)
    expect(errorOf("DROP INDEX db.dbo.t.ix")).toBe("An index name has at most three parts here (1:11)");
    // oracle: drop index: the legacy form takes no options
    expect(errorOf("DROP INDEX t.ix WITH (ONLINE = ON)")).toBe(
      'Expected ";" or the next statement but found "with" (1:16)',
    );
    // oracle: drop index: an unknown option
    expect(errorOf("DROP INDEX ix ON t WITH (FOO = 1)")).toBe("Unknown option FOO (1:25)");
  });
});

describe("DROP of T8's kinds", () => {
  it("reads each kind's names, lists where the servers take them, and IF EXISTS", () => {
    expect(tree("DROP SCHEMA IF EXISTS [select]")).toEqual({
      kind: "drop",
      object: "schema",
      ifExists: true,
      names: [["select"]],
    });
    expect(tree("DROP TYPE dbo.t")).toEqual({ kind: "drop", object: "type", names: [["dbo", "t"]] });
    expect(tree("DROP SEQUENCE q, dbo.r")).toEqual({ kind: "drop", object: "sequence", names: [["q"], ["dbo", "r"]] });
    expect(tree("DROP SYNONYM IF EXISTS sy")).toEqual({
      kind: "drop",
      object: "synonym",
      ifExists: true,
      names: [["sy"]],
    });
    expect(tree("DROP USER u")).toEqual({ kind: "drop", object: "user", names: [["u"]] });
    expect(tree("DROP ROLE r")).toEqual({ kind: "drop", object: "role", names: [["r"]] });
    expect(tree("DROP LOGIN [d\\u]")).toEqual({ kind: "drop", object: "login", names: [["d\\u"]] });
  });

  it("reads scoped, audit and encryption as database names when no second word makes them a kind", () => {
    // oracle: drop database: a database named scoped
    expect(tree("DROP DATABASE scoped")).toEqual({ kind: "drop", object: "database", names: [["scoped"]] });
    // oracle: drop database: databases named audit and encryption
    expect(tree("DROP DATABASE audit, encryption")).toEqual({
      kind: "drop",
      object: "database",
      names: [["audit"], ["encryption"]],
    });
    // oracle: create database: a database named audit
    expect(tree("CREATE DATABASE audit")).toEqual({ kind: "createDatabase", name: "audit" });
  });

  it("makes the servers' checks", () => {
    // oracle: drop login: no IF EXISTS
    expect(errorOf("DROP LOGIN IF EXISTS l")).toBe('Expected a login name but found "if" (1:11)');
    // oracle: drop user: one name
    expect(errorOf("DROP USER u, v")).toBe('Expected ";" or the next statement but found "," (1:11)');
    // oracle: check: drop type: at most two parts (117)
    expect(errorOf("DROP TYPE a.b.c")).toBe("A type name can't name a database (1:10)");
    // oracle: check: drop sequence: no database part (166)
    expect(errorOf("DROP SEQUENCE a.b.c")).toBe("A sequence name can't name a database (1:14)");
    // oracle: drop schema: one name part
    expect(errorOf("DROP SCHEMA db.t8_s1")).toBe('Expected ";" or the next statement but found "." (1:14)');
  });
});

describe("CREATE / ALTER SCHEMA", () => {
  it("reads a name, an owner and the elements", () => {
    expect(tree("CREATE SCHEMA t8_s1 AUTHORIZATION t8_u1 CREATE TABLE t (a int) GRANT SELECT TO t8_u2")).toEqual({
      kind: "createSchema",
      name: "t8_s1",
      authorization: "t8_u1",
      elements: [
        {
          kind: "createTable",
          name: ["t"],
          items: [{ kind: "column", name: "a", type: { kind: "dataType", name: ["int"] }, attributes: [] }],
          options: [],
        },
        { kind: "grant", permissions: [{ name: "SELECT" }], principals: ["t8_u2"] },
      ],
    });
    expect(tree("CREATE SCHEMA AUTHORIZATION u")).toEqual({ kind: "createSchema", authorization: "u", elements: [] });
    // oracle: create schema: a view's body ends at the next element
    expect(
      grammar.statements.parse("CREATE SCHEMA s CREATE VIEW v AS SELECT 1 AS a CREATE TABLE t (a int)"),
    ).toHaveLength(1);
  });

  it("stands first and alone in its batch", () => {
    // oracle: check: create schema: first in its batch (111)
    expect(errorOf("SELECT 1 CREATE SCHEMA t8_s1")).toBe(
      "CREATE SCHEMA must be the first statement in its batch (1:9)",
    );
    // oracle: create schema: a SELECT after it
    expect(errorOf("CREATE SCHEMA t8_s1 SELECT 1")).toBe(
      "CREATE SCHEMA must be the only statement in its batch (1:20)",
    );
    // oracle: create schema: a statement after its `;`
    expect(errorOf("CREATE SCHEMA t8_s1; SELECT 1")).toBe(
      "CREATE SCHEMA must be the only statement in its batch (1:21)",
    );
    // oracle: check: create schema: no index element (1018)
    expect(errorOf("CREATE SCHEMA t8_s1 CREATE INDEX ix ON t (a)")).toBe(
      "CREATE SCHEMA's elements are tables, views and permissions, not indexes (1:20)",
    );
    // A script resets the rule at each GO.
    expect(grammar.script.parse("SELECT 1\nGO\nCREATE SCHEMA s\nGO\nCREATE SCHEMA t")).toHaveLength(3);
  });

  it("reads ALTER SCHEMA … TRANSFER with its classes", () => {
    expect(tree("ALTER SCHEMA s TRANSFER XML SCHEMA COLLECTION::dbo.x")).toEqual({
      kind: "alterSchema",
      name: "s",
      class: "xml schema collection",
      securable: ["dbo", "x"],
    });
    // oracle: alter schema: no SCHEMA::
    expect(errorOf("ALTER SCHEMA s TRANSFER SCHEMA::x")).toBe(
      "TRANSFER takes OBJECT, TYPE or XML SCHEMA COLLECTION, not SCHEMA (1:30)",
    );
    // oracle: check: alter schema: at most two parts (117)
    expect(errorOf("ALTER SCHEMA s TRANSFER a.b.c")).toBe("TRANSFER's name has at most two parts (1:24)");
  });
});

describe("CREATE TYPE", () => {
  it("reads an alias type and a table type", () => {
    expect(tree("CREATE TYPE t FROM varchar(10) NOT NULL")).toEqual({
      kind: "createType",
      name: ["t"],
      from: { kind: "dataType", name: ["varchar"], args: ["10"] },
      nullability: "not null",
      options: [],
    });
    expect(tree("CREATE TYPE t AS TABLE (a int) WITH (MEMORY_OPTIMIZED = ON)")).toEqual({
      kind: "createType",
      name: ["t"],
      table: [{ kind: "column", name: "a", type: { kind: "dataType", name: ["int"] }, attributes: [] }],
      options: [{ kind: "option", name: "MEMORY_OPTIMIZED", value: { word: "ON" } }],
    });
  });

  it("refuses what a table type's items don't take", () => {
    // oracle: create type: no named constraint
    expect(errorOf("CREATE TYPE t AS TABLE (a int CONSTRAINT pk PRIMARY KEY)")).toBe(
      "A table type takes no named constraint (1:30)",
    );
    // oracle: create type: no foreign key
    expect(errorOf("CREATE TYPE t AS TABLE (a int REFERENCES x (a))")).toBe("A table type takes no foreign key (1:30)");
    // oracle: create type: no NOT FOR REPLICATION on IDENTITY
    expect(errorOf("CREATE TYPE t AS TABLE (a int IDENTITY NOT FOR REPLICATION)")).toBe(
      "A table type takes no NOT FOR REPLICATION (1:30)",
    );
    // oracle: create type: no SPARSE
    expect(errorOf("CREATE TYPE t AS TABLE (a int SPARSE NULL)")).toBe("A table type takes no SPARSE (1:30)");
    // oracle: create type: no index ON
    expect(errorOf("CREATE TYPE t AS TABLE (a int, INDEX ix (a) ON [PRIMARY])")).toBe(
      "A table type's constraints and indexes take no ON (1:31)",
    );
    // oracle: create type: no trailing comma
    expect(errorOf("CREATE TYPE t AS TABLE (a int,)")).toBe('Expected a column name but found ")" (1:30)');
    // oracle: create type: a computed column alone
    expect(errorOf("CREATE TYPE t AS TABLE (b AS 1)")).toBe("A table type needs a column with a data type (1:23)");
    // oracle: check: create type: at most two parts (117)
    expect(errorOf("CREATE TYPE a.b.c FROM int")).toBe("A type name has at most two parts (1:12)");
    // oracle: create type: EXTERNAL NAME (CLR)
    expect(errorOf("CREATE TYPE t EXTERNAL NAME a.b")).toBe(
      "CREATE TYPE … EXTERNAL NAME (CLR types) is not supported yet (1:14)",
    );
  });
});

describe("CREATE / ALTER SEQUENCE and CREATE SYNONYM", () => {
  it("reads the options in any order, their numbers as written", () => {
    expect(tree("CREATE SEQUENCE q AS int START WITH - 5 NO MAXVALUE NO CACHE CYCLE")).toEqual({
      kind: "createSequence",
      name: ["q"],
      options: [
        { option: "as", type: { kind: "dataType", name: ["int"] } },
        { option: "start", value: "-5" },
        { option: "maxvalue" },
        { option: "cache", no: true },
        { option: "cycle" },
      ],
    });
    expect(tree("ALTER SEQUENCE q RESTART")).toEqual({
      kind: "alterSequence",
      name: ["q"],
      options: [{ option: "restart" }],
    });
    expect(tree("CREATE SYNONYM s FOR a..t")).toEqual({ kind: "createSynonym", name: ["s"], target: ["a", "", "t"] });
  });

  it("makes the servers' checks", () => {
    // oracle: check: create sequence: an option twice (11712)
    expect(errorOf("CREATE SEQUENCE q START WITH 1 START WITH 2")).toBe("START is written once (1:31)");
    // oracle: check: create sequence: CYCLE and NO CYCLE (11712)
    expect(errorOf("CREATE SEQUENCE q CYCLE NO CYCLE")).toBe("CYCLE is written once (1:24)");
    // oracle: create sequence: no float
    expect(errorOf("CREATE SEQUENCE q START WITH 1e3")).toBe('Expected a number but found "1e3" (1:29)');
    // oracle: check: alter sequence: an option (11715)
    expect(errorOf("ALTER SEQUENCE q")).toBe("Expected a sequence option but found end of input (1:16)");
    // oracle: check: alter sequence: no AS (11711)
    expect(errorOf("ALTER SEQUENCE q AS int")).toBe("ALTER SEQUENCE takes no AS (1:17)");
    // oracle: check: create sequence: no database part (166)
    expect(errorOf("CREATE SEQUENCE a.b.c")).toBe("A sequence name can't name a database (1:16)");
    // oracle: check: create synonym: a target of at most four parts (117)
    expect(errorOf("CREATE SYNONYM s FOR a.b.c.d.e")).toBe("A synonym's target has at most four parts (1:21)");
  });
});

describe("CREATE DATABASE, and the kinds later slices add", () => {
  it("reads a name and a collation", () => {
    expect(tree("CREATE DATABASE d COLLATE Latin1_General_CI_AS")).toEqual({
      kind: "createDatabase",
      name: "d",
      collation: "Latin1_General_CI_AS",
    });
  });

  it("croaks on the forms later slices add", () => {
    // oracle: create database: CONTAINMENT
    expect(errorOf("CREATE DATABASE d CONTAINMENT = PARTIAL")).toBe(
      "CREATE DATABASE … CONTAINMENT is not supported yet (1:18)",
    );
    // oracle: create database: DATABASE SCOPED CREDENTIAL
    expect(errorOf("CREATE DATABASE SCOPED CREDENTIAL c WITH IDENTITY = 'x'")).toBe(
      "CREATE DATABASE SCOPED CREDENTIAL is not supported yet (1:7)",
    );
    expect(errorOf("ALTER DATABASE d SET x")).toBe("ALTER DATABASE is not supported yet (1:0)");
    // oracle: alter role: SERVER ROLE
    expect(errorOf("ALTER SERVER ROLE r ADD MEMBER l")).toBe("ALTER SERVER ROLE is not supported yet (1:6)");
    // oracle: create role: APPLICATION ROLE
    expect(errorOf("CREATE APPLICATION ROLE r WITH PASSWORD = 'pw'")).toBe(
      "CREATE APPLICATION ROLE is not supported yet (1:7)",
    );
    // ALTER TYPE and ALTER SYNONYM aren't statements: tables.ts's message, as for any unknown ALTER kind.
    expect(errorOf("ALTER TYPE t")).toBe('Expected TABLE but found "type" (1:6)');
    expect(errorOf("ALTER SYNONYM s")).toBe('Expected TABLE but found "synonym" (1:6)');
  });
});

describe("USER, ROLE and LOGIN", () => {
  it("reads users", () => {
    expect(tree("CREATE USER u FOR LOGIN l WITH DEFAULT_SCHEMA = s, SID = 0x01")).toEqual({
      kind: "createUser",
      name: "u",
      source: { form: "login", login: "l", for: true },
      options: [
        { option: "default_schema", value: { form: "name", name: "s" } },
        { option: "sid", value: { form: "binary", value: "01" } },
      ],
    });
    expect(tree("ALTER USER u WITH DEFAULT_SCHEMA = NULL, PASSWORD = N'a' OLD_PASSWORD = 'b'")).toEqual({
      kind: "alterUser",
      name: "u",
      options: [
        { option: "default_schema", value: { form: "word", word: "null" } },
        { option: "password", value: { form: "string", value: "a", national: true }, oldPassword: { value: "b" } },
      ],
    });
    // oracle: create user: an unknown option
    expect(errorOf("CREATE USER u WITH FOO = 1")).toBe('Expected an option but found "foo" (1:19)');
  });

  it("reads roles", () => {
    expect(tree("CREATE ROLE r AUTHORIZATION u")).toEqual({ kind: "createRole", name: "r", authorization: "u" });
    expect(tree("ALTER ROLE r WITH NAME = q")).toEqual({
      kind: "alterRole",
      name: "r",
      action: { form: "rename", name: "q" },
    });
    expect(tree("ALTER ROLE r DROP MEMBER u")).toEqual({
      kind: "alterRole",
      name: "r",
      action: { form: "drop member", member: "u" },
    });
    // oracle: check: alter role: one action (343)
    expect(errorOf("ALTER ROLE r ADD MEMBER u DROP MEMBER v")).toMatch(/^Expected TABLE, INDEX, .* but found "member"/);
  });

  it("reads logins", () => {
    expect(tree("CREATE LOGIN l WITH PASSWORD = 0x02 HASHED MUST_CHANGE, CHECK_POLICY = OFF")).toEqual({
      kind: "createLogin",
      name: "l",
      source: { form: "password" },
      options: [
        { option: "password", value: { form: "binary", value: "02" }, flags: ["hashed", "must_change"] },
        { option: "check_policy", value: { form: "word", word: "off" } },
      ],
    });
    expect(tree("CREATE LOGIN l FROM CERTIFICATE c")).toEqual({
      kind: "createLogin",
      name: "l",
      source: { form: "certificate", name: "c" },
      options: [],
    });
    expect(tree("ALTER LOGIN l WITH NO CREDENTIAL")).toEqual({
      kind: "alterLogin",
      name: "l",
      action: { form: "with", options: [{ option: "no credential" }] },
    });
    // oracle: create login: PASSWORD first
    expect(errorOf("CREATE LOGIN l WITH DEFAULT_DATABASE = d")).toBe(
      'Expected PASSWORD but found "default_database" (1:20)',
    );
    // oracle: create login: a hash needs HASHED
    expect(errorOf("CREATE LOGIN l WITH PASSWORD = 0x01")).toBe("Expected HASHED but found end of input (1:35)");
    // oracle: create login: no UNLOCK
    expect(errorOf("CREATE LOGIN l WITH PASSWORD = 'pw' UNLOCK")).toBe(
      "CREATE LOGIN's password takes HASHED and MUST_CHANGE only (1:42)",
    );
    // oracle: create login: an option once
    expect(errorOf("CREATE LOGIN l WITH PASSWORD = 'pw', CHECK_POLICY = ON, CHECK_POLICY = OFF")).toBe(
      "CHECK_POLICY is written once (1:56)",
    );
  });
});

describe("GRANT, DENY and REVOKE", () => {
  it("reads permissions, a class, columns, principals and the tail", () => {
    expect(tree("REVOKE GRANT OPTION FOR UPDATE (a) ON OBJECT::dbo.t FROM u, public CASCADE AS v")).toEqual({
      kind: "revoke",
      grantOptionFor: true,
      permissions: [{ name: "UPDATE", columns: ["a"] }],
      on: { class: "object", name: ["dbo", "t"] },
      from: true,
      principals: ["u", "public"],
      cascade: true,
      as: "v",
    });
    expect(tree("GRANT ALL PRIVILEGES TO u WITH GRANT OPTION")).toEqual({
      kind: "grant",
      permissions: [{ name: "ALL", privileges: true }],
      principals: ["u"],
      withGrantOption: true,
    });
    expect(tree("deny view definition on schema :: s to u")).toEqual({
      kind: "deny",
      permissions: [{ name: "VIEW DEFINITION" }],
      on: { class: "schema", name: ["s"] },
      principals: ["u"],
    });
  });

  it("holds each permission to its class, as the servers do while parsing", () => {
    // oracle: grant: an unknown permission
    expect(errorOf("GRANT FOO ON t TO u")).toBe("FOO is not a permission (1:6)");
    // oracle: grant: an unknown class
    expect(errorOf("GRANT SELECT ON FOO::t TO u")).toBe("FOO is not a securable class (1:16)");
    // oracle: grant: SELECT isn't an XML schema collection's
    expect(errorOf("GRANT SELECT ON XML SCHEMA COLLECTION::x TO u")).toBe(
      "SELECT doesn't apply to the class XML SCHEMA COLLECTION (1:6)",
    );
    // oracle: grant: CREATE SEQUENCE needs ON
    expect(errorOf("GRANT CREATE SEQUENCE TO u")).toBe("CREATE SEQUENCE needs ON (1:6)");
  });

  it("makes the servers' column checks (1020)", () => {
    // oracle: check: grant: no columns on INSERT (1020)
    expect(errorOf("GRANT INSERT (a) ON t TO u")).toBe("INSERT takes no columns (1:6)");
    // oracle: check: grant: no columns without ON (1020)
    expect(errorOf("GRANT UPDATE (a) TO u")).toBe("UPDATE takes columns only on an object (1:6)");
    // oracle: check: grant: columns after the object need every permission to take them (1020)
    expect(errorOf("GRANT INSERT, SELECT ON t (a) TO u")).toBe(
      "Columns after the object need an object, and SELECT, UPDATE, REFERENCES or ALL only (1:0)",
    );
    // oracle: grant: columns on one permission of a list
    expect(
      (tree("GRANT SELECT, INSERT, UPDATE (a), REFERENCES ON t TO u") as { permissions: unknown }).permissions,
    ).toEqual([{ name: "SELECT" }, { name: "INSERT" }, { name: "UPDATE", columns: ["a"] }, { name: "REFERENCES" }]);
  });

  it("refuses each statement's wrong tail", () => {
    // oracle: deny: no WITH GRANT OPTION
    expect(errorOf("DENY SELECT ON t TO u WITH GRANT OPTION")).toBe(
      'Expected ";" or the next statement but found "with" (1:22)',
    );
    // oracle: grant: no CASCADE
    expect(errorOf("GRANT SELECT ON t TO u CASCADE")).toBe(
      'Expected ";" or the next statement but found "cascade" (1:23)',
    );
    // oracle: grant: no variable grantee
    expect(errorOf("GRANT SELECT ON t TO @u")).toBe('Expected a principal name but found "@u" (1:21)');
  });

  it("ends where the next statement starts", () => {
    // oracle: grant: two statements with no `;`
    expect(grammar.statements.parse("GRANT SELECT ON t TO t8_u1 REVOKE SELECT ON t FROM t8_u1")).toHaveLength(2);
    // oracle: grant: a SELECT after it
    expect(grammar.statements.parse("GRANT SELECT ON t TO t8_u1 SELECT 1")).toHaveLength(2);
    // diagnose recovers at GRANT, DENY and REVOKE.
    const { ast, errors } = grammar.statements.diagnose("GRANT FOO TO u DENY SELECT TO u");
    expect(errors).toHaveLength(1);
    expect(ast?.map((s) => s.kind)).toEqual(["deny"]);
  });
});

describe("review round 3: passwords, table types and CREATE SCHEMA's place", () => {
  it("reads a login's OLD_PASSWORD only after a string, and a user's password with no flags", () => {
    // oracle: alter login: OLD_PASSWORD after a hash
    expect(errorOf("ALTER LOGIN l WITH PASSWORD = 0x0200 OLD_PASSWORD = 'pw'")).toBe(
      "OLD_PASSWORD follows a password string, not a hash (1:37)",
    );
    // oracle: alter user: no MUST_CHANGE
    expect(errorOf("ALTER USER u WITH PASSWORD = 'pw' MUST_CHANGE")).toBe(
      'Expected ";" or the next statement but found "must_change" (1:34)',
    );
    // oracle: alter user: no HASHED
    expect(errorOf("ALTER USER u WITH PASSWORD = 0x0200 HASHED")).toBe(
      'Expected ";" or the next statement but found "hashed" (1:36)',
    );
    // oracle: alter user: a hash, then OLD_PASSWORD
    expect(tree("ALTER USER u WITH PASSWORD = 0x0200 OLD_PASSWORD = 'pw'")).toEqual({
      kind: "alterUser",
      name: "u",
      options: [{ option: "password", value: { form: "binary", value: "0200" }, oldPassword: { value: "pw" } }],
    });
  });

  it("refuses ON and ENCRYPTED in a table type, and takes PERSISTED", () => {
    // oracle: create type: no key ON
    expect(errorOf("CREATE TYPE t AS TABLE (a int PRIMARY KEY ON [PRIMARY])")).toBe(
      "A table type's constraints and indexes take no ON (1:30)",
    );
    // oracle: create type: no table key ON
    expect(errorOf("CREATE TYPE t AS TABLE (a int, PRIMARY KEY (a) ON [PRIMARY])")).toBe(
      "A table type's constraints and indexes take no ON (1:31)",
    );
    // oracle: create type: no index ON
    expect(errorOf("CREATE TYPE t AS TABLE (a int, INDEX ix (a) ON [PRIMARY])")).toBe(
      "A table type's constraints and indexes take no ON (1:31)",
    );
    // oracle: create type: no ENCRYPTED
    expect(
      errorOf(
        "CREATE TYPE t AS TABLE (a int ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = k, ENCRYPTION_TYPE = DETERMINISTIC, ALGORITHM = 'x'))",
      ),
    ).toBe("A table type takes no ENCRYPTED (1:30)");
    // oracle: create type: a persisted computed column
    expect(grammar.statements.parse("CREATE TYPE t AS TABLE (a int, b AS a PERSISTED)")).toHaveLength(1);
  });

  it("refuses CREATE SCHEMA inside IF or BEGIN…END", () => {
    // oracle: create schema: inside IF
    expect(errorOf("IF 1 = 1 CREATE SCHEMA s")).toBe("CREATE SCHEMA can't stand inside IF or BEGIN…END (1:9)");
    // oracle: create schema: inside BEGIN…END
    expect(errorOf("BEGIN CREATE SCHEMA s END")).toBe("CREATE SCHEMA can't stand inside IF or BEGIN…END (1:6)");
  });
});
