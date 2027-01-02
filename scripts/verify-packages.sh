#!/usr/bin/env bash
# Packs every package the way the release does, and checks what a consumer
# would get. Run after `pnpm build`; CI's "Package" job runs it.
#
# Each tarball must resolve catalog: and workspace: specifiers, ship only what
# consumers need, and import cleanly from ESM, CJS and TypeScript. Only
# `pnpm pack` rewrites those specifiers, so a leak here means the release script
# was switched to npm by mistake.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PACK="$WORK/pack"
mkdir -p "$PACK"

# verify <package dir> <tarball name prefix> [allowlist regex] [extra required entries...]
# Pass "" as the allowlist to require extra entries without one.
verify() {
  local dir=$1 prefix=$2 allowed=${3:-} tgz
  (cd "$ROOT/$dir" && pnpm pack --pack-destination "$PACK" >/dev/null)
  tgz=$(ls "$PACK/$prefix"-*.tgz)
  echo "== $dir: $(basename "$tgz")"

  # List the entries once, then grep the file. `tar | grep -q` is a trap under
  # pipefail: grep exits on its first match, GNU tar dies writing to the closed
  # pipe, and the pipeline reports the *match* as a failure. The negative checks
  # invert the same way — a leaked test file would short-circuit grep and read
  # as "nothing leaked".
  tar -tzf "$tgz" | sort > "$WORK/entries.txt"
  sed 's/^/   /' "$WORK/entries.txt"
  tar -xzOf "$tgz" package/package.json > "$WORK/manifest.json"

  if grep -qE '"(catalog|workspace):' "$WORK/manifest.json"; then
    echo "::error::catalog:/workspace: specifier leaked into the $dir manifest"
    cat "$WORK/manifest.json"
    exit 1
  fi
  # npm's registry cuts a description at 255 characters (mid-word, in search
  # results too), so a longer one reaches users truncated.
  node -e '
    const d = require(process.argv[1]).description ?? "";
    if (!d.trim()) { console.error(`::error::${process.argv[2]}: the manifest has no description`); process.exit(1); }
    const n = d.length;
    if (n > 255) {
      console.error(`::error::${process.argv[2]}: the description is ${n} characters; npm cuts it at 255`);
      process.exit(1);
    }
  ' "$WORK/manifest.json" "$dir"
  local required
  for required in LICENSE README.md package.json build/esm/index.js build/cjs/index.js \
    build/esm/index.d.ts build/cjs/index.d.ts build/esm/package.json build/cjs/package.json "${@:4}"; do
    grep -qx "package/$required" "$WORK/entries.txt" || { echo "::error::$dir: missing $required"; exit 1; }
  done
  # Tests, benches, test helpers, goldens and corpus fixtures stay in the repo.
  local leaked='\.(test|bench)\.ts$|\.golden\.json$|/fixtures/|^package/(test|bench|test-support)/'
  if grep -qE "$leaked" "$WORK/entries.txt"; then
    echo "::error::$dir: test, bench or fixture files leaked into the tarball"
    grep -E "$leaked" "$WORK/entries.txt"
    exit 1
  fi
  # With an allowlist, every entry must match it. `grep -v` exits 1 when every
  # line matches, 0 when it printed a stray entry and 2 on error.
  if [ -n "$allowed" ]; then
    local status=0
    grep -vE "$allowed" "$WORK/entries.txt" > "$WORK/unexpected.txt" || status=$?
    [ "$status" -ne 2 ] || { echo "::error::$dir: grep failed on the allowlist regex"; exit 1; }
    if [ "$status" -ne 1 ]; then
      echo "::error::$dir: files outside the allowlist in the tarball"
      cat "$WORK/unexpected.txt"
      exit 1
    fi
  fi
}

# @parser-kit/sql's dialects beside PostgreSQL, whose checks are written out
# below. Every one is built, but only a dialect with a `ship` line is published
# and checked as a consumer would use it: its name (also the subpath and the
# exported object), its type prefix (`MysqlDialect`), then the budgets in bytes
# min+gz of /<name>/parser, /<name>, and its printer and formatter (the
# difference). A ship PR adds its line here, plus a `<name>-extras.mjs` check
# below for any API beyond the common shape; every dialect without a line must
# stay out of the tarball. MySQL's budgets are the first multiple of 256 at or
# above its measured size + 1% (55,175, 73,819 and 18,644 bytes when it
# shipped, December 2026); SQLite's the same way (24,821, 35,652 and 10,831
# bytes when it shipped, December 2026), and SQL Server's (54,059, 71,513 and
# 17,454 bytes when it shipped, December 2026). SQLite's printer line was
# raised by 256 with the located names (10,990 to 11,011 bytes): the printer
# didn't change, but the combined bundle gzips 21 bytes larger than the
# parse-only one does, and the line is their difference.
ALL_DIALECTS="mysql sqlite sqlserver"
SHIPPED=()
ship() { SHIPPED+=("$*"); }
ship mysql Mysql 55808 74752 18944
ship sqlite Sqlite 25088 36096 11264
ship sqlserver SqlServer 54784 72448 17664

SHIPPED_NAMES=""
SQL_REQUIRED=()
for line in "${SHIPPED[@]}"; do
  read -r d _ <<<"$line"
  case " $ALL_DIALECTS " in *" $d "*) ;; *) echo "::error::ship $d: not in ALL_DIALECTS"; exit 1 ;; esac
  SHIPPED_NAMES="$SHIPPED_NAMES $d"
  for f in esm/$d/index esm/$d/parser cjs/$d/index cjs/$d/parser; do SQL_REQUIRED+=("build/$f.js" "build/$f.d.ts"); done
done
UNSHIPPED=""
for d in $ALL_DIALECTS; do
  case " $SHIPPED_NAMES " in *" $d "*) ;; *) UNSHIPPED="$UNSHIPPED $d" ;; esac
done

# core's opt-in ./print entry and its ./print/testing helpers ship in both
# formats, with declarations.
verify packages/core parser-kit-core "" build/esm/print/index.js build/cjs/print/index.js \
  build/esm/print/index.d.ts build/cjs/print/index.d.ts build/esm/print/testing.js build/cjs/print/testing.js \
  build/esm/print/testing.d.ts build/cjs/print/testing.d.ts
# Each SQL dialect is also a subpath export (`@parser-kit/sql/postgres`), with
# a parse-only entry that leaves the printer out (`@parser-kit/sql/postgres/parser`).
verify packages/sql parser-kit-sql "" build/esm/postgres/index.js build/cjs/postgres/index.js \
  build/esm/postgres/index.d.ts build/cjs/postgres/index.d.ts build/esm/postgres/parser.js \
  build/cjs/postgres/parser.js build/esm/postgres/parser.d.ts build/cjs/postgres/parser.d.ts "${SQL_REQUIRED[@]}"
# A dialect is built but not shipped until it is complete: `files` in
# packages/sql/package.json leaves out src/<dialect> and build/*/<dialect>, one
# pair of lines per dialect. Checked here for every unshipped dialect (those
# without a `ship` line above), right after the sql tarball is listed (each
# `verify` call rewrites the list). Every dialect in ALL_DIALECTS ships today,
# so the loop checks nothing until the next one is added there.
for d in $UNSHIPPED; do
  if grep -E "^package/(src|build/[^/]+)/$d/" "$WORK/entries.txt"; then
    echo "::error::packages/sql: the unshipped $d dialect leaked into the tarball"
    exit 1
  fi
done
# @parser-kit/dbml's tarball is held to an allowlist of what consumers need.
# Its semantic pass is the opt-in ./resolve entry and its printer the opt-in
# ./print entry, each in both formats.
verify packages/dbml parser-kit-dbml '^package/(build/|src/|LICENSE$|README\.md$|CHANGELOG\.md$|package\.json$)' \
  build/esm/resolve/index.js build/cjs/resolve/index.js build/esm/resolve/index.d.ts build/cjs/resolve/index.d.ts \
  build/esm/print/index.js build/cjs/print/index.js build/esm/print/index.d.ts build/cjs/print/index.d.ts
