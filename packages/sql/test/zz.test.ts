import { it } from "vitest";
import { NotPrintableError, sqlite } from "../src/sqlite/index";

const show = (label: string, f: () => unknown) => {
  try {
    console.log(label, "→", JSON.stringify(f()));
  } catch (e) {
    console.log(label, "throws:", (e as Error).message, e instanceof NotPrintableError ? (e as any).kind : "");
  }
};
it("x", () => {
  const [s] = sqlite.parse(
    'CREATE TABLE "User" (id INTEGER PRIMARY KEY AUTOINCREMENT, [email] TEXT NOT NULL UNIQUE) STRICT',
  );
  show("kind", () => s!.kind);
  show("table", () => (s as any).name);
  show("cols", () => (s as any).columns.map((c: any) => c.name));
  show("opts", () => (s as any).options);
  show("type", () => (s as any).columns[0].type);
  show("diag", () =>
    sqlite.diagnose("select 1;\nselect from where;\ninsert into t values (1);").ast.map((x) => x.kind),
  );
  show("diag errs", () =>
    sqlite.diagnose("select 1;\nselect from where;\ninsert into t values (1);").errors.map((e) => e.message),
  );
  show("parse throws", () => sqlite.parse("select 1a"));
  show("str", () => sqlite.stringify(sqlite.parse('select [a], `b`, "c" from t where x=?1 limit 5, 10')));
  show("str w", () =>
    sqlite.stringify(
      sqlite.parse(
        "select o.id, o.total, c.name from orders o join customers c on c.id = o.customer_id where o.status in ('paid', 'shipped') order by o.total desc limit 10",
      ),
      { width: 60 },
    ),
  );
  show("rename", () => sqlite.stringify(sqlite.parse("select (a) + (b) from t")));
  const script =
    "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCREATE TABLE t(a);\nINSERT INTO t VALUES(1);\nCOMMIT;\n.mode csv\n# dropped by the CLI\nselect * from t;\n";
  show("script kinds", () => sqlite.parseScript(script).map((i) => (i.kind === "dotCommand" ? i.text : i.kind)));
  show("script str", () => sqlite.stringifyScript(sqlite.parseScript(script)));
  show("format", () => sqlite.format("-- users\ncreate table t (a int /* key */, b text); # not sqlite\n"));
  show("format2", () =>
    sqlite.format(
      "-- users\ncreate table t (a int /* key */, b text);\n.mode csv\n# shell comment\nselect a from t; -- done\n",
    ),
  );
  show("split", () => sqlite.diagnoseScript("select 1\n.print x\n;").errors.map((e) => e.message));
  show("split2", () => sqlite.diagnoseScript("select 'a\n;\nb';").errors.map((e) => e.message));
  show("complete", () =>
    [
      "select 1",
      "select 1;",
      "select 'a;",
      "create trigger t after insert on x begin select 1;",
      "create trigger t after insert on x begin select 1; end;",
    ].map(sqlite.complete),
  );
  show("ds", () => sqlite.diagnoseScript("select (;\n.print x\nselect 2;\nselect 3 from;\n").ast.map((i) => i.kind));
  show("np", () => sqlite.stringifyScript([{ kind: "dotCommand", text: "mode csv" } as any]));
  show("trigger", () =>
    sqlite.stringify(sqlite.parse("create trigger t after insert on x begin update y set n = n + 1; end")),
  );
  show("upsert", () =>
    sqlite.stringify(
      sqlite.parse("insert into kv(k,v) values('a',1) on conflict(k) do update set v=excluded.v returning *"),
    ),
  );
  show("expr", () => {
    const [q] = sqlite.parse("select a + b * 2 from t") as any;
    return sqlite.stringify(q.query.body.items[0].expr);
  });
  show("items0", () => (sqlite.parse("select a + b * 2 from t") as any)[0].query.body.items[0]);
  show("1_000", () => sqlite.stringify(sqlite.parse("select 1_000, x'ab', $a::b(c)")));
});
