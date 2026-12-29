// Generated modules and procedural statements (T6b) for the property tests:
// procedure, function and trigger headers over names in unusual positions,
// parameters of every default kind and options, with bodies from a fixed list
// (opaque until T9); and IF, BEGIN…END, DECLARE, EXEC, PRINT and ENABLE /
// DISABLE TRIGGER over the expression generators. A module is always alone in
// its batch; an IF's then-branch is never an IF without ELSE when it has ELSE
// (ELSE binds the nearer IF).

import fc from "fast-check";
import { condition, expression } from "./arbitraries";

const name = fc.constantFrom("p", "dbo.p", "[select]", "[go]", "[a b]", "status", "[1a]", "[a]]b]", ".p");
const triggerName = fc.constantFrom("tr", "dbo.tr", "[on]", "[exit]");
const ddlTriggerName = fc.constantFrom("tr", "[on]", "[quit]");
const table = fc.constantFrom("t", "dbo.t", "[database]", "[select]", "db.dbo.t");
const type = fc.constantFrom("int", "varchar(10)", "nvarchar(max)", "decimal(12, 2)", "dbo.tt", "[int]");
const parameterName = fc.constantFrom("@a", "@b", "@select", "@", "@@g", "@1");
const literal = fc.constantFrom(
  "1",
  "-1",
  "- 1",
  "'x'",
  "N'x'",
  "$5",
  "-$1",
  "$",
  "0x1F",
  "NULL",
  "abc",
  "[go]",
  "1e3",
  "@@ROWCOUNT",
);

/** Distinct parameters: `@name type …`. */
const parameters = (fn: boolean) =>
  fc.uniqueArray(parameterName, { maxLength: 4 }).chain((names) =>
    fc.tuple(
      ...names.map((n) =>
        fc
          .record({
            type,
            nullable: fc.constantFrom("", " NULL", " NOT NULL"),
            value: fc.option(fn ? literal : fc.oneof(literal, fc.constant("DEFAULT")), { nil: undefined }),
            mode: fc.constantFrom("", fn ? "" : " OUTPUT", fn ? "" : " OUT"),
            as: fc.boolean(),
          })
          .map(
            ({ type: t, nullable, value, mode, as }) =>
              `${n}${as ? " AS" : ""} ${t}${nullable}${value !== undefined ? ` = ${value}` : ""}${mode}`,
          ),
      ),
    ),
  );

const body = fc.constantFrom(
  "SELECT 1",
  "BEGIN\n  SET NOCOUNT ON;\n  SELECT 1; -- c\nEND",
  "SELECT 'go\nGO\nend' /* x\nGO\n*/",
  "IF @a > 0 PRINT 'x' ELSE SELECT 2",
  "",
);

const procedure = fc
  .record({
    head: fc.constantFrom("CREATE PROCEDURE", "CREATE PROC", "CREATE OR ALTER PROC", "ALTER PROCEDURE"),
    name,
    number: fc.constantFrom("", ";2"),
    params: parameters(false),
    paren: fc.boolean(),
    options: fc.subarray(["RECOMPILE", "ENCRYPTION", "EXECUTE AS OWNER"]),
    replication: fc.boolean(),
    body,
  })
  .map(({ head, name: n, number, params, paren, options, replication, body: b }) => {
    const list = params.length === 0 ? "" : paren ? ` (${params.join(", ")})` : ` ${params.join(", ")}`;
    return `${head} ${n}${number}${list}${options.length > 0 ? ` WITH ${options.join(", ")}` : ""}${replication ? " FOR REPLICATION" : ""} AS${b === "" ? "" : `\n${b}`}`;
  });

const fn = fc
  .record({
    head: fc.constantFrom("CREATE FUNCTION", "CREATE OR ALTER FUNCTION", "ALTER FUNCTION"),
    name,
    params: parameters(true),
    kind: fc.constantFrom("scalar", "inline", "multi"),
    options: fc.subarray(["ENCRYPTION", "SCHEMABINDING"]),
    as: fc.boolean(),
  })
  .map(({ head, name: n, params, kind, options, as }) => {
    const returns =
      kind === "scalar"
        ? "RETURNS int"
        : kind === "inline"
          ? "RETURNS TABLE"
          : "RETURNS @t TABLE (a int PRIMARY KEY, b int DEFAULT 1)";
    const b =
      kind === "inline" ? "RETURN (SELECT 1 AS a)" : kind === "scalar" ? "BEGIN RETURN 1 END" : "BEGIN RETURN END";
    return `${head} ${n}(${params.join(", ")}) ${returns}${options.length > 0 ? ` WITH ${options.join(", ")}` : ""}${as ? " AS" : ""}\n${b}`;
  });

