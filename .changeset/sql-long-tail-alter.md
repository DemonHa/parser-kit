---
"@parser-kit/sql": minor
---

Parse the long-tail `ALTER` actions on the generic ALTER, as a new exported `AlterObjectAction` (the `alterObject.action` union, widened):

- `ALTER EVENT TRIGGER … ENABLE [REPLICA | ALWAYS]` and `… DISABLE` (`enable`, `disable`);
- `ALTER STATISTICS [IF EXISTS] … SET STATISTICS {n | DEFAULT}` (`setStatistics`; IF EXISTS only with it, as in PostgreSQL);
- `ALTER COLLATION … REFRESH VERSION` (`refreshVersion`);
- `ALTER OPERATOR … SET (…)` (`setDefinition`);
- `ALTER OPERATOR FAMILY … ADD item, …` and `… DROP {OPERATOR | FUNCTION} n (types), …` (`addItems`, `dropItems` with a new exported `OpFamilyDropItem`);
- `ALTER TEXT SEARCH CONFIGURATION … ADD | ALTER | DROP MAPPING …` (`addMapping`, `alterMapping`, `replaceMapping`, `dropMapping`);
- `ALTER TEXT SEARCH DICTIONARY … (…)` (`definition`).

An exhaustive `switch` over `alterObject.action` needs the new cases.
