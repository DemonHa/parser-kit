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
// The multi-file loader adds the files these documents import.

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
