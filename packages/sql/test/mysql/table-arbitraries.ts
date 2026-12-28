// fast-check generators of MySQL CREATE TABLE text. The text varies the
// spellings the printer folds (KEY and INDEX, the CHARACTER SET spellings, AS
// with and without GENERATED ALWAYS, SIGNED, `=` and commas between options,
// type synonyms), so R1 and the oracle job reach them; a generator of trees,
// printed, would only ever produce the printer's own spellings.
//
// The tables are valid by construction: the generator avoids the checks MySQL
// makes while building a table (NOW defaults only on datetime types with a
// matching precision, no literal default on TEXT, BLOB or JSON, AUTO_INCREMENT
// only on an integer primary key, collations matching the character set,
// partitioning only without unique keys and foreign keys), so the oracle job
// can create the table from the text and from its printed form. Foreign keys
// reference `u (b INT PRIMARY KEY)`, the oracle's fixture.

import fc from "fast-check";

/** A column type family: what the generator may put around it. */
type Family = "integer" | "decimal" | "float" | "string" | "text" | "datetime" | "date" | "enum" | "json" | "bool";

interface Column {
  name: string;
  family: Family;
  text: string;
  /** The column's character set, for string families: COLLATE must match it. */
  charset?: "utf8mb4" | "latin1";
  fsp?: number;
  /** A plain INT: a foreign key to `u (b INT)` may come from it. */
  plainInt?: boolean;
}

const pick = <T>(...values: T[]) => fc.constantFrom(...values);

const integerType = fc
  .tuple(
    pick("INT", "INTEGER", "INT4", "TINYINT", "INT1", "SMALLINT", "MEDIUMINT", "MIDDLEINT", "BIGINT", "INT8"),
    fc.option(fc.integer({ min: 1, max: 20 }), { nil: undefined }),
    pick("", " UNSIGNED", " SIGNED", " UNSIGNED ZEROFILL", " ZEROFILL"),
  )
  .map(([name, width, options]) => ({
    family: "integer" as const,
    text: `${name}${width === undefined ? "" : `(${width})`}${options}`,
    plainInt:
      ["INT", "INTEGER", "INT4"].includes(name) && width === undefined && (options === "" || options === " SIGNED"),
  }));

const decimalType = fc
  .tuple(pick("DECIMAL", "DEC", "NUMERIC", "FIXED"), fc.integer({ min: 1, max: 30 }), fc.integer({ min: 0, max: 10 }))
  .map(([name, p, s]) => ({ family: "decimal" as const, text: `${name}(${p}, ${Math.min(s, p)})` }));

const floatType = fc
  .tuple(pick("FLOAT", "FLOAT4", "DOUBLE", "FLOAT8", "REAL", "DOUBLE PRECISION"), fc.boolean())
  .map(([name, sized]) => ({ family: "float" as const, text: sized ? `${name}(10, 2)` : name }));

const charsetOption = pick<{ text: string; charset?: "utf8mb4" | "latin1" }>(
  { text: "" },
  { text: " CHARACTER SET utf8mb4", charset: "utf8mb4" },
  { text: " CHARSET latin1", charset: "latin1" },
  { text: " CHAR SET latin1", charset: "latin1" },
  { text: " ASCII", charset: "latin1" },
  { text: " BINARY" },
  { text: " BINARY CHARACTER SET utf8mb4", charset: "utf8mb4" },
);

const stringType = fc
  .tuple(
    pick("CHAR", "CHARACTER", "VARCHAR", "VARCHARACTER", "CHAR VARYING"),
    fc.integer({ min: 1, max: 255 }),
    charsetOption,
  )
  .map(([name, length, set]) => ({
    family: "string" as const,
    text: `${name}(${length})${set.text}`,
    charset: set.charset ?? ("utf8mb4" as const),
  }));

const textType = fc.tuple(pick("TEXT", "TINYTEXT", "MEDIUMTEXT", "BLOB"), charsetOption).map(([name, set]) => ({
  family: "text" as const,
  text: name === "BLOB" ? name : `${name}${set.text}`,
  ...(name !== "BLOB" && { charset: set.charset ?? ("utf8mb4" as const) }),
}));

const datetimeType = fc
  .tuple(pick("DATETIME", "TIMESTAMP"), fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }))
  .map(([name, fsp]) => ({
    family: "datetime" as const,
    text: fsp === undefined ? name : `${name}(${fsp})`,
    fsp: fsp ?? 0,
  }));

const otherType = pick(
  { family: "date" as const, text: "DATE" },
  { family: "date" as const, text: "YEAR" },
  { family: "enum" as const, text: "ENUM('x', 'y')" },
  { family: "enum" as const, text: "SET('x', 'y')" },
  { family: "json" as const, text: "JSON" },
  { family: "bool" as const, text: "BOOL" },
  { family: "bool" as const, text: "BOOLEAN" },
);

const anyType = fc.oneof(integerType, decimalType, floatType, stringType, textType, datetimeType, otherType);