# @dbml/core and @dbml/parse are test and bench baselines, so they may only be
# devDependencies, which npm never installs for a consumer: the runtime
# dependencies are @parser-kit/core alone, and no published file imports them.
# `$WORK/manifest.json` is still dbml's, the last one `verify` extracted.
node -e '
  const m = require(process.argv[1]);
  const fail = (msg) => { console.error(`::error::@parser-kit/dbml: ${msg}`); process.exit(1); };
  if (m.private) fail("the packed manifest is private");
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies"]) {
    const names = Object.keys(m[field] ?? {});
    const allowed = field === "dependencies" ? ["@parser-kit/core"] : [];
    const extra = names.filter((name) => !allowed.includes(name));
    if (extra.length) fail(`unexpected ${field} ${extra}`);
  }
  console.log("Manifest ok: @parser-kit/dbml depends on @parser-kit/core only");
' "$WORK/manifest.json"
mkdir -p "$WORK/dbml"
tar -xzf "$PACK"/parser-kit-dbml-*.tgz -C "$WORK/dbml"
# grep exits 0 on a match, 1 on none and 2 on an error (a missing directory).
status=0
grep -rlE "['\"]@dbml/" "$WORK/dbml/package/build" "$WORK/dbml/package/src" || status=$?
if [ "$status" -ne 1 ]; then
  echo "::error::@parser-kit/dbml: a published file imports @dbml/core or @dbml/parse (or grep failed)"
  exit 1
fi
# @parser-kit/prisma's tarball is held to the same allowlist as dbml's: the
# parse-only root, the opt-in ./resolve and ./print entries, each in both
# formats. Its `verify` comes after dbml's manifest check, which reads the
# manifest the last `verify` extracted.
verify packages/prisma parser-kit-prisma '^package/(build/|src/|LICENSE$|README\.md$|CHANGELOG\.md$|package\.json$)' \
  build/esm/resolve/index.js build/cjs/resolve/index.js build/esm/resolve/index.d.ts build/cjs/resolve/index.d.ts \
  build/esm/print/index.js build/cjs/print/index.js build/esm/print/index.d.ts build/cjs/print/index.d.ts
# Prisma's schema engines (@prisma/prisma-schema-wasm, the oracle) and
# @mrleebo/prisma-ast (a bench baseline) are test and bench dependencies only:
# the runtime dependencies are @parser-kit/core alone, and no published file
# imports them. `$WORK/manifest.json` is now prisma's.
node -e '
  const m = require(process.argv[1]);
  const fail = (msg) => { console.error(`::error::@parser-kit/prisma: ${msg}`); process.exit(1); };
  if (m.private) fail("the packed manifest is private");
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies"]) {
    const names = Object.keys(m[field] ?? {});
    const allowed = field === "dependencies" ? ["@parser-kit/core"] : [];
    const extra = names.filter((name) => !allowed.includes(name));
    if (extra.length) fail(`unexpected ${field} ${extra}`);
  }
  console.log("Manifest ok: @parser-kit/prisma depends on @parser-kit/core only");
' "$WORK/manifest.json"
mkdir -p "$WORK/prisma"
tar -xzf "$PACK"/parser-kit-prisma-*.tgz -C "$WORK/prisma"
status=0
grep -rlE "['\"]@(prisma|mrleebo)/" "$WORK/prisma/package/build" "$WORK/prisma/package/src" || status=$?
if [ "$status" -ne 1 ]; then
  echo "::error::@parser-kit/prisma: a published file imports a Prisma engine or @mrleebo/prisma-ast (or grep failed)"
  exit 1
fi

# Install the tarballs together, so the grammars' core dependency is the core
# packed here rather than the registry copy.
SMOKE="$WORK/smoke"
mkdir -p "$SMOKE"
cd "$SMOKE"
npm init -y >/dev/null
npm install --no-audit --no-fund "$PACK"/*.tgz >/dev/null

cat > esm.mjs <<'JS'
import * as core from "@parser-kit/core";
import { definePrinter, doc, precedence, quoting, render } from "@parser-kit/core/print";
import { fieldCoverage } from "@parser-kit/core/print/testing";
import * as sql from "@parser-kit/sql";
import { postgres } from "@parser-kit/sql/postgres";
import { postgres as parser } from "@parser-kit/sql/postgres/parser";
if (!core.defineGrammar) throw new Error("core: ESM export missing");
if (render(doc.group(["a", doc.line, "b"]), { width: 1 }) !== "a\nb") throw new Error("core/print: ESM render failed");
if (typeof definePrinter !== "function" || typeof precedence !== "function") throw new Error("core/print: ESM export missing");
if (quoting({ quote: '"' })("a") !== '"a"') throw new Error("core/print: ESM quoting failed");
if (fieldCoverage({ key: "kind" }).report().fields.length !== 0) throw new Error("core/print/testing: ESM failed");
if (Object.keys(sql).sort().join() !== "NotPrintableError,postgres") throw new Error(`sql: unexpected ESM exports ${Object.keys(sql)}`);
if (sql.postgres !== postgres) throw new Error("sql: the root and /postgres entries load separate copies");
const [stmt] = postgres.parse("SELECT 1 AS one");
if (stmt?.kind !== "select") throw new Error("sql: ESM parse failed");
if (postgres.parseScript("\\connect db\nSELECT 1;\n").length !== 2) throw new Error("sql: ESM script parse failed");
if (postgres.diagnose("SELECT FROM WHERE").errors.length !== 1) throw new Error("sql: ESM diagnose failed");
if (postgres.stringify(postgres.parse("select a,b from t where x=1")) !== "SELECT a, b FROM t WHERE x = 1;") throw new Error("sql: ESM stringify failed");
if (postgres.stringify(stmt, { width: 1 }) !== "SELECT\n  1 AS one;") throw new Error("sql: ESM pretty stringify failed");
const script = "\\connect db\nCOPY t FROM STDIN;\n1\n\\.\nSELECT 1;";
if (postgres.stringifyScript(postgres.parseScript(script)) !== script) throw new Error("sql: ESM stringifyScript failed");
if (postgres.format("select 1; -- one\n/* two */ select 2") !== "SELECT 1; -- one\n/* two */\nSELECT 2;\n") throw new Error("sql: ESM format failed");
if (typeof sql.NotPrintableError !== "function") throw new Error("sql: ESM NotPrintableError missing");
if ("stringify" in parser || "format" in parser || parser.parse !== postgres.parse) throw new Error("sql: ESM /postgres/parser is not the parse-only object");
console.log(`ESM ok: core ${Object.keys(core).length} exports, sql parses and prints from the root and /postgres, parses from /postgres/parser`);
JS

