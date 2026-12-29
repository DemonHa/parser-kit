// Generated CREATE TABLE, ALTER TABLE and CREATE INDEX text for R1
// (property.test.ts) and cross-mode.test.ts: every column attribute in the
// head order the servers take, free-list attributes in any order, the
// constraints, inline indexes, storage and options, with T3a's generated
// expressions as defaults, computed columns and conditions. Names include the
// ones a bare spelling would misread. Nothing here is `"…"`, so the text reads
// the same under both QUOTED_IDENTIFIER settings.

import fc from "fast-check";
import { condition, expression } from "./arbitraries";

const pick = <T>(...values: T[]) => fc.constantFrom(...values);
const maybe = (arb: fc.Arbitrary<string>) => fc.option(arb, { nil: "" });
const spaced = (...parts: string[]) => parts.filter((p) => p !== "").join(" ");

const tableName = pick("t", "dbo.t", "db..t", ".t", "#t", "##t", "[select]", "[a b]", "sparse", "period", "[1e3]");
const columnName = pick("a", "b", "[from]", "sparse", "hidden", "persisted", "period", "[index]", "[x]]y]", "[a.b]");
const constraintName = pick("c", "pk", "[primary]", "period", "[a b]");
const type = pick(
  "int",
  "bigint",
  "nvarchar(max)",
  "varbinary(MAX)",
  "decimal(10, 2)",
  "datetime2(3)",
  "dbo.MyType",
  "national character varying(20)",
  "xml(DOCUMENT dbo.s)",
  "sparse",
);
const storage = pick("[PRIMARY]", "fg", "[default]", "ps(a)", "[a b](a)");
const scalar = expression();
const cond = condition();

/** A filtered index's WHERE: comparisons, IS [NOT] NULL and IN, joined by AND (the servers take nothing else). */
const filterPredicate = fc.oneof(
  fc.tuple(scalar, pick("=", "<>", "<", ">=", "!>"), scalar).map(([l, o, r]) => `(${l}) ${o} (${r})`),
  fc.tuple(scalar, pick("IS NULL", "IS NOT NULL")).map(([e, i]) => `(${e}) ${i}`),
  fc.tuple(scalar, fc.array(scalar, { minLength: 1, maxLength: 3 })).map(([e, l]) => `(${e}) IN (${l.join(", ")})`),
);
const filter = fc
  .array(fc.tuple(filterPredicate, fc.boolean()), { minLength: 1, maxLength: 3 })
  .map((ps) => ps.map(([p, paren]) => (paren ? `(${p})` : p)).join(" AND "));

const indexOption = pick(
  "FILLFACTOR = 80",
  "PAD_INDEX = ON",
  "IGNORE_DUP_KEY = OFF",
  "DATA_COMPRESSION = PAGE ON PARTITIONS (1, 2 TO 3)",
  "MAXDOP = 2",
  "MAX_DURATION = 5 MINUTES",
  "ONLINE = ON (WAIT_AT_LOW_PRIORITY (MAX_DURATION = 1 MINUTES, ABORT_AFTER_WAIT = SELF))",
);
const withList = fc.array(indexOption, { minLength: 1, maxLength: 3 }).map((o) => `WITH (${o.join(", ")})`);
/** The legacy form, without parentheses, differs by place: a key takes FILLFACTOR alone, an inline index none. */
const withKey = maybe(fc.oneof(withList, fc.constant("WITH FILLFACTOR = 70")));
const withInline = maybe(withList);
const withCreateIndex = maybe(fc.oneof(withList, pick("WITH FILLFACTOR = 70", "WITH PAD_INDEX, FILLFACTOR = 90")));
const onStorage = maybe(storage.map((s) => `ON ${s}`));
const columnList = fc
  .array(fc.tuple(columnName, pick("", "ASC", "DESC")), { minLength: 1, maxLength: 3 })
  .map((cols) => `(${cols.map(([c, o]) => spaced(c, o)).join(", ")})`);
const nameList = fc.array(columnName, { minLength: 1, maxLength: 3 }).map((cols) => `(${cols.join(", ")})`);
const named = maybe(constraintName.map((n) => `CONSTRAINT ${n}`));

