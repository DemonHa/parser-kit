import { readdirSync, readFileSync } from "node:fs";
import { splitPsqlScript } from "./psql-split";
import * as dml from "./stringify-cases/dml";
import * as objects from "./stringify-cases/objects";
import * as query from "./stringify-cases/query";
import * as roles from "./stringify-cases/roles";
import * as tables from "./stringify-cases/tables";

// Source lists that several test files read.

/** Each printer family's own cases and the nested variants its printer reads. */
export const FAMILY_CASES: Record<string, { cases: string[]; kinds: string[] }> = {
  query,
  dml,
  tables,
  objects,
  roles,
};

/** The pg_dump fixtures, whole, in directory order. */
export const DUMP_FILES: { file: string; text: string }[] = readdirSync(new URL("./fixtures/pg-dump/", import.meta.url))
  .filter((file) => file.endsWith(".sql"))
  .map((file) => ({ file, text: readFileSync(new URL(`./fixtures/pg-dump/${file}`, import.meta.url), "utf8") }));

/** Every statement of the pg_dump fixtures, split as psql would, parsing or not. */
export const DUMP_STATEMENTS: string[] = DUMP_FILES.flatMap(({ text }) => splitPsqlScript(text).statements).map(
  (statement) => statement.sql,
);
