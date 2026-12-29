// The MySQL statement printer's `session` family: SET, USE, LOCK and UNLOCK,
// transactions and XA, PREPARE, EXECUTE and DEALLOCATE, SHOW, DESCRIBE and
// EXPLAIN. Built per mode set; EXPLAIN's statement prints through the other
// families.
//
// Spellings are printed as the tree keeps them, so a statement and its printed
// form digest alike. Names are always backticked, except a `@@` system
// variable's plain parts (bare, as M3 prints them), a character set and an
// EXPLAIN format name (bare when plain and no reserved word). A SET value
// prints at the expression grammar's top level: `SET @a = b = c` is
// `@a = (b = c)` and prints back as written.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { type DefineFamily, defineFamily as defineAnyFamily } from "../../shared/print/registry";
import type { Expr } from "../grammar";
import { NEVER_NAMES } from "../keywords";
import type { Limit } from "../select";
import type {
  LockedTable,
  SetItem,
  Show,
  ShowFilter,
  ShowFrom,
  SystemVariable,
  TransactionCharacteristic,
  User,
  Xid,
} from "../session";
import type { Stmt } from "../tables";
import { atParts, PLAIN, printUser, SET_SCOPES } from "./names";

const defineFamily = defineAnyFamily as DefineFamily<Stmt>;
const kw = (word: string) => word.toUpperCase();

/** What the family needs from the mode set's other printers. */
export interface SessionPrintBase {
  expr: (e: Expr) => Doc;
  str: (value: string) => string;
  name: (name: string) => string;
  charset: (name: string) => string;
  limitValue: (e: Expr) => Doc;
}

