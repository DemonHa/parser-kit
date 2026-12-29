// Types for merge-baseline.mjs, for its test (packages/sql/test/merge-baseline.test.ts).

export interface BenchReport {
  files?: { filepath: string; groups?: unknown[] }[];
  [key: string]: unknown;
}
export const BASELINE: string;
export function mergeBaseline(committed: BenchReport, fresh: BenchReport): BenchReport;
export function formatBaseline(report: BenchReport): string;