cat > cjs.cjs <<'JS'
const core = require("@parser-kit/core");
const { definePrinter, doc, precedence, quoting, render } = require("@parser-kit/core/print");
const { fieldCoverage } = require("@parser-kit/core/print/testing");
const sql = require("@parser-kit/sql");
const { postgres } = require("@parser-kit/sql/postgres");
const { postgres: parser } = require("@parser-kit/sql/postgres/parser");
if (!core.defineGrammar) throw new Error("core: CJS export missing");
if (render(doc.group(["a", doc.line, "b"]), { width: 1 }) !== "a\nb") throw new Error("core/print: CJS render failed");
if (typeof definePrinter !== "function" || typeof precedence !== "function") throw new Error("core/print: CJS export missing");
if (quoting({ quote: '"' })("a") !== '"a"') throw new Error("core/print: CJS quoting failed");
if (fieldCoverage({ key: "kind" }).report().fields.length !== 0) throw new Error("core/print/testing: CJS failed");
if (Object.keys(sql).sort().join() !== "NotPrintableError,postgres") throw new Error(`sql: unexpected CJS exports ${Object.keys(sql)}`);
if (sql.postgres !== postgres) throw new Error("sql: the root and /postgres entries load separate copies");
const [stmt] = postgres.parse("SELECT 1 AS one");
if (stmt?.kind !== "select") throw new Error("sql: CJS parse failed");
if (postgres.diagnoseScript("\\connect db\nSELECT 1;\n").ast.length !== 2) throw new Error("sql: CJS script parse failed");
if (postgres.stringify(postgres.parse("select a,b from t where x=1")) !== "SELECT a, b FROM t WHERE x = 1;") throw new Error("sql: CJS stringify failed");
if (postgres.stringify(stmt, { width: 1 }) !== "SELECT\n  1 AS one;") throw new Error("sql: CJS pretty stringify failed");
const script = "\\connect db\nCOPY t FROM STDIN;\n1\n\\.\nSELECT 1;";
if (postgres.stringifyScript(postgres.parseScript(script)) !== script) throw new Error("sql: CJS stringifyScript failed");
if (postgres.format("select 1; -- one\n/* two */ select 2") !== "SELECT 1; -- one\n/* two */\nSELECT 2;\n") throw new Error("sql: CJS format failed");
if (typeof sql.NotPrintableError !== "function") throw new Error("sql: CJS NotPrintableError missing");
if ("stringify" in parser || "format" in parser || parser.parse !== postgres.parse) throw new Error("sql: CJS /postgres/parser is not the parse-only object");
try {
  postgres.parse("SELECT FROM WHERE");
  throw new Error("sql: CJS parse accepted malformed input");
} catch (e) {
  // sql must share core's ParseError class, not bundle a copy of it.
  if (!(e instanceof core.ParseError)) throw e;
}
console.log(`CJS ok: core ${Object.keys(core).length} exports, sql parses and prints from the root and /postgres, parses from /postgres/parser`);
JS

cat > dbml-esm.mjs <<'JS'
import * as core from "@parser-kit/core";
import * as entry from "@parser-kit/dbml";
import * as resolveEntry from "@parser-kit/dbml/resolve";
import * as printEntry from "@parser-kit/dbml/print";
const { dbml, dbmlLexer } = entry;
if (Object.keys(entry).sort().join() !== "dbml,dbmlLexer") throw new Error(`dbml: unexpected ESM exports ${Object.keys(entry)}`);
const doc = dbml.parse("Table users {\n  id int [pk]\n}\nRef: posts.user_id > users.id\n");
if (doc.elements.map((e) => e.type).join() !== "table,ref") throw new Error("dbml: ESM parse failed");
const { ast, errors } = dbml.diagnose("Table a {\n  id int [pk,]\n}\nTable b {\n  id int\n}\n");
if (errors.length !== 1 || ast.elements.length !== 2) throw new Error("dbml: ESM diagnose failed");
if (dbmlLexer.tokenize(core.createInputStream("// c")).next()?.type !== "comment") throw new Error("dbml: ESM lexer failed");
try {
  dbml.parse("Table");
  throw new Error("dbml: ESM parse accepted malformed input");
} catch (e) {
  if (!(e instanceof core.ParseError)) throw e;
}
if (Object.keys(resolveEntry).join() !== "resolve") throw new Error(`dbml/resolve: unexpected ESM exports ${Object.keys(resolveEntry)}`);
const resolved = resolveEntry.resolve(dbml.parse("Table users {\n  id int [pk]\n}\nRef: posts.user_id > users.id\n"));
if (resolved.model.schemas[0]?.tables[0]?.name !== "users") throw new Error("dbml/resolve: ESM model failed");
if (resolved.errors.length !== 1 || !(resolved.errors[0] instanceof core.ParseError)) throw new Error("dbml/resolve: ESM errors failed");
const files = { "/main.dbml": "use * from './users'\nTable posts {\n  id int\n}\n", "/users.dbml": "Table users {\n  id int\n}\n" };
const workspace = dbml.parseWorkspace("/main.dbml", { read: (path) => files[path] });
if (workspace.files.map((file) => file.path).join() !== "/main.dbml,/users.dbml") throw new Error("dbml: ESM parseWorkspace failed");
const loaded = await dbml.diagnoseWorkspaceAsync("/main.dbml", { read: async (path) => (path === "/main.dbml" ? "use * from './gone'\n" : undefined) });
if (loaded.errors.length !== 1 || !(loaded.errors[0].error instanceof core.ParseError)) throw new Error("dbml: ESM diagnoseWorkspaceAsync failed");
if (Object.keys(printEntry).sort().join() !== "NotPrintableError,stringify") throw new Error(`dbml/print: unexpected ESM exports ${Object.keys(printEntry)}`);
const source = "Table users {\n  id int [pk]\n}\n\nRef: posts.user_id > users.id\n";
if (printEntry.stringify(dbml.parse(source)) !== source) throw new Error("dbml/print: ESM stringify failed");
if (printEntry.stringify(dbml.parse(source), { indent: "\t" }) !== source.replace("  id", "\tid")) throw new Error("dbml/print: ESM indent failed");
try {
  printEntry.stringify({ type: "table", name: { schema: null, name: { value: "t" } }, alias: null, settings: [], items: [{ type: "column", name: { value: "a" }, dataType: { name: { schema: null, name: { value: "int" } }, args: null, arraySizes: [] }, settings: [{ kind: "default", value: { kind: "number", value: Number.NaN } }] }] });
  throw new Error("dbml/print: ESM printed NaN");
} catch (e) {
  if (!(e instanceof printEntry.NotPrintableError) || e.reason !== "bad-number") throw e;
}
console.log("ESM ok: dbml parses, diagnoses, tokenizes and loads workspaces; /resolve resolves; /print prints");
JS

cat > dbml-cjs.cjs <<'JS'
const core = require("@parser-kit/core");
const { dbml, dbmlLexer } = require("@parser-kit/dbml");
const { resolve } = require("@parser-kit/dbml/resolve");
const { stringify, NotPrintableError } = require("@parser-kit/dbml/print");
const doc = dbml.parse("Table users {\n  id int [pk]\n}\n");
if (stringify(doc) !== "Table users {\n  id int [pk]\n}\n") throw new Error("dbml/print: CJS stringify failed");
if (typeof NotPrintableError !== "function") throw new Error("dbml/print: CJS NotPrintableError missing");
if (resolve(doc).model.schemas[0]?.tables[0]?.columns[0]?.pk !== true) throw new Error("dbml/resolve: CJS model failed");
if (!(resolve(dbml.parse("Table t {\n}\n")).errors[0] instanceof core.ParseError)) throw new Error("dbml/resolve: CJS errors failed");
if (doc.elements[0]?.type !== "table") throw new Error("dbml: CJS parse failed");
if (dbml.diagnose("Table a {\n  id int [pk,]\n}\n").errors.length !== 1) throw new Error("dbml: CJS diagnose failed");
if (typeof dbmlLexer?.tokenize !== "function") throw new Error("dbml: CJS lexer missing");
try {
  dbml.parse("Table");
  throw new Error("dbml: CJS parse accepted malformed input");
} catch (e) {
  // dbml must share core's ParseError class, not bundle a copy of it.
  if (!(e instanceof core.ParseError)) throw e;
}
const loaded = dbml.diagnoseWorkspace("/main.dbml", { read: (path) => (path === "/main.dbml" ? "use * from './gone'\n" : undefined) });
if (loaded.workspace.files.length !== 1 || !(loaded.errors[0]?.error instanceof core.ParseError)) throw new Error("dbml: CJS diagnoseWorkspace failed");
console.log("CJS ok: dbml parses, diagnoses and loads workspaces; /resolve resolves; /print prints");
JS

