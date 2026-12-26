import type { StringifyOptions } from "../src/postgres/print/index";

// The printer's option sets, shared by the fixed-list round trips
// (`stringify.test.ts`) and the property tests (`property.test.ts`).

import { WIDTHS } from "./harness/round-trip";

/** The widths every round trip runs at (`harness/round-trip.ts`). */
export { WIDTHS };

/** Every width, then each non-default option. */
export const STRINGIFY_OPTIONS: StringifyOptions[] = [
  ...WIDTHS.map((width) => ({ width })),
  { keywordCase: "lower", identifierQuote: "always", strings: "escape" },
  { width: 40, keywordCase: "lower", identifierQuote: "always", strings: "escape", indent: "\t" },
  { semicolons: "never" },
  { semicolons: "between", width: 40, indent: 4 },
];
