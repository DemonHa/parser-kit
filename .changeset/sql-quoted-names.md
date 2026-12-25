---
"@parser-kit/sql": minor
---

The AST marks quoted spellings that PostgreSQL reads differently from the bare word, and `stringify` and `format` print them as written instead of as the keyword form, which changed what the statement did. Every other tree is unchanged.

- **Roles (breaking for TypeScript).** A role field (`grantees`, `owner`, `authorization`, `grantedBy`, the role lists of DROP OWNED, REASSIGN OWNED (and its `newRole`), policies, role options and ALTER DEFAULT PRIVILEGES, the `ownedBy` of ALTER … ALL IN TABLESPACE, ALTER ROLE's `name`, a user mapping's `user`) is now a `RoleName`: a string as before, or `{ name, quoted: true }` for a role written `"current_user"`, `"current_role"` or `"session_user"`, which is a role of that name rather than the pseudo-role. `GRANT … TO "current_user"` used to print as `TO CURRENT_USER`. Code that reads these fields as `string` must narrow (`typeof role === "string"`). `RoleName` and `QuotedRole` are exported with the other AST types.
- **Type names.** `DROP TYPE` / `DROP DOMAIN` gain `quoted` (one `true` or `null` per name), and a TYPE or DOMAIN `ObjectRef` (COMMENT ON, SECURITY LABEL, ALTER EXTENSION) gains `quoted: true`, for a quoted keyword type such as `"int"`, which used to print as the built-in `int`. `ColType.quoted` now also marks `"varchar"`, `"numeric"`, `"time"`, `"timestamp"`, `"interval"` and `"json"`.
- **Configuration parameters.** `generic: true` on SET, SHOW, RESET, a routine's SET and ALTER ROLE / ALTER DATABASE SET / RESET marks a special form's name written as a parameter (`SET "time zone" = 'UTC'`, `SET schema = 'x'`, `RESET "all"`), which used to print as the form (`SET TIME ZONE 'UTC'`, `RESET ALL`).
- **Names and calls.** `quoted: true` marks a quoted `"system_user"`, `"current_catalog"` or `"current_schema"` name (a column, not the function) and a quoted `"rollup"` / `"cube"` call (a user function, not the GROUPING SETS construct).
