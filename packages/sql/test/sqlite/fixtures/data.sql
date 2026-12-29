-- Rows for the SQLite oracle's effect and trigger checks (L6), loaded on top
-- of schema.sql (schema-floor.sql for 3.39) by those checks only: every other
-- check prepares against the empty fixture tables. The FTS table ft stays
-- empty, since 3.39 has none.
INSERT INTO t VALUES (1, 2, 3), (4, 5, 6), (NULL, 'x', x'00');
INSERT INTO u VALUES (1, 'a', 10), (2, 'b', 20), (3, NULL, NULL);
INSERT INTO log VALUES (100), ('y');
INSERT INTO aux.at VALUES (7), (8);
