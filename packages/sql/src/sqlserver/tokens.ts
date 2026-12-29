// Token tables the SQL Server lexer and grammar share.

/**
 * The currency symbols SQL Server reads as the start of a money literal: the
 * 34 code points SQL Server 2019 and 2022 accept (measured, not ScriptDom's
 * 18). Newer ones (₹ ₽ ₿, U+20B2–U+20C1) are rejected.
 */
export const CURRENCY_SYMBOLS: ReadonlySet<string> = new Set([
  "$",
  "\u00a2", // ¢
  "\u00a3", // £
  "\u00a4", // ¤
  "\u00a5", // ¥
  "\u09f2",
  "\u09f3",
  "\u0e3f",
  "\u17db",
  ...Array.from({ length: 0x20b1 - 0x20a0 + 1 }, (_, i) => String.fromCharCode(0x20a0 + i)),
  "\ufdfc",
  "\ufe69",
  "\uff04",
  "\uffe0",
  "\uffe1",
  "\uffe5",
  "\uffe6",
]);

/**
 * SQL Server's operators, longest first. `*=` is the compound assignment (the
 * old `*=` outer join is the grammar's to reject); `<<` and `>>` are SQL
 * Server 2022's bit shifts. A lone `!` is lexed as an operator token but
 * means nothing alone: the grammar joins it to a following `=`, `<` or `>`
 * (the servers accept `1 ! = 2`, blanks or comments between).
 */
export const OPERATORS: readonly string[] = [
  "!<",
  "!>",
  "!=",
  "<>",
  "<=",
  ">=",
  "<<",
  ">>",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "^=",
  "|=",
  "::",
  "=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  "~",
  "!",
];

/**
 * The `$` words SQL Server defines, lower case. The lexer reads any `$word`
 * (an unknown one is a server error the grammar or oracle classes); graph
 * tables' `$node_id` and kin come with their post-ship slice.
 */
export const DOLLAR_WORDS: ReadonlySet<string> = new Set(["$action", "$identity", "$rowguid", "$partition"]);
