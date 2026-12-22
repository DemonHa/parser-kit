// Loading a workspace: an entry file and every file its `use` / `reuse`
// statements reach, read through a host the caller supplies (the package reads
// no files itself). Each file is parsed once, in breadth-first import order,
// so import cycles are fine. Which imported names are visible where is
// `resolve()`'s concern, not loading's.
//
// The sync and async APIs share one generator: it yields each path to read and
// receives its text, so the two drivers can't drift apart.

import { ParseError, type Position } from "@parser-kit/core";
import type { DbmlDocument, Use } from "./ast";

/** Where a workspace's files come from. Paths are strings the host understands; the package never touches a file system. */
export interface WorkspaceHost {
  /** The file's text, or `undefined` when there is no such file. */
  read(path: string): string | undefined;
  /**
   * The path a `use` names, from the importing file's path and the path as
   * written. Defaults to `resolveDbmlPath`, which reads paths as `/`-separated.
   */
  resolvePath?(importer: string, specifier: string): string;
}

/** A `WorkspaceHost` whose `read` may return a promise, for `parseWorkspaceAsync` and `diagnoseWorkspaceAsync`. */
export interface AsyncWorkspaceHost {
  read(path: string): string | undefined | Promise<string | undefined>;
  resolvePath?(importer: string, specifier: string): string;
}

/** One `use` / `reuse` statement of a file and where it led. */
export interface FileImport {
  use: Use;
  /** The resolved path of the file it names. */
  path: string;
  /** Whether the host had that file. */
  found: boolean;
}

/** A loaded file: its path, its tree and its imports. */
export interface DbmlFile {
  path: string;
  document: DbmlDocument;
  imports: FileImport[];
}

/** An entry file and every file it reaches, each once, entry first. */
export interface DbmlWorkspace {
  type: "workspace";
  entry: string;
  files: DbmlFile[];
}

/** An error in one file of a workspace. */
export interface FileError {
  path: string;
  error: ParseError;
}

/**
 * The default `resolvePath`, as `@dbml/core` resolves a `use` path: joined to
 * the importing file's folder (a leading `/` starts at the root), `.` and `..`
 * segments resolved (never above the root), and `.dbml` added unless the
 * path already ends in it.
 */
export const resolveDbmlPath = (importer: string, specifier: string): string => {
  const rooted = specifier.startsWith("/");
  const parts = rooted
    ? []
    : importer
        .split("/")
        .slice(0, -1)
        .filter((part) => part !== "");
  for (const part of specifier.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  const path = (rooted || importer.startsWith("/") ? "/" : "") + parts.join("/");
  return path.endsWith(".dbml") ? path : `${path}.dbml`;
};

type Diagnose = (text: string) => { ast: DbmlDocument; errors: ParseError[] };
type Loaded = { workspace: DbmlWorkspace; errors: FileError[] };

const start: Position = { row: 1, col: 0 };
const before = (a: Position, b: Position) => a.row - b.row || a.col - b.col;

function* load(
  entry: string,
  diagnose: Diagnose,
  resolvePath: (importer: string, specifier: string) => string,
): Generator<string, Loaded, string | undefined> {
  const files: DbmlFile[] = [];
  const own: ParseError[][] = [];
  const queue = [entry];
  const loaded = new Set<string>();
  const queued = new Set(queue);
  for (const path of queue) {
    const text = yield path;
    if (text === undefined) continue;
    loaded.add(path);
    const { ast, errors } = diagnose(text);
    const imports: FileImport[] = [];
    for (const element of ast.elements) {
      if (element.type !== "use") continue;
      const target = resolvePath(path, element.path.value);
      imports.push({ use: element, path: target, found: false });
      if (!queued.has(target)) {
        queued.add(target);
        queue.push(target);
      }
    }
    files.push({ path, document: ast, imports });
    own.push(errors);
  }
  const errors: FileError[] = [];
  if (!loaded.has(entry)) {
    errors.push({ path: entry, error: new ParseError(`Cannot find the entry file "${entry}"`, start, start) });
  }
  files.forEach((file, index) => {
    const found = file.imports.flatMap((link) => {
      link.found = loaded.has(link.path);
      if (link.found) return [];
      const { span, value } = link.use.path;
      return [new ParseError(`Cannot find "${value}" (resolved to "${link.path}")`, span.start, span.end)];
    });
    const sorted = [...own[index]!, ...found].sort((a, b) => before(a.start, b.start));
    for (const error of sorted) errors.push({ path: file.path, error });
  });
  return { workspace: { type: "workspace", entry, files }, errors };
}

/** Run the loader, reading each file synchronously. */
export const loadSync = (entry: string, host: WorkspaceHost, diagnose: Diagnose): Loaded => {
  const run = load(entry, diagnose, host.resolvePath?.bind(host) ?? resolveDbmlPath);
  let step = run.next();
  while (!step.done) step = run.next(host.read(step.value));
  return step.value;
};

/** Run the loader, awaiting each read. */
export const loadAsync = async (entry: string, host: AsyncWorkspaceHost, diagnose: Diagnose): Promise<Loaded> => {
  const run = load(entry, diagnose, host.resolvePath?.bind(host) ?? resolveDbmlPath);
  let step = run.next();
  while (!step.done) step = run.next(await host.read(step.value));
  return step.value;
};