cat > prisma-esm.mjs <<'JS'
import * as core from "@parser-kit/core";
import * as entry from "@parser-kit/prisma";
import * as resolveEntry from "@parser-kit/prisma/resolve";
import * as printEntry from "@parser-kit/prisma/print";
const fail = (msg) => { throw new Error(`prisma (ESM): ${msg}`); };
const { prismaSchema, prismaLexer } = entry;
if (Object.keys(entry).sort().join() !== "prismaLexer,prismaSchema") fail(`unexpected exports ${Object.keys(entry)}`);
if (Object.keys(prismaSchema).sort().join() !== "diagnose,diagnoseFiles,parse,parseFiles") fail(`unexpected prismaSchema members ${Object.keys(prismaSchema)}`);
const source = "model User {\n  id    Int    @id\n  posts Post[]\n}\n\nmodel Post {\n  id     Int  @id\n  userId Int\n  user   User @relation(fields: [userId], references: [id])\n}\n";
const doc = prismaSchema.parse(source);
if (doc.members.map((m) => `${m.type} ${m.name.value}`).join() !== "model User,model Post") fail("parse failed");
const { ast, errors } = prismaSchema.diagnose("model A {\n  id Int @id\n  x\n}\nenum E {\n  B\n}\n");
if (errors.length !== 1 || !(errors[0] instanceof core.ParseError) || ast.members.length !== 2) fail("diagnose failed");
try {
  prismaSchema.parse("model {");
  fail("parse accepted malformed input");
} catch (e) {
  // prisma must share core's ParseError class, not bundle a copy of it.
  if (!(e instanceof core.ParseError)) throw e;
}
const files = [{ path: "a.prisma", text: "model A {\n  id Int @id\n}\n" }, { path: "b.prisma", text: "model {\n" }];
const loaded = prismaSchema.diagnoseFiles(files);
if (loaded.schema.files.length !== 2 || loaded.errors[0]?.path !== "b.prisma" || !(loaded.errors[0].error instanceof core.ParseError)) fail("diagnoseFiles failed");
if (prismaSchema.parseFiles(files.slice(0, 1)).files[0]?.ast.members.length !== 1) fail("parseFiles failed");
if (prismaLexer.tokenize(core.createInputStream("// c")).next()?.type !== "comment") fail("lexer failed");
if (Object.keys(resolveEntry).join() !== "resolve") fail(`unexpected /resolve exports ${Object.keys(resolveEntry)}`);
const resolved = resolveEntry.resolve(doc);
if (resolved.errors.length !== 0 || resolved.model.relations[0]?.name !== "PostToUser") fail("/resolve model failed");
const bad = resolveEntry.resolve(prismaSchema.parseFiles([{ path: "s.prisma", text: "model A {\n  id Nope @id\n}\n" }]));
if (bad.errors[0]?.path !== "s.prisma" || !(bad.errors[0].error instanceof core.ParseError)) fail("/resolve errors failed");
if (Object.keys(printEntry).sort().join() !== "NotPrintableError,stringify") fail(`unexpected /print exports ${Object.keys(printEntry)}`);
if (printEntry.stringify(doc) !== source) fail("/print stringify failed");
if (printEntry.stringify(doc, { indent: "\t", align: false }) !== source.replace(/^  /gm, "\t").replace(/ +(?=\S)/g, " ")) fail("/print options failed");
try {
  const renamed = prismaSchema.parse("enum E {\n  A\n}\n");
  renamed.members[0].name.value = "has space";
  printEntry.stringify(renamed);
  fail("/print printed a name PSL can't hold");
} catch (e) {
  if (!(e instanceof printEntry.NotPrintableError) || e.reason !== "bad-name") throw e;
}
console.log("ESM ok: prisma parses, diagnoses, reads schema folders and tokenizes; /resolve resolves; /print prints");
JS

cat > prisma-cjs.cjs <<'JS'
const core = require("@parser-kit/core");
const { prismaSchema, prismaLexer } = require("@parser-kit/prisma");
const { resolve } = require("@parser-kit/prisma/resolve");
const { stringify, NotPrintableError } = require("@parser-kit/prisma/print");
const fail = (msg) => { throw new Error(`prisma (CJS): ${msg}`); };
const doc = prismaSchema.parse("model A {\n  id Int @id\n}\n");
if (stringify(doc) !== "model A {\n  id Int @id\n}\n") fail("/print stringify failed");
if (typeof NotPrintableError !== "function") fail("/print NotPrintableError missing");
if (resolve(doc).model.models[0]?.fields[0]?.id !== true) fail("/resolve model failed");
if (!(resolve(prismaSchema.parse("model A {\n  id Nope @id\n}\n")).errors[0] instanceof core.ParseError)) fail("/resolve errors failed");
if (prismaSchema.diagnose("model A {\n  x\n}\n").errors.length !== 1) fail("diagnose failed");
if (prismaSchema.diagnoseFiles([{ path: "a.prisma", text: "model {\n" }]).errors[0]?.path !== "a.prisma") fail("diagnoseFiles failed");
if (typeof prismaLexer?.tokenize !== "function") fail("lexer missing");
try {
  prismaSchema.parse("model {");
  fail("parse accepted malformed input");
} catch (e) {
  // prisma must share core's ParseError class, not bundle a copy of it.
  if (!(e instanceof core.ParseError)) throw e;
}
console.log("CJS ok: prisma parses, diagnoses and reads schema folders; /resolve resolves; /print prints");
JS

node esm.mjs
node cjs.cjs
node dbml-esm.mjs
node dbml-cjs.cjs
node prisma-esm.mjs
node prisma-cjs.cjs

# Each shipped dialect, as a consumer loads it from ESM and CJS: the subpath
# exports its object and the shared NotPrintableError (the root's and
# /postgres's class), the parse-only entry the object alone, without the printer
# and sharing its parsing methods, and the object parses, prints, recovers with
# core's ParseError and formats with comments kept. Written once; `load` is
# `import` or `require`.
dialect_check() {
  local d=$1 format=$2 load
  if [ "$format" = ESM ]; then
    load="const root = await import(\"@parser-kit/sql\"); const pg = await import(\"@parser-kit/sql/postgres\"); const core = await import(\"@parser-kit/core\"); const full = await import(\"@parser-kit/sql/$d\"); const parseOnly = await import(\"@parser-kit/sql/$d/parser\");"
  else
    load="const root = require(\"@parser-kit/sql\"); const pg = require(\"@parser-kit/sql/postgres\"); const core = require(\"@parser-kit/core\"); const full = require(\"@parser-kit/sql/$d\"); const parseOnly = require(\"@parser-kit/sql/$d/parser\");"
  fi
  cat > "dialect-$d.$([ "$format" = ESM ] && echo mjs || echo cjs)" <<JS
$([ "$format" = ESM ] && echo "" || echo "(async () => {")
$load
const name = "$d", where = "sql/$d ($format)";
const fail = (msg) => { throw new Error(where + ": " + msg); };
const keys = (m) => Object.keys(m).filter((k) => k !== "default" && k !== "module.exports").sort().join();
if (keys(full) !== ["NotPrintableError", name].sort().join()) fail("unexpected exports " + keys(full));
if (keys(parseOnly) !== name) fail("unexpected /parser exports " + keys(parseOnly));
if (full.NotPrintableError !== root.NotPrintableError || full.NotPrintableError !== pg.NotPrintableError) fail("NotPrintableError is not the root's and /postgres's class");
const d = full[name], p = parseOnly[name];
if ("stringify" in p || "stringifyScript" in p || "format" in p) fail("/parser is not parse-only");
for (const k of ["parse", "diagnose", "parseScript", "diagnoseScript", "lexer", "scriptLexer"]) {
  if (p[k] !== d[k]) fail("/parser's " + k + " is not the full object's: two copies loaded");
}
const [stmt] = d.parse("SELECT 1");
if (!stmt) fail("parse failed");
if (d.parse(d.stringify(d.parse("SELECT 1")))[0]?.kind !== stmt.kind) fail("stringify does not read back");
if (!(d.diagnose("SELECT FROM WHERE").errors[0] instanceof core.ParseError)) fail("diagnose does not report core's ParseError");
if (!d.format("select 1 -- c").includes("-- c")) fail("format dropped a comment");
console.log("$format ok: @parser-kit/sql/" + name + " parses, prints and formats; /" + name + "/parser parses");
$([ "$format" = ESM ] && echo "" || echo "})().catch((e) => { console.error(e); process.exit(1); });")
JS
  node "dialect-$d.$([ "$format" = ESM ] && echo mjs || echo cjs)"
}
for d in $SHIPPED_NAMES; do
  dialect_check "$d" ESM
  dialect_check "$d" CJS
