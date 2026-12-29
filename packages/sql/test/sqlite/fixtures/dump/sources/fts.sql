-- FTS5 and R*Tree virtual tables, whose dumps write their shadow tables, for
-- the dump fixtures.
CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = 'porter unicode61');
INSERT INTO docs (title, body) VALUES ('first', 'hello world'), ('second', 'goodbye world');
CREATE VIRTUAL TABLE boxes USING rtree(id, minx, maxx, miny, maxy);
INSERT INTO boxes VALUES (1, 0, 10, 0, 10), (2, 5, 15, 5, 15);
CREATE TABLE plain (id INTEGER PRIMARY KEY, doc INTEGER);
INSERT INTO plain VALUES (1, 1);
