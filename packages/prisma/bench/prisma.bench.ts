import { bench, describe } from "vitest";
import { prismaSchema } from "../src/index";
import { resolve } from "../src/resolve/index";
import { CORPUS, type Group, schemaFiles } from "../test/corpus/corpus";
import { classify } from "../test/oracle/classes";
import type { SchemaFile } from "../test/oracle/engines";
import { allMutants } from "../test/oracle/mutants";
import { normalise } from "../test/oracle/normalise";
import { readGolden } from "../test/oracle/verdicts";
import { engine, engineValidate, prismaAst } from "./incumbent";

// Benchmark `@parser-kit/prisma` against Prisma's own schema engine and `@mrleebo/prisma-ast` on the
// corpus in `test/corpus/` (see `incumbent.ts` for what each incumbent measures). Our side reads each
// document as written; the engine gets it normalised for Prisma 7 (`url` lines blanked:
// test/oracle/normalise.ts), done once here, outside the timed loops.
//
// The valid-input groups time the documents Prisma 7's engine accepts and `@mrleebo/prisma-ast` reads
// (it throws on a few valid ones; counted below), so every contender reads the same documents and none
// takes an error path. The malformed group times error paths on purpose.

interface Doc {
  name: string;
  group: Group;
  /** As written, for our side and prisma-ast. */
  text: string;
  /** Normalised for Prisma 7, for the engine. */
  files: SchemaFile[];
}

const toEngine = (files: readonly SchemaFile[]): SchemaFile[] =>
  files.map(([path, text]) => [path, normalise(text, "7").text] as const);

const readsWithAst = (text: string): boolean => {
  try {
    prismaAst(text);
    return true;
  } catch {
    return false;
  }
};
const accepted = CORPUS.filter((entry) => entry.verdict["7"] === "valid");
const SINGLE: Doc[] = accepted
  .filter((entry) => entry.files === undefined)
  .map((entry) => {
    const files = schemaFiles(entry);
    return { name: entry.path, group: entry.group, text: files[0]![1], files: toEngine(files) };
  });
const DOCS = SINGLE.filter((doc) => readsWithAst(doc.text));
const SETS = accepted
  .filter((entry) => entry.files !== undefined)
  .map((entry) => {
    const files = schemaFiles(entry);
    return { name: entry.path, ours: files.map(([path, text]) => ({ path, text })), engine: toEngine(files) };
  });
const REAL_GROUPS: readonly Group[] = ["database-io", "real", "examples"];
const REAL = DOCS.filter((doc) => REAL_GROUPS.includes(doc.group));

// The mutants (test/oracle/mutants.ts) of single files on which Prisma 7 reports a syntax error (from
// the verdict golden) and `diagnose` reports one too: both take their error paths.
const golden = readGolden();
const MALFORMED = allMutants()
  .filter((m) => m.files === undefined)
  .filter((m) => (golden[m.id]?.["7"] ?? []).some(([, message]) => classify(message).class === "syntax"))
  .filter((m) => prismaSchema.diagnose(m.text).errors.length > 0)
  .map((m) => ({ text: m.text, files: m.exempt ? [[m.source, m.text] as const] : toEngine([[m.source, m.text]]) }));

// Sanity checks at collection time: every timed valid document parses and resolves without errors here
// and is accepted by the engine; every malformed one is rejected by both.
for (const doc of DOCS) {
  if (prismaSchema.diagnose(doc.text).errors.length > 0) throw new Error(`corpus document fails to parse: ${doc.name}`);
  if (resolve(prismaSchema.parse(doc.text)).errors.length > 0) throw new Error(`resolve reports errors: ${doc.name}`);
  if (engineValidate(doc.files) > 0) throw new Error(`the engine rejects: ${doc.name}`);
}
for (const set of SETS) {
  if (prismaSchema.diagnoseFiles(set.ours).errors.length > 0)
    throw new Error(`schema folder fails to parse: ${set.name}`);
  if (resolve(prismaSchema.parseFiles(set.ours)).errors.length > 0) throw new Error(`resolve reports: ${set.name}`);
  if (engineValidate(set.engine) > 0) throw new Error(`the engine rejects: ${set.name}`);
}
for (const m of MALFORMED) if (engineValidate(m.files) === 0) throw new Error("the engine accepts a malformed mutant");
const kb = (docs: { text: string }[]) =>
  (docs.reduce((n, d) => n + Buffer.byteLength(d.text, "utf8"), 0) / 1024).toFixed(1);
// eslint-disable-next-line no-console
console.log(
  `\n[corpus, against Prisma ${engine.packageVersion}] timed: ${DOCS.length}/${SINGLE.length} documents ` +
    `(${kb(DOCS)} KB) read by prisma-ast | real-world: ${REAL.length} (${kb(REAL)} KB) | ` +
    `schema folders: ${SETS.length} | malformed mutants: ${MALFORMED.length}\n`,
);

/** The four contenders over `docs`. */
function contenders(docs: Doc[]) {
  bench("@parser-kit/prisma parse", () => {
    for (const doc of docs) prismaSchema.parse(doc.text);
  });
  bench("@parser-kit/prisma parse + resolve", () => {
    for (const doc of docs) resolve(prismaSchema.parse(doc.text));
  });
  bench("@mrleebo/prisma-ast getSchema", () => {
    for (const doc of docs) prismaAst(doc.text);
  });
  bench("Prisma engine validate", () => {
    for (const doc of docs) engineValidate(doc.files);
  });
}

describe("whole corpus", () => {
  contenders(DOCS);
});

describe("real-world schemas", () => {
  contenders(REAL);
});

// prisma-ast reads one file at a time, so it has no row here.
describe("schema folders", () => {
  bench("@parser-kit/prisma parseFiles", () => {
    for (const set of SETS) prismaSchema.parseFiles(set.ours);
  });
  bench("@parser-kit/prisma parseFiles + resolve", () => {
    for (const set of SETS) resolve(prismaSchema.parseFiles(set.ours));
  });
  bench("Prisma engine validate", () => {
    for (const set of SETS) engineValidate(set.engine);
  });
});

// --- diagnose: on valid input it should cost what parse costs ---
describe("diagnose, valid input: whole corpus", () => {
  bench("@parser-kit/prisma diagnose", () => {
    for (const doc of DOCS) prismaSchema.diagnose(doc.text);
  });
  bench("@parser-kit/prisma parse", () => {
    for (const doc of DOCS) prismaSchema.parse(doc.text);
  });
});

// --- diagnose on malformed input: error recovery against the engine's rejection ---
// The engine's time includes splitting its error text into errors (test/oracle/engines.ts).
describe("diagnose, malformed input with syntax errors for both", () => {
  bench("@parser-kit/prisma diagnose", () => {
    for (const m of MALFORMED) prismaSchema.diagnose(m.text);
  });
  bench("Prisma engine validate", () => {
    for (const m of MALFORMED) engineValidate(m.files);
  });
});
