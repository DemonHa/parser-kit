// The Prisma corpus: every schema in this folder, with the verdict each engine gives it once the
// document is normalised for that engine (../oracle/normalise.ts). Provenance and licences are in
// README.md. corpus.test.ts holds the files on disk and this list to each other, and each verdict to
// the engines.
//
// - hand: documents written for this repo, a few per construct, added by each grammar slice.
// - database-io: database.io's own apps/backend/prisma/schema.prisma (a Prisma 6 schema).
// - real: real-world schemas under permissive licences.
// - examples: schemas from prisma/prisma-examples.
// - engine-tests: prisma-engines' psl validation tests, each ending with the errors the engine
//   reported at that commit (the 7.10.1 engine's). They seed the SEMANTIC entries of later slices
//   and are checked whole, never mutated.
// - multi: schema folders (prismaSchemaFolder), each checked as one schema, and mutated a file at a
//   time (each mutant asked with its whole folder).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineVersion, SchemaFile } from "../oracle/engines";

export type Verdict = "valid" | "invalid";
export type Group = "hand" | "database-io" | "real" | "examples" | "engine-tests" | "multi";

export interface CorpusEntry {
  group: Group;
  /** A file, or a folder for a `multi` set; relative to this folder. */
  path: string;
  /** A `multi` set's files, in the order they are given to the engines. */
  files?: readonly string[];
  verdict: Readonly<Record<EngineVersion, Verdict>>;
}

export const CORPUS_DIR = import.meta.dirname;

export const CORPUS: readonly CorpusEntry[] = [
  { group: "database-io", path: "database-io/schema.prisma", verdict: { "6": "valid", "7": "valid" } },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/cuid/reject_string_argument.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/cuid/string_column_with_int_2_arg_valid.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/index/indexes_on_relation_fields_must_error.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/index/sqlite_disallows_unique_length_prefix.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/index/unknown_field.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/map/duplicate_models_with_map_on_both_sides.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/map/map_must_error_for_relation_fields.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/nanoid/require_minimum_value.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/schema/multiple_schemas_valid.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/attributes/schema/non_existing_schema.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/capabilities/mongodb_does_not_support_autoincrement.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/capabilities/mongodb_supports_composite_types.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/mixed_line_docs_field_block.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/multi_line_block.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/muti_line_field.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/single_line_block.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/single_line_docs_field_block.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/comments/single_line_field.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/composite_types/ignore_field_attribute_is_not_allowed.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/composite_types/index_attributes_on_composite_types.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/composite_types/map_field_attribute_is_allowed.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/composite_types/relation_field_attribute_not_allowed.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/composite_types/unique_index_field_clash.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/datasource/url_named_arg.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/datasource/url_same_as_shadow.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/enums/value_with_non_ascii_ident_should_not_error.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/generator/missing_property_value.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/models/field_with_non_ascii_ident_should_not_error.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/models/field_with_same_map_should_not_error.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/models/model_with_non_ascii_ident_should_not_error.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/relations/model_has_relation_to_a_view.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/relations/relation_field_with_ignored_or_unspported_fields_does_not_need_ignore.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/relations/set_null_is_not_valid_on_required_fields.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/relations/set_null_still_valid_on_optional_fields.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/relations/views_m2m.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/types/mongodb/invalid_int_usage_in_model.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/types/mongodb/invalid_string_usage_in_type.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  { group: "engine-tests", path: "engine-tests/views/basic_view.prisma", verdict: { "6": "valid", "7": "valid" } },
  {
    group: "engine-tests",
    path: "engine-tests/views/duplicate_field.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/duplicate_view_names.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/field_name_starts_with_number.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/garbage_field_definition.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/name_starts_with_number.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/no_preview_feature.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "engine-tests",
    path: "engine-tests/views/reserved_name.prisma",
    verdict: { "6": "invalid", "7": "invalid" },
  },
  {
    group: "examples",
    path: "examples/accelerate-accelerate-hacker-news.prisma",
    verdict: { "6": "valid", "7": "valid" },
  },
  { group: "examples", path: "examples/databases-cockroachdb.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/databases-mongodb.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/databases-postgresql-supabase.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/databases-sql-server.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/databases-turso.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-ai-sdk-nextjs.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-authjs-nextjs.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-betterauth-nextjs.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-graphql-auth.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-postgis-express.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-starter.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-testing-express.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "examples", path: "examples/orm-typedsql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-comments.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-keywords.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-postgresql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-prisma6.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-providers.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/config-values.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/composite-types-mongodb.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/enums.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/keywords-as-names.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/models-attributes-mysql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/models-attributes-postgresql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/models-basic.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/models-comments.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/relations-mongodb.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/relations-postgresql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/relations-sqlserver.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/resolve-mysql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/resolve-postgresql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/resolve-sqlserver.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "hand", path: "hand/views.prisma", verdict: { "6": "valid", "7": "valid" } },
  {
    group: "multi",
    path: "multi/align_blocks",
    files: ["User.prisma", "db.prisma"],
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "multi",
    path: "multi/database-io",
    files: ["boards.prisma", "db.prisma", "teams.prisma", "users.prisma"],
    verdict: { "6": "valid", "7": "valid" },
  },
  {
    group: "multi",
    path: "multi/shop",
    files: ["catalog.prisma", "enums.prisma", "orders.prisma", "schema.prisma"],
    verdict: { "6": "valid", "7": "valid" },
  },
  { group: "real", path: "real/blitz-app.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/create-redwood-app.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/create-t3-app-base.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/create-t3-app-with-auth-planetscale.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/create-t3-app-with-auth.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/create-t3-app-with-better-auth.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/prisma-docs-generator.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/umami-mysql.prisma", verdict: { "6": "valid", "7": "valid" } },
  { group: "real", path: "real/umami-postgresql.prisma", verdict: { "6": "valid", "7": "valid" } },
];

/** The groups whose valid documents are mutated (mutants.ts); a `multi` set file by file. */
export const MUTATED_GROUPS: readonly Group[] = ["hand", "database-io", "real", "examples", "multi"];

/** An entry's schema files, as the engines take them: `[path relative to this folder, text]`. */
export const schemaFiles = (entry: CorpusEntry): SchemaFile[] =>
  (entry.files ?? [""]).map((file) => {
    const path = file === "" ? entry.path : `${entry.path}/${file}`;
    return [path, readFileSync(join(CORPUS_DIR, path), "utf8")] as const;
  });

/** The documents (single files and schema folders) that are mutated: valid on both engines, in a mutated group. */
export const mutatedEntries = (): CorpusEntry[] =>
  CORPUS.filter(
    (entry) => MUTATED_GROUPS.includes(entry.group) && entry.verdict["6"] === "valid" && entry.verdict["7"] === "valid",
  );