done

# MySQL's own API beyond the common shape: sql_mode objects (parse-only from
# /mysql/parser), IGNORE_SPACE, and mysql client scripts.
cat > mysql-extras.mjs <<'JS'
import { mysql } from "@parser-kit/sql/mysql";
import { mysql as parser } from "@parser-kit/sql/mysql/parser";
const fail = (msg) => { throw new Error(`sql/mysql: ${msg}`); };
const ansi = parser.withMode(["ANSI_QUOTES"]);
if ("stringify" in ansi || "format" in ansi || ansi !== parser.withMode(["ANSI_QUOTES", "STRICT_TRANS_TABLES"])) fail("/mysql/parser withMode is not a kept parse-only object");
if (mysql.withMode(["ANSI_QUOTES"]).parse !== ansi.parse || mysql.withMode([]) !== mysql) fail("withMode objects are not shared");
if (mysql.parse('SELECT "a"')[0].body.items[0].expr.kind !== "string" || ansi.parse('SELECT "a"')[0].body.items[0].expr.kind !== "name") fail("ANSI_QUOTES changes nothing");
let spaced = false;
try { mysql.parse("SELECT count (*)"); } catch { spaced = true; }
if (!spaced || mysql.withMode(["IGNORE_SPACE"]).parse("SELECT count (*)")[0].body.items[0].expr.kind !== "aggregate") fail("IGNORE_SPACE is not respected");
const kinds = mysql.parseScript("DELIMITER ;;\nSELECT 1;;\nSELECT 2\\G\n").map((item) => item.kind).join();
if (kinds !== "clientCommand,query,query,clientCommand") fail(`parseScript read ${kinds}`);
console.log("ESM ok: @parser-kit/sql/mysql's withMode, IGNORE_SPACE and client scripts");
JS
node mysql-extras.mjs

# SQLite's own API beyond the common shape: `complete`, per-statement recovery,
# and sqlite3 CLI scripts with dot-commands.
cat > sqlite-extras.mjs <<'JS'
import { sqlite } from "@parser-kit/sql/sqlite";
import { sqlite as parser } from "@parser-kit/sql/sqlite/parser";
const fail = (msg) => { throw new Error(`sql/sqlite: ${msg}`); };
if (parser.complete !== sqlite.complete) fail("/sqlite/parser's complete is not the full object's");
if (sqlite.complete("select 1") || !sqlite.complete("select 1;") || sqlite.complete("create trigger t after insert on x begin select 1;")) fail("complete is not sqlite3_complete");
const { ast, errors } = sqlite.diagnose("select 1; selec 2; select 3;");
if (ast.length !== 2 || errors.length !== 1) fail("diagnose does not recover per statement");
const script = ".mode csv\nselect 1;\n.print done";
if (sqlite.parseScript(script).map((item) => item.kind).join() !== "dotCommand,select,dotCommand") fail("parseScript lost a dot-command");
if (sqlite.stringifyScript(sqlite.parseScript(script)) !== ".mode csv\nSELECT 1;\n.print done") fail("stringifyScript failed");
console.log("ESM ok: @parser-kit/sql/sqlite's complete, per-statement diagnose and CLI scripts");
JS
node sqlite-extras.mjs

# SQL Server's own API beyond the common shape: QUOTED_IDENTIFIER objects
# (parse-only from /sqlserver/parser), GO-separated batches, and the setting
# carried from batch to batch.
cat > sqlserver-extras.mjs <<'JS'
import { sqlserver } from "@parser-kit/sql/sqlserver";
import { sqlserver as parser } from "@parser-kit/sql/sqlserver/parser";
const fail = (msg) => { throw new Error(`sql/sqlserver: ${msg}`); };
const OFF = ["QUOTED_IDENTIFIER_OFF"];
const off = parser.withMode(OFF);
if ("stringify" in off || "format" in off || off !== parser.withMode(OFF)) fail("/sqlserver/parser withMode is not a kept parse-only object");
if (sqlserver.withMode(OFF).parse !== off.parse || sqlserver.withMode([]) !== sqlserver) fail("withMode objects are not shared");
let unknown = false;
try { sqlserver.withMode(["ANSI_QUOTES"]); } catch { unknown = true; }
if (!unknown) fail("withMode accepts an unknown mode");
const kind = (stmts) => stmts[0].items[0].expr.kind;
if (kind(sqlserver.parse('SELECT "a"')) !== "name" || kind(off.parse('SELECT "a"')) !== "string") fail("QUOTED_IDENTIFIER OFF changes nothing");
const batches = sqlserver.parseScript("SELECT 1\nGO 2\nSELECT 2");
if (batches.length !== 2 || batches[0].kind !== "batch" || batches[0].go.count !== 2 || batches[1].go !== null) fail("parseScript does not split GO batches");
if (sqlserver.stringifyScript(batches) !== "SELECT 1;\nGO 2\nSELECT 2;") fail("stringifyScript failed");
const carried = sqlserver.parseScript('SET QUOTED_IDENTIFIER OFF\nGO\nSELECT "a"');
if (kind(carried[1].statements) !== "string") fail("SET QUOTED_IDENTIFIER is not carried to the next batch");
console.log("ESM ok: @parser-kit/sql/sqlserver's withMode, GO batches and QUOTED_IDENTIFIER");
JS
node sqlserver-extras.mjs

# The declarations, AST types included, must resolve for a TypeScript consumer
# from both an ES module and a CommonJS one, through the root and the subpath.
cat > consumer.mts <<'TS'
import { type Postgres, postgres } from "@parser-kit/sql";
import * as pg from "@parser-kit/sql/postgres";
type ScriptItem = pg.ScriptItem;
const stmts: Postgres.Stmt[] = postgres.parse("SELECT 1");
const items: ScriptItem[] = pg.postgres.parseScript("SELECT 1");
const tokens: pg.PostgresTokenType[] = ["ident"];
export const all: ScriptItem[] = [...stmts, ...items, ...pg.postgres.diagnose("x").ast];
const options: pg.StringifyOptions = { width: 80, keywordCase: "lower" };
export const text: string = postgres.stringify(stmts, options) + pg.postgres.stringifyScript(items, { indent: "\t" });
export const isError: boolean = new pg.NotPrintableError("x") instanceof Error;
const formatOptions: pg.FormatOptions = { width: 80, indent: "\t" };
export const formatted: string = postgres.format("SELECT 1 -- one", formatOptions);
export const parser: pg.PostgresParser = (await import("@parser-kit/sql/postgres/parser")).postgres;
export { tokens };
TS
cat > consumer.cts <<'TS'
import sql = require("@parser-kit/sql");
import pg = require("@parser-kit/sql/postgres");
const stmts: sql.Postgres.Stmt[] = sql.postgres.parse("SELECT 1");
export const items: pg.ScriptItem[] = [...stmts, ...pg.postgres.diagnoseScript("x").ast];
export const text: string = sql.postgres.stringify(stmts, { semicolons: "never" }) + sql.postgres.format("SELECT 1");
import parser = require("@parser-kit/sql/postgres/parser");
export const parsed: parser.Stmt[] = parser.postgres.parse("SELECT 1");
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --module nodenext --moduleResolution nodenext \
  consumer.mts consumer.cts
echo "TypeScript ok: @parser-kit/sql, /postgres and /postgres/parser types resolve from ESM and CJS (nodenext)"

# TypeScript's legacy `node` resolution ignores `exports`; `typesVersions`
# maps the subpath for it.
cat > legacy.ts <<'TS'
import { type FormatOptions, type Stmt, type StringifyOptions, postgres } from "@parser-kit/sql/postgres";
import { postgres as parser } from "@parser-kit/sql/postgres/parser";
export const stmts: Stmt[] = parser.parse("SELECT 1");
const options: StringifyOptions = { width: 80 };
export const text: string = postgres.stringify(stmts, options) + postgres.format("SELECT 1", { width: 80 } satisfies FormatOptions);
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --target es2022 --module commonjs --moduleResolution node --ignoreDeprecations 5.0 \
  legacy.ts
