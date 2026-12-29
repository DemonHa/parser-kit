// Writes a minimal package.json into each build output dir so Node resolves the
// right module format per file, regardless of the root package's "type".
// Bundlers read `sideEffects` from the nearest package.json, which for a
// published file is this stub, so it repeats the package's `sideEffects: false`:
// a module nothing imports from is dropped (a bare `import "@parser-kit/sql/mysql"`
// bundles to nothing; scripts/verify-packages.sh checks it).
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const buildDir = join(dirname(fileURLToPath(import.meta.url)), "..", "build");

const stubs = {
  esm: { type: "module", sideEffects: false },
  cjs: { type: "commonjs", sideEffects: false },
};

for (const [dir, pkg] of Object.entries(stubs)) {
  const target = join(buildDir, dir, "package.json");
  writeFileSync(target, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`wrote ${target}`);
}
