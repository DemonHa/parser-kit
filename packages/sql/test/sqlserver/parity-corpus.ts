// The sources the SQL Server parity goldens pin, by root: each slice's corpus
// is added here (T3: expressions, conditions and the list-only SELECT; T4:
// CREATE TABLE, ALTER TABLE and CREATE INDEX; T5a: queries and views; T6: DROP,
// SET and USE, and whole scripts through the scripts root; T6b: modules, IF,
// BEGIN…END, DECLARE, EXEC, PRINT and ENABLE / DISABLE TRIGGER; T7: DML), so parity.test.ts stays one file
// a filtered `-u` can regenerate alone. The goldens run under the default mode,
// so the tables corpus's QUOTED_IDENTIFIER ON sources join it too.

import { DML_ON_ONLY, DML_STATEMENTS, MALFORMED_DML_STATEMENTS } from "./dml-corpus";
import {
  CONDITIONS,
  MALFORMED_CONDITIONS,
  MALFORMED_SCALARS,
  MALFORMED_STATEMENTS,
  SCALARS,
  STATEMENTS,
} from "./expression-corpus";
import { MALFORMED_MODULES, MODULE_ON_ONLY, MODULE_STATEMENTS } from "./module-corpus";
import {
  MALFORMED_SCRIPT_STATEMENTS,
  MALFORMED_SCRIPTS,
  OBJECT_STATEMENTS,
  OBJECTS_ON_ONLY,
  PROCEDURAL_ON_ONLY,
  PROCEDURAL_STATEMENTS,
  SCRIPT_CASES,
} from "./script-corpus";
import { MALFORMED_SELECT_STATEMENTS, SELECT_ON_ONLY, SELECT_STATEMENTS } from "./select-corpus";
import { MALFORMED_TABLE_STATEMENTS, TABLE_STATEMENTS, TABLES_ON_ONLY } from "./tables-corpus";

/** Valid sources, whose ASTs (spans included) the AST golden pins. */
export const PARITY = {
  scalars: SCALARS,
  conditions: CONDITIONS,
  statements: [
    ...STATEMENTS,
    ...TABLE_STATEMENTS,
    ...TABLES_ON_ONLY,
    ...SELECT_STATEMENTS,
    ...SELECT_ON_ONLY,
    ...OBJECT_STATEMENTS,
    ...OBJECTS_ON_ONLY,
    ...PROCEDURAL_STATEMENTS,
    ...PROCEDURAL_ON_ONLY,
    ...MODULE_STATEMENTS,
    ...MODULE_ON_ONLY,
    ...DML_STATEMENTS,
    ...DML_ON_ONLY,
  ],
  scripts: SCRIPT_CASES,
} as const;

/** Malformed sources, whose diagnostics (and recovered ASTs) the diagnostics golden pins. */
export const PARITY_MALFORMED = {
  scalars: MALFORMED_SCALARS,
  conditions: MALFORMED_CONDITIONS,
  statements: [
    ...MALFORMED_STATEMENTS,
    ...MALFORMED_TABLE_STATEMENTS,
    ...MALFORMED_SELECT_STATEMENTS,
    ...MALFORMED_SCRIPT_STATEMENTS,
    ...MALFORMED_MODULES,
    ...MALFORMED_DML_STATEMENTS,
  ],
  scripts: MALFORMED_SCRIPTS,
} as const;