echo "TypeScript ok: @parser-kit/sql/postgres and /postgres/parser types resolve under moduleResolution node"

# Each shipped dialect's types, from ESM and CJS (nodenext) and under the legacy
# `node` resolution (through `typesVersions`). The root has none of them: every
# dialect but PostgreSQL is subpath only.
for line in "${SHIPPED[@]}"; do
  read -r d P _ <<<"$line"
  cat > "consumer-$d.mts" <<TS
import { $d, NotPrintableError, type FormatOptions, type ${P}Dialect, type ${P}Parser, type ${P}TokenType, type ScriptItem, type Stmt, type StringifyOptions } from "@parser-kit/sql/$d";
import { $d as parser } from "@parser-kit/sql/$d/parser";
// @ts-expect-error -- the root has no ${P} types: the dialect is subpath only
import type { ${P}Dialect as RootDialect } from "@parser-kit/sql";
const stmts: Stmt[] = parser.parse("SELECT 1");
const items: ScriptItem[] = [...$d.parseScript("SELECT 1"), ...$d.diagnoseScript("x").ast];
const parsed: Stmt[] = [...$d.parse("SELECT 1"), ...$d.diagnose("x").ast];
$([ "$d" = sqlserver ] || echo "export const mixed: ScriptItem[] = [...parsed];")
export const dialect: ${P}Dialect = $d;
export const parseOnly: ${P}Parser = parser;
export const token: ${P}TokenType = "ident";
const options: StringifyOptions = { width: 80 };
export const text: string = $d.stringify(stmts, options) + $d.format("SELECT 1", { width: 80 } satisfies FormatOptions) + items.length + parsed.length;
export const isError: boolean = new NotPrintableError("x") instanceof Error;
export type Unused = RootDialect;
TS
  cat > "consumer-$d.cts" <<TS
import full = require("@parser-kit/sql/$d");
import parser = require("@parser-kit/sql/$d/parser");
export const items: full.ScriptItem[] = [...parser.$d.parseScript("SELECT 1"), ...full.$d.diagnoseScript("x").ast];
export const stmts: full.Stmt[] = [...parser.$d.parse("SELECT 1"), ...full.$d.diagnose("x").ast];
$([ "$d" = sqlserver ] || echo "export const mixed: full.ScriptItem[] = [...parser.$d.parse(\"SELECT 1\"), ...full.$d.diagnoseScript(\"x\").ast];")
export const text: string = full.$d.stringify(parser.$d.parse("SELECT 1"), { width: 80 } satisfies full.StringifyOptions) + full.$d.format("SELECT 1");
export const dialect: full.${P}Dialect = full.$d;
TS
  "$ROOT/node_modules/.bin/tsc" --noEmit --strict --module nodenext --moduleResolution nodenext \
    "consumer-$d.mts" "consumer-$d.cts"
  cat > "legacy-$d.ts" <<TS
import { $d, type FormatOptions, type Stmt, type StringifyOptions } from "@parser-kit/sql/$d";
import { $d as parser, type ${P}Parser } from "@parser-kit/sql/$d/parser";
export const stmts: Stmt[] = parser.parse("SELECT 1");
export const parseOnly: ${P}Parser = parser;
const options: StringifyOptions = { width: 80 };
export const text: string = $d.stringify(stmts, options) + $d.format("SELECT 1", { width: 80 } satisfies FormatOptions);
TS
  "$ROOT/node_modules/.bin/tsc" --noEmit --strict --target es2022 --module commonjs --moduleResolution node --ignoreDeprecations 5.0 \
    "legacy-$d.ts"
  echo "TypeScript ok: @parser-kit/sql/$d and /$d/parser types resolve from ESM and CJS (nodenext) and under moduleResolution node"
done

cat > dbml-consumer.mts <<'TS'
import type { ParseError } from "@parser-kit/core";
import { type DbmlDocument, type DbmlTokenType, dbml, type Element, type Setting } from "@parser-kit/dbml";
const doc: DbmlDocument = dbml.parse("Table t { id int }");
const elements: Element[] = doc.elements;
export const settings: Setting[] = elements.flatMap((e) => (e.type === "table" ? e.settings : []));
export const errors: ParseError[] = dbml.diagnose("x").errors;
export const token: DbmlTokenType = "ident";
import { type DbmlModel, type ModelTable, resolve } from "@parser-kit/dbml/resolve";
const resolved: { model: DbmlModel; errors: ParseError[] } = resolve(doc);
export const resolvedTables: ModelTable[] = resolved.model.schemas.flatMap((s) => s.tables);
import type { DbmlWorkspace, FileError, WorkspaceHost } from "@parser-kit/dbml";
const host: WorkspaceHost = { read: (path) => (path === "/main.dbml" ? "Table t { id int }" : undefined) };
export const workspace: DbmlWorkspace = dbml.parseWorkspace("/main.dbml", host);
export const fileErrors: FileError[] = (await dbml.diagnoseWorkspaceAsync("/main.dbml", host)).errors;
import { NotPrintableError, type StringifyInput, type StringifyOptions, stringify } from "@parser-kit/dbml/print";
const options: StringifyOptions = { indent: "\t", width: 80 };
const handBuilt: StringifyInput = { type: "partialInjection", name: { value: "base" } };
export const printed: string = stringify(doc, options) + stringify(handBuilt);
export const printError: string = new NotPrintableError("bad-number", "m", null).reason;
TS
cat > dbml-consumer.cts <<'TS'
import pkg = require("@parser-kit/dbml");
import resolver = require("@parser-kit/dbml/resolve");
const result: { ast: pkg.DbmlDocument; errors: unknown[] } = pkg.dbml.diagnose("Table t { id int }");
export const tables: pkg.Table[] = result.ast.elements.filter((e): e is pkg.Table => e.type === "table");
export const refs: resolver.ModelRef[] = resolver.resolve(result.ast).model.refs;
export const files: pkg.DbmlFile[] = pkg.dbml.parseWorkspace("/m.dbml", { read: () => "" }).files;
import printer = require("@parser-kit/dbml/print");
const input: printer.StringifyInput = result.ast;
export const printed: string = printer.stringify(input, { indent: 4 } satisfies printer.StringifyOptions);
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --module nodenext --moduleResolution nodenext \
  dbml-consumer.mts dbml-consumer.cts
echo "TypeScript ok: @parser-kit/dbml, /resolve and /print types resolve from ESM and CJS (nodenext)"
# The legacy `node` resolution ignores `exports`; dbml's `typesVersions` maps /resolve and /print for it.
cat > dbml-legacy.ts <<'TS'
import { dbml } from "@parser-kit/dbml";
import { type StringifyOptions, stringify } from "@parser-kit/dbml/print";
import { type DbmlModel, resolve } from "@parser-kit/dbml/resolve";
export const model: DbmlModel = resolve(dbml.parse("Table t { id int }")).model;
export const text: string = stringify(dbml.parse("Table t { id int }"), { width: 80 } satisfies StringifyOptions);
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --target es2022 --module commonjs --moduleResolution node --ignoreDeprecations 5.0 \
  dbml-legacy.ts
echo "TypeScript ok: @parser-kit/dbml/resolve and /print types resolve under moduleResolution node"

