import { stripSpans } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { createMysqlGrammar } from "../../src/mysql/grammar";
import { createMysqlPrinter } from "../../src/mysql/print";
import { createMysqlScript } from "../../src/mysql/script";

// `stringify`, the one printing entry `mysql.stringify` forwards to: a list of
// statements or one statement prints as `statements` does, an expression as
// `expr` does. It tells them apart by kind, from the printer's statement
// families, so the dialect object needs no list of its own.

const grammar = createMysqlGrammar();
const printer = createMysqlPrinter();

describe("MysqlPrinter.stringify", () => {
  const stmts = grammar.statements.parse("select a from t; delete from t where a = 1");

  it("prints a list of statements as statements does", () => {
    expect(printer.stringify(stmts)).toBe(printer.statements(stmts));
    expect(printer.stringify(stmts)).toBe("SELECT `a` FROM `t`;\nDELETE FROM `t` WHERE `a` = 1;");
    expect(printer.stringify(stmts, { semicolons: "between" })).toBe(
      printer.statements(stmts, { semicolons: "between" }),
    );
    expect(printer.stringify([])).toBe("");
  });

  it("prints one statement with its semicolon, as a list of one", () => {
    const [select] = stmts;
    expect(printer.stringify(select!)).toBe("SELECT `a` FROM `t`;");
    expect(printer.stringify(select!, { semicolons: "never", width: 1 })).toBe(
      printer.statements([select!], { semicolons: "never", width: 1 }),
    );
  });

  it("prints an expression as expr does", () => {
    const e = grammar.expression.parse("a + 1 * 2");
    expect(printer.stringify(e)).toBe(printer.expr(e));
    expect(printer.stringify(e)).toBe("`a` + 1 * 2");
  });

  it("prints a subquery expression as an expression and a query as a statement", () => {
    // A subquery expression holds a query, but is an expression itself.
    const e = grammar.expression.parse("(select 1)");
    expect(e.kind).toBe("subquery");
    expect(printer.stringify(e)).toBe("(SELECT 1)");
    const query = grammar.statement.parse("select 1");
    expect(printer.stringify(query)).toBe("SELECT 1;");
  });

  it("prints hand-built trees without spans", () => {
    const tree = stripSpans(grammar.statements.parse("insert into t values (1, 'x')"));
    expect(printer.stringify(tree)).toBe("INSERT INTO `t` VALUES (1, 'x');");
    expect(printer.stringify(stripSpans(grammar.expression.parse("'a' || 'b'")))).toBe("'a' OR 'b'");
  });

  it("prints a script's items without spans, as with them", () => {
    const text =
      "DELIMITER ;;\nCREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1;;\nDELIMITER ;\nUSE db\nSELECT 1\\G\n";
    const items = createMysqlScript().parseScript(text);
    expect(printer.stringifyScript(stripSpans(items))).toBe(printer.stringifyScript(items));
  });
});
