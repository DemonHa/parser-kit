// The SSMS-style fixtures (T6b, test/fixtures/sqlserver/): realistic SQL Server
// schema scripts that must parse, print and parse back to the same tree
// (schema import end to end), keep their comments through `format`, and read
// the same with CRLF line ends, as SSMS writes them. The oracle runs each one,
// and its printed form, in a scratch database (oracle.test.ts), so a fixture
// may only do what stays there: no ALL SERVER trigger, no trigger target with a
// database part, and no EXEC but of sp_addextendedproperty and sp_executesql.

import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createSqlserverGrammar } from "../../src/sqlserver/grammar";
import { createSqlserverPrinter } from "../../src/sqlserver/print";
import { format } from "../../src/sqlserver/print/format";
import { commentTexts } from "../harness/format";
import { sqlserverScripts } from "../sqlserver-adapter";
import { FIXTURES, outsideScratch } from "./fixture-corpus";

const grammar = createSqlserverGrammar();
const printer = createSqlserverPrinter();
const crlf = (text: string) => text.replace(/\r?\n/g, "\r\n");

describe("the SSMS-style fixtures", () => {
  it("are there: two in SSMS's shape and one from sqlpackage", () => {
    expect([...FIXTURES.keys()]).toEqual([
      "sqlpackage-deploy.sql",
      "ssms-existence-checks.sql",
      "ssms-generate-scripts.sql",
    ]);
  });

  for (const [name, text] of FIXTURES) {
    for (const [ends, source] of [
      ["LF", text],
      ["CRLF", crlf(text)],
    ] as const) {
      describe(`${name} (${ends})`, () => {
        const batches = grammar.script.parse(source);

        it("parses, prints and parses back to the same tree", () => {
          expect(batches.length).toBeGreaterThan(10);
          const printed = printer.script(batches);
          expect(stripSpans(grammar.script.parse(printed))).toEqual(stripSpans(batches));
        });

        it("keeps every comment through format, which is idempotent", () => {
          const d = sqlserverScripts();
          const out = format(source);
          expect(commentTexts(d, out)).toEqual(commentTexts(d, source));
          expect(format(out)).toBe(out);
          expect(stripSpans(grammar.script.parse(out))).toEqual(stripSpans(batches));
        });

        it("stays in the scratch database the oracle runs it in", () => {
          expect(outsideScratch(batches)).toBeUndefined();
        });

        it("reads its module bodies as statements (T9)", () => {
          const modules = batches.flatMap((b) =>
            b.statements.filter((s) => s.kind.startsWith("create") && "body" in s),
          );
          for (const m of modules) {
            const body = (m as { body: unknown }).body;
            expect(Array.isArray(body) ? body.length : (body as { kind: string }).kind).toBeTruthy();
          }
        });
      });
    }
  }

  it("refuses, as outside the scratch database, ALL SERVER triggers, other databases and other procedures", () => {
    const parse = (text: string) => grammar.script.parse(text);
    expect(outsideScratch(parse("ENABLE TRIGGER tr ON ALL SERVER"))).toBe("an ALL SERVER trigger");
    expect(outsideScratch(parse("CREATE TRIGGER tr ON ALL SERVER FOR LOGON AS SELECT 1"))).toBe(
      "an ALL SERVER trigger",
    );
    expect(outsideScratch(parse("DISABLE TRIGGER tr ON db.dbo.t"))).toBe("a trigger target in another database");
    expect(outsideScratch(parse("EXEC dbo.usp_x"))).toMatch(/^an EXEC of/);
    expect(outsideScratch(parse("EXEC master.sys.sp_executesql N'SELECT 1'"))).toBe("an EXEC in another database");
    expect(outsideScratch(parse("USE master"))).toBe("a use");
    expect(outsideScratch(parse("EXECUTE sp_addextendedproperty @name = N'x'"))).toBeUndefined();
    expect(outsideScratch(parse("EXEC dbo.sp_executesql @statement = N'SELECT 1'"))).toBeUndefined();
  });
});
