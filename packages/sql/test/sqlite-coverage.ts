// A SQLite coverage battery: realistic DDL in the forms schema import meets
// (the sqlite3 CLI's `.dump`, ORM migrations, hand-written schemas), each
// recorded with which of the two parsers accepts it. `sqlite-coverage.test.ts`
// re-runs every row through this package's SQLite statement grammar and
// node-sql-parser's Sqlite mode, and fails when an outcome moves, as
// pg-coverage.ts does for PostgreSQL. Areas mirror pg-coverage's; each SQLite
// slice adds the areas it parses (L4: tables and indexes, virtual tables,
// ALTER/DROP; L5: queries, views; L7: pragmas and session; L6: DML, upserts,
// triggers; L8: dumps, from the fixtures in sqlite/fixtures/dump/).
//
// "Accepts" only means "parses without throwing". The bucket `"sql-lite"`
// (harness/coverage.ts) means "this package only", not "SQLite": the name is
// shared with the PostgreSQL and MySQL batteries.

import type { Bucket } from "./harness/coverage";

export type BatteryRow = {
  /** Coarse area, as pg-coverage.ts groups them. */
  area: string;
  /** Where the statement's style comes from. */
  tag: string;
  expect: Bucket;
  sql: string;
};

type Row = [tag: string, expect: Bucket, sql: string];

const section = (area: string, rows: Row[]): BatteryRow[] =>
  rows.map(([tag, expect, sql]) => ({ area, tag, expect, sql }));

