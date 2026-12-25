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
   * written, or `undefined` when it names no file (reported as an error). The
   * default resolves paths as `@dbml/core` does: relative to
   * the importing file's folder, `.` and `..` applied but never above the
   * root, `.dbml` added unless the path ends in it, and an empty path or one
   * that starts at a root (`/`, `\`, `C:/`, `C:\` or a bare `C:`, once its `.`
   * and `..` are applied) not resolved; `\` reads as `/` throughout. With the default, the entry path gets the same treatment
   * (but no `.dbml`); a host's own `resolvePath` gets the entry as given.
   */
  resolvePath?(importer: string, specifier: string): string | undefined;
}

/** A `WorkspaceHost` whose `read` may return a promise, for `parseWorkspaceAsync` and `diagnoseWorkspaceAsync`. */
export interface AsyncWorkspaceHost {
  read(path: string): string | undefined | Promise<string | undefined>;
  resolvePath?(importer: string, specifier: string): string | undefined;
}

/** One `use` / `reuse` statement of a file and where it led. */
export interface FileImport {
  use: Use;
  /** The resolved path of the file it names, or `null` when `resolvePath` resolved it to none. */
  path: string | null;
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

/** `path` with backslashes read as slashes, as `@dbml/core` reads paths. */
const slashes = (path: string): string => path.replace(/\\/g, "/");

/** `parts` with each segment of `path` applied: `..` pops (never past the root), `.` and empty segments are skipped. */
const segments = (parts: string[], path: string): string[] => {
  for (const part of slashes(path).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return parts;
};

const join = (path: string, parts: string[]): string => (slashes(path).startsWith("/") ? "/" : "") + parts.join("/");

/** The entry path as `@dbml/core` reads it: `\` read as `/`, `.` and `..` applied, never above the root. */
const normalizeEntry = (entry: string): string => join(entry, segments([], entry));

/** A path that starts at a root, as `@dbml/core` tests it: `/x` or `//x`, but not `//.x`, or a drive (`C:/`). */
const ROOT = /^\/(?!\/)|^\/\/(?!\.)|^[a-z]:\//i;

/**
 * Whether `@dbml/core` reads a `use` path as starting at a root. It decides
 * after applying the path's `.` and `..` (keeping a relative path's leading
 * `..`), and counts a bare drive (`C:`) as a root, so `./C:/x` and `a/../C:`
 * are roots and `///.x` is not.
 */
const rooted = (specifier: string): boolean => {
  const path = slashes(specifier);
  const absolute = ROOT.test(path);
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
    else if (part === ".." ? !absolute : part !== "." && part !== "") parts.push(part);
  }
  const body = parts.join("/");
  if (path.startsWith("//")) return absolute && !body.startsWith(".");
  return absolute || /^[a-z]:(\/|$)/i.test(body);
};

/**
 * The default `resolvePath`, as `@dbml/core` resolves a `use` path: `\` read
 * as `/`, joined to the importing file's folder, `.` and `..` segments
 * applied (never above the root), and `.dbml` added unless the path already
 * ends in it. An empty path, and one that starts at a root (see `rooted`),
 * resolve to nothing, as in `@dbml/core`; one that starts with `//` but
 * isn't a root (`///.x`) is read from the root, as `@dbml/core` reads it.
 */
const resolveDbmlPath = (importer: string, specifier: string): string | undefined => {
  if (!specifier || rooted(specifier)) return undefined;
  // A path core's root test calls absolute but that isn't a root once normalized (`///.x`) is read from the root.
  const folder = ROOT.test(slashes(specifier)) ? [] : segments([], importer).slice(0, -1);
  const path = join(importer, segments(folder, specifier));
  return path.endsWith(".dbml") ? path : `${path}.dbml`;
};

type Diagnose = (text: string) => { ast: DbmlDocument; errors: ParseError[] };
type Loaded = { workspace: DbmlWorkspace; errors: FileError[] };

const fileStart: Position = { row: 1, col: 0 };
const before = (a: Position, b: Position) => a.row - b.row || a.col - b.col;

function* load(
  entry: string,
  diagnose: Diagnose,
  resolvePath: (importer: string, specifier: string) => string | undefined,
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
      const target = resolvePath(path, element.path.value) ?? null;
      imports.push({ use: element, path: target, found: false });
      if (target !== null && !queued.has(target)) {
        queued.add(target);
        queue.push(target);
      }
    }
    files.push({ path, document: ast, imports });
    own.push(errors);
  }
  const errors: FileError[] = [];
  if (!loaded.has(entry)) {
    errors.push({ path: entry, error: new ParseError(`Cannot find the entry file "${entry}"`, fileStart, fileStart) });
  }
  files.forEach((file, index) => {
    const found = file.imports.flatMap((link) => {
      link.found = link.path !== null && loaded.has(link.path);
      if (link.found) return [];
      const { span, value } = link.use.path;
      const message =
        link.path === null
          ? `Cannot resolve "${value}" from "${file.path}"`
          : `Cannot find "${value}" (resolved to "${link.path}")`;
      return [new ParseError(message, span.start, span.end)];
    });
    const sorted = [...own[index]!, ...found].sort((a, b) => before(a.start, b.start));
    for (const error of sorted) errors.push({ path: file.path, error });
  });
  return { workspace: { type: "workspace", entry, files }, errors };
}

/** The loader for `entry` and `host`: a host's own `resolvePath` gets the entry as given, the default a normalized one. */
const begin = (entry: string, host: WorkspaceHost | AsyncWorkspaceHost, diagnose: Diagnose) =>
  host.resolvePath
    ? load(entry, diagnose, host.resolvePath.bind(host))
    : load(normalizeEntry(entry), diagnose, resolveDbmlPath);

/**
 * What a read gave, checked: a string or `undefined`. Untyped callers can hand
 * the sync API an async `read`, or a read that returns a buffer; either would
 * otherwise fail deep in the lexer.
 */
const text = (path: string, value: unknown, sync: boolean): string | undefined => {
  if (value === undefined || typeof value === "string") return value;
  const read = `The host's read(${JSON.stringify(path)}) returned`;
  if (sync && typeof (value as { then?: unknown } | null)?.then === "function") {
    // Nothing awaits it now; a rejection would otherwise go unhandled.
    (value as PromiseLike<unknown>).then(undefined, () => {});
    throw new TypeError(`${read} a promise: use dbml.parseWorkspaceAsync or dbml.diagnoseWorkspaceAsync`);
  }
  throw new TypeError(`${read} ${value === null ? "null" : typeof value}, not a string or undefined`);
};

/** Run the loader, reading each file synchronously. */
export const loadSync = (entry: string, host: WorkspaceHost, diagnose: Diagnose): Loaded => {
  const run = begin(entry, host, diagnose);
  let step = run.next();
  while (!step.done) step = run.next(text(step.value, host.read(step.value), true));
  return step.value;
};

/** Run the loader, awaiting each read. */
export const loadAsync = async (entry: string, host: AsyncWorkspaceHost, diagnose: Diagnose): Promise<Loaded> => {
  const run = begin(entry, host, diagnose);
  let step = run.next();
  while (!step.done) step = run.next(text(step.value, await host.read(step.value), false));
  return step.value;
};
