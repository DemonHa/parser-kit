---
"@parser-kit/sql": minor
---

Source spans for where names were written, for tools that point back at the SQL (a query visualizer, an editor's hover): table references' names and aliases, INSERT, UPDATE and DELETE targets, CTE names and INSERT column list entries, in every dialect. An alias object (MySQL, SQLite, SQL Server) and SQLite's located names carry their own `span`; a string field is located by a sub-span of its node's `span`, named after the field (`span.name`, `span.alias`, `span.table`, `span.columns[i]`). PostgreSQL's FROM items and CTEs get a `span`, and MySQL's single-table DELETE target one too. `stripSpans` removes all of them.

Some nodes' `span` therefore carries members beside `start` and `end` (its type is a subtype of `Span`): PostgreSQL's INSERT, UPDATE and DELETE, MySQL's table references, CTEs, INSERTs and multi-table DELETE targets, SQL Server's table references, CTEs and INSERTs. A deep comparison or a serialization of such a span sees them.

Fix: a PostgreSQL statement or query that starts with `WITH` or `(` now spans from that token (a WITH-led query, INSERT, UPDATE, DELETE or MERGE began at its body, a parenthesised query inside its parenthesis), a set operation and a join span their left operand's parentheses, and a query whose parentheses the query rule reads spans them (`CREATE VIEW v AS (SELECT 1)`). MySQL, SQLite and SQL Server already did.
