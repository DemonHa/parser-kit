// Generated SQLite DDL text for the property test (R1): CREATE TABLE, CREATE
// INDEX, CREATE VIRTUAL TABLE, ALTER TABLE and DROP statements, valid by
// construction (the grammar's checks never fire: DEFAULTs in parentheses are
// constants, a generated column never stands alone or takes a DEFAULT, a
// column names at most one referenced column, no STRICT or WITHOUT ROWID), with
// names in every quote style and as fallback keywords.

import fc from "fast-check";
import { expression } from "./arbitraries";

const names = fc.constantFrom(
  "a",
  "b2",
  "_x",
  "abort",
  "key",
  "replace",
  "temp",
  '"order"',
  "[left]",
  "`a``b`",
  "'s'",
  '"1x"',
);
const objectName = fc.oneof(
  names,
  names.map((n) => `main.${n}`),
);
const typeName = fc.constantFrom(
  "",
  " int",
  " INTEGER",
  " text",
  " varchar(255)",
  " decimal(10, -2)",
  " unsigned big int",
  ' "weird type" (1, 2)',
  " int generated always",
);
const conflict = fc.constantFrom("", " on conflict rollback", " on conflict ignore", " ON CONFLICT REPLACE");
const value = expression();
// `IN table` (SQLite looks the table up) and a call with FILTER are no constants: a DEFAULT leaves them out.
const constant = expression({ constants: true }).filter((e) => !/\bIN (?!\()/i.test(e) && !/\bFILTER\b/i.test(e));
const literal = fc.constantFrom("1", "-1", "+2.5", "'x'", "x'0a'", "null", "current_timestamp", "abc", '"q"', "true");
const refs = fc
  .tuple(
    names,
    fc.constantFrom("", "(id)"),
    fc.array(fc.constantFrom(" on delete cascade", " on update set null", " on insert no action", " match full"), {
      maxLength: 3,
    }),
  )
  .map(([table, cols, args]) => `references ${table}${cols}${args.join("")}`);

/** A column constraint other than GENERATED: `generated` is added on its own. */
const columnConstraint = fc.oneof(
  conflict.map((c) => `not null${c}`),
  conflict.map((c) => `null${c}`),
  conflict.map((c) => `unique${c}`),
  value.map((e) => `check (${e})`),
  literal.map((l) => `default ${l}`),
  constant.map((e) => `default (${e})`),
  fc.constantFrom("collate nocase", "collate 'binary'"),
  refs,
  fc.constantFrom("deferrable initially deferred", "not deferrable"),
  names.map((n) => `constraint ${n}`),
);

const column = (index: number, generated: boolean) =>
  fc
    .tuple(typeName, fc.array(columnConstraint, { maxLength: 3 }), value, fc.constantFrom("", " stored", " virtual"))
    .map(([type, constraints, gen, storage]) => {
      const kept = generated ? constraints.filter((c) => !c.startsWith("default")) : constraints;
      const parts = [`c${index}${type}`, ...kept];
      if (generated) parts.push(`as (${gen})${storage}`);
      return parts.join(" ");
    });

const tableConstraint = fc.oneof(
  fc.constantFrom("unique (c0)", "primary key (c0 desc)", "unique (c0 collate nocase, c1)"),
  value.map((e) => `check (${e})`),
  fc.constantFrom(
    "foreign key (c0) references u(id) on delete restrict deferrable",
    "foreign key (c0, c1) references u",
  ),
  names.map((n) => `constraint ${n}`),
);

const createTable = fc
  .tuple(
    fc.constantFrom("create table", "CREATE TEMP TABLE", "create temporary table if not exists"),
    objectName,
    fc.integer({ min: 2, max: 4 }),
    fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
    fc.array(fc.tuple(tableConstraint, fc.boolean()), { maxLength: 3 }),
  )
  .chain(([head, name, n, gens, constraints]) =>
    fc.tuple(...Array.from({ length: n }, (_, i) => column(i, i > 0 && gens[i]!))).map((columns) => {
      const rest = constraints.map(([c, comma], i) => `${i === 0 || comma ? ", " : " "}${c}`).join("");
      return `${head} ${name}(${columns.join(", ")}${rest})`;
    }),
  );

const createIndex = fc
  .tuple(
    fc.constantFrom("create index", "create unique index if not exists"),
    objectName,
    names,
    fc.array(fc.tuple(value, fc.constantFrom("", " asc", " DESC")), { minLength: 1, maxLength: 3 }),
    fc.option(value),
  )
  .map(
    ([head, name, table, cols, where]) =>
      `${head} ${name} on ${table}(${cols.map(([e, d]) => `${e}${d}`).join(", ")})${where === null ? "" : ` where ${where}`}`,
  );

const createVirtual = fc
  .tuple(objectName, names, fc.constantFrom("", "()", "(a, b)", "(a b c, (d, e), 'f' g)", "(,)", "(x /* y */ z)"))
  .map(([name, module, args]) => `create virtual table ${name} using ${module}${args}`);

const alter = fc
  .tuple(objectName, names, names)
  .chain(([table, a, b]) =>
    fc.constantFrom(
      `alter table ${table} rename to ${b}`,
      `alter table ${table} rename column ${a} to ${b}`,
      `alter table ${table} add column ${a} int not null default 0`,
      `alter table ${table} add ${a}`,
      `alter table ${table} drop column ${a}`,
      `alter table ${table} drop constraint ${a}`,
      `alter table ${table} alter column ${a} drop not null`,
      `alter table ${table} alter ${a} set not null on conflict fail`,
      `alter table ${table} add constraint ${a} check (${b} > 0)`,
      `alter table ${table} add check (1)`,
    ),
  );

const drop = fc
  .tuple(fc.constantFrom("drop table", "drop index if exists"), objectName)
  .map(([head, name]) => `${head} ${name}`);

/** One generated DDL statement. */
export const ddlStatement = (): fc.Arbitrary<string> =>
  fc.oneof(
    { weight: 5, arbitrary: createTable },
    { weight: 2, arbitrary: createIndex },
    { weight: 1, arbitrary: createVirtual },
    { weight: 2, arbitrary: alter },
    { weight: 1, arbitrary: drop },
  );
