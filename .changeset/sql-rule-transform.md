---
"@parser-kit/sql": minor
---

Parse `CREATE` / `DROP RULE` and `CREATE` / `DROP TRANSFORM`, the last statements of the coverage battery: @parser-kit/sql now accepts all 610.

- `CREATE [OR REPLACE] RULE name AS ON {SELECT | INSERT | UPDATE | DELETE} TO table [WHERE …] DO [ALSO | INSTEAD] {NOTHING | action | (action; …)}` as a new `createRule` statement. Its `actions` (a new exported `RuleAction` type: a query, INSERT, UPDATE, DELETE or NOTIFY) is `[]` for NOTHING. `DO (SELECT 1) UNION SELECT 2` reads as PostgreSQL reads it.
- `CREATE [OR REPLACE] TRANSFORM FOR type LANGUAGE lang (FROM SQL WITH FUNCTION f(…), TO SQL WITH FUNCTION g(…))` as a new `createTransform` statement with `fromSql` / `toSql` (a new exported `TransformFunction`).
- `DROP RULE [IF EXISTS] r ON table` as a `drop` with `table`, and `DROP TRANSFORM [IF EXISTS] FOR type LANGUAGE lang` as a `drop` with `names: []` and new optional `type` and `language` keys.
- Scripts: a `;` inside a rule's `DO ( …; … )` list doesn't end the statement, for recovery or for COPY framing, as psql frames it. So a rule left with an unclosed `(` takes in the rows of a later `COPY … FROM stdin`, which then lex as SQL. An error inside the list is recovered within it.
