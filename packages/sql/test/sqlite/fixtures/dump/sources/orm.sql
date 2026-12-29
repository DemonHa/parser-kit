-- ORM-style tables for the dump fixtures (orm.sql is their real-CLI dump).
-- Prisma.
CREATE TABLE "User" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "email" TEXT NOT NULL, "name" TEXT, "avatar" BLOB);
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE TABLE "Post" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "title" TEXT NOT NULL, "published" BOOLEAN NOT NULL DEFAULT false, "score" REAL, "authorId" INTEGER NOT NULL, CONSTRAINT "Post_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE);
CREATE TABLE "Tag" ("id" TEXT NOT NULL PRIMARY KEY, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
-- Drizzle.
CREATE TABLE `users` (`id` integer PRIMARY KEY NOT NULL, `name` text NOT NULL, `age` integer);
CREATE UNIQUE INDEX `users_name_unique` ON `users` (`name`);
CREATE TABLE `kv` (`k` text PRIMARY KEY NOT NULL, `v` blob) WITHOUT ROWID;
-- Django.
CREATE TABLE "polls_question" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "question_text" varchar(200) NOT NULL, "pub_date" datetime NOT NULL);
CREATE TABLE "polls_choice" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "votes" integer NOT NULL, "question_id" bigint NOT NULL REFERENCES "polls_question" ("id") DEFERRABLE INITIALLY DEFERRED);
CREATE INDEX "polls_choice_question_id_c5b4b260" ON "polls_choice" ("question_id");
-- Rails.
CREATE TABLE "schema_migrations" ("version" varchar NOT NULL PRIMARY KEY);
CREATE TABLE "ar_internal_metadata" ("key" varchar NOT NULL PRIMARY KEY, "value" varchar, "created_at" datetime(6) NOT NULL, "updated_at" datetime(6) NOT NULL);
CREATE TABLE "articles" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "title" varchar DEFAULT NULL, "body" text, "created_at" datetime(6) NOT NULL);
CREATE INDEX "index_articles_on_lower_title" ON "articles" (lower(title));
-- A keyword as a table name.
CREATE TABLE "order" ("select" int, [group] text);

INSERT INTO "User" ("email", "name", "avatar") VALUES ('ada@example.com', 'Ada', x'89504e470d0a1a0a'), ('bob@example.com', 'Bob O''Brien', NULL), ('cy@example.com', 'Line one
line two', x'');
INSERT INTO "User" ("email", "name") VALUES ('tab@example.com', 'a' || char(9) || 'b' || char(1) || 'c');
INSERT INTO "Post" ("title", "published", "score", "authorId") VALUES ('Hello', 1, 1.5, 1), ('Zero', 0, -0.0, 1), ('Big', 1, 1e300, 2), ('Small', 0, 2.5e-10, 2), ('Third', 1, 0.1, 3), ('Int max', 0, 9223372036854775807, 3);
INSERT INTO "Tag" VALUES ('t1', '2026-12-29 10:00:00'), ('t2', '2026-12-29 11:30:00');
INSERT INTO `users` VALUES (1, 'ünïcødé ✓', 30), (2, 'emoji 🎉', NULL);
INSERT INTO `kv` VALUES ('a', x'00ff'), ('b', NULL);
INSERT INTO "polls_question" ("question_text", "pub_date") VALUES ('What''s new?', '2026-01-01 00:00:00');
INSERT INTO "polls_choice" ("votes", "question_id") VALUES (3, 1), (-7, 1);
INSERT INTO "schema_migrations" VALUES ('20261229000000');
INSERT INTO "ar_internal_metadata" VALUES ('environment', 'test', '2026-12-29 00:00:00.000000', '2026-12-29 00:00:00.000000');
INSERT INTO "articles" ("title", "body", "created_at") VALUES ('First', 'semi; colon and -- dashes /* not a comment */', '2026-12-29 00:00:00');
INSERT INTO "order" VALUES (1, 'x');
