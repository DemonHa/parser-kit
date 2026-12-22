import type { Position, Span, Token } from "@parser-kit/core";
import type { TT } from "./common";

// Front matter: `key: value` lines between two `---` lines at the very start of
// a file (the lexer's `frontMatter` token). Its lines are read the way
// `@dbml/parse`'s `frontMatter` query reads them, which is not YAML: each line
// is trimmed; a blank line, a `---` line or one without a key before its
// first `:` is skipped; the key is the trimmed text before that `:`, and the
// value the trimmed text after it, less one `'` or `"` at each end. Nothing is
// unescaped. Only `diagram_type` means anything to DBML: `arch` or
// `architecture` (any case) marks an architecture file.

/** A piece of front-matter text, as `@dbml/core` reads it. */
export interface FrontMatterText {
  value: string;
  span: Span;
}

/** One `key: value` line. A value's span includes any quotes stripped from it. */
export interface FrontMatterEntry {
  type: "entry";
  key: FrontMatterText;
  value: FrontMatterText;
  span: Span;
}

/** The `---` block at the top of a file; `span` runs from the opening `---` to the closing one's line. */
export interface FrontMatter {
  type: "frontMatter";
  entries: FrontMatterEntry[];
  span: Span;
}

const QUOTES = /^['"]|['"]$/g;

export const readFrontMatter = (token: Token<TT>): FrontMatter => {
  const { start } = token.position;
  const entries: FrontMatterEntry[] = [];
  token.value.split("\n").forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed === "---") return;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) return;
    const row = start.row + index;
    const at = (col: number): Position => ({ row, col });
    const lineStart = line.length - line.trimStart().length;
    const key = trimmed.slice(0, colon).trimEnd();
    const after = trimmed.slice(colon + 1);
    const raw = after.trim();
    const valueStart = lineStart + colon + 1 + (after.length - after.trimStart().length);
    const lineEnd = lineStart + trimmed.length;
    entries.push({
      type: "entry",
      key: { value: key, span: { start: at(lineStart), end: at(lineStart + key.length) } },
      value: { value: raw.replace(QUOTES, ""), span: { start: at(valueStart), end: at(valueStart + raw.length) } },
      span: { start: at(lineStart), end: at(lineEnd) },
    });
  });
  return { type: "frontMatter", entries, span: { ...token.position } };
};

const ARCH_TYPES = new Set(["arch", "architecture"]);

/** The `diagram_type` value that marks an architecture file (its last one, as written), or null. */
export const architectureType = (frontMatter: FrontMatter): string | null => {
  let value: string | null = null;
  for (const entry of frontMatter.entries) if (entry.key.value === "diagram_type") value = entry.value.value;
  return value !== null && ARCH_TYPES.has(value.toLowerCase()) ? value : null;
};