/** NOW spelled one of its four ways, with the precision the column has. */
const now = (fsp: number) =>
  pick("CURRENT_TIMESTAMP", "NOW", "LOCALTIME", "LOCALTIMESTAMP").map((word) =>
    fsp > 0 ? `${word}(${fsp})` : word === "NOW" ? "NOW()" : word,
  );

const STRINGS = ["'x'", "'it''s'", "'a' 'b'", "''", "_utf8mb4'z'"];

/** A DEFAULT the column's type takes, or none. */
const defaultFor = (c: Omit<Column, "name">, notNull: boolean): fc.Arbitrary<string> => {
  const none = fc.constant("");
  const nul = notNull ? none : fc.constant(" DEFAULT NULL");
  switch (c.family) {
    case "integer":
    case "decimal":
    case "float":
      return fc.oneof(none, nul, pick(" DEFAULT 0", " DEFAULT 1", " DEFAULT -1", " DEFAULT +2", " DEFAULT (1 + 2)"));
    case "string":
      return fc.oneof(none, nul, pick(...STRINGS.map((s) => ` DEFAULT ${s}`)));
    case "text":
    case "json":
      return fc.oneof(none, nul, c.family === "json" ? pick(" DEFAULT ('[]')") : pick(" DEFAULT ('x')"));
    case "datetime":
      return fc.oneof(
        none,
        nul,
        now(c.fsp ?? 0).map((w) => ` DEFAULT ${w}`),
      );
    case "date":
      return fc.oneof(none, nul);
    case "enum":
      return fc.oneof(none, nul, pick(" DEFAULT 'x'"));
    case "bool":
      return fc.oneof(none, nul, pick(" DEFAULT TRUE", " DEFAULT 0"));
  }
};

const collationOf = (charset: "utf8mb4" | "latin1") => (charset === "latin1" ? "latin1_bin" : "utf8mb4_bin");

/** One ordinary column's text, with attributes its type allows. */
const column = (name: string): fc.Arbitrary<Column> =>
  anyType.chain((type) =>
    fc
      .tuple(
        pick("", " NOT NULL", " NULL"),
        fc.boolean(),
        fc.option(pick("'note'", "'two words'"), { nil: undefined }),
        fc.boolean(),
        type.family === "datetime" ? fc.boolean() : fc.constant(false),
        ["integer", "decimal", "float"].includes(type.family) ? fc.boolean() : fc.constant(false),
      )
      .chain(([nullability, withDefault, comment, collate, onUpdate, check]) =>
        (withDefault ? defaultFor(type, nullability === " NOT NULL") : fc.constant("")).map((dflt) => {
          let text = `${name} ${type.text}${nullability}${dflt}`;
          if (comment !== undefined) text += ` COMMENT ${comment}`;
          const charset = (type as { charset?: "utf8mb4" | "latin1" }).charset;
          if (collate && charset !== undefined) text += ` COLLATE ${collationOf(charset)}`;
          const fsp = (type as { fsp?: number }).fsp;
          if (onUpdate) text += ` ON UPDATE ${fsp ? `CURRENT_TIMESTAMP(${fsp})` : "CURRENT_TIMESTAMP"}`;
          if (check) text += ` CHECK (${name} > -100)`;
          return { ...type, name, text } as Column;
        }),
      ),
  );

/** The optional keys, constraints and attributes a table may add, in their spellings. */
const extras = fc.record({
  unique: fc.boolean(),
  uniqueWord: pick("", "KEY", "INDEX"),
  constraint: pick("", "CONSTRAINT ", "CONSTRAINT uq "),
  uniqueType: pick("", " USING BTREE", " TYPE BTREE"),
  indexOption: pick("", " COMMENT 'unique'", " USING HASH", " VISIBLE", " INVISIBLE COMMENT 'off'"),
  fulltext: fc.boolean(),
  fulltextWord: pick("", "KEY", "INDEX"),
  parser: fc.boolean(),
  spatial: fc.boolean(),
  spatialWord: pick("KEY", "INDEX"),
  check: fc.option(
    pick("CHECK (1 = 1)", "CONSTRAINT chk CHECK (1 < 2) NOT ENFORCED", "CONSTRAINT CHECK (TRUE) ENFORCED"),
    { nil: null },
  ),
  columnReferences: fc.boolean(),
  visible: fc.boolean(),
  subpartitions: fc.boolean(),
});

export interface TableOptions {
  /** Whether to emit foreign keys to the oracle's `u (b)` fixture. */
  foreignKeys?: boolean;
  /** HIGH_NOT_PRECEDENCE, where `NOT ENFORCED` is a syntax error. */
  highNot?: boolean;
}

