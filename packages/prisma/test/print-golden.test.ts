import { expect, it } from "vitest";
import { prismaSchema } from "../src/index";
import { stringify } from "../src/print/index";
import { COVERED } from "./covered";

// The printer's output on every syntax-valid covered document, under the default options and under
// `{ indent: "\t", align: false }`, pinned byte for byte in print.golden.json. Regenerate it with
// `pnpm test -- -u` (the `--` is required) only when output is meant to move, and call the diff out.

it("prints the covered corpus to byte-identical text", async () => {
  const entries = COVERED.filter((d) => d.syntaxValid).map(({ name, text }) => {
    const tree = prismaSchema.parse(text);
    return { name, default: stringify(tree), tabs: stringify(tree, { indent: "\t", align: false }) };
  });
  await expect(`${JSON.stringify(entries, null, 2)}\n`).toMatchFileSnapshot("./print.golden.json");
});
