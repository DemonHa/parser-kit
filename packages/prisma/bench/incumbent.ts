import { getSchema } from "@mrleebo/prisma-ast";
import { type Engine, loadEngines, type SchemaFile } from "../test/oracle/engines";

// The incumbents the Prisma benches time `@parser-kit/prisma` against, and what each one measures.
//
// - Prisma's own schema engine, `@prisma/prisma-schema-wasm` as Prisma 7.10.1 ships it (the oracle's
//   pin, loaded through `test/oracle/engines.ts`), in-process and warm. Prisma 6.19.3's engine isn't
//   timed: it requires `url` in the datasource, which Prisma 7 forbids, so it would time another
//   document, and the plan's targets are against Prisma 7.
//   - `validate`: the engine's parse and its whole validation (names, types, attributes,
//     relations, the connector's checks), plus the JSON request it is handed. It returns nothing on
//     a valid schema and throws its errors on an invalid one. The closest match to `prismaSchema.parse`
//     followed by `resolve()`, which check less (see packages/prisma/AGENTS.md).
//   - `get_dmmf`: `validate`'s work, then the DMMF built and serialised as JSON (a string many times
//     the schema's size). The string is returned unparsed, so parsing it isn't timed.
// - `@mrleebo/prisma-ast` 0.16.0 (MIT), a JavaScript PSL parser on chevrotain: `getSchema` lexes,
//   parses and builds its tree (comments and attributes kept); it validates nothing. The JavaScript
//   baseline for `prismaSchema.parse`.

// The benches compare against the engine, so where its WASM can't load they fail to collect, naming
// the reason (the tests skip instead).
const loaded = loadEngines();
if (!loaded.ok) throw new Error(loaded.reason);

/** Prisma 7.10.1's engine. */
export const engine: Engine = loaded.engines["7"];

/** The engine's `validate`: its errors, or none. */
export const engineValidate = (files: readonly SchemaFile[]): number => engine.validate(files).length;

/** The engine's `get_dmmf`, returning the JSON text's length (the text isn't parsed). */
export const engineDmmf = (files: readonly SchemaFile[]): number => engine.dmmfText(files).length;

/** `@mrleebo/prisma-ast`'s parse of one file. */
export const prismaAst = (text: string): unknown => getSchema(text);
