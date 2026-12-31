// Deterministic generator for the large-schema benches: no randomness, so a given size always yields
// the same text and runs stay comparable.
//
// Each module is a block of realistic PSL using the constructs a real schema file is made of: an
// enum with `@map` and `@@map`, models with every scalar type, `?` and `[]`, ids with defaults,
// `@unique`, native types, `@map`, `@updatedAt`, a one-to-one, a one-to-many and an implicit
// many-to-many relation with referential actions, `@@unique`, `@@index` with a sort and a `map:`,
// `@@map`, `///` documentation and `//` comments, laid out in `prisma format`'s columns. Every name is
// unique and every relation resolves, so Prisma 7's engine accepts the whole file (validate and
// get_dmmf), `resolve()` reports nothing, and every contender reads the same input
// (`test/generated.test.ts` checks it).

/** A block's rows, its columns padded as `prisma format` pads them. */
function table(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  // A comment row (one cell) is written as it is and doesn't widen the columns.
  for (const row of rows)
    if (row.length > 1) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) =>
    `  ${row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join(" ")}`.trimEnd(),
  );
}

/** One module: an enum and four related models (59 lines in the schema, joined to the next). */
function module(i: number): string {
  const m = `M${i}`;
  const lines: string[] = [];
  lines.push(`// Module ${i}`);
  lines.push("");
  lines.push(`/// The status of a module ${i} user.`);
  lines.push(`enum ${m}Status {`);
  lines.push("  ACTIVE");
  lines.push('  ARCHIVED @map("archived")');
  lines.push("  ON_HOLD");
  lines.push("");
  lines.push(`  @@map("m${i}_status")`);
  lines.push("}");
  lines.push("");
  lines.push(`/// A user of module ${i}.`);
  lines.push(`model ${m}User {`);
  lines.push(
    ...table([
      ["id", "Int", "@id @default(autoincrement())"],
      ["email", "String", "@unique @db.VarChar(255)"],
      ["/// The display name."],
      ["name", "String?"],
      ["status", `${m}Status`, "@default(ACTIVE)"],
      ["createdAt", "DateTime", '@default(now()) @map("created_at")'],
      ["updatedAt", "DateTime", '@updatedAt @map("updated_at")'],
      ["posts", `${m}Post[]`],
      ["profile", `${m}Profile?`],
    ]),
  );
  lines.push("");
  lines.push("  @@index([createdAt(sort: Desc)])");
  lines.push(`  @@map("m${i}_users")`);
  lines.push("}");
  lines.push("");
  lines.push(`model ${m}Profile {`);
  lines.push(
    ...table([
      ["id", "String", "@id @default(uuid())"],
      ["bio", "String?", "// free text"],
      ["userId", "Int", "@unique"],
      ["user", `${m}User`, "@relation(fields: [userId], references: [id], onDelete: Cascade)"],
    ]),
  );
  lines.push("}");
  lines.push("");
  lines.push(`/// A post in module ${i}.`);
  lines.push(`model ${m}Post {`);
  lines.push(
    ...table([
      ["id", "BigInt", "@id @default(autoincrement())"],
      ["title", "String", "@db.VarChar(200)"],
      ["body", "String?"],
      ["published", "Boolean", "@default(false)"],
      ["score", "Float", "@default(0)"],
      ["price", "Decimal", "@default(1.50) @db.Decimal(10, 2)"],
      ["meta", "Json?"],
      ["data", "Bytes?"],
      ["tags", "String[]"],
      ["authorId", "Int"],
      ["author", `${m}User`, "@relation(fields: [authorId], references: [id], onDelete: Restrict)"],
      ["categories", `${m}Category[]`],
    ]),
  );
  lines.push("");
  lines.push("  @@unique([authorId, title])");
  lines.push(`  @@index([published, authorId], map: "m${i}_post_published_idx")`);
  lines.push("}");
  lines.push("");
  lines.push(`model ${m}Category {`);
  lines.push(
    ...table([
      ["id", "Int", "@id @default(autoincrement())"],
      ["name", "String", "@unique"],
      ["posts", `${m}Post[]`],
    ]),
  );
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

const HEADER = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
}
`;

/**
 * A schema of at least `targetLines` lines, built from whole modules. Its datasource has no `url`, as
 * Prisma 7 requires (Prisma 6 requires one, so the benches ask Prisma 7's engine).
 */
export function generateSchema(targetLines: number): string {
  const parts: string[] = [HEADER];
  let lines = HEADER.split("\n").length;
  for (let i = 0; lines < targetLines; i++) {
    const m = module(i);
    parts.push(m);
    lines += m.split("\n").length;
  }
  return parts.join("\n");
}

/**
 * The same schema with a syntax error on one line in every `every` models (a field with no type, a
 * stray `}` after a field's attributes, or an attribute's unclosed `(`), for timing `diagnose` recovery at
 * scale. Every error is local, so recovery resumes on the next line and the rest is still read.
 */
export function withErrors(schema: string, every: number): string {
  let model = 0;
  return schema
    .split("\n")
    .map((line) => {
      if (!line.startsWith("model ")) return line;
      model++;
      if (model % every !== 0) return line;
      const kind = (model / every) % 3;
      const bad = kind === 0 ? "  broken" : kind === 1 ? "  broken Int @id }" : "  broken Int @default(";
      return `${line}\n${bad}`;
    })
    .join("\n");
}
