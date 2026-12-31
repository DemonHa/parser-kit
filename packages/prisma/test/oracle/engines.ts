// The Prisma schema engines the oracle asks: `@prisma/prisma-schema-wasm` as Prisma 6.19.3 and 7.10.1
// ship it (pinned in scripts/prisma-oracle.json and the workspace catalog), loaded in-process. The
// package is CommonJS and reads its .wasm with fs at require time, so it needs no network.
//
// `loadEngines()` never throws: where an engine can't load (the WASM on some Node version), it returns
// the reason, and the tests that need the engines skip with it in their title.

import { createRequire } from "node:module";
import { type EngineVersion, normalise } from "./normalise";

export type { EngineVersion } from "./normalise";
export const ENGINE_VERSIONS: readonly EngineVersion[] = ["6", "7"];

/** One schema file: its path (as the engine reports it) and its text. */
export type SchemaFile = readonly [path: string, text: string];

/** One engine error: the first line of its message (without `error: `), its file and its 1-based line. */
export interface EngineError {
  message: string;
  path: string;
  line: number;
}

interface Wasm {
  validate(params: string): void;
  get_dmmf(params: string): string;
  format(schema: string, params: string): string;
}

export interface Engine {
  version: EngineVersion;
  /** The package version installed under the alias. */
  packageVersion: string;
  /** Every error the engine reports, in its order; empty when the schema is valid. */
  validate(files: readonly SchemaFile[]): EngineError[];
  /** `get_dmmf`'s result, parsed. Throws the engine's error on an invalid schema. */
  dmmf(files: readonly SchemaFile[]): any;
  /** `get_dmmf`'s result as the engine returns it, a JSON text (for the benches, which don't time parsing it). */
  dmmfText(files: readonly SchemaFile[]): string;
  /** `prisma format` on each file, in the input order. */
  format(files: readonly SchemaFile[]): SchemaFile[];
}

export const ALIASES: Record<EngineVersion, string> = {
  "6": "@prisma/prisma-schema-wasm-6",
  "7": "@prisma/prisma-schema-wasm-7",
};

const require = createRequire(import.meta.url);

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are what it strips.
const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * Splits a P1012 message into its errors. Each starts `error: <message>` (which may run over several
 * lines; only its first is kept) and has a `  -->  <path>:<line>` line after the message.
 */
export const parseErrors = (message: string): EngineError[] => {
  const errors: EngineError[] = [];
  const pattern = /^error: (.*)\n(?:(?!error: )[^\n]*\n)*?\s*-->\s+(.*):(\d+)$/gm;
  for (const match of message.replace(ANSI, "").matchAll(pattern))
    errors.push({ message: match[1]!.trimEnd(), path: match[2]!, line: Number(match[3]) });
  if (errors.length === 0) throw new Error(`An engine error with no error line in it: ${message}`);
  // An error whose location the pattern missed would otherwise vanish: count them.
  const count = message.replace(ANSI, "").match(/^error: /gm)?.length ?? 0;
  if (count !== errors.length)
    throw new Error(`An engine error with ${count} errors but ${errors.length} locations: ${message}`);
  return errors;
};

const engineError = (thrown: unknown): string => {
  const text = thrown instanceof Error ? thrown.message : String(thrown);
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.message === "string") return parsed.message;
  } catch {}
  return text;
};

const wrap = (version: EngineVersion, wasm: Wasm, packageVersion: string): Engine => {
  const dmmfText = (files: readonly SchemaFile[]): string => {
    try {
      return wasm.get_dmmf(JSON.stringify({ prismaSchema: files, noColor: true }));
    } catch (thrown) {
      throw new Error(engineError(thrown));
    }
  };
  return {
    version,
    packageVersion,
    validate(files) {
      try {
        wasm.validate(JSON.stringify({ prismaSchema: files, noColor: true }));
        return [];
      } catch (thrown) {
        return parseErrors(engineError(thrown));
      }
    },
    dmmf: (files) => JSON.parse(dmmfText(files)),
    dmmfText,
    format(files) {
      const params = JSON.stringify({
        textDocument: { uri: "file:/dev/null" },
        options: { tabSize: 2, insertSpaces: true },
      });
      return JSON.parse(wasm.format(JSON.stringify(files), params));
    },
  };
};

export type Loaded = { ok: true; engines: Record<EngineVersion, Engine> } | { ok: false; reason: string };

let loaded: Loaded | undefined;

export const loadEngines = (): Loaded => {
  if (loaded) return loaded;
  try {
    const engines = {} as Record<EngineVersion, Engine>;
    for (const version of ENGINE_VERSIONS) {
      const wasm: Wasm = require(ALIASES[version]);
      const { version: packageVersion } = require(`${ALIASES[version]}/package.json`);
      engines[version] = wrap(version, wasm, packageVersion);
    }
    loaded = { ok: true, engines };
  } catch (thrown) {
    loaded = { ok: false, reason: `the Prisma engines don't load on Node ${process.version}: ${String(thrown)}` };
  }
  return loaded;
};

/**
 * Asks an engine about a schema. With `normalise` (the default), each file is fitted to the engine's
 * datasource rules first (normalise.ts) and the lines it reports are mapped back to the original text.
 */
export const ask = (
  engine: Engine,
  files: readonly SchemaFile[],
  options: { normalise?: boolean } = {},
): EngineError[] => {
  if (options.normalise === false) return engine.validate(files);
  const fitted = files.map(([path, text]) => [path, normalise(text, engine.version)] as const);
  const errors = engine.validate(fitted.map(([path, n]) => [path, n.text] as const));
  return errors.map((error) => {
    const file = fitted.find(([path]) => path === error.path);
    return file ? { ...error, line: file[1].line(error.line) } : error;
  });
};
