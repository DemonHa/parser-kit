// The sqlite3 CLI's `.dump` (SQLite 3.55.0, no arguments, run non-interactively),
// reimplemented over a database the caller opens: this file imports no engine,
// so it loads on any Node (packages/sql/test/sqlite/oracle.test.ts passes it the
// WASM engine; `scripts/sqlite-oracle.mjs --dumps` writes fixtures with it).
// oracle.test.ts holds it to the real CLI's dump of every source in
// packages/sql/test/sqlite/fixtures/dump/sources/, byte for byte.
//
// It follows shell.c (3.55.0): the `.dump` branch of `do_meta_command`,
// `outputDumpWarning`, `dump_callback`, `printSchemaLine`, `run_table_dump_query`
// and the query result formatter's insert mode (`qrf_need_quote`,
// `qrfRenderValue`, `qrfEncodeText` with `%#Q`). Run non-interactively, the CLI
// writes one INSERT per row (no multi-row inserts) and keeps no rowid column.
// `shell_complete_sql(sql, 8)`, which only completes text left open, is the
// identity on what SQLite stores, and is left out.

/**
 * @typedef {object} DumpDb
 * @property {(sql: string) => unknown[][]} rows A query's rows, each an array of column values (text, numbers or null).
 * @property {(name: string) => boolean} isKeyword Whether `name` is an SQLite keyword (`sqlite3_keyword_check`).
 */

/** `%#Q`: a quoted SQL string, as `unistr('…')` with `\u00XX` escapes when it holds a control character. */
const quoteText = (text) => {
  if (![...text].some((ch) => ch.charCodeAt(0) <= 0x1f)) return `'${text.replaceAll("'", "''")}'`;
  let out = "";
  for (const ch of text) {
    if (ch === "'") out += "''";
    else if (ch === "\\") out += "\\\\";
    else if (ch.charCodeAt(0) <= 0x1f) out += `\\u00${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return `unistr('${out}')`;
};

/** `qrf_need_quote`: a name needs double quotes unless it is ASCII letters, `_` and digits (a letter or `_` first) and no keyword. */
const needQuote = (db, name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || db.isKeyword(name);

/** shell.c's `quoteChar`: the same rule, for names in the SELECT it builds (not in the output). */
const quoted = (db, name) => (needQuote(db, name) ? `"${name.replaceAll('"', '""')}"` : name);

/** A single-quoted SQL string with `'` doubled (`%q` inside quotes, `%Q`). */
const sqlString = (text) => `'${text.replaceAll("'", "''")}'`;

/**
 * The CLI's `.dump` of the database `db` reads.
 * @param {DumpDb} db
 * @returns {string}
 */
export const dump = (db) => {
  let out = "";
  const hasVirtual = db.rows("SELECT 1 FROM sqlite_schema o WHERE sql LIKE 'CREATE VIRTUAL TABLE%' AND (true)");
  if (hasVirtual.length > 0) out += "/* WARNING: Script requires that SQLITE_DBCONFIG_DEFENSIVE be disabled */\n";
  out += "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n";
  let writableSchema = false;
  const writable = () => {
    if (!writableSchema) {
      out += "PRAGMA writable_schema=ON;\n";
      writableSchema = true;
    }
  };

  const tables = db.rows(
    "SELECT name, type, sql FROM sqlite_schema AS o WHERE (true) AND type=='table' AND sql NOT NULL ORDER BY tbl_name='sqlite_sequence', rowid",
  );
  for (const [name, type, sql] of /** @type {[string, string, string][]} */ (tables)) {
    // dump_callback
    if (name === "sqlite_sequence") {
      if (Number(db.rows("SELECT count(*) FROM sqlite_sequence")[0][0]) > 0) {
        writable();
        out += "CREATE TABLE IF NOT EXISTS sqlite_sequence(name,seq);\nDELETE FROM sqlite_sequence;\n";
      }
    } else if (/^sqlite_stat.$/.test(name)) {
      out += "ANALYZE sqlite_schema;\n";
    } else if (name.startsWith("sqlite_")) {
      continue;
    } else if (sql.startsWith("CREATE VIRTUAL TABLE")) {
      writable();
      out += `INSERT INTO sqlite_schema(type,name,tbl_name,rootpage,sql)VALUES('table',${sqlString(name)},${sqlString(name)},0,${sqlString(sql)});\n`;
      continue;
    } else {
      // printSchemaLine
      out += /^CREATE TABLE ['"]/.test(sql) ? `CREATE TABLE IF NOT EXISTS ${sql.slice(13)};\n` : `${sql};\n`;
    }
    if (type !== "table") continue;
    // The rows, in insert mode: PRAGMA table_info's columns (generated and hidden ones left out).
    const columns = db.rows(`SELECT name FROM pragma_table_info(${sqlString(name)})`).map(([c]) => String(c));
    if (columns.length === 0) continue;
    const select = columns
      .map((c) => {
        const q = quoted(db, c);
        return `typeof(${q}), CASE typeof(${q}) WHEN 'integer' THEN CAST(${q} AS TEXT) WHEN 'real' THEN CAST(${q} AS TEXT) WHEN 'blob' THEN hex(${q}) ELSE ${q} END`;
      })
      .join(", ");
    const target = needQuote(db, name) ? `"${name.replaceAll('"', '""')}"` : name;
    for (const row of db.rows(`SELECT ${select} FROM ${quoted(db, name)}`)) {
      const values = [];
      for (let i = 0; i < row.length; i += 2) {
        const kind = row[i];
        const value = row[i + 1];
        if (kind === "null") values.push("NULL");
        else if (kind === "integer" || kind === "real") values.push(String(value));
        else if (kind === "blob") values.push(`x'${String(value).toLowerCase()}'`);
        else values.push(quoteText(String(value)));
      }
      out += `INSERT INTO ${target} VALUES(${values.join(",")});\n`;
    }
  }

  // run_table_dump_query over indexes, triggers and views
  const others = db.rows(
    "SELECT sql FROM sqlite_schema AS o WHERE (true) AND sql NOT NULL  AND type IN ('index','trigger','view') ORDER BY type COLLATE NOCASE DESC",
  );
  for (const [sql] of /** @type {[string][]} */ (others)) out += sql.includes("--") ? `${sql}\n;\n` : `${sql};\n`;

  if (writableSchema) out += "PRAGMA writable_schema=OFF;\n";
  out += "COMMIT;\n";
  return out;
};
