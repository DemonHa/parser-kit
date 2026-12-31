#!/usr/bin/env bash
# Measures @parser-kit/prisma's entries the way scripts/verify-packages.sh measures a published
# package's: packed with pnpm (with @parser-kit/core), installed from the tarballs, bundled by esbuild
# from the installed copy, minified and gzipped (`gzip -9`), @parser-kit/core included. Run after
# `pnpm build`.
#
# The package is private until its ship slice (packages/prisma/AGENTS.md), so nothing here is a
# budget: it prints the sizes, and the ship slice turns them into budgets in verify-packages.sh. Until
# then the package has no `exports` map, so each entry is imported by its built file's path; the
# entries are `.` (parse-only), `./resolve` and `./print`.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PACK="$WORK/pack"
mkdir -p "$PACK"

for dir in packages/core packages/prisma; do
  [ -f "$ROOT/$dir/build/esm/index.js" ] || { echo "::error::$dir isn't built: run pnpm build first"; exit 1; }
  (cd "$ROOT/$dir" && pnpm pack --pack-destination "$PACK" >/dev/null)
done

cd "$WORK"
echo '{ "name": "prisma-sizes", "private": true, "type": "module" }' > package.json
npm install --no-audit --no-fund "$PACK"/*.tgz >/dev/null

size_of() {
  echo "export * from \"$1\";" > size-entry.mjs
  "$ROOT/node_modules/.bin/esbuild" size-entry.mjs --bundle --minify --format=esm --log-level=error | gzip -9 | wc -c
}

# The entry as it will be named once the package ships, and the built file it is today.
while read -r entry file; do
  printf '%-28s %6d bytes min+gz\n' "$entry" "$(size_of "@parser-kit/prisma/$file")"
done <<'ENTRIES'
@parser-kit/prisma build/esm/index.js
@parser-kit/prisma/resolve build/esm/resolve/index.js
@parser-kit/prisma/print build/esm/print/index.js
ENTRIES
