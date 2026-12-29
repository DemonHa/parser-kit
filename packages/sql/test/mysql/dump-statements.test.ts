import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mysql } from "../../src/mysql/index";
import { dumpStatements } from "./dump-statements";

// The bench's statements must be whole: each is exactly one statement's text,
// so it parses alone to the statement the script held.
describe("dumpStatements", () => {
  it("cuts each statement exactly", () => {
    expect(dumpStatements("SELECT 1;\n  SET NAMES utf8mb4;\nDELIMITER ;;\nDO 2;;\n")).toEqual([
      "SELECT 1",
      "SET NAMES utf8mb4",
      "DO 2",
    ]);
  });

  it("gives every statement of a dump whole", () => {
    const text = readFileSync(new URL("dumps/tables-84.sql", import.meta.url), "utf8");
    const items = mysql.parseScript(text).filter((item) => item.kind !== "clientCommand");
    const cut = dumpStatements(text);
    expect(cut).toHaveLength(items.length);
    expect(cut.map((sql) => mysql.parse(sql)[0]?.kind)).toEqual(items.map((item) => item.kind));
  });
});
