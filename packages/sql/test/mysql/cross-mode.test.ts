// Printing a tree parsed in one mode set for another (parent plan §2.3): the
// printer prints for its own mode, from a mode-neutral tree. Each case pins the
// text and checks it parses under the target mode; the oracle job evaluates
// both sides on the servers (oracle.test.ts).

import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { CROSS_MODE } from "./expression-corpus";

describe("printing for another mode", () => {
  for (const { source, from, to, printed } of CROSS_MODE) {
    it(`prints ${source} from ${from.join(",") || "default"} for ${to.join(",") || "default"}`, () => {
      const tree = createMysqlGrammar(from).expression.parse(source);
      const text = createMysqlPrinter(to).expr(tree);
      expect(text).toBe(printed);
      expect(() => createMysqlGrammar(to).expression.parse(text)).not.toThrow();
    });
  }
});
