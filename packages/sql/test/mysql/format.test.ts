import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMysqlPrinter } from "../../src/mysql/print";
import { createMysqlScript } from "../../src/mysql/script";
import { parsesScript } from "../harness/format";
import { mysqlStatements } from "../mysql-adapter";
import { MODE_SETS } from "./expression-corpus";
import { problem } from "./format-corpus";

// MySQL's `format`: placement and versioned comments. The rules it must keep over every print corpus, and that
// suite, are in `format-corpus.ts`.

describe("mysql format's placement", () => {
  const { format } = createMysqlPrinter();

  it("puts comments before, after and inside statements where PostgreSQL's format does", () => {
    expect(format("-- lead\nSELECT 1; -- trail\n\n\n/* x */ SELECT /* in */ 2;\n-- end")).toBe(
      "-- lead\nSELECT 1; -- trail\n\n/* x */\n/* in */\nSELECT 2;\n-- end\n",
    );
    expect(format("select a, -- first\n b /* second */ from t; # done")).toBe(
      "-- first\n/* second */\nSELECT `a`, `b` FROM `t`; # done\n",
    );
    expect(format("")).toBe("");
  });

  it("keeps client commands on lines of their own, and a statement's \\g or \\G", () => {
    expect(format("use db\nDELIMITER //\nDO 1; DO 2// -- two\nDELIMITER ;\nDO 3\\G -- vertical\n")).toBe(
      "\\u db\nDELIMITER //\nDO 1//\nDO 2// -- two\nDELIMITER ;\nDO 3\\G -- vertical\n",
    );
    // oracle: script: a comment after \g keeps the buffer, so the next line is SQL
    expect(format("DO 3\\G -- vertical\nuse db\n")).toBe("DO 3\\G -- vertical\nUSE `db`;\n");
    // A command inside a statement moves before it, as `parseScript` orders them.
    expect(format("DO 1, \\d //\n2//\n")).toBe("DELIMITER //\nDO 1, 2//\n");
  });

  it("ends the output with a comment after the last statement, as mysqldump's footer", () => {
    expect(format("DO 1;\n\n-- Dump completed\n")).toBe("DO 1;\n\n-- Dump completed\n");
    expect(format("--\n-- Dumping routines\n--\nDELIMITER ;;\nDO 1;;\nDELIMITER ;\n")).toBe(
      "--\n-- Dumping routines\n--\nDELIMITER ;;\nDO 1;;\nDELIMITER ;\n",
    );
  });

  it("prints a trigger's body as written, its comments once", () => {
    const body = "BEGIN\n  -- check; it\n  SET NEW.a = 1; /* one */\nEND";
    expect(format(`DELIMITER ;;\nCREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW ${body};;\nDELIMITER ;\n`)).toBe(
      `DELIMITER ;;\nCREATE TRIGGER \`t\` BEFORE INSERT ON \`x\` FOR EACH ROW ${body};;\nDELIMITER ;\n`,
    );
  });

  it("wraps a statement in DELIMITER lines when the delimiter would split what it prints", () => {
    const { stringifyScript } = createMysqlPrinter();
    const [trigger] = createMysqlScript()
      .parseScript("DELIMITER ;;\nCREATE TRIGGER t BEFORE INSERT ON x FOR EACH ROW BEGIN SET NEW.a = 1; END;;\n")
      .slice(1);
    expect(stringifyScript([trigger!])).toBe(
      "DELIMITER ;;\nCREATE TRIGGER `t` BEFORE INSERT ON `x` FOR EACH ROW BEGIN SET NEW.a = 1; END;;\nDELIMITER ;\n",
    );
  });

  it("drops the text \\c clears, and keeps the rest of a DELIMITER line", () => {
    expect(format("SELEC 1\\c\nDO 2;\nDELIMITER // -- after\nDO 3//\n")).toBe(
      "\\c\nDO 2;\nDELIMITER // -- after\nDO 3//\n",
    );
  });
});

