import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type BenchReport, formatBaseline, mergeBaseline } from "../../../scripts/merge-baseline.mjs";

// `pnpm bench:merge` (scripts/merge-baseline.mjs) refreshes only the named
// bench files in bench-baseline.json, so a dialect's new bench lands without
// re-recording every other file on another machine. Its merge, without a run.

const file = (filepath: string, hz: number) => ({
  filepath,
  groups: [{ fullName: `${filepath} > g`, benchmarks: [{ hz }] }],
});

describe("mergeBaseline", () => {
  const committed: BenchReport = {
    files: [file("packages/core/bench/render.bench.ts", 1), file("packages/sql/bench/postgres.bench.ts", 2)],
  };

  it("replaces a file's entry in place, keeping every other entry", () => {
    const merged = mergeBaseline(committed, { files: [file("packages/core/bench/render.bench.ts", 9)] });
    expect(merged.files).toEqual([file("packages/core/bench/render.bench.ts", 9), committed.files![1]]);
    expect(merged.files![1]).toBe(committed.files![1]);
  });

  it("adds a new file in path order", () => {
    const merged = mergeBaseline(committed, { files: [file("packages/sql/bench/mysql.bench.ts", 3)] });
    expect(merged.files!.map((f) => f.filepath)).toEqual([
      "packages/core/bench/render.bench.ts",
      "packages/sql/bench/mysql.bench.ts",
      "packages/sql/bench/postgres.bench.ts",
    ]);
    const last = mergeBaseline(committed, { files: [file("zz.bench.ts", 4)] });
    expect(last.files!.at(-1)!.filepath).toBe("zz.bench.ts");
  });

  it("changes neither input", () => {
    const before = JSON.stringify(committed);
    const fresh = { files: [file("packages/sql/bench/mysql.bench.ts", 3)] };
    mergeBaseline(committed, fresh);
    expect(JSON.stringify(committed)).toBe(before);
    expect(fresh.files).toHaveLength(1);
  });

  it("writes the committed baseline back byte for byte when nothing is merged", () => {
    const text = readFileSync(new URL("../../../bench-baseline.json", import.meta.url), "utf8");
    expect(formatBaseline(mergeBaseline(JSON.parse(text), { files: [] }))).toBe(text);
  });
});
