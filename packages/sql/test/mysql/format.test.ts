import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMysqlPrinter } from "../../src/mysql/print";
import { createMysqlScript } from "../../src/mysql/script";
import { commentedPairs, commentTexts, parsesScript, sameTrees, tree } from "../harness/format";
import { mysqlStatements } from "../mysql-adapter";
import { ACCOUNTS } from "./accounts-corpus";
import { DDL } from "./ddl-corpus";
import { DML } from "./dml-corpus";
import { MODE_SETS, type ModeSetName } from "./expression-corpus";
import { QUERIES } from "./select-corpus";
import { SESSION } from "./session-corpus";
import { STATEMENTS } from "./tables-corpus";

// MySQL's `format`: text to text, keeping comments. Over every MySQL print
// corpus (each source as a script, a compound trigger inside a `DELIMITER ;;`
// section, as the client needs it), each as written and again with a comment
// before every token, at several layouts and in every mode set, it must
//   1. parse back to the same script (`parseScript`, spans aside),
//   2. be idempotent, and
//   3. keep every comment that isn't a versioned comment's marker, word for word.
// Versioned comments have their own cases below: kept whole around a whole
// statement, dropped around part of one when every version is at most 8.0.0,
// else the statement is left as written.

const LAYOUTS = [{}, { width: 60 }, { width: 1, indent: "\t" }] as const;
const MARKER = (text: string) => text.startsWith("/*!") || text === "*/";

/** A source as a script: as it is when the client sends it whole, else inside a `DELIMITER ;;` section. */
const asScript = (source: string, modes: readonly string[]): string | undefined => {
  const script = createMysqlScript(modes);
  for (const text of [source, `DELIMITER ;;\n${source};;\nDELIMITER ;\n`]) {
    try {
      script.parseScript(text);
      return text;
    } catch {}
  }
  return undefined;
};

const sourcesOf = (set: ModeSetName): { scripts: string[]; dropped: string[] } => {
  const modes = MODE_SETS[set];
  const all = [...new Set([STATEMENTS, QUERIES, DML, SESSION, DDL, ACCOUNTS].flatMap((list) => list[set]))];
  const scripts = all.flatMap((source) => asScript(source, modes) ?? []);
  return { scripts, dropped: all.filter((source) => asScript(source, modes) === undefined) };
};

/** What is wrong with `format` on `text`, or undefined (the three rules above). */
const problem = (set: ModeSetName, text: string, options: object): string | undefined => {
  const d = mysqlStatements(MODE_SETS[set]);
  const out = d.format(text, options);
  const label = `${set} ${JSON.stringify(options)} ${JSON.stringify(text.slice(0, 300))}\n  -> ${JSON.stringify(out.slice(0, 300))}`;
  if (JSON.stringify(tree(d, out)) !== JSON.stringify(tree(d, text))) return `${label}\n  parses to a different script`;
  if (d.format(out, options) !== out) return `${label}\n  is not idempotent`;
  const [before, after] = [
    commentTexts(d, text).filter((c) => !MARKER(c)),
    commentTexts(d, out).filter((c) => !MARKER(c)),
  ];
  if (JSON.stringify(before) !== JSON.stringify(after))
    return `${label}\n  comments ${JSON.stringify(before)} became ${JSON.stringify(after)}`;
  return undefined;
};

/** `list` in `count` slices, so each test takes one and stays well inside the timeout on a slow runner. */
const slices = <T>(list: readonly T[], count: number): T[][] =>
  Array.from({ length: count }, (_, i) => list.filter((_, j) => j % count === i));

describe("mysql format over the print corpora", () => {
  for (const set of Object.keys(MODE_SETS) as ModeSetName[]) {
    const { scripts, dropped } = sourcesOf(set);
    it(`reads every corpus source as a script (${set})`, () => {
      expect(dropped).toEqual([]);
      expect(scripts.length).toBeGreaterThan(300);
    });
    for (const options of LAYOUTS) {
      slices(scripts, 3).forEach((part, i) => {
        it(`keeps the script and its comments, and is idempotent (${set}, ${JSON.stringify(options)}, part ${i + 1})`, () => {
          expect(part.flatMap((text) => problem(set, text, options) ?? [])).toEqual([]);
        });
      });
    }
    slices(scripts, 6).forEach((part, i) => {
      it(`does the same with a comment before every token (${set}, part ${i + 1})`, () => {
        const d = mysqlStatements(MODE_SETS[set]);
        // A comment can change what MySQL reads (`MAX /* c */ (` calls a stored function, a comment before `@'%'`
        // makes it a user variable): those pairs are left out, and the rest must be most of them.
        const pairs = commentedPairs(d, part).filter((pair) => sameTrees(d, [pair]).length === 0);
        expect(pairs.length).toBeGreaterThan(part.length * 0.85);
        expect(pairs.flatMap(({ text }) => problem(set, text, LAYOUTS[1]) ?? [])).toEqual([]);
      });
    });
  }
});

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

describe("parsesScript", () => {
  it("is the adapter's", () => {
    expect(parsesScript(mysqlStatements([]), "DO 1;\nDELIMITER //\nDO 2//\n")).toBe(true);
  });
});
