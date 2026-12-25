import type { Sample } from "./corpus";

// Documents that import other files (`use` / `reuse`). They stay out of
// `CORPUS`: `@dbml/core`'s single-file `Parser.parse` can't find what they
// import and rejects every one with a missing-file error, so they can't take
// part in the single-file projection or the benchmarks. Instead:
//
//   - `parity.test.ts` pins each one's AST in `parity.workspace.golden.json`;
//   - the differential test checks that `@dbml/core` rejects each only for a
//     missing file or name (codes it counts as semantic), and runs the same
//     mutants over them as over `CORPUS`.
//
// `WORKSPACE_SETS`, below, are whole workspaces (every imported file
// present) for the multi-file loader, compared with `@dbml/core`'s
// `parseDbmlProject`.

/** Valid DBML that imports other files: `dbml.parse` must accept every entry. */
export const WORKSPACE_CORPUS: Sample[] = [
  {
    category: "use",
    name: "use everything",
    dbml: `use * from './base'
reuse * from './shared.dbml'

Table orders {
  id int [pk]
  user_id int [ref: > users.id]
}
`,
  },
  {
    category: "use",
    name: "use a list",
    dbml: `use {
  table users
  table auth.roles as r
  enum status as st
  tablepartial base_template
  note reminder
  schema billing
  tablegroup core
} from './base'

Table orders {
  id int [pk]
  state st
  ~base_template
}
`,
  },
  {
    category: "use",
    name: "use layout",
    dbml: `USE
  *
  FROM
  '''./a'''
reuse { TABLE users } from './b'
use {
} from './c'
use {
  Table
    "Users"
    as
    "U"
  TableGroup g } from './d'
Table t {
  id int
}
`,
  },
];

/** A set of files for the workspace loader: `files` maps each path to its text, the first path being the entry. */
export interface WorkspaceSample {
  name: string;
  files: Record<string, string>;
  /** The paths the loader reaches from the entry, in load order. */
  loads: string[];
}

/**
 * Workspaces where every file the entry reaches is present. The differential
 * test loads each with `@dbml/core`'s `parseDbmlProject` and checks that both
 * find syntax errors in the same files (none, unless a file is broken on
 * purpose). Missing files are covered by `workspace.test.ts` alone: core's
 * report of one is a different shape, not a different verdict.
 */
export const WORKSPACE_SETS: WorkspaceSample[] = [
  {
    name: "an entry and one import",
    files: {
      "/main.dbml": "use * from './users'\n\nTable posts {\n  id int [pk]\n  user_id int [ref: > users.id]\n}\n",
      "/users.dbml": "Table users {\n  id int [pk]\n}\n",
    },
    loads: ["/main.dbml", "/users.dbml"],
  },
  {
    name: "folders, .. and an explicit .dbml",
    files: {
      "/app/main.dbml":
        "use { table users } from './auth/users.dbml'\nuse { enum status } from '../shared/enums'\n\nTable posts {\n  id int\n  state status\n}\n",
      "/app/auth/users.dbml": "reuse * from '../../shared/enums'\n\nTable users {\n  id int\n}\n",
      "/shared/enums.dbml": "Enum status {\n  active\n  archived\n}\n",
    },
    loads: ["/app/main.dbml", "/app/auth/users.dbml", "/shared/enums.dbml"],
  },
  {
    name: "an entry not named .dbml",
    files: {
      "/schema.txt": "use * from './users'\n\nTable posts {\n  id int\n}\n",
      "/users.dbml": "Table users {\n  id int\n}\n",
    },
    loads: ["/schema.txt", "/users.dbml"],
  },
  {
    name: "a drive-like folder, and backslashes as separators",
    files: {
      "/main.dbml":
        "use * from 'C:x'\nuse * from 'sub\\\\x'\nuse * from '//./y'\nuse * from '///.w'\n\nTable m {\n  id int\n}\n",
      "/C:x.dbml": "Table c {\n  id int\n}\n",
      "/sub/x.dbml": "use * from '..\\\\z'\n\nTable x {\n  id int\n}\n",
      "/y.dbml": "Table y {\n  id int\n}\n",
      "/z.dbml": "Table z {\n  id int\n}\n",
      "/.w.dbml": "Table w {\n  id int\n}\n",
    },
    loads: ["/main.dbml", "/C:x.dbml", "/sub/x.dbml", "/y.dbml", "/.w.dbml", "/z.dbml"],
  },
  {
    name: "a path starting with //. read from the root, not the importer's folder",
    files: {
      "/sub/main.dbml": "use * from '///.w'\nuse * from '\\\\\\\\/.v'\n\nTable m {\n  id int\n}\n",
      "/.w.dbml": "Table w {\n  id int\n}\n",
      "/.v.dbml": "Table v {\n  id int\n}\n",
    },
    loads: ["/sub/main.dbml", "/.w.dbml", "/.v.dbml"],
  },
  {
    name: "a backslashed entry",
    files: {
      "\\a\\main.dbml": "use * from './x'\n\nTable m {\n  id int\n}\n",
      "/a/x.dbml": "Table x {\n  id int\n}\n",
    },
    loads: ["/a/main.dbml", "/a/x.dbml"],
  },
  {
    name: "paths with spaces, a percent sign and a percent escape, taken as written",
    files: {
      "/my db/main.dbml":
        "use * from './shared types'\nuse * from '../100% done/x'\nuse * from './a%20b'\n\nTable m {\n  id int\n}\n",
      "/my db/shared types.dbml": "Table s {\n  id int\n}\n",
      "/100% done/x.dbml": "Table x {\n  id int\n}\n",
      "/my db/a%20b.dbml": "Table ab {\n  id int\n}\n",
    },
    loads: ["/my db/main.dbml", "/my db/shared types.dbml", "/100% done/x.dbml", "/my db/a%20b.dbml"],
  },
  {
    name: "an import cycle",
    files: {
      "/a.dbml": "use * from './b'\n\nTable a {\n  id int\n}\n",
      "/b.dbml": "use * from './a'\n\nTable b {\n  id int\n}\n",
    },
    loads: ["/a.dbml", "/b.dbml"],
  },
  {
    name: "a diamond and front matter",
    files: {
      "/main.dbml":
        "---\ndatabase_type: PostgreSQL\n---\nuse * from './left'\nuse * from './right'\n\nTable main {\n  id int\n}\n",
      "/left.dbml": "use * from './base'\n\nTable l {\n  id int\n}\n",
      "/right.dbml": "use * from './base'\n\nTable r {\n  id int\n}\n",
      "/base.dbml": "TablePartial stamps {\n  created_at timestamp\n}\n",
    },
    loads: ["/main.dbml", "/left.dbml", "/right.dbml", "/base.dbml"],
  },
  {
    name: "a syntax error in an imported file",
    files: {
      "/main.dbml": "use * from './users'\n\nTable posts {\n  id int\n}\n",
      "/users.dbml": "Table users {\n  id int [\n}\n",
    },
    loads: ["/main.dbml", "/users.dbml"],
  },
  {
    name: "a syntax error in the entry",
    files: {
      "/main.dbml": "use * from './users'\n\nTable posts {\n  id\n}\n",
      "/users.dbml": "Table users {\n  id int\n}\n",
    },
    loads: ["/main.dbml", "/users.dbml"],
  },
];
