// The sources the SQL Server parity goldens pin, by root: each slice's corpus
// is added here (T3: expressions, conditions and the list-only SELECT), so
// parity.test.ts stays one file a filtered `-u` can regenerate alone.

import {
  CONDITIONS,
  MALFORMED_CONDITIONS,
  MALFORMED_SCALARS,
  MALFORMED_STATEMENTS,
  SCALARS,
  STATEMENTS,
} from "./expression-corpus";

/** Valid sources, whose ASTs (spans included) the AST golden pins. */
export const PARITY = { scalars: SCALARS, conditions: CONDITIONS, statements: STATEMENTS } as const;

/** Malformed sources, whose diagnostics (and recovered ASTs) the diagnostics golden pins. */
export const PARITY_MALFORMED = {
  scalars: MALFORMED_SCALARS,
  conditions: MALFORMED_CONDITIONS,
  statements: MALFORMED_STATEMENTS,
} as const;
