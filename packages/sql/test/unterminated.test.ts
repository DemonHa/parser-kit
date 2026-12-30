import { describe, it } from "vitest";
import { mysql } from "../src/mysql/index";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { checkReturns, type Recovering } from "./harness/bounded";

// Input that ends inside a lexical construct, in every dialect, through all
// four entry points: each must return (or throw a ParseError) within a time
// bound, and a diagnosis must not grow without bound. MySQL's `diagnose` once
// looped forever at the end of an open versioned comment
// (`mysql/unterminated.test.ts`); this holds every dialect to the same, over
// each construct that reads to a closing delimiter. Each text is also tried
// after a statement, inside one, and after a complete one, since recovery
// differs at each.

const CONSTRUCTS = [
  // strings, every quote and prefix
  "'abc",
  "'a''",
  "'a\\'",
  '"abc',
  "`abc",
  "[abc",
  "[a]]b",
  "N'abc",
  "n'abc",
  "E'abc",
  "e'a\\'",
  "X'ab",
  "x'ab",
  "B'01",
  "b'01",
  "U&'ab",
  'U&"ab',
  "_utf8mb4'abc",
  "_binary X'ab",
  "$$abc",
  "$tag$abc",
  "$tag$abc$ta",
  "q'[abc",
  "Q'{abc",
  // comments: block, nested, hints, versioned, line
  "/* x",
  "/* /* x */",
  "/*+ x",
  "/*! x",
  "/*!",
  "/*!5",
  "/*!50100",
  "/*!50100 x",
  "/*!50100 /*! y",
  "/*!50100 /* y",
  "/*!50100 /*+ y */",
  "-- x",
  "# x",
  // client commands and script syntax
  "\\copy t from stdin\n1\t2",
  "COPY t FROM stdin;\n1\t2",
  "\\",
  "\\x",
  "DELIMITER",
  "DELIMITER $$\nSELECT 1",
  "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1;",
  ".",
  ".mode",
  ".headers on\nSELECT '",
  "GO",
  "GO 2\nSELECT '",
  ":r",
  ":setvar x",
  "$(x",
  // variables
  "@'a",
  "@`a",
  '@"a',
  "@@",
];
const PREFIXES = ["", "SELECT 1 ", "SELECT ", "CREATE TABLE t (a int ", "SELECT 1;\n", "BEGIN\n"];

const DIALECTS: [string, Recovering][] = [
  ["postgres", postgres],
  ["mysql", mysql],
  ["mysql ANSI_QUOTES, NO_BACKSLASH_ESCAPES", mysql.withMode(["ANSI_QUOTES", "NO_BACKSLASH_ESCAPES"])],
  ["sqlite", sqlite],
  ["sqlserver", sqlserver],
  ["sqlserver QUOTED_IDENTIFIER_OFF", sqlserver.withMode(["QUOTED_IDENTIFIER_OFF"])],
];

describe("every dialect returns on input that ends inside a construct", () => {
  for (const [name, dialect] of DIALECTS) {
    it(name, () => {
      for (const prefix of PREFIXES)
        for (const construct of CONSTRUCTS) checkReturns(name, dialect, prefix + construct);
    });
  }
});
