---
"@parser-kit/sql": patch
---

A smaller printer: `postgres.stringify`, `stringifyScript` and `format` add about 2 KB less to a bundle (min+gz), with the same output. Along the way, a few statements print so that they read back:

- SET, SHOW and RESET of a parameter named like an `Object.prototype` key: `SET constructor TO 1` threw, and `SHOW constructor` or `RESET "toString"` printed the keyword alone.
- `ALTER ROLE … SET SESSION AUTHORIZATION "on"` and a routine's `SET SESSION AUTHORIZATION "on"` keep the quotes (they printed `ON`, which doesn't parse there).
- `ALTER MATERIALIZED VIEW … ALTER COLUMN c SET STATISTICS -0` keeps its `-0`, as ALTER TABLE does.
- Hand-built SET trees: a multi-part value name, TIME ZONE name or XML OPTION value prints whole, in the generic form.
