// The SQLite session and maintenance printer: PRAGMA, transactions and
// savepoints, ATTACH, DETACH, VACUUM, ANALYZE, REINDEX and EXPLAIN.
// Unexported until the dialect ships.
//
// Keywords print upper case and spellings as written (`=`, `==` or `(…)`, a
// PRAGMA number's sign, COMMIT or END, TRANSACTION, SAVEPOINT, DATABASE, a
// BEGIN mode); names keep their quotes, and a name with none prints bare
// where its slot takes the word on both engines (names.ts), double-quoted
// elsewhere. ATTACH's and DETACH's first expression is parenthesised when it
// would start with a bare `database`, which SQLite would read as the
// optional DATABASE keyword. A built tree the grammar would refuse or read
// otherwise throws NotPrintableError.

import type { Doc } from "@parser-kit/core/print";
import { NotPrintableError } from "../../shared/print/errors";
import type { Expr, QualifiedName, Statement } from "../grammar";
import type { NamePosition } from "../keywords";
import type { PragmaValue, SessionStmt } from "../session";
import type { Name } from "../tables";
import { nameIn } from "./names";

/** What the main printer lends: an expression as a doc and as one line, and any statement. */
export interface SessionDocs {
  expr(e: Expr): Doc;
  /** An expression on one line, as `expr` prints it. */
  exprText(e: Expr): string;
  statement(s: Statement): Doc;
}

const name = (n: Name, position: NamePosition = "column"): string => nameIn(n.name, n.quote, position);

/** `nm [. nm]`. */
const fullname = (q: QualifiedName): string => {
  if (q.parts.length === 0 || q.parts.length > 2) throw new NotPrintableError(`a name of ${q.parts.length} parts`);
  return q.parts.map((part, i) => nameIn(part, q.quotes?.[i], "column")).join(".");
};

/** One INTEGER or FLOAT token, as SQLite's tokenizer reads it (no digit separator: that is a QNUMBER). */
const NUMBER = /^(?:0[xX][0-9A-Fa-f]+|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$/;

const pragmaValue = (v: PragmaValue): string => {
  switch (v.kind) {
    case "pragmaName":
      return name(v.name, "pragma_value");
    case "pragmaNumber":
      if (!NUMBER.test(v.raw)) throw new NotPrintableError(`a PRAGMA number ${JSON.stringify(v.raw)}`);
      return `${v.sign ?? ""}${v.raw}`;
    default: {
      const never: never = v;
      throw new NotPrintableError((never as { kind: string }).kind);
    }
  }
};

/** `[TRANSACTION [nm]]`: a name only after TRANSACTION. */
const transOpt = (s: { transaction?: true; name?: Name }): string => {
  if (s.name !== undefined && !s.transaction) throw new NotPrintableError("a transaction name without TRANSACTION");
  return `${s.transaction ? " TRANSACTION" : ""}${s.name === undefined ? "" : ` ${name(s.name)}`}`;
};

/** `[SAVEPOINT] nm`: with no SAVEPOINT, the name in the slot that refuses that word. */
const savepointName = (s: { savepoint?: true; name: Name }): string =>
  s.savepoint ? `SAVEPOINT ${name(s.name)}` : name(s.name, "release");

/** A word that would be read as DATABASE: `database` bare, followed by no name character. */
const DATABASE_FIRST = /^database(?![0-9A-Za-z_$\u0080-\uffff])/i;

export const buildSessionPrinter = (docs: SessionDocs) => {
  /** ATTACH's or DETACH's first expression: parenthesised when DATABASE isn't printed and it starts with `database`. */
  const first = (e: Expr, database: true | undefined): Doc =>
    !database && DATABASE_FIRST.test(docs.exprText(e)) ? ["(", docs.expr(e), ")"] : docs.expr(e);

  return (s: SessionStmt): Doc => {
    switch (s.kind) {
      case "pragma": {
        const head = `PRAGMA ${fullname(s.name)}`;
        if (s.value === undefined) {
          if (s.form !== undefined) throw new NotPrintableError("a PRAGMA form with no value");
          return head;
        }
        const value = pragmaValue(s.value);
        switch (s.form) {
          case "()":
            return `${head}(${value})`;
          case "==":
            return `${head} == ${value}`;
          default:
            return `${head} = ${value}`;
        }
      }
      case "begin":
        return `BEGIN${s.mode === undefined ? "" : ` ${s.mode.toUpperCase()}`}${transOpt(s)}`;
      case "commit":
        return `${s.end ? "END" : "COMMIT"}${transOpt(s)}`;
      case "rollback":
        return `ROLLBACK${transOpt(s)}${s.to === undefined ? "" : ` TO ${savepointName(s.to)}`}`;
      case "savepoint":
        return `SAVEPOINT ${name(s.name)}`;
      case "release":
        return `RELEASE ${savepointName(s)}`;
      case "attach":
        return [
          s.database ? "ATTACH DATABASE " : "ATTACH ",
          first(s.file, s.database),
          " AS ",
          docs.expr(s.schema),
          ...(s.key === undefined ? [] : [" KEY ", docs.expr(s.key)]),
        ];
      case "detach":
        return [s.database ? "DETACH DATABASE " : "DETACH ", first(s.schema, s.database)];
      case "vacuum":
        return [
          "VACUUM",
          s.schema === undefined ? "" : ` ${name(s.schema)}`,
          ...(s.into === undefined ? [] : [" INTO ", docs.expr(s.into)]),
        ];
      case "analyze":
      case "reindex":
        return `${s.kind.toUpperCase()}${s.name === undefined ? "" : ` ${fullname(s.name)}`}`;
      case "explain":
        if ((s.stmt as Statement).kind === "explain") throw new NotPrintableError("an EXPLAIN of an EXPLAIN");
        return [s.queryPlan ? "EXPLAIN QUERY PLAN " : "EXPLAIN ", docs.statement(s.stmt)];
      default: {
        const never: never = s;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };
};