cat > prisma-consumer.mts <<'TS'
import type { ParseError } from "@parser-kit/core";
import { type FileError, type Model, type PrismaDocument, type PrismaSchemaFiles, type PrismaSourceFile, type PrismaTokenType, prismaSchema, type TopMember } from "@parser-kit/prisma";
const doc: PrismaDocument = prismaSchema.parse("model A {\n  id Int @id\n}\n");
const members: TopMember[] = doc.members;
export const models: Model[] = members.filter((m): m is Model => m.type === "model");
export const errors: ParseError[] = prismaSchema.diagnose("x").errors;
export const token: PrismaTokenType = "ident";
const files: PrismaSourceFile[] = [{ path: "a.prisma", text: "model A {\n  id Int @id\n}\n" }];
const schema: PrismaSchemaFiles = prismaSchema.parseFiles(files);
export const fileErrors: FileError[] = prismaSchema.diagnoseFiles(files).errors;
import { type PrismaModel, type ResolvedModel, type ResolvedRelation, resolve } from "@parser-kit/prisma/resolve";
const resolved: { model: PrismaModel; errors: ParseError[]; warnings: ParseError[] } = resolve(doc);
export const resolvedModels: ResolvedModel[] = resolved.model.models;
export const relations: ResolvedRelation[] = resolve(schema).model.relations;
export const folderErrors: FileError[] = resolve(schema).errors;
import { NotPrintableError, type StringifyOptions, stringify } from "@parser-kit/prisma/print";
const options: StringifyOptions = { indent: "\t", align: false };
export const printed: string = stringify(doc, options);
export const printError: string = new NotPrintableError("bad-name", "m", null).reason;
TS
cat > prisma-consumer.cts <<'TS'
import pkg = require("@parser-kit/prisma");
import resolver = require("@parser-kit/prisma/resolve");
import printer = require("@parser-kit/prisma/print");
const result: { ast: pkg.PrismaDocument; errors: unknown[] } = pkg.prismaSchema.diagnose("model A {\n  id Int @id\n}\n");
export const enums: pkg.Enum[] = result.ast.members.filter((m): m is pkg.Enum => m.type === "enum");
export const model: resolver.PrismaModel = resolver.resolve(result.ast).model;
export const printed: string = printer.stringify(result.ast, { indent: 4 } satisfies printer.StringifyOptions);
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --module nodenext --moduleResolution nodenext \
  prisma-consumer.mts prisma-consumer.cts
echo "TypeScript ok: @parser-kit/prisma, /resolve and /print types resolve from ESM and CJS (nodenext)"
# The legacy `node` resolution ignores `exports`; prisma's `typesVersions` maps /resolve and /print for it.
cat > prisma-legacy.ts <<'TS'
import { prismaSchema } from "@parser-kit/prisma";
import { type StringifyOptions, stringify } from "@parser-kit/prisma/print";
import { type PrismaModel, resolve } from "@parser-kit/prisma/resolve";
export const model: PrismaModel = resolve(prismaSchema.parse("model A {\n  id Int @id\n}\n")).model;
export const text: string = stringify(prismaSchema.parse("model A {\n  id Int @id\n}\n"), { align: false } satisfies StringifyOptions);
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --target es2022 --module commonjs --moduleResolution node --ignoreDeprecations 5.0 \
  prisma-legacy.ts
echo "TypeScript ok: @parser-kit/prisma/resolve and /print types resolve under moduleResolution node"

# core's ./print subpath: types from ESM and CJS (nodenext), and under the
# legacy node10 resolution through core's typesVersions map.
cat > print-consumer.mts <<'TS'
import { type Doc, definePrinter, group, line, render } from "@parser-kit/core/print";
import { type FieldCoverage, fieldCoverage } from "@parser-kit/core/print/testing";
const d: Doc = group(["a", line, "b"]);
export const text: string = render(d, { width: 80, indent: "\t" });
type N = { kind: "a" } | { kind: "b"; x: string };
export const p: (n: N) => Doc = definePrinter<N>()("kind", { a: () => "a", b: (n) => n.x });
export const cov: FieldCoverage = fieldCoverage({ key: "kind" });
TS
cat > print-consumer.cts <<'TS'
import print = require("@parser-kit/core/print");
import testing = require("@parser-kit/core/print/testing");
export const cov: testing.FieldCoverage = testing.fieldCoverage({ key: "type" });
const d: print.Doc = print.doc.group(["a", print.doc.line, "b"]);
export const text: string = print.render(d, { width: Number.POSITIVE_INFINITY });
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --module nodenext --moduleResolution nodenext \
  print-consumer.mts print-consumer.cts
cat > print-legacy.ts <<'TS'
import { defineGrammar } from "@parser-kit/core";
import { type Doc, render } from "@parser-kit/core/print";
import { fieldCoverage } from "@parser-kit/core/print/testing";
export const cov: unknown = fieldCoverage;
const d: Doc = ["a", "b"];
export const text: string = render(d);
export const g: unknown = defineGrammar;
TS
"$ROOT/node_modules/.bin/tsc" --noEmit --strict --target es2022 --module commonjs --moduleResolution node --ignoreDeprecations 5.0 \
  print-legacy.ts
echo "TypeScript ok: @parser-kit/core/print and /print/testing types resolve from ESM and CJS (nodenext) and under moduleResolution node"

# Size budget for the print entry, measured the way a consumer's bundler sees
# it: bundled from the installed tarball, minified, gzipped. esbuild comes from
# the workspace (pinned by the lockfile); it resolves the import from this
# directory, so the installed tarball is what gets measured.
PRINT_BUDGET=3072
echo 'export * from "@parser-kit/core/print";' > print-entry.mjs
PRINT_SIZE=$("$ROOT/node_modules/.bin/esbuild" print-entry.mjs --bundle --minify --format=esm --log-level=error | gzip -9 | wc -c)
if [ "$PRINT_SIZE" -gt "$PRINT_BUDGET" ]; then
  echo "::error::@parser-kit/core/print is $PRINT_SIZE bytes min+gz, over the $PRINT_BUDGET byte budget"
  exit 1
fi
echo "Size ok: @parser-kit/core/print is $PRINT_SIZE bytes min+gz (budget $PRINT_BUDGET)"

# Size budgets for the SQL entries, measured the same way. The parse-only
# entry (/postgres/parser) holds the grammar alone; the printer comes with the
# `postgres` object of the root and /postgres entries, since an object's
# methods can't be tree-shaken apart, and so does the formatter (`format`).
# Their own budget is the difference, and it includes @parser-kit/core/print.
size_of() {
  echo "export * from \"$1\";" > size-entry.mjs
  "$ROOT/node_modules/.bin/esbuild" size-entry.mjs --bundle --minify --format=esm --log-level=error | gzip -9 | wc -c
}
check_size() {
  local name=$1 size=$2 budget=$3
  if [ "$size" -gt "$budget" ]; then
    echo "::error::$name is $size bytes min+gz, over the $budget byte budget"
    exit 1
  fi
  echo "Size ok: $name is $size bytes min+gz (budget $budget)"
}
# The parse-only and combined lines were raised by 256 and 576 bytes for the
# core lexer's fast paths (17-37% faster parsing in sql and dbml), and the
# parse-only line by 512 more for the parentheses the AST marks where they
# change how PostgreSQL reads a statement, and by 256 more for the query and
# DML spellings PostgreSQL 17 takes (INSERT VALUES rows a set operation or tail
# goes on from, OPERATOR(…) in ORDER BY USING and EXCLUDE, exclusion element
# options, parameter indirection), then the parse-only line by 512 and the
# combined lines by 512 for ALTER SYSTEM, routine RESET, ALTER PROCEDURE /
# ROUTINE attributes and SET TRANSACTION in ALTER ROLE / DATABASE, then the
# parse-only line by 512 and the combined lines by 768 for ALTER TYPE's attribute
# actions and full type spellings as TYPE / DOMAIN objects.
# Then the parse-only line by 256 and the combined lines by 512 for ADD … USING
# INDEX, ALTER SEQUENCE action lists, DEPENDS ON EXTENSION and relation OPTIONS.
# Then the parse-only line by 1024 and the combined lines by 1024 for CREATE / DROP
# RULE and TRANSFORM, and the rule action list's framing in the lexer.
# Then lowered, the parse-only line by 256 and the combined lines by 256, once a
# shared helper spelled the grammar's `Expected … but found …` message once.
# Then raised, the parse-only line by 256 and the combined lines by 768, for the
# long-tail ALTER actions on the generic ALTER.
# Then raised, the parse-only line by 1024, the combined lines by 1024 and the
# printer line by 256, for the role and routine long tail.
# Then raised, the parse-only line by 256 and the combined lines by 512, for the
# option-list, column-list and call tightenings PostgreSQL 17's grammar makes.
# Then lowered, the parse-only line by 256 and the combined lines by 512, after a
# code-only refactor that shares repeated rule metadata and readers.
# Then raised, the combined lines by 256, for reading a bare current_schema,
# current_catalog or system_user as a value function.
# Then raised, the combined lines by 256 and the printer line by 256, for
# placing COPY comments in order, the ROLLUP / CUBE / GROUPING SETS
# parentheses check and the privilege-target TypeError.
# Then raised, the parse-only line by 768 and the combined lines by 512, for the
# spans of FROM items, CTEs, DML targets, aliases and INSERT columns, and
# statement spans that start at WITH or `(` (62,672 to 63,240 bytes parse-only,
# 90,161 to 90,772 combined).
PARSER_SIZE=$(size_of "@parser-kit/sql/postgres/parser")
POSTGRES_SIZE=$(size_of "@parser-kit/sql/postgres")
ROOT_SIZE=$(size_of "@parser-kit/sql")
check_size "@parser-kit/sql/postgres/parser" "$PARSER_SIZE" 63488
check_size "@parser-kit/sql/postgres" "$POSTGRES_SIZE" 90880
check_size "@parser-kit/sql" "$ROOT_SIZE" 90880
check_size "the PostgreSQL printer and formatter (/postgres less /postgres/parser)" $((POSTGRES_SIZE - PARSER_SIZE)) 27648
# The root is PostgreSQL's alone (every other dialect is subpath only): its
# bundle is /postgres's, give or take the entry's own few bytes, so no other
# dialect reaches it. Its exports are pinned in esm.mjs and cjs.cjs.
if [ "$ROOT_SIZE" -gt $((POSTGRES_SIZE + 64)) ]; then
  echo "::error::@parser-kit/sql is $ROOT_SIZE bytes min+gz, more than /postgres's $POSTGRES_SIZE: another dialect reached the root"
  exit 1