describe("mysql format's versioned comments", () => {
  const { format } = createMysqlPrinter();

  it("keeps a wrapper around a whole statement", () => {
    expect(format("/*!40101 SET @x=1 */;\n/*!50003 set names utf8mb4 */ ;\n")).toBe(
      "/*!40101 SET @x = 1 */;\n/*!50003 SET NAMES utf8mb4 */;\n",
    );
    expect(format("/*!40101 SET @x=1 /* c */ */;\n")).toBe("/* c */\n/*!40101 SET @x = 1 */;\n");
  });

  it("drops wrappers around part of a statement when every version is at most 8.0.0", () => {
    expect(format("CREATE DATABASE /*!32312 IF NOT EXISTS*/ `d` /*!40100 DEFAULT CHARACTER SET utf8mb4 */;\n")).toBe(
      "CREATE DATABASE IF NOT EXISTS `d` DEFAULT CHARACTER SET utf8mb4;\n",
    );
    expect(
      format(
        "/*!50001 CREATE ALGORITHM=UNDEFINED */\n/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */\n/*!50001 VIEW `v` AS select 1 AS `a` */;\n",
      ),
    ).toBe("CREATE ALGORITHM=UNDEFINED DEFINER=`root`@'localhost' SQL SECURITY DEFINER VIEW `v` AS SELECT 1 AS `a`;\n");
  });

  it("leaves a statement as written when a wrapper's version is above 8.0.0, wrappers balanced", () => {
    const table = "CREATE TABLE `t` (\n  `a` int DEFAULT NULL /*!80023 INVISIBLE */\n)";
    expect(format(`${table};\n`)).toBe(`${table};\n`);
    const head = "/*!50003 CREATE*/ /*!80001 DEFINER=`u`@`h`*/ /*!50003 VIEW v AS SELECT 1 */";
    expect(format(`${head};\n`)).toBe(`${head};\n`);
    expect(format(format(`${head};\n`))).toBe(`${head};\n`);
    expect(format("DO /*!800001 1 */ + 2;\n")).toBe("DO /*!800001 1 */ + 2;\n");
  });

  it("leaves a trigger as written when a marker sits inside its body, whose text drops the gap around it", () => {
    const text =
      "DELIMITER ;;\nCREATE TRIGGER g BEFORE INSERT ON t FOR EACH ROW /*!50000 BEGIN */ /* kept */ SET @a = 1; END;;\nDELIMITER ;\n";
    expect(format(text)).toBe(text);
  });

  it("leaves statements as written once when one wrapper above 8.0.0 covers several", () => {
    const text = "DELIMITER //\n/*!80016 DO 1; DO 2 */ //\nDELIMITER ;\n";
    const out = format(text);
    expect(out).toBe(text);
    expect(format(out)).toBe(out);
  });

  it("prints a command inside a statement left as written once, before it", () => {
    expect(format("DO /*!80023 1 \\p + */ 2;\n")).toBe("\\p\nDO /*!80023 1  + */ 2;\n");
    // The client drops a CR before the LF, and the command: so does the text left as written.
    expect(format("CREATE TABLE t (a int /*!80023 INVISIBLE */,\r\n b int);\r\n")).toBe(
      "CREATE TABLE t (a int /*!80023 INVISIBLE */,\n b int);\n",
    );
  });

  it("trails a comment on the last statement's row, with or without a final line break", () => {
    expect(format("SELECT 1 -- c\n")).toBe("SELECT 1; -- c\n");
    expect(format("SELECT 1 /* c */\n")).toBe("SELECT 1; /* c */\n");
  });

  it("keeps a whole wrapper around a statement that ends at the end of input", () => {
    expect(format("/*!40101 SET @a=1 */")).toBe("/*!40101 SET @a = 1 */;\n");
  });

  it("keeps an empty wrapper as a comment", () => {
    expect(format("/*!40000 */;\nDO 1;\n")).toBe("/*!40000 */\nDO 1;\n");
  });

  it("formats the parseable mysqldump fixtures with every rule above", () => {
    for (const file of ["tables-84.sql", "triggers-84.sql"]) {
      const text = readFileSync(new URL(`./dumps/${file}`, import.meta.url), "utf8");
      expect(problem("default", text, {}), file).toBeUndefined();
    }
  });
});

describe("mysql format's corpus suite", () => {
  it("runs from one file per mode set", () => {
    const here = new URL(".", import.meta.url);
    const sets = readdirSync(here)
      .filter((file) => /^format-corpus\..+\.test\.ts$/.test(file))
      .map((file) => /describeFormatCorpus\("([^"]+)"\)/.exec(readFileSync(new URL(file, here), "utf8"))?.[1]);
    expect(sets.sort()).toEqual(Object.keys(MODE_SETS).sort());
  });
});

describe("parsesScript", () => {
  it("is the adapter's", () => {
    expect(parsesScript(mysqlStatements([]), "DO 1;\nDELIMITER //\nDO 2//\n")).toBe(true);
  });
});
