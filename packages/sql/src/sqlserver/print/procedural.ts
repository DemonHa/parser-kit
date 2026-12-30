// SET and USE (T6), IF, BEGIN…END, DECLARE, EXEC and PRINT (T6b; T9 adds the
// rest of the procedural statements) as SQL Server text. Option names as
// written, keywords upper case. Inside IF and BEGIN…END every statement ends
// with `;` (accepted before ELSE and END), but an IF's last branch, which the
// list it stands in ends.

import { type Doc, group, hardline, indent, line, softline } from "@parser-kit/core/print";
import { commaList } from "../../shared/print/docs";
import { NotPrintableError } from "../../shared/print/errors";
import type { Stmt } from "../grammar";
import type {
  CursorDefinition,
  CursorRef,
  ExecArgument,
  ExecOption,
  ProceduralStmt,
  ResultSet,
  TransactionName,
} from "../procedural";
import { RESERVED } from "../server-lists";
import { dataType, dotted, namePart, print, str } from "./expr";
import { argValue } from "./modules";
import { items } from "./tables";

/** The kinds that can't stand inside IF, WHILE, BEGIN…END, TRY or CATCH (156 on the servers): views and modules. */
const NOT_NESTED: ReadonlySet<string> = new Set([
  "createView",
  "alterView",
  "createProcedure",
  "alterProcedure",
  "createFunction",
  "alterFunction",
  "createTrigger",
  "alterTrigger",
]);

const nested = (s: Stmt, stmt: (s: Stmt) => Doc): Doc => {
  if (NOT_NESTED.has(s.kind)) throw new NotPrintableError(`${s.kind} inside IF or BEGIN…END`);
  return stmt(s);
};

/**
 * Whether a statement ends in an IF with no ELSE, an ELSE after it would bind
 * there: an IF whose ELSE chain ends in one, or (T9) a WHILE whose body does,
 * through either.
 */
const openIf = (s: Stmt): boolean => {
  let at: Stmt | undefined = s;
  for (;;) {
    if (at?.kind === "while") at = at.body;
    else if (at?.kind === "if") {
      if (at.else === undefined) return true;
      at = at.else;
    } else return false;
  }
};

/** A statement list inside BEGIN…END, TRY or CATCH: each on its own line with its `;`. */
const list = (statements: readonly Stmt[], stmt: (s: Stmt) => Doc): Doc =>
  indent(statements.map((x) => [hardline, nested(x, stmt), ";"]));

const transactionName = (n: TransactionName | undefined): string =>
  n === undefined ? "" : "variable" in n ? ` ${n.variable}` : ` ${namePart(n.name)}`;

