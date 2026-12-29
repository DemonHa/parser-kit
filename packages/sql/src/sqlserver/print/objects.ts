// The object statements (DROP, T6a; T8's schemas, types, sequences, synonyms,
// databases, users, roles, logins and GRANT / DENY / REVOKE) as SQL Server
// text: keywords upper case, names bracketed only where they need it, numbers
// and strings as the tree keeps them.

import { type Doc, group, hardline, indent, line } from "@parser-kit/core/print";
import { NotPrintableError } from "../../shared/print/errors";
import type {
  DropIndexItem,
  ObjectStmt,
  Permission,
  PrincipalOption,
  PrincipalValue,
  SchemaElement,
  SequenceOption,
} from "../objects";
import { dataType, dotted, namePart, str } from "./expr";
import { view } from "./query";
import { items, printTableStatement, withOptions } from "./tables";

const KIND_WORDS: Readonly<Record<string, string>> = {
  table: "TABLE",
  view: "VIEW",
  procedure: "PROCEDURE",
  function: "FUNCTION",
  trigger: "TRIGGER",
  schema: "SCHEMA",
  type: "TYPE",
  sequence: "SEQUENCE",
  synonym: "SYNONYM",
  database: "DATABASE",
  user: "USER",
  role: "ROLE",
  login: "LOGIN",
};

type Part = Doc | undefined | false | null;
const kept = (parts: Part[]): Doc[] =>
  parts.filter((p): p is Doc => p !== undefined && p !== false && p !== null && p !== "");
/** Parts joined by single spaces, the empty ones dropped. */
const words = (...parts: Part[]): Doc => kept(parts).flatMap((p, i) => (i > 0 ? [" ", p] : [p]));
/** A head, then clauses, each on a line of its own when the whole doesn't fit. */
const clauses = (head: Doc, ...rest: Part[]): Doc => group([head, indent(kept(rest).map((c) => [line, c]))]);

/** Items after a head, comma-separated, each on a line of its own when the whole doesn't fit. */
const list = (head: string, entries: Doc[]): Doc =>
  group([head, indent([line, ...entries.flatMap((item, i) => (i === 0 ? [item] : [",", line, item]))])]);

const name = (n: string): string => namePart(n);
const names = (list_: readonly string[]): string => `(${list_.map(name).join(", ")})`;

const indexItem = (i: DropIndexItem): Doc => {
  if (i.kind !== "dropIndexItem") throw new NotPrintableError((i as { kind: string }).kind);
  const head = i.dotted ? dotted([...i.table, i.name]) : `${namePart(i.name)} ON ${dotted(i.table)}`;
  const options = withOptions(i.options);
  return options === undefined ? head : [head, " ", options];
};

const sequenceOption = (o: SequenceOption): string => {
  switch (o.option) {
    case "as":
      return `AS ${dataType(o.type)}`;
    case "start":
      return `START WITH ${o.value}`;
    case "increment":
      return `INCREMENT BY ${o.value}`;
    case "restart":
      return o.value !== undefined ? `RESTART WITH ${o.value}` : "RESTART";
    case "minvalue":
    case "maxvalue":
      return o.value !== undefined ? `${o.option.toUpperCase()} ${o.value}` : `NO ${o.option.toUpperCase()}`;
    case "cycle":
      return o.no ? "NO CYCLE" : "CYCLE";
    case "cache":
      return o.no ? "NO CACHE" : o.value !== undefined ? `CACHE ${o.value}` : "CACHE";
    default:
      throw new NotPrintableError(`sequence option ${(o as { option: string }).option}`);
  }
};

const principalValue = (v: PrincipalValue): string => {
  switch (v.form) {
    case "name":
      return name(v.name);
    case "string":
      return str(v.value, v.national);
    case "binary":
      return `0x${v.value}`;
    case "number":
      return v.value;
    case "word":
      return v.word.toUpperCase();
    default:
      throw new NotPrintableError(`value ${(v as { form: string }).form}`);
  }
};

const principalOption = (o: PrincipalOption): string => {
  if (o.value === undefined) return o.option.toUpperCase();
  let text = `${o.option.toUpperCase()} = ${principalValue(o.value)}`;
  if (o.oldPassword !== undefined) text += ` OLD_PASSWORD = ${str(o.oldPassword.value, o.oldPassword.national)}`;
  for (const flag of o.flags ?? []) text += ` ${flag.toUpperCase()}`;
  return text;
};

const withPrincipalOptions = (options: readonly PrincipalOption[]): Doc | undefined =>
  options.length > 0 ? list("WITH", options.map(principalOption)) : undefined;

const principals = (list_: readonly string[]): string => list_.map(name).join(", ");

const permission = (s: Permission): Doc => {
  const perms = s.permissions
    .map((p) => {
      const head = p.name === "ALL" && p.privileges ? "ALL PRIVILEGES" : p.name;
      return p.columns !== undefined ? `${head} ${names(p.columns)}` : head;
    })
    .join(", ");
  const on =
    s.on !== undefined &&
    words(
      "ON",
      `${s.on.class !== undefined ? `${s.on.class.toUpperCase()}::` : ""}${dotted(s.on.name)}`,
      s.on.columns !== undefined && names(s.on.columns),
    );
  return clauses(
    words(s.kind.toUpperCase(), s.grantOptionFor && "GRANT OPTION FOR", perms),
    on,
    `${s.from ? "FROM" : "TO"} ${principals(s.principals)}`,
    s.withGrantOption && "WITH GRANT OPTION",
    s.cascade && "CASCADE",
    s.as !== undefined && `AS ${name(s.as)}`,
  );
};

