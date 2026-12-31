// How `resolve()` reports: errors and warnings as `ParseError`s, sorted by position at the end, and how
// a message names a value. Messages state the problem and name what is at fault, in the kit's words,
// never the engine's.

import { ParseError, type Span } from "@parser-kit/core";
import type { Expression } from "../ast";

export class Reporter {
  readonly errors: ParseError[] = [];
  readonly warnings: ParseError[] = [];
  /** The file each error and warning is in (null for a single document). */
  readonly paths = new Map<ParseError, string | null>();

  constructor(private readonly pathOf: (span: Span) => string | null = () => null) {}

  error(message: string, span: Span): void {
    this.push(this.errors, message, span);
  }

  warn(message: string, span: Span): void {
    this.push(this.warnings, message, span);
  }

  private push(list: ParseError[], message: string, span: Span): void {
    const error = new ParseError(message, span.start, span.end);
    list.push(error);
    this.paths.set(error, this.pathOf(span));
  }

  get hasErrors(): boolean {
    return this.errors.length > 0;
  }
}

const byPosition = (a: ParseError, b: ParseError): number => a.start.row - b.start.row || a.start.col - b.start.col;

export const sorted = (errors: ParseError[]): ParseError[] => [...errors].sort(byPosition);

/** An expression as written, for messages: `1`, `"a"`, `now()`, `[a, b]`. */
export const show = (expression: Expression): string => {
  switch (expression.kind) {
    case "string":
      return JSON.stringify(expression.value);
    case "number":
      return expression.raw ?? String(expression.value);
    case "constant":
      return expression.value;
    case "array":
      return `[${expression.items.map(show).join(", ")}]`;
    case "function":
      return `${expression.name}(${expression.args.map((a) => (a.name ? `${a.name.value}: ` : "") + (a.value ? show(a.value) : "")).join(", ")})`;
    case "object":
      return `{ ${expression.members.map((m) => `${m.name.value}: ${show(m.value)}`).join(", ")} }`;
  }
};

/** What kind of value an expression is, for messages: `a string`, `a number`. */
export const kindOf = (expression: Expression): string => {
  switch (expression.kind) {
    case "string":
      return "a string";
    case "number":
      return "a number";
    case "constant":
      return "a constant";
    case "array":
      return "a list";
    case "function":
      return "a function";
    case "object":
      return "an object";
  }
};

/** `Expected a string but found a number (1)`. */
export const mismatch = (what: string, found: Expression): string =>
  `Expected ${what} but found ${kindOf(found)} (${show(found)})`;