/** A constraint; `table` when it stands in the item list. */
const constraint = (table: boolean) =>
  fc.oneof(
    fc
      .tuple(
        named,
        pick("PRIMARY KEY", "UNIQUE"),
        pick("", "CLUSTERED", "NONCLUSTERED", "NONCLUSTERED HASH"),
        table ? columnList : maybe(columnList),
        withKey,
        onStorage,
      )
      .map((p) => spaced(...p)),
    fc
      .tuple(
        named,
        table ? nameList.map((c) => `FOREIGN KEY ${c}`) : pick("", "FOREIGN KEY"),
        tableName.map((t) => `REFERENCES ${t}`),
        maybe(nameList),
        // Each action at most once (twice is 156).
        fc.uniqueArray(fc.tuple(pick("DELETE", "UPDATE"), pick("NO ACTION", "CASCADE", "SET NULL", "SET DEFAULT")), {
          maxLength: 2,
          selector: ([on]) => on,
        }),
        pick("", "NOT FOR REPLICATION"),
      )
      .map(([n, fk, ref, cols, actions, nfr]) =>
        spaced(n, fk, ref, cols, ...actions.map(([on, a]) => `ON ${on} ${a}`), nfr),
      ),
    fc.tuple(named, pick("", "NOT FOR REPLICATION"), cond).map(([n, nfr, c]) => spaced(n, "CHECK", nfr, `(${c})`)),
  );

/** The attribute head after a type: FILESTREAM only after `(max)`, GENERATED never after it nor after SPARSE. */
const headFor = (type: string) =>
  fc
    .tuple(
      maybe(pick("COLLATE Latin1_General_BIN", "COLLATE SQL_Latin1_General_CP1_CI_AS")),
      pick("", "SPARSE"),
      /\(max\)/i.test(type) ? pick("", "FILESTREAM") : fc.constant(""),
      pick(
        "",
        "MASKED WITH (FUNCTION = 'default()')",
        "ENCRYPTED WITH (COLUMN_ENCRYPTION_KEY = cek, ENCRYPTION_TYPE = RANDOMIZED, ALGORITHM = N'x')",
        "GENERATED ALWAYS AS ROW START HIDDEN",
      ),
    )
    .map(([c, s, f, last]) => {
      const generated = last.startsWith("GENERATED") && (s !== "" || f !== "" || /\(max\)/i.test(type));
      const encrypted = last.startsWith("ENCRYPTED") && f !== "";
      return spaced(c, s, f, generated || encrypted ? "" : last);
    });

const freeAttribute = fc.oneof(
  pick("NULL", "NOT NULL", "ROWGUIDCOL", "IDENTITY", "IDENTITY(1, 1)", "IDENTITY(-5, 2) NOT FOR REPLICATION"),
  named.map((n) => spaced(n, "NOT NULL")),
  fc.tuple(named, scalar).map(([n, e]) => spaced(n, `DEFAULT ${e}`)),
  constraint(false),
  fc
    .tuple(pick("ix", "hash", "[index]"), pick("", "NONCLUSTERED"), withInline, onStorage)
    .map(([n, c, w, o]) => spaced(`INDEX ${n}`, c, w, o)),
);

const column = fc
  .tuple(columnName, type)
  .chain(([n, t]) =>
    fc.tuple(headFor(t), fc.array(freeAttribute, { maxLength: 3 })).map(([h, free]) => spaced(n, t, h, ...free)),
  );
const computed = fc
  .tuple(columnName, scalar, pick("", "PERSISTED", "PERSISTED NOT NULL"), fc.array(constraint(false), { maxLength: 1 }))
  .map(([n, e, p, c]) => spaced(n, `AS ${e}`, p, ...c));

const inlineIndex = fc.oneof(
  fc
    .tuple(
      pick("ix", "hash", "[index]"),
      pick("", "UNIQUE", "UNIQUE CLUSTERED", "NONCLUSTERED", "NONCLUSTERED HASH"),
      columnList,
      maybe(nameList.map((c) => `INCLUDE ${c}`)),
      maybe(filter.map((c) => `WHERE ${c}`)),
      withInline,
      onStorage,
    )
    .map((p) => spaced(`INDEX ${p[0]}`, ...p.slice(1))),
  fc
    .tuple(pick("ix", "cs"), pick("CLUSTERED COLUMNSTORE", "NONCLUSTERED COLUMNSTORE"))
    .map(([n, c]) => `INDEX ${n} ${c}`),
);

const item = fc.oneof(
  { weight: 4, arbitrary: column },
  computed,
  constraint(true),
  inlineIndex,
  pick("PERIOD FOR SYSTEM_TIME (s, e)", "timestamp"),
);

const tableOption = pick(
  "DATA_COMPRESSION = ROW",
  "DATA_COMPRESSION = PAGE ON PARTITIONS (1 TO 2)",
  "MEMORY_OPTIMIZED = ON",
  "DURABILITY = SCHEMA_ONLY",
  "SYSTEM_VERSIONING = ON (HISTORY_TABLE = dbo.h, HISTORY_RETENTION_PERIOD = 6 MONTHS)",
  "LEDGER = ON (APPEND_ONLY = ON)",
);