/** A regular, non-reserved name: what a label or GOTO prints raw (`[x]:` and `GOTO [x]` are 102). */
const BARE = /^[\p{L}\p{Nl}_#][\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}\p{Cf}_@#$]*$/u;
const bareLabel = (name: string): string => {
  if (!BARE.test(name) || name.startsWith("@") || RESERVED.has(name.toUpperCase())) {
    throw new NotPrintableError(`the label ${name}`);
  }
  return name;
};

/** A cursor's name: bracketed where the bare spelling reads otherwise, SYMMETRIC and MASTER included (keys after OPEN / CLOSE). */
const cursorName = (name: string): string =>
  /^(symmetric|master)$/i.test(name) ? `[${name.replace(/]/g, "]]")}]` : namePart(name);

const cursorRef = (c: CursorRef): string => {
  if ("variable" in c) return c.variable;
  // `OPEN global` names a cursor; GLOBAL is the scope only before a name, so a cursor named global prints bracketed after it.
  return `${c.global ? "GLOBAL " : ""}${cursorName(c.name)}`;
};

/** CURSOR's options, FOR, the query and FOR UPDATE / FOR READ ONLY. */
const cursorDefinition = (d: CursorDefinition, stmt: (s: Stmt) => Doc): Doc => [
  d.options.map((o) => ` ${o.toUpperCase()}`).join(""),
  indent([line, "FOR", indent([line, stmt(d.query)])]),
  d.forUpdate === undefined
    ? ""
    : d.forUpdate === "readOnly"
      ? [line, "FOR READ ONLY"]
      : [
          line,
          "FOR UPDATE",
          d.forUpdate.columns.length > 0 ? [" OF ", d.forUpdate.columns.map(dotted).join(", ")] : "",
        ],
];

const resultSet = (r: ResultSet): Doc => {
  switch (r.kind) {
    case "columns":
      return group([
        "(",
        indent([
          softline,
          commaList(
            r.columns.map((c) => [
              namePart(c.name),
              " ",
              dataType(c.type),
              c.collate !== undefined ? ` COLLATE ${c.collate}` : "",
              c.nullable === undefined ? "" : c.nullable ? " NULL" : " NOT NULL",
            ]),
          ),
        ]),
        softline,
        ")",
      ]);
    case "asObject":
      return ["AS OBJECT ", dotted(r.name)];
    case "asType":
      return ["AS TYPE ", dotted(r.name)];
    case "asForXml":
      return "AS FOR XML";
    default:
      throw new NotPrintableError((r as { kind: string }).kind);
  }
};

const execOptions = (options: readonly ExecOption[] | undefined): Doc =>
  options === undefined || options.length === 0
    ? ""
    : [
        line,
        "WITH ",
        commaList(
          options.map((o) =>
            o.kind === "recompile"
              ? "RECOMPILE"
              : typeof o.sets === "string"
                ? `RESULT SETS ${o.sets.toUpperCase()}`
                : group(["RESULT SETS (", indent([softline, commaList(o.sets.map(resultSet))]), softline, ")"]),
          ),
        ),
      ];

const argument = (a: ExecArgument): Doc => [
  a.name !== undefined ? `${a.name} = ` : "",
  argValue(a.value),
  a.output ? " OUTPUT" : "",
];

/**
 * SET and USE (T6a), T6b's and T9's procedural statements; `stmt` prints the
 * statements IF, WHILE, BEGIN…END, TRY and CATCH hold, and a cursor's query.
 */
export const printProceduralStatement = (s: ProceduralStmt, stmt: (s: Stmt) => Doc): Doc => {
  switch (s.kind) {
    case "setOnOff": {
      // One line: an option name is a bare word as written, which no line break may leave alone.
      const head = s.group === undefined ? "SET" : `SET ${s.group.toUpperCase()}`;
      return `${head} ${s.options.join(", ")}${s.on ? " ON" : " OFF"}`;
    }
    case "setValue":
      return ["SET ", s.option, " ", print(s.value)];
    case "setIdentityInsert":
      return ["SET IDENTITY_INSERT ", dotted(s.table), s.on ? " ON" : " OFF"];
    case "setIsolation":
      return `SET ${s.tran ? "TRAN" : "TRANSACTION"} ISOLATION LEVEL ${s.level.toUpperCase()}`;
    case "setVariable":
      return group(["SET ", s.name, " ", s.op, indent([line, print(s.value)])]);
    case "use":
      return `USE ${namePart(s.database)}`;
    case "if": {
      // ELSE binds the nearest IF: a then-branch whose ELSE IF chain ends in an IF without ELSE
      // (`IF b X`, `IF b X ELSE IF c Y`) would take this ELSE when read back.
      if (s.else !== undefined && openIf(s.then)) throw new NotPrintableError("an IF without ELSE before ELSE");
      const head = group(["IF", indent([line, print(s.condition)])]);
      const then = indent([line, nested(s.then, stmt)]);
      if (s.else === undefined) return group([head, then]);
      return group([head, then, ";", line, "ELSE", indent([line, nested(s.else, stmt)])]);
    }
    case "block":
      if (s.statements.length === 0) throw new NotPrintableError("an empty BEGIN…END");
      return ["BEGIN", list(s.statements, stmt), hardline, "END"];
    case "tryCatch":
      // No `;` between END TRY and BEGIN CATCH (102 on both servers).
      if (s.try.length === 0) throw new NotPrintableError("an empty TRY");
      return [
        "BEGIN TRY",
        list(s.try, stmt),
        hardline,
        "END TRY",
        hardline,
        "BEGIN CATCH",
        list(s.catch, stmt),
        hardline,
        "END CATCH",
      ];
    case "while":
      return group([group(["WHILE", indent([line, print(s.condition)])]), indent([line, nested(s.body, stmt)])]);
    case "break":
      return "BREAK";
    case "continue":
      return "CONTINUE";
    case "goto":
      return `GOTO ${bareLabel(s.label)}`;
    case "label":
      return `${bareLabel(s.name)}:`;
    case "return":
      return s.value === undefined ? "RETURN" : group(["RETURN", indent([line, print(s.value)])]);
    case "waitfor":
      return [`WAITFOR ${s.mode.toUpperCase()} `, print(s.value)];
    case "throw":
      if (s.arguments === undefined) return "THROW";
      return group([
        "THROW",
        indent([line, commaList([print(s.arguments.error), print(s.arguments.message), print(s.arguments.state)])]),
      ]);
    case "raiserror":
      return group([
        "RAISERROR (",
        indent([
          softline,
          commaList([print(s.message), print(s.severity), print(s.state), ...s.arguments.map((a) => print(a))]),
        ]),
        softline,
        ")",
        s.options.length > 0 ? [" WITH ", s.options.map((o) => o.toUpperCase()).join(", ")] : "",
      ]);
    case "beginTransaction":
      return [
        `BEGIN ${s.distributed ? "DISTRIBUTED " : ""}${s.word.toUpperCase()}`,
        transactionName(s.name),
        s.mark === undefined
          ? ""
          : [" WITH MARK", s.mark.description === undefined ? "" : [" ", print(s.mark.description)]],
      ];
    case "commit":
    case "rollback":
      return [
        s.kind === "commit" ? "COMMIT" : "ROLLBACK",
        s.word === undefined ? "" : ` ${s.word.toUpperCase()}`,
        transactionName(s.name),
        s.kind === "commit" && s.delayedDurability !== undefined
          ? ` WITH (DELAYED_DURABILITY = ${s.delayedDurability ? "ON" : "OFF"})`
          : "",
      ];
    case "saveTransaction":
      return `SAVE ${s.word.toUpperCase()}${transactionName(s.name)}`;
    case "declare":
      return group([
        "DECLARE",
        indent([
          line,
          commaList(
            s.variables.map((v) =>
              v.type.kind === "cursor"
                ? [v.name, " CURSOR"]
                : v.value === undefined
                  ? [v.name, " ", dataType(v.type)]
                  : group([v.name, " ", dataType(v.type), " =", indent([line, print(v.value)])]),
            ),
          ),
        ]),
      ]);
    case "declareTable":
      return ["DECLARE ", s.name, " TABLE ", items(s.items)];
    case "exec": {
      const target = Array.isArray(s.procedure) ? dotted(s.procedure) : s.procedure.variable;
      const callee = [
        s.result !== undefined ? `${s.result} = ` : "",
        target,
        s.number !== undefined ? `;${s.number}` : "",
      ];
      const args = s.arguments.length === 0 ? "" : indent([line, commaList(s.arguments.map(argument))]);
      return group(["EXEC ", ...callee, args, indent(execOptions(s.options))]);
    }
    case "execString":
      return group([
        "EXEC (",
        s.parts.map((p, i) => [i === 0 ? "" : " + ", p.kind === "string" ? str(p.value, p.national) : print(p)]),
        (s.arguments ?? []).map((a) => [", ", argument(a)]),
        ")",
        indent([
          s.as === undefined ? "" : [line, `AS ${s.as.principal.toUpperCase()} = `, print(s.as.name)],
          s.at === undefined ? "" : [line, `AT ${s.at.dataSource ? "DATA_SOURCE " : ""}`, namePart(s.at.name)],
          execOptions(s.options),
        ]),
      ]);
    case "declareCursor":
      return group([
        "DECLARE ",
        cursorName(s.name),
        s.iso.map((w) => ` ${w.toUpperCase()}`).join(""),
        " CURSOR",
        cursorDefinition(s, stmt),
      ]);
    case "setCursor":
      return group(["SET ", s.variable, " = CURSOR", cursorDefinition(s, stmt)]);
    case "openCursor":
      return `OPEN ${cursorRef(s.cursor)}`;
    case "closeCursor":
      return `CLOSE ${cursorRef(s.cursor)}`;
    case "deallocateCursor":
      return `DEALLOCATE ${cursorRef(s.cursor)}`;
    case "fetch": {
      // An orientation needs its FROM (`FETCH NEXT c` is 102).
      if (s.orientation !== undefined && !s.from) throw new NotPrintableError("FETCH's orientation without FROM");
      const head: Doc[] = ["FETCH"];
      if (s.orientation !== undefined) head.push(" ", s.orientation.toUpperCase());
      if (s.offset !== undefined) head.push(" ", print(s.offset));
      if (s.from) head.push(" FROM");
      head.push(" ", cursorRef(s.cursor));
      if (s.into.length === 0) return head;
      return group([...head, indent([line, "INTO ", s.into.join(", ")])]);
    }
    case "executeAsStatement":
      return [
        s.exec ? "EXEC AS " : "EXECUTE AS ",
        s.as === "caller" ? "CALLER" : [s.as.principal.toUpperCase(), " = ", print(s.as.name)],
        s.noRevert ? " WITH NO REVERT" : "",
        s.cookie !== undefined ? ` WITH COOKIE INTO ${s.cookie}` : "",
      ];
    case "revert":
      return s.cookie === undefined ? "REVERT" : ["REVERT WITH COOKIE = ", print(s.cookie)];
    case "setMember": {
      const target = [s.variable, ...s.member.map((m) => `.${namePart(m)}`)];
      if (s.arguments !== undefined) {
        return group([
          "SET ",
          ...target,
          "(",
          indent([softline, commaList(s.arguments.map((a) => print(a)))]),
          softline,
          ")",
        ]);
      }
      if (s.op === undefined || s.value === undefined) throw new NotPrintableError("SET on a member with no value");
      return group(["SET ", ...target, " ", s.op, indent([line, print(s.value)])]);
    }
    case "print":
      return group(["PRINT", indent([line, print(s.value)])]);
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
