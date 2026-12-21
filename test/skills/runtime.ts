// What the generated block modules call in place of their `// →` and
// `// throws:` comments (see blocks.test.ts).

import { ParseError } from "@parser-kit/core";
import { expect } from "vitest";

/** `expr; // → value`: the expression equals the value (deeply, as `toEqual`). */
export function __check(where: string, actual: () => unknown, expected: unknown): void {
  expect(actual(), where).toEqual(expected);
}

/** `expr; // throws: message`: the expression throws a ParseError whose `msg` is the message. */
export function __throws(where: string, run: () => unknown, message: string): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught, `${where}: expected a ParseError`).toBeInstanceOf(ParseError);
  expect((caught as ParseError).msg, where).toBe(message);
}
