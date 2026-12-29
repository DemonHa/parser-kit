// The oracle digest check's normalisation (digest-normalise.ts), on digests as
// MySQL 8.4 and 8.0 print them: spellings the printer folds normalise alike,
// and differences it must catch don't.

import { describe, expect, it } from "vitest";
import { normaliseDigest } from "./digest-normalise";

const same = (a: string, b: string) => expect(normaliseDigest(a, false)).toBe(normaliseDigest(b, false));
const differ = (a: string, b: string) => expect(normaliseDigest(a, false)).not.toBe(normaliseDigest(b, false));

describe("the digest normalisation", () => {
  it("reads a string after a folded list as joined to it", () => {
    // `'$' '[*]'` after `'[]',`: the digest folds the list and leaves the joined piece.
    same(
      "SELECT ? FROM JSON_TABLE ( ?, ... ? FIELDS ( `a` INTEGER PATH ? ) )",
      "SELECT ? FROM JSON_TABLE ( ?, ... FIELDS ( `a` INTEGER PATH ? ) )",
    );
  });

  it("reads SYSTEM_USER as USER, a keyword or a bare account name, but not as a function", () => {
    // oracle: alter user: an account named user
    same("ALTER SYSTEM_USER SYSTEM_USER IDENTIFIED BY ?", "ALTER SYSTEM_USER `user` IDENTIFIED BY ?");
    differ("SELECT SYSTEM_USER ( )", "SELECT USER ( )");
  });

  it("reads a backticked user variable as the digest reads the others", () => {
    same("SELECT ? INTO @`x`", "SELECT ? INTO @?");
    differ("SELECT ? INTO @`x`", "SELECT ? INTO `x`");
  });

  it("reads a backticked system variable as its bare name", () => {
    // Probed: the digest backticks a plain `@@` name itself, but prints a bare keyword-named one as the
    // keyword (`@@timestamp` is `@@TIMESTAMP`) and keeps a backticked one (`` @@`timestamp` ``).
    same("SET @@`timestamp` = ?", "SET @@TIMESTAMP = ?");
    same("SET @@`sql_mode` = ?", "SET @@`SQL_MODE` = ?");
    differ("SET @@`a` = ?", "SET @@B = ?");
    differ("SET @@`a` = ?", "SET @`a` = ?");
  });

  it("merges adjacent strings, but not across an operator", () => {
    same("CREATE TABLE `t` ( `a` INTEGER DEFAULT ? ? )", "CREATE TABLE `t` ( `a` INTEGER DEFAULT ? )");
    differ("CREATE TABLE `t` ( `a` INTEGER CHECK ( ? = ? ) )", "CREATE TABLE `t` ( `a` INTEGER CHECK ( ? ) )");
  });

  it("folds a literal list wherever its joined strings sit", () => {
    // Probed: the digest folds a list of literals to (...), except where adjacent strings break its pattern.
    same("CHECK ( `a` IN ( ? ? ) )", "CHECK ( `a` IN (...) )");
    same("CHECK ( `a` IN ( ?, ... ? ) )", "CHECK ( `a` IN (...) )");
    same("CHECK ( `a` IN ( ? ?, ... ? ) )", "CHECK ( `a` IN (...) )");
    same("CHECK ( `a` IN ( ? ?, ... ) )", "CHECK ( `a` IN (...) )");
  });

  it("reads a parenthesised literal as the literal, innermost first", () => {
    // `(1, (2))` prints as `(1, 2)`, `((1)+1)` as `(1 + 1)`: the digest keeps `( ? )` for the first.
    same("VALUES IN ( ?, ( ? ) )", "VALUES IN (...)");
    same("VALUES LESS THAN ( ( ? ) + ? )", "VALUES LESS THAN ( ? + ? )");
    same("DEFAULT ( ? ? )", "DEFAULT ( ? )");
  });

  it("reads a column's KEY as PRIMARY KEY, but not PARTITION BY KEY", () => {
    same("`a` INTEGER KEY", "`a` INTEGER PRIMARY KEY");
    differ("PARTITION BY KEY ( `a` )", "PARTITION BY PRIMARY KEY ( `a` )");
    differ("PARTITION BY LINEAR KEY ( `a` )", "PARTITION BY LINEAR PRIMARY KEY ( `a` )");
  });

  it("reads INDEX as KEY after ALTER TABLE's ADD, where the printer folds it as CREATE TABLE's", () => {
    same("ALTER TABLE `t` ADD INDEX ( `a` )", "ALTER TABLE `t` ADD KEY ( `a` )");
    same("ALTER TABLE `t` ADD INDEX `i` ( `a` )", "ALTER TABLE `t` ADD KEY `i` ( `a` )");
    differ("ALTER TABLE `t` ADD INDEX ( `a` )", "ALTER TABLE `t` ADD ( `a` )");
  });

  it("reads INDEX as KEY at an element's start, not in INDEX DIRECTORY after a comma", () => {
    same("CREATE TABLE `t` ( `a` INTEGER , INDEX ( `a` ) )", "CREATE TABLE `t` ( `a` INTEGER , KEY ( `a` ) )");
    same(
      "CREATE TABLE `t` ( `a` INTEGER ) ENGINE = `InnoDB` , INDEX DIRECTORY = ?",
      "CREATE TABLE `t` ( `a` INTEGER ) ENGINE = `InnoDB` INDEX DIRECTORY = ?",
    );
  });

  it("keeps a reference's actions apart", () => {
    differ("REFERENCES `u` ( `b` ) ON DELETE SET NULL", "REFERENCES `u` ( `b` ) ON DELETE SET DEFAULT");
  });

  it("folds a character set or collation written as a string, with or without =", () => {
    same("DEFAULT CHARSET = ?", "DEFAULT CHARSET = `utf8mb4`");
    same("`a` VARCHARACTER (?) CHARACTER SET ?", "`a` VARCHARACTER (?) CHARACTER SET `latin1`");
    same("COLLATE = ?", "COLLATE `utf8mb4_bin`");
    // SET NAMES too: `SET NAMES 'utf8mb4'` prints as `SET NAMES utf8mb4`.
    same("SET NAMES ?", "SET NAMES `utf8mb4`");
    same("SET NAMES ? COLLATE ?", "SET NAMES `utf8mb4` COLLATE `utf8mb4_bin`");
    differ("SET NAMES ?", "SET NAMES DEFAULT");
  });

  it("drops SIGNED only after a type or a number option", () => {
    same("`a` INTEGER SIGNED", "`a` INTEGER");
    same("`a` INTEGER UNSIGNED SIGNED", "`a` INTEGER UNSIGNED");
    differ("CHECK ( CONVERT ( `a` , SIGNED ) )", "CHECK ( CONVERT ( `a` ) )");
  });

  it("drops DEFAULT before a character set or collation only among the table options", () => {
    same("CREATE TABLE `t` ( `a` INTEGER ) DEFAULT CHARSET = `x`", "CREATE TABLE `t` ( `a` INTEGER ) CHARSET = `x`");
    differ("CREATE TABLE `t` ( `a` INTEGER DEFAULT COLLATE `x` )", "CREATE TABLE `t` ( `a` INTEGER COLLATE `x` )");
  });
});