const createTable = fc
  .tuple(
    tableName,
    column,
    fc.array(item, { maxLength: 4 }),
    onStorage,
    maybe(pick("TEXTIMAGE_ON [PRIMARY]", "FILESTREAM_ON fs", "TEXTIMAGE_ON fg FILESTREAM_ON [default]")),
    maybe(
      fc
        .uniqueArray(tableOption, { minLength: 1, maxLength: 2, selector: (o) => o.split(" ")[0] })
        .map((o) => `WITH (${o.join(", ")})`),
    ),
  )
  .map(([n, first, rest, on, tail, w]) => spaced(`CREATE TABLE ${n} (${[first, ...rest].join(", ")})`, on, tail, w));

const createIndex = fc
  .tuple(
    pick("", "UNIQUE", "UNIQUE CLUSTERED", "NONCLUSTERED"),
    pick("ix", "#ix", "[a b]"),
    tableName,
    columnList,
    maybe(nameList.map((c) => `INCLUDE ${c}`)),
    maybe(filter.map((c) => `WHERE ${c}`)),
    withCreateIndex,
    onStorage,
  )
  .map(([u, n, t, cols, inc, w, opts, on]) => spaced("CREATE", u, `INDEX ${n} ON ${t} ${cols}`, inc, w, opts, on));

const dropItem = fc.oneof(
  fc
    .tuple(pick("", "IF EXISTS"), fc.array(columnName, { minLength: 1, maxLength: 2 }))
    .map(([e, c]) => spaced("COLUMN", e, c.join(", "))),
  fc
    .tuple(
      pick("", "IF EXISTS"),
      constraintName,
      maybe(pick("WITH (ONLINE = OFF, MOVE TO ps(a))", "WITH (MAXDOP = 1)")),
    )
    .map(([e, c, w]) => spaced("CONSTRAINT", e, c, w)),
  pick("PERIOD FOR SYSTEM_TIME"),
);

const alterTable = fc
  .tuple(
    tableName,
    fc.oneof(
      fc
        .tuple(
          pick("", "WITH CHECK", "WITH NOCHECK"),
          fc.array(fc.oneof(column, computed, constraint(true)), { minLength: 1, maxLength: 3 }),
        )
        .map(([w, items]) => spaced(w, `ADD ${items.join(", ")}`)),
      fc
        .tuple(named, scalar, columnName, pick("", "WITH VALUES"))
        .map(([n, e, c, v]) => spaced("ADD", n, `DEFAULT ${e} FOR ${c}`, v)),
      fc
        .tuple(pick("", "WITH CHECK"), pick("CHECK", "NOCHECK"), pick("ALL", "c", "c, pk"))
        .map(([w, c, n]) => spaced(w, `${c} CONSTRAINT ${n}`)),
      fc
        .tuple(columnName, type, pick("", "NULL", "NOT NULL"), pick("", "WITH (ONLINE = ON)"))
        .chain(([c, t, n, w]) => headFor(t).map((h) => spaced(`ALTER COLUMN ${c} ${t}`, h, n, w))),
      fc
        .tuple(
          columnName,
          pick("ADD", "DROP"),
          pick("ROWGUIDCOL", "PERSISTED", "NOT FOR REPLICATION", "SPARSE", "HIDDEN", "MASKED"),
        )
        // ADD MASKED names its function.
        .map(
          ([c, a, p]) =>
            `ALTER COLUMN ${c} ${a} ${p}${a === "ADD" && p === "MASKED" ? " WITH (FUNCTION = 'default()')" : ""}`,
        ),
      fc.array(dropItem, { minLength: 1, maxLength: 3 }).map((items) => `DROP ${items.join(", ")}`),
      fc.tuple(pick("ENABLE", "DISABLE"), pick("ALL", "tr", "tr, [a b]")).map(([e, n]) => `${e} TRIGGER ${n}`),
      pick("ENABLE CHANGE_TRACKING WITH (TRACK_COLUMNS_UPDATED = ON)", "DISABLE CHANGE_TRACKING"),
      pick("SET (LOCK_ESCALATION = AUTO)", "SET (SYSTEM_VERSIONING = OFF)"),
    ),
  )
  .map(([t, action]) => `ALTER TABLE ${t} ${action}`);

/** One or two table statements, with no `;` between them. */
export const table = (): fc.Arbitrary<string> =>
  fc.array(fc.oneof(createTable, createIndex, alterTable), { minLength: 1, maxLength: 2 }).map((s) => s.join(" "));