export const SQLITE_BATTERY: BatteryRow[] = [
  ...section("tables and indexes", [
    // The sqlite3 CLI's .dump output keeps the statements as written.
    ["sqlite3-dump", "both", "CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE);"],
    [
      "sqlite3-dump",
      "both",
      'CREATE TABLE IF NOT EXISTS "migrations"("id" integer not null primary key autoincrement, "name" varchar not null);',
    ],
    ["sqlite3-dump", "sql-lite", "CREATE INDEX idx_users_email ON users(email);"],
    ["sqlite3-dump", "both", "CREATE TABLE sqlite_sequence(name,seq);"],
    // Prisma migrations.
    [
      "prisma",
      "both",
      'CREATE TABLE "User" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "email" TEXT NOT NULL, "name" TEXT);',
    ],
    ["prisma", "sql-lite", 'CREATE UNIQUE INDEX "User_email_key" ON "User"("email");'],
    [
      "prisma",
      "both",
      'CREATE TABLE "Post" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL, "published" BOOLEAN NOT NULL DEFAULT false, "authorId" INTEGER NOT NULL, CONSTRAINT "Post_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE);',
    ],
    [
      "prisma",
      "both",
      'CREATE TABLE "Tag" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);',
    ],
    // Drizzle.
    [
      "drizzle",
      "both",
      "CREATE TABLE `users` (`id` integer PRIMARY KEY NOT NULL, `name` text NOT NULL, `age` integer);",
    ],
    ["drizzle", "sql-lite", "CREATE UNIQUE INDEX `users_name_unique` ON `users` (`name`);"],
    [
      "drizzle",
      "both",
      "CREATE TABLE `posts` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `author_id` integer, FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade);",
    ],
    ["drizzle", "sql-lite", "CREATE TABLE `kv` (`k` text PRIMARY KEY NOT NULL, `v` blob) WITHOUT ROWID;"],
    // Django.
    [
      "django",
      "both",
      'CREATE TABLE "polls_question" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "question_text" varchar(200) NOT NULL, "pub_date" datetime NOT NULL);',
    ],
    [
      "django",
      "sql-lite",
      'CREATE TABLE "polls_choice" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "votes" integer NOT NULL, "question_id" bigint NOT NULL REFERENCES "polls_question" ("id") DEFERRABLE INITIALLY DEFERRED);',
    ],
    ["django", "sql-lite", 'CREATE INDEX "polls_choice_question_id_c5b4b260" ON "polls_choice" ("question_id");'],
    [
      "django",
      "sql-lite",
      'CREATE TABLE "auth_user" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "is_active" bool NOT NULL CHECK ("is_active" IN (0, 1)));',
    ],
    // Rails.
    [
      "rails",
      "both",
      'CREATE TABLE "articles" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "title" varchar DEFAULT NULL, "created_at" datetime(6) NOT NULL);',
    ],
    ["rails", "sql-lite", 'CREATE UNIQUE INDEX "index_users_on_email" ON "users" ("email");'],
    ["rails", "sql-lite", 'CREATE INDEX "index_events_on_lower_name" ON "events" (lower(name));'],
    // knex and sequelize.
    [
      "knex",
      "both",
      "create table `accounts` (`id` integer not null primary key autoincrement, `name` varchar(255), `balance` float default '0')",
    ],
    [
      "sequelize",
      "both",
      "CREATE TABLE IF NOT EXISTS `Users` (`id` INTEGER PRIMARY KEY AUTOINCREMENT, `firstName` VARCHAR(255), `createdAt` DATETIME NOT NULL);",
    ],
    // Hand-written: SQLite's own forms.
    ["hand", "sql-lite", "CREATE TABLE t1(a INTEGER PRIMARY KEY ASC, b TEXT COLLATE NOCASE, c REAL CHECK (c > 0));"],
    ["hand", "sql-lite", "CREATE TABLE [order]([key] INTEGER, [value] TEXT);"],
    ["hand", "sql-lite", "CREATE TABLE t2(a INT, b TEXT) STRICT;"],
    ["hand", "sql-lite", "CREATE TABLE kv(k TEXT PRIMARY KEY, v ANY) STRICT, WITHOUT ROWID;"],
    ["hand", "sql-lite", "CREATE TABLE t3(a INT, b INT GENERATED ALWAYS AS (a * 2) STORED, c AS (a + 1) VIRTUAL);"],
    ["hand", "sql-lite", "CREATE TABLE t4(a TEXT DEFAULT (lower('X')), b INT UNIQUE ON CONFLICT REPLACE);"],
    ["hand", "sql-lite", "CREATE INDEX t1_partial ON t1(b) WHERE c IS NOT NULL;"],
    ["hand", "sql-lite", "CREATE INDEX t1_expr ON t1(lower(b) COLLATE NOCASE DESC);"],
    ["hand", "sql-lite", "CREATE TEMP TABLE scratch(x);"],
    ["hand", "sql-lite", "CREATE TABLE t5(a, b, PRIMARY KEY (a, b) ON CONFLICT IGNORE, UNIQUE (b));"],
  ]),
  ...section("virtual tables", [
    ["hand", "sql-lite", "CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = 'porter unicode61');"],
    [
      "hand",
      "sql-lite",
      "CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(content, content='docs', content_rowid='id');",
    ],
    ["hand", "sql-lite", "CREATE VIRTUAL TABLE places USING rtree(id, minX, maxX, minY, maxY);"],
    [
      "hand",
      "sql-lite",
      'CREATE VIRTUAL TABLE email USING fts4(subject, body, tokenize=unicode61 "remove_diacritics=2");',
    ],
    ["sqlite3-dump", "sql-lite", "CREATE VIRTUAL TABLE t USING json_each;"],
  ]),
  ...section("ALTER/DROP", [
    ["hand", "both", "ALTER TABLE users RENAME TO customers;"],
    ["hand", "sql-lite", "ALTER TABLE users RENAME COLUMN name TO full_name;"],
    ["hand", "both", "ALTER TABLE users ADD COLUMN age INTEGER NOT NULL DEFAULT 0;"],
    ["hand", "both", "ALTER TABLE users ADD age INTEGER;"],
    ["hand", "both", "ALTER TABLE users DROP COLUMN age;"],
    ["hand", "sql-lite", "ALTER TABLE users ALTER COLUMN name SET NOT NULL;"],
    ["hand", "sql-lite", "ALTER TABLE users ALTER COLUMN name DROP NOT NULL;"],
    ["hand", "sql-lite", "ALTER TABLE users ADD CONSTRAINT age_positive CHECK (age >= 0);"],
    ["hand", "sql-lite", "ALTER TABLE users DROP CONSTRAINT age_positive;"],
    ["hand", "sql-lite", "DROP TABLE IF EXISTS users;"],
    ["hand", "sql-lite", "DROP INDEX IF EXISTS idx_users_email;"],
    ["prisma", "both", 'ALTER TABLE "User" ADD COLUMN "role" TEXT NOT NULL DEFAULT \'USER\';'],
    ["rails", "both", 'DROP TABLE "articles";'],
  ]),
  ...section("queries", [
    ["hand", "both", "SELECT * FROM users WHERE id = ?;"],
    ["hand", "both", "SELECT id, name FROM users WHERE email = :email LIMIT 1;"],
    [
      "hand",
      "both",
      "SELECT u.name, count(o.id) AS orders FROM users u LEFT JOIN orders o ON o.user_id = u.id GROUP BY u.id HAVING count(o.id) > 1 ORDER BY orders DESC;",
    ],
    ["hand", "both", "SELECT * FROM posts ORDER BY created_at DESC LIMIT 20 OFFSET 40;"],
    ["hand", "both", "SELECT * FROM posts LIMIT 40, 20;"],
    ["hand", "both", "SELECT a FROM t UNION ALL SELECT b FROM u ORDER BY 1;"],
    ["hand", "sql-lite", "SELECT a FROM t INTERSECT SELECT a FROM u EXCEPT SELECT 1;"],
    ["hand", "sql-lite", "VALUES (1, 'a'), (2, 'b');"],
    [
      "hand",
      "both",
      "WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 10) SELECT x FROM cnt;",
    ],
    [
      "hand",
      "sql-lite",
      "WITH recent AS MATERIALIZED (SELECT * FROM posts WHERE created_at > date('now', '-7 days')) SELECT count(*) FROM recent;",
    ],
    ["hand", "both", "SELECT name, row_number() OVER (PARTITION BY dept ORDER BY salary DESC) AS rank FROM employees;"],
    [
      "hand",
      "sql-lite",
      "SELECT day, sum(amount) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) FROM sales;",
    ],
    [
      "hand",
      "sql-lite",
      "SELECT x, avg(x) OVER w FROM t WINDOW w AS (ORDER BY x GROUPS BETWEEN 1 PRECEDING AND 1 FOLLOWING EXCLUDE TIES);",
    ],
    ["hand", "sql-lite", "SELECT count(*) FILTER (WHERE status = 'done') FROM tasks;"],
    ["hand", "both", "SELECT * FROM t NATURAL JOIN u;"],
    ["hand", "sql-lite", "SELECT * FROM t RIGHT JOIN u ON t.a = u.a FULL OUTER JOIN v USING (a);"],
    ["hand", "both", "SELECT * FROM t CROSS JOIN u;"],
    ["hand", "sql-lite", "SELECT * FROM t INDEXED BY ti WHERE a = 1;"],
    ["hand", "sql-lite", "SELECT * FROM t NOT INDEXED;"],
    ["hand", "both", "SELECT key, value FROM json_each('{\"a\": 1}');"],
    ["hand", "sql-lite", "SELECT data ->> '$.name' FROM docs WHERE data -> '$.tags' IS NOT NULL;"],
    ["hand", "both", "SELECT * FROM (SELECT a, b FROM t) AS s WHERE s.a > 1;"],
    ["hand", "sql-lite", "SELECT * FROM users WHERE id IN (SELECT user_id FROM orders);"],
    ["hand", "sql-lite", "SELECT * FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id);"],
    ["hand", "both", "SELECT (SELECT max(id) FROM t) AS top;"],
    ["hand", "sql-lite", "SELECT ?1, :name, @var, $tcl FROM t;"],
    ["hand", "sql-lite", 'SELECT "order", [group], `key` FROM "select";'],
    ["hand", "sql-lite", "SELECT DISTINCT a FROM t WHERE b BETWEEN 1 AND 10 AND c LIKE 'x%' ESCAPE '\\';"],
    ["hand", "sql-lite", "SELECT a FROM t ORDER BY a NULLS LAST;"],
    ["drizzle", "sql-lite", 'select "id", "name" from "users" where "users"."id" = ? limit ?'],
    [
      "drizzle",
      "sql-lite",
      'select "users"."id", "posts"."title" from "users" left join "posts" on "users"."id" = "posts"."author_id"',
    ],
    [
      "prisma",
      "sql-lite",
      "SELECT `main`.`User`.`id`, `main`.`User`.`email` FROM `main`.`User` WHERE `main`.`User`.`id` = ? LIMIT ? OFFSET ?",
    ],
    [
      "django",
      "sql-lite",
      'SELECT "app_book"."id", "app_book"."title" FROM "app_book" INNER JOIN "app_author" ON ("app_book"."author_id" = "app_author"."id") WHERE "app_author"."name" = ?',
    ],
    [
      "rails",
      "sql-lite",
      'SELECT "articles".* FROM "articles" WHERE "articles"."published" = ? ORDER BY "articles"."created_at" DESC LIMIT ?',
    ],
    ["knex", "both", "select count(*) as `count` from `orders` where `status` in (?, ?)"],
  ]),
  ...section("views", [
    ["hand", "both", "CREATE VIEW active_users AS SELECT * FROM users WHERE deleted_at IS NULL;"],
    ["hand", "both", "CREATE TEMP VIEW IF NOT EXISTS v2(a, b) AS SELECT x, y FROM t;"],
    ["hand", "both", "CREATE VIEW totals AS WITH s AS (SELECT a, sum(b) AS total FROM t GROUP BY a) SELECT * FROM s;"],
    ["hand", "sql-lite", "DROP VIEW IF EXISTS active_users;"],
    ["hand", "both", "CREATE TABLE archive AS SELECT * FROM posts WHERE created_at < '2020-01-01';"],
    [
      "sqlite3-dump",
      "both",
      'CREATE VIEW "post_stats" AS SELECT post_id, count(*) AS n FROM comments GROUP BY post_id;',
    ],
    [
      "django",
      "sql-lite",
      'CREATE VIEW "app_summary" AS SELECT "app_book"."author_id", COUNT(*) AS "n" FROM "app_book" GROUP BY "app_book"."author_id"',
    ],
  ]),
  ...section("DML", [
    ["sqlite3-dump", "both", "INSERT INTO users VALUES(1,'ada','ada@example.com');"],
    ["sqlite3-dump", "both", "INSERT INTO \"migrations\" VALUES(1,'0001_init');"],
    ["sqlite3-dump", "both", "INSERT INTO sqlite_sequence VALUES('migrations',3);"],
    ["sqlite3-dump", "both", "INSERT INTO files VALUES(1,X'89504e47');"],
    ["hand", "both", "INSERT INTO users (name, email) VALUES ('ada', 'ada@example.com'), ('bob', NULL);"],
    ["hand", "sql-lite", "INSERT INTO users DEFAULT VALUES;"],
    ["hand", "both", "INSERT INTO archive SELECT * FROM users WHERE created < ?;"],
    ["hand", "sql-lite", "INSERT OR IGNORE INTO tags (name) VALUES (?);"],
    ["hand", "sql-lite", "INSERT OR REPLACE INTO settings (key, value) VALUES ('theme', 'dark');"],
    ["hand", "sql-lite", "REPLACE INTO settings (key, value) VALUES ('theme', 'dark');"],
    ["drizzle", "sql-lite", 'insert into "users" ("id", "name") values (?, ?) returning "id", "name";'],
    [
      "prisma",
      "sql-lite",
      'INSERT INTO "main"."User" ("email", "name") VALUES (?,?) RETURNING "id" AS "id", "email" AS "email";',
    ],
    ["knex/sequelize", "both", "insert into `users` (`name`) values ('ada');"],
    ["django", "sql-lite", 'UPDATE "auth_user" SET "last_login" = ? WHERE "auth_user"."id" = ?;'],
    ["hand", "both", "UPDATE users SET name = 'ada', email = NULL WHERE id = 1;"],
    ["hand", "sql-lite", "UPDATE OR IGNORE users SET email = lower(email);"],
    ["hand", "sql-lite", "UPDATE inventory SET qty = qty - s.qty FROM sales AS s WHERE inventory.id = s.item;"],
    ["hand", "sql-lite", "UPDATE points SET (x, y) = (y, x) WHERE id = 1;"],
    ["hand", "sql-lite", "UPDATE users SET visits = visits + 1 WHERE id = ? RETURNING visits;"],
    ["rails", "sql-lite", 'DELETE FROM "users" WHERE "users"."id" = ?;'],
    ["hand", "both", "DELETE FROM sessions WHERE expires < strftime('%s', 'now');"],
    ["hand", "sql-lite", "DELETE FROM jobs WHERE id IN (SELECT id FROM jobs ORDER BY id LIMIT 10) RETURNING *;"],
    ["hand", "sql-lite", "WITH old AS (SELECT id FROM logs WHERE ts < 0) DELETE FROM logs WHERE id IN old;"],
  ]),
  ...section("upserts", [
    ["hand", "sql-lite", "INSERT INTO kv (k, v) VALUES ('a', 1) ON CONFLICT (k) DO UPDATE SET v = excluded.v;"],
    ["hand", "sql-lite", "INSERT INTO kv (k, v) VALUES ('a', 1) ON CONFLICT DO NOTHING;"],
    [
      "hand",
      "sql-lite",
      "INSERT INTO kv (k, v) VALUES ('a', 1) ON CONFLICT (k) WHERE v IS NOT NULL DO UPDATE SET v = v + 1 WHERE v < 10;",
    ],
    [
      "hand",
      "sql-lite",
      "INSERT INTO kv SELECT k, v FROM staging WHERE true ON CONFLICT (k) DO UPDATE SET v = excluded.v;",
    ],
    [
      "hand",
      "sql-lite",
      "INSERT INTO kv (k, v) VALUES (1, 2) ON CONFLICT (k) DO NOTHING ON CONFLICT DO UPDATE SET v = 0;",
    ],
    [
      "drizzle",
      "sql-lite",
      'insert into "users" ("id", "name") values (?, ?) on conflict ("users"."id") do update set "name" = ?;',
    ],
    [
      "prisma",
      "sql-lite",
      'INSERT INTO "main"."User" ("email") VALUES (?) ON CONFLICT ("email") DO UPDATE SET "name" = excluded."name" RETURNING "id";',
    ],
    [
      "knex/sequelize",
      "sql-lite",
      "insert into `users` (`email`, `name`) values ('a@b.c', 'ada') on conflict (`email`) do nothing;",
    ],
    [
      "django",
      "sql-lite",
      'INSERT INTO "app_counter" ("name", "n") VALUES (?, ?) ON CONFLICT("name") DO UPDATE SET "n" = EXCLUDED."n";',
    ],
  ]),
  ...section("triggers", [
    [
      "sqlite3-dump",
      "both",
      "CREATE TRIGGER users_updated AFTER UPDATE ON users FOR EACH ROW BEGIN UPDATE users SET updated = CURRENT_TIMESTAMP WHERE id = old.id; END;",
    ],
    [
      "hand",
      "both",
      "CREATE TRIGGER IF NOT EXISTS audit_delete BEFORE DELETE ON accounts BEGIN INSERT INTO audit (what, id) VALUES ('delete', old.id); END;",
    ],
    [
      "hand",
      "both",
      "CREATE TEMP TRIGGER guard BEFORE INSERT ON orders WHEN new.qty <= 0 BEGIN SELECT RAISE(ABORT, 'qty must be positive'); END;",
    ],
    [
      "hand",
      "both",
      "CREATE TRIGGER v_insert INSTEAD OF INSERT ON user_view BEGIN INSERT INTO users (name) VALUES (new.name); END;",
    ],
    [
      "hand",
      "both",
      "CREATE TRIGGER fts_sync AFTER UPDATE OF body ON notes BEGIN DELETE FROM notes_fts WHERE rowid = old.id; INSERT INTO notes_fts (rowid, body) VALUES (new.id, new.body); END;",
    ],
    ["hand", "sql-lite", "DROP TRIGGER IF EXISTS audit_delete;"],
    ["hand", "sql-lite", "DROP TRIGGER main.users_updated;"],
  ]),
  ...section("pragmas and session", [
    ["sqlite3-dump", "sql-lite", "PRAGMA foreign_keys=OFF;"],
    ["sqlite3-dump", "sql-lite", "BEGIN TRANSACTION;"],
    ["sqlite3-dump", "sql-lite", "COMMIT;"],
    ["hand", "sql-lite", "PRAGMA foreign_keys = ON;"],
    ["hand", "sql-lite", "PRAGMA table_info(users);"],
    ["hand", "sql-lite", "PRAGMA main.table_info('users');"],
    ["hand", "sql-lite", "PRAGMA journal_mode = WAL;"],
    ["hand", "sql-lite", "PRAGMA synchronous = NORMAL;"],
    ["hand", "sql-lite", "PRAGMA user_version = 3;"],
    ["hand", "sql-lite", "PRAGMA cache_size = -64000;"],
    ["hand", "sql-lite", "PRAGMA busy_timeout = 5000;"],
    ["hand", "sql-lite", "PRAGMA integrity_check;"],
    ["django", "sql-lite", "PRAGMA foreign_key_check;"],
    ["django", "sql-lite", "PRAGMA legacy_alter_table = ON;"],
    ["rails", "sql-lite", 'PRAGMA index_list("users");'],
    ["prisma", "sql-lite", "PRAGMA foreign_keys=off;"],
    ["knex/sequelize", "sql-lite", "PRAGMA foreign_key_list(`users`);"],
    ["hand", "sql-lite", "BEGIN;"],
    ["hand", "sql-lite", "BEGIN IMMEDIATE;"],
    ["hand", "sql-lite", "BEGIN EXCLUSIVE TRANSACTION;"],
    ["hand", "sql-lite", "END;"],
    ["hand", "sql-lite", "ROLLBACK;"],
    ["hand", "sql-lite", "SAVEPOINT sp1;"],
    ["hand", "sql-lite", "RELEASE SAVEPOINT sp1;"],
    ["hand", "sql-lite", "ROLLBACK TO SAVEPOINT sp1;"],
    ["hand", "both", "ATTACH DATABASE 'other.db' AS other;"],
    ["hand", "sql-lite", "ATTACH ':memory:' AS mem;"],
    ["hand", "sql-lite", "DETACH DATABASE other;"],
    ["hand", "sql-lite", "VACUUM;"],
    ["hand", "sql-lite", "VACUUM INTO 'backup.db';"],
    ["hand", "sql-lite", "ANALYZE;"],
    ["hand", "both", "ANALYZE main.users;"],
    ["hand", "sql-lite", "REINDEX;"],
    ["hand", "sql-lite", "REINDEX idx_users_email;"],
    ["hand", "sql-lite", "EXPLAIN QUERY PLAN PRAGMA table_info(users);"],
  ]),
  ...section("dumps", [
    // From fixtures/dump/: the real sqlite3 3.55 CLI's `.dump` output (sqlite/dump-corpus.test.ts parses every line).
    [
      "sqlite3-dump",
      "both",
      'CREATE TABLE IF NOT EXISTS "User" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "email" TEXT NOT NULL, "name" TEXT, "avatar" BLOB);',
    ],
    ["sqlite3-dump", "both", "INSERT INTO User VALUES(1,'ada@example.com','Ada',x'89504e470d0a1a0a');"],
    ["sqlite3-dump", "both", "INSERT INTO User VALUES(3,'cy@example.com',unistr('Line one\\u000aline two'),x'');"],
    ["sqlite3-dump", "both", "INSERT INTO Post VALUES(3,'Big',1,1.0e+300,2);"],
    ["sqlite3-dump", "both", "INSERT INTO \"order\" VALUES(1,'x');"],
    ["sqlite3-dump", "sql-lite", "PRAGMA writable_schema=ON;"],
    [
      "sqlite3-dump",
      "both",
      "INSERT INTO sqlite_schema(type,name,tbl_name,rootpage,sql)VALUES('table','docs','docs',0,'CREATE VIRTUAL TABLE docs USING fts5(title, body, tokenize = ''porter unicode61'')');",
    ],
    ["sqlite3-dump", "both", "CREATE TABLE IF NOT EXISTS 'docs_data'(id INTEGER PRIMARY KEY, block BLOB);"],
    ["sqlite3-dump", "both", 'CREATE TABLE IF NOT EXISTS "boxes_rowid"(rowid INTEGER PRIMARY KEY,nodeno);'],
    ["sqlite3-dump", "both", "CREATE TABLE IF NOT EXISTS sqlite_sequence(name,seq);"],
    ["sqlite3-dump", "both", "DELETE FROM sqlite_sequence;"],
    ["sqlite3-dump", "both", "INSERT INTO sqlite_sequence VALUES('User',4);"],
    ["sqlite3-dump", "sql-lite", "PRAGMA writable_schema=OFF;"],
    [
      "sqlite3-dump",
      "sql-lite",
      "CREATE TABLE [Album]\n(\n    [AlbumId] INTEGER  NOT NULL,\n    [Title] NVARCHAR(160)  NOT NULL,\n    [ArtistId] INTEGER  NOT NULL,\n    CONSTRAINT [PK_Album] PRIMARY KEY  ([AlbumId]),\n    FOREIGN KEY ([ArtistId]) REFERENCES [Artist] ([ArtistId]) \n\t\tON DELETE NO ACTION ON UPDATE NO ACTION\n);",
    ],
    ["sqlite3-dump", "sql-lite", "CREATE INDEX [IFK_AlbumArtistId] ON [Album] ([ArtistId]);"],
    [
      "sqlite3-dump",
      "both",
      "CREATE TRIGGER ledger_insert AFTER INSERT ON ledger\nBEGIN\n  UPDATE accounts SET balance = balance + new.amount WHERE id = new.account;\n  INSERT INTO audit (what, at) VALUES ('insert; ' || new.note, new.at);\nEND;",
    ],
  ]),
];
