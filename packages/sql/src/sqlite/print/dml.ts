// The SQLite DML and trigger printer (L6): INSERT / REPLACE, UPDATE, DELETE
// and CREATE TRIGGER. Unexported until the dialect ships.
//
// Keywords print upper case and spellings as written (REPLACE or INSERT OR
// REPLACE, `==` in SET, a `(a) = …` list, TEMP or TEMPORARY, FOR EACH ROW, a
// missing timing). A statement breaks a clause per line when it doesn't fit;
// a trigger prints its header, BEGIN, each step on its own indented line
// ending in `;`, and END.
//
// A tree no text reads back as is refused (NotPrintableError): what SQLite's
// grammar refuses (REPLACE with OR, an upsert after DEFAULT VALUES or after an
// upsert without a target, an empty list, a trigger body step with its own
// WITH, DEFAULT VALUES, or RETURNING or INDEXED BY where the body grammar has
// none), what a mirrored check refuses (a qualified body target, NULLS in a
// body's first upsert target, a SET list whose right side has the wrong
// number of terms, a parameter in a trigger, a TEMP trigger's qualified
// name), and an INSERT … SELECT whose FROM's last item would take the upsert's
// ON as its own.

import { type Doc, group, indent, join, line } from "@parser-kit/core/print";
import { clause, commaList, parenList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Assignment, CreateTrigger, Delete, DmlStmt, Indexed, Insert, TriggerStep, Update, Upsert } from "../dml";
import type { Expr, OrderItem, QualifiedName } from "../grammar";
import type { NamePosition } from "../keywords";
import type { Query, SelectItem } from "../select";
import type { Name } from "../tables";
import { nameIn } from "./names";
import type { QueryPrinter } from "./query";

export interface DmlDocs {
  expr(e: Expr): Doc;
  orderItem(item: OrderItem): Doc;
  queries: QueryPrinter;
}

const name = (n: Name, position: NamePosition = "column"): string => nameIn(n.name, n.quote, position);

/** A table or trigger name of one or two parts, the first in `first`. */
const objectName = (q: QualifiedName, first: NamePosition = "column"): string => {
  if (q.parts.length === 0 || q.parts.length > 2) throw new NotPrintableError(`a name of ${q.parts.length} parts`);
  return q.parts.map((part, i) => nameIn(part, q.quotes?.[i], i === 0 ? first : "column")).join(".");
};

const names = (list: readonly Name[], what: string): string => {
  if (list.length === 0) throw new NotPrintableError(`an empty ${what}`);
  return list.map((n) => name(n)).join(", ");
};

/** Whether a query's text ends in a FROM item that would take a following ON as its join's. */
const endsInOpenFrom = (q: Query): boolean => {
  if (q.orderBy !== undefined || q.limit !== undefined) return false;
  const last = q.body.kind === "setOp" ? q.body.right : q.body;
  if (last.kind !== "select" || last.from === undefined) return false;
  if (last.where !== undefined || last.groupBy !== undefined || last.having !== undefined) return false;
  if (last.windows !== undefined && last.windows.length > 0) return false;
  const item = last.from.items[last.from.items.length - 1];
  return item !== undefined && item.on === undefined && item.using === undefined;
};

/** Whether a tree holds a parameter anywhere (walked without recursion: trees may be deep). */
const holdsParameter = (root: unknown): boolean => {
  const todo: unknown[] = [root];
  while (todo.length > 0) {
    const node = todo.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const child of node) todo.push(child);
      continue;
    }
    if ((node as { kind?: unknown }).kind === "param") return true;
    for (const key of Object.keys(node)) if (key !== "span") todo.push((node as Record<string, unknown>)[key]);
  }
  return false;
};

