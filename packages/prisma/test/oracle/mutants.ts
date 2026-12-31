// The corpus's mutants, for the acceptance differential (from the lexer slice on): each valid
// single-file document of a mutated group (corpus.ts) gets a fixed quota of mutants, drawn from a seed
// derived from its path alone, so adding a file only adds rows and parallel slices don't churn each
// other's. Both engines' answers on every mutant are cached in verdicts.golden.json (verdicts.ts).
//
// The operators: drop a line, duplicate a line, delete a token, and splice in a block keyword. The
// tokens are this harness's rough reading (words, strings, comments, numbers, `@@` and single
// characters), not the grammar's: a mutation only has to be plausible damage.

import { createHash } from "node:crypto";
import config from "../../../../scripts/prisma-oracle.json";
import { mutatedEntries, schemaFiles } from "../corpus/corpus";
import { datasourceBlocks } from "./normalise";

export type MutationOp = "drop-line" | "duplicate-line" | "delete-token" | "splice-keyword";

export interface Mutant {
  /** `<source>#<n>`: stable while the source and its quota don't change. */
  id: string;
  /** The corpus document it comes from (its path in the corpus). */
  source: string;
  op: MutationOp;
  /** The 1-based line a line operator dropped or duplicated. */
  line?: number;
  text: string;
  /** The first 16 hex digits of the text's SHA-256: a golden row with another hash is stale. */
  hash: string;
  /** A dropped or duplicated `datasource` line: the engines get the text as it is, not normalised. */
  exempt: boolean;
}

const OPS: readonly MutationOp[] = ["drop-line", "duplicate-line", "delete-token", "splice-keyword"];
const KEYWORDS = ["model", "enum", "type", "view", "datasource", "generator"] as const;
const TOKEN = /"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|[\p{L}\p{N}_-]+|@@|\S/gu;

export const textHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** FNV-1a over the path: the seed. */
const seedOf = (path: string): number => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193) >>> 0;
  return hash;
};

/** mulberry32: a small, stable PRNG, so the mutants never depend on Math.random or the platform. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const mutantsOf = (source: string, text: string, quota: number = config.mutantsPerFile): Mutant[] => {
  const next = random(seedOf(source));
  const pick = (n: number) => Math.floor(next() * n);
  // Lines with their ends, so CRLF stays CRLF; a final line with no text isn't a candidate.
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const datasourceLines = new Set(
    datasourceBlocks(lines.map((l) => l.replace(/\r?\n$/, ""))).flatMap(([open, close]) =>
      Array.from({ length: close - open + 1 }, (_, k) => open + k),
    ),
  );
  const tokens = [...text.matchAll(TOKEN)].map((m) => [m.index!, m[0]] as const);
  const seen = new Set([text]);
  const mutants: Mutant[] = [];
  for (let attempt = 0; mutants.length < quota && attempt < quota * 50; attempt++) {
    const op = OPS[pick(OPS.length)]!;
    let mutated: string;
    let line: number | undefined;
    if (op === "drop-line" || op === "duplicate-line") {
      if (lines.length === 0) continue;
      const i = pick(lines.length);
      line = i + 1;
      const copy = [...lines];
      if (op === "drop-line") copy.splice(i, 1);
      else copy.splice(i, 0, lines[i]!.endsWith("\n") ? lines[i]! : `${lines[i]}\n`);
      mutated = copy.join("");
    } else {
      if (tokens.length === 0) continue;
      const [at, token] = tokens[pick(tokens.length)]!;
      mutated =
        op === "delete-token"
          ? text.slice(0, at) + text.slice(at + token.length)
          : `${text.slice(0, at)}${KEYWORDS[pick(KEYWORDS.length)]} ${text.slice(at)}`;
    }
    if (seen.has(mutated)) continue;
    seen.add(mutated);
    mutants.push({
      id: `${source}#${mutants.length}`,
      source,
      op,
      ...(line === undefined ? {} : { line }),
      text: mutated,
      hash: textHash(mutated),
      exempt: line !== undefined && datasourceLines.has(line - 1),
    });
  }
  if (mutants.length < quota) throw new Error(`${source}: only ${mutants.length} distinct mutants of ${quota}`);
  return mutants;
};

/** Every mutant of the corpus, in corpus order. */
export const allMutants = (): Mutant[] =>
  mutatedEntries().flatMap((entry) => schemaFiles(entry).flatMap(([path, text]) => mutantsOf(path, text)));
