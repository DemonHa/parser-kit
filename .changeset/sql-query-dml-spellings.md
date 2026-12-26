---
"@parser-kit/sql": minor
---

Parse more PostgreSQL query and DML spellings:

- `INSERT … VALUES (…)` followed by a set operation or a query tail (`VALUES (1) UNION SELECT 2`, `VALUES (1) LIMIT 1`). The source is then a `select` source holding the query; bare rows stay the `values` source.
- `JSON_ARRAY` over a parenthesised query that a set operation or tail goes on from (`JSON_ARRAY((SELECT 1) UNION (SELECT 2))`), as the `jsonArrayQuery` node.
- Indirection straight after a parameter: `$1.f`, `$1.*`, `$1[1].f`. These give the same `fieldSelect` / `subscript` tree as `($1).f`.
- Any word, reserved included, as an assignment target's field step: `SET c.from = …`, `INSERT INTO t (c.select) …`.
- A parenthesised DEFAULT (`SET c = (DEFAULT)`, `VALUES ((DEFAULT))`), as the same `default` node.
- Operator-class options on an `ON CONFLICT` element (`ON CONFLICT (a ops (k = v))`), as the new optional `PartitionKey.opclassOptions`.
- `OPERATOR(schema.op)` in `ORDER BY … USING` and an exclusion constraint's `WITH`, as the new optional `opSchema` on `OrderItem` and `ExclusionElement`.
- An exclusion element's operator class, options, `ASC` / `DESC` and `NULLS FIRST | LAST`, as the new optional `opclass`, `opclassOptions`, `dir` and `nulls` on `ExclusionElement`.

The new fields are optional and left out when not written. Existing trees don't change.