export const buildDmlPrinter = (docs: DmlDocs): ((s: DmlStmt) => Doc) => {
  const { expr, orderItem, queries } = docs;

  const assignment = (a: Assignment): Doc => {
    if (a.columns.length === 0) throw new NotPrintableError("a SET item with no columns");
    if (!a.list && a.columns.length !== 1) throw new NotPrintableError("several SET columns without a list");
    if (a.list && a.value.kind !== "subquery") {
      const terms = a.value.kind === "row" ? a.value.items.length : 1;
      if (terms !== a.columns.length) {
        throw new NotPrintableError(`${a.columns.length} columns assigned ${terms} values`);
      }
    }
    return group([
      a.list ? `(${names(a.columns, "column list")})` : name(a.columns[0]!),
      a.op === "==" ? " ==" : " =",
      indent([line, expr(a.value)]),
    ]);
  };
  const setClause = (set: readonly Assignment[]): Doc => {
    if (set.length === 0) throw new NotPrintableError("an empty SET");
    return clause("SET", commaList(set.map(assignment)));
  };
  const returning = (items: readonly SelectItem[] | undefined): Doc[] => {
    if (items === undefined) return [];
    if (items.length === 0) throw new NotPrintableError("an empty RETURNING");
    return [clause("RETURNING", commaList(items.map(queries.selectItem)))];
  };
  const indexed = (i: Indexed | undefined): string =>
    i === undefined ? "" : "not" in i && i.not ? " NOT INDEXED" : ` INDEXED BY ${name((i as { by: Name }).by)}`;
  const target = (table: QualifiedName, alias: Name | undefined): string =>
    `${objectName(table)}${alias === undefined ? "" : ` AS ${name(alias)}`}`;
  const where = (w: Expr | undefined): Doc[] => (w === undefined ? [] : [clause("WHERE", expr(w))]);

  const upsert = (u: Upsert): Doc => {
    const parts: Doc[] = [];
    if (u.target === undefined) parts.push("ON CONFLICT");
    else {
      if (u.target.columns.length === 0) throw new NotPrintableError("an empty ON CONFLICT target");
      parts.push(["ON CONFLICT ", parenList(u.target.columns.map(orderItem))], ...where(u.target.where));
    }
    if (u.action.kind === "nothing") parts.push("DO NOTHING");
    else if (u.action.kind === "update") parts.push("DO UPDATE", setClause(u.action.set), ...where(u.action.where));
    else throw new NotPrintableError((u.action as { kind: string }).kind);
    return group(join(line, parts));
  };

  const insert = (s: Insert, trigger: boolean): Doc => {
    if (s.verb === "replace" && s.or !== undefined) throw new NotPrintableError("REPLACE with OR");
    if (trigger && s.source.kind === "defaultValues") throw new NotPrintableError("DEFAULT VALUES in a trigger");
    if (trigger && s.returning !== undefined) throw new NotPrintableError("RETURNING in a trigger");
    const parts: Doc[] = [];
    if (s.with !== undefined) parts.push(queries.withClause(s.with));
    parts.push(
      group([
        s.verb === "replace" ? "REPLACE" : s.or === undefined ? "INSERT" : `INSERT OR ${s.or.toUpperCase()}`,
        " INTO ",
        target(s.table, s.alias),
        s.columns === undefined ? "" : ` (${names(s.columns, "column list")})`,
      ]),
    );
    if (s.source.kind === "defaultValues") parts.push("DEFAULT VALUES");
    else if (s.source.kind === "query") parts.push(queries.query(s.source));
    else throw new NotPrintableError((s.source as { kind: string }).kind);
    const ups = s.upsert ?? [];
    if (ups.length > 0) {
      if (s.source.kind !== "query") throw new NotPrintableError("an upsert after DEFAULT VALUES");
      if (endsInOpenFrom(s.source)) {
        throw new NotPrintableError("an upsert after a FROM item that would take its ON as a join's");
      }
      ups.forEach((u, i) => {
        if (u.target === undefined && i < ups.length - 1) {
          throw new NotPrintableError("an upsert without a target before another");
        }
      });
      if (trigger) {
        const nulls = ups[0]!.target?.columns.some((c) => c.nulls !== undefined);
        if (nulls) throw new NotPrintableError("NULLS in a trigger's upsert target");
      }
      parts.push(...ups.map(upsert));
    } else if (s.upsert !== undefined) throw new NotPrintableError("an empty upsert list");
    parts.push(...returning(s.returning));
    return group(join(line, parts));
  };

  const update = (s: Update, trigger: boolean): Doc => {
    if (trigger && s.returning !== undefined) throw new NotPrintableError("RETURNING on UPDATE in a trigger");
    if (trigger && s.indexed !== undefined) throw new NotPrintableError("INDEXED BY or NOT INDEXED in a trigger");
    const parts: Doc[] = [];
    if (s.with !== undefined) parts.push(queries.withClause(s.with));
    parts.push(
      [
        s.or === undefined ? "UPDATE " : `UPDATE OR ${s.or.toUpperCase()} `,
        target(s.table, s.alias),
        indexed(s.indexed),
      ],
      setClause(s.set),
    );
    if (s.from !== undefined) parts.push(clause("FROM", queries.from(s.from)));
    parts.push(...where(s.where), ...returning(s.returning));
    return group(join(line, parts));
  };

  const del = (s: Delete, trigger: boolean): Doc => {
    if (trigger && s.returning !== undefined) throw new NotPrintableError("RETURNING on DELETE in a trigger");
    if (trigger && s.indexed !== undefined) throw new NotPrintableError("INDEXED BY or NOT INDEXED in a trigger");
    const parts: Doc[] = [];
    if (s.with !== undefined) parts.push(queries.withClause(s.with));
    parts.push(
      ["DELETE FROM ", target(s.table, s.alias), indexed(s.indexed)],
      ...where(s.where),
      ...returning(s.returning),
    );
    return group(join(line, parts));
  };

  const step = (s: TriggerStep): Doc => {
    switch (s.kind) {
      case "select":
        return queries.query(s.query);
      case "insert":
      case "update":
      case "delete":
        if (s.with !== undefined) throw new NotPrintableError(`WITH before ${s.kind.toUpperCase()} in a trigger`);
        if (s.table.parts.length > 1) throw new NotPrintableError("a qualified table name in a trigger");
        return s.kind === "insert" ? insert(s, true) : s.kind === "update" ? update(s, true) : del(s, true);
      default:
        throw new NotPrintableError((s as { kind: string }).kind);
    }
  };

  const trigger = (s: CreateTrigger): Doc => {
    if (s.temp !== undefined && s.name.parts.length > 1) {
      throw new NotPrintableError("a TEMP trigger with a qualified name");
    }
    if (s.body.length === 0) throw new NotPrintableError("a trigger with no steps");
    if (holdsParameter(s)) throw new NotPrintableError("a parameter in a trigger");
    let event: string;
    switch (s.event.kind) {
      case "insert":
      case "delete":
        event = s.event.kind.toUpperCase();
        break;
      case "update":
        event = s.event.columns === undefined ? "UPDATE" : `UPDATE OF ${names(s.event.columns, "UPDATE OF list")}`;
        break;
      default:
        throw new NotPrintableError((s.event as { kind: string }).kind);
    }
    const header: Doc[] = [
      [
        "CREATE ",
        s.temp === undefined ? "" : `${s.temp.toUpperCase()} `,
        "TRIGGER ",
        s.ifNotExists ? `IF NOT EXISTS ${objectName(s.name)}` : objectName(s.name, "head"),
      ],
    ];
    header.push(s.timing === undefined ? event : `${s.timing.toUpperCase()} ${event}`);
    header.push(`ON ${objectName(s.table)}`);
    if (s.forEachRow) header.push("FOR EACH ROW");
    if (s.when !== undefined) header.push(clause("WHEN", expr(s.when)));
    return group([
      group(join(line, header)),
      line,
      "BEGIN",
      indent(s.body.map((b) => [line, step(b), ";"])),
      line,
      "END",
    ]);
  };

  return (s) => {
    switch (s.kind) {
      case "insert":
        return insert(s, false);
      case "update":
        return update(s, false);
      case "delete":
        return del(s, false);
      case "createTrigger":
        return trigger(s);
      default: {
        const never: never = s;
        throw new NotPrintableError((never as { kind: string }).kind);
      }
    }
  };
};