fi
echo "Root ok: @parser-kit/sql is /postgres's size ($ROOT_SIZE vs $POSTGRES_SIZE bytes) and exports NotPrintableError and postgres only"
for line in "${SHIPPED[@]}"; do
  read -r d P parser_budget full_budget printer_budget <<<"$line"
  d_parser=$(size_of "@parser-kit/sql/$d/parser")
  d_full=$(size_of "@parser-kit/sql/$d")
  check_size "@parser-kit/sql/$d/parser" "$d_parser" "$parser_budget"
  check_size "@parser-kit/sql/$d" "$d_full" "$full_budget"
  check_size "the $P printer and formatter (/$d less /$d/parser)" $((d_full - d_parser)) "$printer_budget"
done
# A bare import (`import "@parser-kit/sql/mysql"`, for its types or by
# mistake) keeps nothing: the build stubs declare `sideEffects: false` and the
# default objects are built lazily. An empty bundle gzips to 20 bytes.
check_bare() {
  echo "import \"$1\";" > bare-entry.mjs
  local size
  size=$("$ROOT/node_modules/.bin/esbuild" bare-entry.mjs --bundle --minify --format=esm --log-level=error | gzip -9 | wc -c)
  if [ "$size" -gt 64 ]; then
    echo "::error::a bare import of $1 bundles to $size bytes min+gz: something in it doesn't tree-shake"
    exit 1
  fi
  echo "Tree-shaking ok: a bare import of $1 bundles to $size bytes"
}
for entry in @parser-kit/sql @parser-kit/sql/postgres @parser-kit/sql/postgres/parser; do check_bare "$entry"; done
for d in $SHIPPED_NAMES; do
  check_bare "@parser-kit/sql/$d"
  check_bare "@parser-kit/sql/$d/parser"
done
# @parser-kit/dbml's whole entry, @parser-kit/core included: about 13.3 KB at
# its first release, 15,690 bytes with the DBML 13 syntax, and 16,538 bytes
# (December 2026) with the workspace loader, which took it over the earlier
# 16,384-byte budget.
check_size "@parser-kit/dbml" "$(size_of "@parser-kit/dbml")" 18432
# The ./resolve entry on its own, the ParseError class it shares with
# @parser-kit/core included (5,113 bytes when it was added; 7,916 once it
# resolved Deps, DiagramViews and Metadata; 8,726 with records typing; 11,414 once it
# resolved workspaces, December 2026; 11,428 with resolver-scoped state; 12,709 with records
# values warnings; 13,821 with key and ref warnings). The main entry
# doesn't import it, so a bundle that only parses leaves it out.
check_size "@parser-kit/dbml/resolve" "$(size_of "@parser-kit/dbml/resolve")" 14336
# The ./print entry on its own, @parser-kit/core/print included (6,239 bytes
# when it was added, December 2026, without Dep, DiagramView, Metadata, use and
# front matter; 7,332 with them). The main entry doesn't import it, so a bundle
# that only parses leaves it out.
check_size "@parser-kit/dbml/print" "$(size_of "@parser-kit/dbml/print")" 7680
# @parser-kit/prisma's entries, each with @parser-kit/core (and the printer's
# with @parser-kit/core/print) included. Budgets are the first multiple of 256
# at or above the measured size + 1%, as for the SQL dialects (10,647, 13,932
# and 3,081 bytes when the package shipped, December 2026). The root is
# parse-only: neither /resolve nor /print reaches it.
check_size "@parser-kit/prisma" "$(size_of "@parser-kit/prisma")" 11008
check_size "@parser-kit/prisma/resolve" "$(size_of "@parser-kit/prisma/resolve")" 14080
check_size "@parser-kit/prisma/print" "$(size_of "@parser-kit/prisma/print")" 3328
# A bare import of the root or /resolve keeps nothing, as for the SQL entries:
# prismaSchema and the lexer are built on first use. /print isn't checked: a
# bare import of @parser-kit/core/print itself keeps its precedence table
# (86 bytes), since core's build doesn't declare `sideEffects: false`.
for entry in @parser-kit/prisma @parser-kit/prisma/resolve; do check_bare "$entry"; done

# Every entry must also load and parse once bundled the way Vite's dev server
# pre-bundles a dependency: esbuild, ESM, unminified. Bundling rewrites
# top-level `const` to `var`, so a rule used before its definition is
# `undefined` instead of a TDZ ReferenceError; @parser-kit/core 0.3.2's oneOf()
# validated at definition time and crashed the load of @parser-kit/sql/postgres.
check_bundled() {
  local entry=$1 name=$2 text=$3
  printf 'import { %s } from "%s";\nif (!%s.parse(%s)) throw new Error("no AST");\n' \
    "$name" "$entry" "$name" "$text" > bundled-entry.mjs
  "$ROOT/node_modules/.bin/esbuild" bundled-entry.mjs --bundle --format=esm --platform=node \
    --log-level=error --outfile=bundled-out.mjs
  if ! node bundled-out.mjs; then
    echo "::error::$entry fails to load or parse once bundled by esbuild (as Vite's dev server does)"
    exit 1
  fi
  echo "Bundled ok: $entry loads and parses through an esbuild ESM bundle"
}
for entry in @parser-kit/sql @parser-kit/sql/postgres @parser-kit/sql/postgres/parser; do
  check_bundled "$entry" postgres '"select 1;"'
done
for d in $SHIPPED_NAMES; do
  check_bundled "@parser-kit/sql/$d" "$d" '"select 1;"'
  check_bundled "@parser-kit/sql/$d/parser" "$d" '"select 1;"'
done
check_bundled "@parser-kit/dbml" dbml '"Table users {\n  id int [pk]\n}\n"'
check_bundled "@parser-kit/prisma" prismaSchema '"model User {\n  id Int @id\n}\n"'
