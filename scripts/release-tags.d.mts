// Types for release-tags.mjs, for the strict TypeScript tests in test/release.

export interface ApiResponse {
  status: number;
  json: unknown;
}

/** A GitHub REST call on the repository: `path` is relative to `repos/<owner>/<repo>/`. */
export type Api = (method: string, path: string, body?: unknown) => Promise<ApiResponse>;

export interface RunOptions {
  root: string;
  /** The commit everything is read at: the pushed `main` commit. */
  base: string;
  /** `owner/name`. */
  repo: string;
  api: Api;
  /** Whether `name@version` is on npm; throws when the registry can't be asked. */
  isPublished: (name: string, version: string) => Promise<boolean>;
  /** The commit a tag on origin points at, or null. */
  remoteTag: (tag: string) => Promise<string | null>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Packages not started this long after the run began are skipped. Default 5 minutes. */
  deadlineMs?: number;
  /**
   * How long after the run began a version the registry answers 404 for is
   * still retried, with backoff. Shared by every package, capped by the deadline. Default 4 minutes.
   */
  registryWaitMs?: number;
  /** Create nothing; report what would be created. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

export interface Report {
  base: string;
  dryRun: boolean;
  tags: { tag: string; sha: string; status: "created" | "exists" | "would create" }[];
  releases: { tag: string; status: "created" | "exists" | "would create" }[];
  skipped: { tag: string; reason: string }[];
  warnings: string[];
}

export interface MainOptions {
  env?: Record<string, string | undefined>;
  root?: string;
  log?: (line: string) => void;
  run?: (options: RunOptions) => Promise<Report>;
  overrides?: Partial<RunOptions>;
}

export function publicPackages(root: string, base: string): { name: string; version: string; dir: string }[];
export function findVersionCommit(
  root: string,
  base: string,
  dir: string,
  version: string,
): { sha: string; subject: string } | { reason: string };
export function changelogSection(text: string, version: string): string | null;
export function remoteTag(root: string, tag: string): string | null;
export function run(options: RunOptions): Promise<Report>;
export function formatReport(report: Report): string;
export function main(deps?: MainOptions): Promise<number>;
