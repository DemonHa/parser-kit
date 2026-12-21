// What the generated block modules call in place of their `// →` and
// `// throws:` comments (see blocks.test.ts).

import { ParseError } from "@parser-kit/core";
import { expect } from "vitest";

/** The assertions that have run, by their `where` label. */
const ran = new Set<string>();

/** The labels in `assertions` whose assertion never ran (on a branch the block never takes). */
export const notRun = (assertions: string[]): string[] => assertions.filter((where) => !ran.has(where));

/** `expr; // → value`: the expression equals the value (`toStrictEqual`, so a key the value leaves out must be absent, not `undefined`). */
export function __check(where: string, actual: () => unknown, expected: unknown): void {
  ran.add(where);
  expect(actual(), where).toStrictEqual(expected);
}

/** `expr; // throws: message`: the expression throws a ParseError whose `msg` is the message. */
export function __throws(where: string, run: () => unknown, message: string): void {
  ran.add(where);
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, `${where}: expected a ParseError`).toBeInstanceOf(ParseError);
  expect((caught as ParseError).msg, where).toBe(message);
}