export const sessionFamily = (base: SessionPrintBase) => {
  const { expr, str, name } = base;
  const qualified = (parts: readonly string[]) => parts.map(name).join(".");
  const words = (...list: (string | false | undefined)[]) => list.filter((w): w is string => !!w).join(" ");

  const systemVariable = (v: SystemVariable): string => {
    if (v.at) {
      const parts = atParts(v.name, v.scope === undefined, SET_SCOPES);
      return `@@${v.scope === undefined ? "" : `${v.scope}.`}${parts}`;
    }
    return `${v.scope === undefined ? "" : `${kw(v.scope)} `}${qualified(v.name)}`;
  };

  const setItem = (item: SetItem): Doc => {
    switch (item.kind) {
      case "setNames":
        if (item.charset === undefined) return "NAMES DEFAULT";
        return words(
          "NAMES",
          base.charset(item.charset),
          item.collate !== undefined && "COLLATE",
          item.collate !== undefined && base.charset(item.collate),
        );
      case "setCharset":
        return `CHARACTER SET ${item.charset === undefined ? "DEFAULT" : base.charset(item.charset)}`;
      case "setVariable": {
        const target = item.target.kind === "userVar" ? expr(item.target) : systemVariable(item.target);
        const v = item.value;
        const value = v.kind === "default" ? "DEFAULT" : v.kind === "setWord" ? kw(v.word) : expr(v);
        return group([target, item.assign === ":=" ? " :=" : " =", indent([line, value])]);
      }
    }
  };

  const characteristic = (c: TransactionCharacteristic): string =>
    c.kind === "isolation" ? `ISOLATION LEVEL ${kw(c.level)}` : kw(c.mode);

  const lockedTable = (t: LockedTable): string =>
    words(
      qualified(t.name),
      t.alias !== undefined && (t.alias.as ? `AS ${name(t.alias.name)}` : name(t.alias.name)),
      kw(t.lock),
    );

  const xid = (x: Xid): Doc =>
    commaList([
      expr(x.gtrid),
      ...(x.bqual === undefined ? [] : [expr(x.bqual)]),
      ...(x.formatId === undefined ? [] : [expr(x.formatId)]),
    ]);

  const user = (u: User): string => printUser(u, str);

  const limit = (l: Limit | undefined): Doc[] =>
    l === undefined
      ? []
      : [
          l.comma
            ? ["LIMIT ", base.limitValue(l.offset!), ", ", base.limitValue(l.count)]
            : [
                "LIMIT ",
                base.limitValue(l.count),
                l.offset === undefined ? "" : [" OFFSET ", base.limitValue(l.offset)],
              ],
        ];
  const from = (f: ShowFrom | undefined): Doc[] => (f === undefined ? [] : [`${kw(f.keyword)} ${name(f.name)}`]);
  const filter = (f: ShowFilter | undefined): Doc[] =>
    f === undefined
      ? []
      : [f.kind === "like" ? `LIKE ${str(f.pattern)}` : group(["WHERE", indent([line, expr(f.expr)])])];
  const clauses = (head: string, rest: Doc[]): Doc =>
    rest.length === 0 ? head : group([head, indent([line, join(line, rest)])]);

  const show = (s: Show): Doc => {
    switch (s.show) {
      case "databases":
        return clauses("SHOW DATABASES", filter(s.filter));
      case "tables":
        return clauses(`SHOW ${words(s.extended && "EXTENDED", s.full && "FULL", "TABLES")}`, [
          ...from(s.from),
          ...filter(s.filter),
        ]);
      case "tableStatus":
      case "openTables":
      case "events": {
        const head = s.show === "tableStatus" ? "TABLE STATUS" : s.show === "openTables" ? "OPEN TABLES" : "EVENTS";
        return clauses(`SHOW ${head}`, [...from(s.from), ...filter(s.filter)]);
      }
      case "triggers":
        return clauses(`SHOW ${words(s.full && "FULL", "TRIGGERS")}`, [...from(s.from), ...filter(s.filter)]);
      case "columns":
        return clauses(`SHOW ${words(s.extended && "EXTENDED", s.full && "FULL", "COLUMNS")}`, [
          `${kw(s.table.keyword)} ${qualified(s.table.name)}`,
          ...from(s.from),
          ...filter(s.filter),
        ]);
      case "index":
        return clauses(`SHOW ${words(s.extended && "EXTENDED", kw(s.keyword))}`, [
          `${kw(s.table.keyword)} ${qualified(s.table.name)}`,
          ...from(s.from),
          ...(s.where === undefined ? [] : [group(["WHERE", indent([line, expr(s.where)])])]),
        ]);
      case "create":
        return `SHOW CREATE ${kw(s.object)} ${qualified(s.name)}`;
      case "createDatabase":
        return `SHOW CREATE DATABASE ${s.ifNotExists ? "IF NOT EXISTS " : ""}${name(s.name)}`;
      case "createUser":
        return `SHOW CREATE USER ${user(s.user)}`;
      case "variables":
      case "status":
        return clauses(`SHOW ${words(s.scope !== undefined && kw(s.scope), kw(s.show))}`, filter(s.filter));
      case "processlist":
        return s.full ? "SHOW FULL PROCESSLIST" : "SHOW PROCESSLIST";
      case "warnings":
      case "errors":
        return clauses(`SHOW ${kw(s.show)}`, limit(s.limit));
      case "count":
        return `SHOW COUNT(*) ${kw(s.what)}`;
      case "engines":
        return s.storage ? "SHOW STORAGE ENGINES" : "SHOW ENGINES";
      case "engine": {
        const engine = s.engine === "all" ? "ALL" : s.engine.string ? str(s.engine.name) : name(s.engine.name);
        return `SHOW ENGINE ${engine} ${kw(s.what)}`;
      }
      case "charset":
        return clauses("SHOW CHARACTER SET", filter(s.filter));
      case "collation":
        return clauses("SHOW COLLATION", filter(s.filter));
      case "grants":
        if (s.user === undefined) return "SHOW GRANTS";
        return clauses(
          `SHOW GRANTS FOR ${user(s.user)}`,
          s.using === undefined ? [] : [["USING ", commaList(s.using.map(user))]],
        );
      case "routineStatus":
        return clauses(`SHOW ${kw(s.routine)} STATUS`, filter(s.filter));
      case "routineCode":
        return `SHOW ${kw(s.routine)} CODE ${qualified(s.name)}`;
      case "profile":
        return clauses("SHOW PROFILE", [
          ...(s.types.length === 0 ? [] : [commaList(s.types.map(kw))]),
          ...(s.forQuery === undefined ? [] : [`FOR QUERY ${s.forQuery}`]),
          ...limit(s.limit),
        ]);
      case "binlogEvents":
        return clauses(s.relay ? "SHOW RELAYLOG EVENTS" : "SHOW BINLOG EVENTS", [
          ...(s.log === undefined ? [] : [`IN ${str(s.log)}`]),
          ...(s.from === undefined ? [] : [`FROM ${s.from}`]),
          ...limit(s.limit),
          ...(s.channel === undefined ? [] : [`FOR CHANNEL ${str(s.channel)}`]),
        ]);
      case "replicaStatus":
        return clauses(
          `SHOW ${s.slave ? "SLAVE" : "REPLICA"} STATUS`,
          s.channel === undefined ? [] : [`FOR CHANNEL ${str(s.channel)}`],
        );
      case "privileges":
        return "SHOW PRIVILEGES";
      case "plugins":
        return "SHOW PLUGINS";
      case "profiles":
        return "SHOW PROFILES";
      case "binaryLogs":
        return "SHOW BINARY LOGS";
      case "masterLogs":
        return "SHOW MASTER LOGS";
      case "replicas":
        return "SHOW REPLICAS";
      case "slaveHosts":
        return "SHOW SLAVE HOSTS";
      case "masterStatus":
        return "SHOW MASTER STATUS";
      case "binaryLogStatus":
        return "SHOW BINARY LOG STATUS";
    }
  };

  /** An EXPLAIN format: a string stays a string; a name bare where it reads back as one, else backticked. */
  const format = (f: { value: string; string?: true }) =>
    f.string ? str(f.value) : PLAIN.test(f.value) && !NEVER_NAMES.has(f.value.toUpperCase()) ? f.value : name(f.value);

  const family = defineFamily(
    "session",
    {
      set: (s) => group(["SET", indent([line, commaList(s.items.map(setItem))])]),
      setTransaction: (s) =>
        group([
          `SET ${s.scope === undefined ? "" : `${kw(s.scope)} `}TRANSACTION`,
          indent([line, commaList(s.characteristics.map(characteristic))]),
        ]),
      setPassword: (s) =>
        group([
          `SET PASSWORD${s.for === undefined ? "" : ` FOR ${user(s.for)}`}`,
          s.value.kind === "random" ? " TO RANDOM" : ` ${s.value.assign ?? "="} ${str(s.value.password.value)}`,
          s.replace === undefined ? "" : indent([line, `REPLACE ${str(s.replace.value)}`]),
          s.retain ? indent([line, "RETAIN CURRENT PASSWORD"]) : "",
        ]),
      setRole: (s) =>
        group([
          "SET ROLE",
          indent([
            line,
            typeof s.roles === "string"
              ? kw(s.roles)
              : Array.isArray(s.roles)
                ? commaList(s.roles.map(user))
                : [
                    s.roles.all && "ALL",
                    s.roles.except === undefined ? "" : [" EXCEPT ", commaList(s.roles.except.map(user))],
                  ],
          ]),
        ]),
      setDefaultRole: (s) =>
        group([
          "SET DEFAULT ROLE",
          indent([line, typeof s.roles === "string" ? kw(s.roles) : commaList(s.roles.map(user))]),
          indent([line, "TO ", commaList(s.to.map(user))]),
        ]),
      setResourceGroup: (s) =>
        `SET RESOURCE GROUP ${name(s.name)}${
          s.threads === undefined
            ? ""
            : ` FOR ${s.threads.map((t, i) => `${i === 0 ? "" : t.comma ? ", " : " "}${t.id}`).join("")}`
        }`,
      use: (s) => `USE ${name(s.database)}`,
      lockTables: (s) => group([`LOCK ${kw(s.keyword)}`, indent([line, commaList(s.tables.map(lockedTable))])]),
      lockInstance: () => "LOCK INSTANCE FOR BACKUP",
      unlock: (s) => `UNLOCK ${kw(s.what)}`,
      startTransaction: (s) =>
        s.characteristics.length === 0
          ? "START TRANSACTION"
          : group(["START TRANSACTION", indent([line, commaList(s.characteristics.map(kw))])]),
      begin: (s) => (s.work ? "BEGIN WORK" : "BEGIN"),
      commit: (s) => endTransaction(s),
      rollback: (s) => endTransaction(s),
      rollbackTo: (s) => words("ROLLBACK", s.work && "WORK", "TO", s.savepoint && "SAVEPOINT", name(s.name)),
      savepoint: (s) => `SAVEPOINT ${name(s.name)}`,
      releaseSavepoint: (s) => `RELEASE SAVEPOINT ${name(s.name)}`,
      xa: (s) => group([`XA ${kw(s.action)} `, xid(s.xid), s.option === undefined ? "" : ` ${kw(s.option)}`]),
      xaRecover: (s) => (s.convertXid ? "XA RECOVER CONVERT XID" : "XA RECOVER"),
      prepare: (s) => [
        `PREPARE ${name(s.name)} FROM `,
        s.source.kind === "string" ? str(s.source.value) : expr(s.source),
      ],
      execute: (s) =>
        s.using === undefined
          ? `EXECUTE ${name(s.name)}`
          : group([`EXECUTE ${name(s.name)} USING`, indent([line, commaList(s.using.map(expr))])]),
      deallocatePrepare: (s) => `${kw(s.keyword)} PREPARE ${name(s.name)}`,
      show,
      describe: (s) => [
        kw(s.keyword),
        " ",
        qualified(s.table),
        s.column === undefined ? "" : [" ", s.column.kind === "name" ? name(s.column.name) : expr(s.column.value)],
      ],
      explain: (s, print) => {
        const head = words(
          kw(s.keyword),
          s.analyze && "ANALYZE",
          s.format !== undefined && `FORMAT = ${format(s.format)}`,
        );
        const into = s.into === undefined ? [] : [["INTO ", expr(s.into)]];
        const t = s.target;
        const rest: Doc[] =
          t.kind === "forConnection"
            ? [...into, ["FOR CONNECTION ", expr(t.id)]]
            : [...into, ...(s.schema === undefined ? [] : [`FOR SCHEMA ${name(s.schema)}`]), print(t)];
        return group([head, indent([line, join(line, rest)])]);
      },
    },
    [],
  );

  function endTransaction(s: Extract<Stmt, { kind: "commit" | "rollback" }>): string {
    return words(
      kw(s.kind),
      s.work && "WORK",
      s.chain !== undefined && (s.chain ? "AND CHAIN" : "AND NO CHAIN"),
      s.release !== undefined && (s.release ? "RELEASE" : "NO RELEASE"),
    );
  }

  return { family };
};
