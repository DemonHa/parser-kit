---
"@parser-kit/dbml": minor
---

`resolve()` now resolves Deps, DiagramViews and Metadata, as `@dbml/core` 13 does. The model gains `deps` and `diagramViews`:

- **`deps`.** Every `Dep` element, and each inline `[dep: …]` setting as a Dep of its own. Each Dep has its `note`, `color` and custom properties, and edges with an `upstream` and a `downstream` end (a schema, a table and, for a column-level edge, its columns), whichever way the arrow was written.
- **`diagramViews`.** What each view lists, per category, read as `@dbml/core` reads its lines: `null`, `{ all: true }` for `*`, or the names it lists, resolved.

Metadata blocks are applied to their targets in source order:
- `note` and the target's colour key set those fields;
- any other key is a custom property, merged with the target's own by name in any case, the block winning.

Every custom property now has an `origin` (`"setting"` or `"metadata"`). Sticky notes gain `properties`. A Dep with no edges is left out of the model, as in `@dbml/core`.

New errors:
- **Deps:** an endpoint that doesn't resolve; a column that depends on itself; an edge given twice; a Dep block with more than one downstream table, or with both table and column edges; a Dep key given twice; a colour that isn't 3 or 6 hex digits.
- **DiagramViews:** a name that doesn't resolve; a name listed twice; a view defined twice.
- **Metadata:** a target that doesn't resolve, or a Ref or Dep name defined more than once; a key given twice; a colour that isn't 3 or 6 hex digits.
- **Imports:** each `use` or `reuse` in a single document is reported as not loaded, and the rest resolves as if it imported nothing.