const element = (e: SchemaElement): Doc => {
  switch (e.kind) {
    case "createTable":
      return printTableStatement(e);
    case "createView":
    case "alterView":
      return view(e);
    case "grant":
    case "deny":
    case "revoke":
      return permission(e);
    default:
      throw new NotPrintableError((e as { kind: string }).kind);
  }
};

export const printObjectStatement = (s: ObjectStmt): Doc => {
  switch (s.kind) {
    case "drop": {
      const word = s.proc ? "PROC" : KIND_WORDS[s.object];
      if (word === undefined) throw new NotPrintableError(`drop ${s.object}`);
      const head = `DROP ${word}${s.ifExists ? " IF EXISTS" : ""}`;
      const body = list(
        head,
        s.names.map((n) => dotted(n)),
      );
      return s.on === undefined ? body : [body, s.on === "database" ? " ON DATABASE" : " ON ALL SERVER"];
    }
    case "dropIndex":
      return list(`DROP INDEX${s.ifExists ? " IF EXISTS" : ""}`, s.indexes.map(indexItem));
    case "createSchema": {
      const head = words(
        "CREATE SCHEMA",
        s.name !== undefined && name(s.name),
        s.authorization !== undefined && `AUTHORIZATION ${name(s.authorization)}`,
      );
      // Each element on a line of its own, as scripts lay them out (a layout choice: a blank separates them as well).
      return [head, ...s.elements.flatMap((e) => [hardline, element(e)])];
    }
    case "alterSchema":
      return words(
        `ALTER SCHEMA ${name(s.name)} TRANSFER`,
        `${s.class !== undefined ? `${s.class.toUpperCase()}::` : ""}${dotted(s.securable)}`,
      );
    case "createType":
      if (s.table !== undefined) {
        return clauses([`CREATE TYPE ${dotted(s.name)} AS TABLE `, items(s.table)], withOptions(s.options));
      }
      return words(`CREATE TYPE ${dotted(s.name)} FROM`, dataType(s.from!), s.nullability?.toUpperCase());
    case "createSequence":
    case "alterSequence":
      return clauses(
        `${s.kind === "createSequence" ? "CREATE" : "ALTER"} SEQUENCE ${dotted(s.name)}`,
        ...s.options.map(sequenceOption),
      );
    case "createSynonym":
      return clauses(`CREATE SYNONYM ${dotted(s.name)}`, `FOR ${dotted(s.target)}`);
    case "createDatabase":
      return words(`CREATE DATABASE ${name(s.name)}`, s.collation !== undefined && `COLLATE ${s.collation}`);
    case "createUser": {
      const src = s.source;
      let source: string | undefined;
      if (src !== undefined) {
        const verb = "for" in src && src.for ? "FOR" : "FROM";
        if (src.form === "login") source = `${verb} LOGIN ${name(src.login)}`;
        else if (src.form === "without login") source = "WITHOUT LOGIN";
        else if (src.form === "external provider") source = "FROM EXTERNAL PROVIDER";
        else source = `${verb} ${src.form.toUpperCase()} ${name(src.name)}`;
      }
      return clauses(`CREATE USER ${name(s.name)}`, source, withPrincipalOptions(s.options));
    }
    case "alterUser":
      return clauses(`ALTER USER ${name(s.name)}`, withPrincipalOptions(s.options));
    case "createRole":
      return words(
        `CREATE ROLE ${name(s.name)}`,
        s.authorization !== undefined && `AUTHORIZATION ${name(s.authorization)}`,
      );
    case "alterRole": {
      const a = s.action;
      const action = a.form === "rename" ? `WITH NAME = ${name(a.name)}` : `${a.form.toUpperCase()} ${name(a.member)}`;
      return `ALTER ROLE ${name(s.name)} ${action}`;
    }
    case "createLogin": {
      const src = s.source;
      const head = `CREATE LOGIN ${name(s.name)}`;
      if (src.form === "password") return clauses(head, withPrincipalOptions(s.options));
      const from =
        src.form === "certificate" || src.form === "asymmetric key"
          ? `FROM ${src.form.toUpperCase()} ${name(src.name)}`
          : `FROM ${src.form.toUpperCase()}`;
      return clauses(head, from, withPrincipalOptions(s.options));
    }
    case "alterLogin": {
      const a = s.action;
      const head = `ALTER LOGIN ${name(s.name)}`;
      if (a.form === "with") return clauses(head, withPrincipalOptions(a.options));
      if ("credential" in a) return `${head} ${a.form.toUpperCase()} ${name(a.credential)}`;
      return `${head} ${a.form.toUpperCase()}`;
    }
    case "grant":
    case "deny":
    case "revoke":
      return permission(s);
    default:
      throw new NotPrintableError((s as { kind: string }).kind);
  }
};
