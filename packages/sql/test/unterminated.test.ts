import { describe, it } from "vitest";
import { mysql } from "../src/mysql/index";
import { postgres } from "../src/postgres/index";
import { sqlite } from "../src/sqlite/index";
import { sqlserver } from "../src/sqlserver/index";
import { checkEachReturns, type Recovering } from "./harness/bounded";
import { CONSTRUCTS, PREFIXES } from "./unterminated-cases";

// Input that ends inside a lexical construct, in every dialect, through all
// four entry points: each must return (or throw a ParseError) within a time
// bound, and a diagnosis must not grow without bound. MySQL's `diagnose` once
// looped forever at the end of an open versioned comment
// (`mysql/unterminated.test.ts`); this holds every dialect to the same, over
// each construct that reads to a closing delimiter, in each of the contexts
// `unterminated-cases.ts` lists, since recovery differs between them.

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
      // One watchdog per batch of calls, not per call (see `checkEachReturns`): a thread per call
      // made this run ten times slower on a loaded machine than alone.
      const cases = PREFIXES.flatMap((prefix, p) =>
        CONSTRUCTS.map((construct, c) => ({ text: prefix + construct, from: `prefix ${p + 1}, construct ${c + 1}` })),
      );
      checkEachReturns(name, dialect, cases);
    });
  }
});
