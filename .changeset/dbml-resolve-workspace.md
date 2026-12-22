---
"@parser-kit/dbml": minor
---

`resolve()` now takes a loaded workspace as well as a single document: `resolve(workspace)`, with the workspace `dbml.diagnoseWorkspace` returns, resolves every file as `@dbml/core`'s `parseDbmlProject` does. It returns `{ model, errors }`, where the model is the entry file's and the errors are `{ path, error }`, file by file.

What a file sees:
- its own declarations, and what its imports bring;
- `use` makes the imports visible in the file, and `reuse` also passes them on to the files that import it, so `use` isn't transitive and `reuse` is;
- a list imports the declarations it names (`table`, `enum`, `tablepartial`, `note`), everything in a `schema`, or a `tablegroup` with its tables, and `*` imports everything the file passes on;
- an alias renames what it imports and hides the name it had;
- a table's or enum's own alias is visible beside its name through `*` alone: a list or a table group makes it visible by the name it is listed by, and a `schema` import by its declaration's own alias or else its own name, in the schema it is shown in; `public` is always there, and holds table groups, which bring their tables.

Refs, records, Deps and Metadata come along from the files a file reaches, when every name they use is visible in it. Metadata applies in import order (a later import's wins), and the file's own last. Every model entity's `source.path` is the file it is written in.

New errors, at the import:
- a name a list imports that the file doesn't have;
- a declaration imported twice under one name;
- an imported table whose partial isn't imported too;
- a conflict between refs, records or Deps that two imported files bring;
- an import of a file in which `resolve()` finds errors, or that imports one (load and syntax errors stay `dbml.diagnoseWorkspace`'s).

A table group may list only its own file's tables; listing an imported one is an error at the group's member line.

It accepts and rejects workspaces as `@dbml/core` does on ordinary imports (`use` and `reuse`, `*`, lists, aliases, `schema`, `tablegroup`). Where own aliases, schema-qualified names, `schema` imports, re-exported table groups and import aliases combine, the verdicts can differ, as the README lists: `use { table s.a }` from a file without schema `s`, for one, is an error here and imports nothing silently in `@dbml/core`. The model names a few imported declarations differently, as the README lists: a table group imported under an alias, or a table renamed by a `reuse` alias seen from a file further down, goes by that alias; a table made visible by its own alias keeps its own name through `*`, and goes by the one name another import makes it visible by, with no alias, also when a `schema` import brings it from a file that listed it; and a declaration imported under several names is one entity.