const trigger = fc.oneof(
  fc
    .record({
      head: fc.constantFrom("CREATE TRIGGER", "CREATE OR ALTER TRIGGER", "ALTER TRIGGER"),
      name: triggerName,
      table,
      timing: fc.constantFrom("AFTER", "FOR", "INSTEAD OF"),
      events: fc.subarray(["INSERT", "UPDATE", "DELETE"], { minLength: 1 }),
      nfr: fc.boolean(),
      body: fc.constantFrom("SELECT 1", "IF UPDATE(a) PRINT 'x'", "BEGIN SET NOCOUNT ON END"),
    })
    .map(
      ({ head, name: n, table: t, timing, events, nfr, body: b }) =>
        `${head} ${n} ON ${t} ${timing} ${events.join(", ")}${nfr ? " NOT FOR REPLICATION" : ""} AS ${b}`,
    ),
  fc
    .record({
      name: ddlTriggerName,
      on: fc.constantFrom("DATABASE", "ALL SERVER"),
      events: fc.subarray(["CREATE_TABLE", "drop_table", "DDL_SYNONYM_EVENTS"], { minLength: 1 }),
    })
    .map(({ name: n, on, events }) => `CREATE TRIGGER ${n} ON ${on} FOR ${events.join(", ")} AS PRINT 'ddl'`),
);

/** A procedure, function or trigger (alone in its batch). */
export const moduleStatement = (): fc.Arbitrary<string> => fc.oneof(procedure, fn, trigger);

const enable = fc
  .record({
    word: fc.constantFrom("ENABLE", "DISABLE"),
    names: fc.oneof(
      fc.constant("ALL"),
      fc
        .array(fc.constantFrom("tr", "dbo.tr2", "[go]", "[all]"), { minLength: 1, maxLength: 3 })
        .map((n) => n.join(", ")),
    ),
    on: fc.constantFrom("t", "dbo.t", "DATABASE", "ALL SERVER", "[database]"),
  })
  .map(({ word, names, on }) => `${word} TRIGGER ${names} ON ${on}`);

/** A simple statement for IF and BEGIN…END to hold. */
const simple = fc.oneof(
  expression().map((e) => `SELECT ${e} AS v`),
  expression().map((e) => `PRINT ${e}`),
  fc.constant("SET NOCOUNT ON"),
  enable,
  fc
    .tuple(name, fc.array(fc.tuple(fc.option(parameterName, { nil: undefined }), literal), { maxLength: 3 }))
    .map(([n, args]) => {
      // A named argument can't be followed by a positional one (119): names last.
      const sorted = [...args].sort((a, b) => Number(a[0] !== undefined) - Number(b[0] !== undefined));
      return `EXEC ${n} ${sorted.map(([p, v]) => (p !== undefined ? `${p} = ${v}` : v)).join(", ")}`.trimEnd();
    }),
  fc.constant("EXEC @r = p;2 @x = @y OUTPUT, @z = DEFAULT"),
  fc.constant("EXEC ('SELECT 1' + @s)"),
);

/** IF, BEGIN…END, DECLARE, EXEC, PRINT and ENABLE / DISABLE TRIGGER statements. */
export const proceduralStatement = (): fc.Arbitrary<string> =>
  fc.oneof(
    simple,
    fc
      .tuple(condition(), simple, fc.option(simple, { nil: undefined }))
      .map(([c, t, e]) => (e === undefined ? `IF ${c} ${t}` : `IF ${c} ${t} ELSE ${e}`)),
    fc.tuple(condition(), simple, simple).map(([c, t, e]) => `IF ${c} BEGIN ${t}; ${e} END ELSE IF ${c} ${t}`),
    fc.array(simple, { minLength: 1, maxLength: 3 }).map((list) => `BEGIN ${list.join("; ")} END`),
    fc
      .uniqueArray(parameterName, { minLength: 1, maxLength: 3 })
      .chain((names) =>
        fc.tuple(
          ...names.map((n) =>
            fc
              .tuple(type, fc.option(expression(), { nil: undefined }))
              .map(([t, v]) => `${n} ${t}${v !== undefined ? ` = ${v}` : ""}`),
          ),
        ),
      )
      .map((vars) => `DECLARE ${vars.join(", ")}`),
    fc.constant("DECLARE @t TABLE (a int PRIMARY KEY, b int DEFAULT 1)"),
  );
