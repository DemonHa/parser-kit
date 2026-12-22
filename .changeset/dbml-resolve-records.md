---
"@parser-kit/dbml": minor
---

`resolve()` now checks records as `@dbml/core` does, and types their values.

New errors:
- a row whose number of values differs from its block's column list;
- an enum value in a row (`status.deleted`) whose enum or member doesn't exist.

Each records row in the model gains `values` beside `fields`: each field read against its column's type, as `@dbml/core` types it (`{ type: "integer" | "real" | "bool" | "string" | "date" | "time" | "datetime" | "expression" | <type name>, value }`). For example, a number in an integer column is rounded down, `'Y'` and `0` in a boolean column are booleans, and any value in a string column is its text.

Like `@dbml/core`, `resolve()` accepts a value that doesn't fit its column's type and keeps it as written; core reports such a value only as a warning. Unlike core, date and time values keep their text rather than being rewritten to ISO form, and in an enum-typed column an enum value keeps its member's name and a number its text, where core keeps no value.