/** CREATE TABLE text, valid on the servers, in varied spellings. */
export const createTable = ({ foreignKeys = true, highNot = false }: TableOptions = {}): fc.Arbitrary<string> =>
  fc.tuple(fc.integer({ min: 1, max: 4 }), fc.boolean(), fc.boolean()).chain(([count, withId, partitioned]) =>
    fc
      .tuple(
        fc.tuple(...Array.from({ length: count }, (_, i) => column(`c${i}`))),
        withId ? pick("AUTO_INCREMENT PRIMARY KEY", "NOT NULL PRIMARY KEY", "PRIMARY KEY") : fc.constant(null),
        fc.boolean(),
        fc.boolean(),
        pick("KEY", "INDEX"),
        fc.option(pick("ENGINE=InnoDB", "ENGINE InnoDB", "ENGINE='InnoDB'"), { nil: undefined }),
        fc.option(pick("DEFAULT CHARSET=utf8mb4", "CHARACTER SET = utf8mb4", "CHARSET utf8mb4"), { nil: undefined }),
        fc.option(pick("COMMENT='table'", "ROW_FORMAT=DYNAMIC", "STATS_PERSISTENT=DEFAULT"), { nil: undefined }),
        pick(" ", ", "),
        pick("HASH", "LINEAR HASH", "KEY", "RANGE", "LIST"),
        // A generated INT column over an earlier integer column: its spellings.
        fc.tuple(pick("AS", "GENERATED ALWAYS AS"), pick("", " VIRTUAL", " STORED"), pick("+ 1", "* 2")),
        extras,
      )
      .map(([columns, id, withKey, withGenerated, keyWord, engine, charset, other, separator, partitionBy, gen, x]) => {
        const items: string[] = [];
        const ints = columns.filter((c) => c.family === "integer");
        const texts = columns.filter((c) => (c.family === "text" || c.family === "string") && c.charset !== undefined);
        // A primary, unique, FULLTEXT or SPATIAL key, or a foreign key, rules partitioning out: MySQL needs
        // every unique key to cover the partitioning columns, and partitioned tables take none of the others.
        const partition =
          partitioned && id === null && ints.length > 0 && !withKey && !x.unique && !x.fulltext && !x.spatial;
        if (id !== null) items.push(`id INT ${id}`);
        for (const c of columns) {
          // A column REFERENCES, which the server takes and ignores, and VISIBLE.
          let text = c.text;
          if (x.visible) text += " VISIBLE";
          if (x.columnReferences && c.family === "integer") text += " REFERENCES u (b) ON DELETE CASCADE";
          items.push(text);
        }
        if (x.spatial) items.push("sp POINT NOT NULL SRID 0", `SPATIAL ${x.spatialWord} sp_i (sp) COMMENT 'geo'`);
        if (withGenerated && ints.length > 0) {
          const [as, storage, op] = gen;
          items.push(`g INT ${as} (${ints[0]!.name} ${op})${storage}`);
        }
        const keyable = columns.find((c) => c.family === "integer" || c.family === "string");
        if (withKey && keyable !== undefined) items.push(`${keyWord} k_${keyable.name} (${keyable.name})`);
        const uniqueable = ints[0] ?? columns.find((c) => c.family === "string");
        if (x.unique && uniqueable !== undefined) {
          items.push(
            `${x.constraint}UNIQUE ${x.uniqueWord} u_${uniqueable.name}${x.uniqueType} (${uniqueable.name})${x.indexOption}`,
          );
        }
        if (x.fulltext && texts.length > 0) {
          items.push(`FULLTEXT ${x.fulltextWord} ft (${texts[0]!.name})${x.parser ? " WITH PARSER ngram" : ""}`);
        }
        if (x.check !== null) items.push(highNot ? x.check.replace(" NOT ENFORCED", " ENFORCED") : x.check);
        const plain = columns.find((c) => c.plainInt);
        if (foreignKeys && !partition && plain !== undefined) {
          items.push(`CONSTRAINT fk_${plain.name} FOREIGN KEY (${plain.name}) REFERENCES u (b)`);
        }
        const options = [engine, charset, other].filter((o): o is string => o !== undefined).join(separator);
        let text = `CREATE TABLE t (${items.join(", ")})${options === "" ? "" : ` ${options}`}`;
        if (partition) {
          const col = ints[0]!.name;
          if (partitionBy === "RANGE" && x.subpartitions) {
            text += ` PARTITION BY RANGE (${col}) SUBPARTITION BY HASH (${col}) SUBPARTITIONS 2 (PARTITION p0 VALUES LESS THAN (10) ENGINE=InnoDB COMMENT='low' (SUBPARTITION s0, SUBPARTITION s1), PARTITION p1 VALUES LESS THAN MAXVALUE STORAGE ENGINE InnoDB (SUBPARTITION s2, SUBPARTITION s3 COMMENT 'last'))`;
          } else if (partitionBy === "RANGE") {
            text += ` PARTITION BY RANGE (${col}) (PARTITION p0 VALUES LESS THAN (10), PARTITION p1 VALUES LESS THAN MAXVALUE)`;
          } else if (partitionBy === "LIST") {
            text += ` PARTITION BY LIST (${col}) (PARTITION p0 VALUES IN (1, 2), PARTITION p1 VALUES IN (3, NULL))`;
          } else if (partitionBy === "KEY") {
            text += ` PARTITION BY KEY (${col}) PARTITIONS 2`;
          } else {
            text += ` PARTITION BY ${partitionBy} (${col}) PARTITIONS 3`;
          }
        }
        return text;
      }),
  );
