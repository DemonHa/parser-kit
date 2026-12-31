// Comments, bodies, blocks and the document, laid out as `prisma format`'s layout pass lays them out
// (prisma-engines' `psl/schema-ast/src/reformat.rs` and `renderer/table.rs`), on the tree as it is:
// the printer never sorts attributes, never moves a block attribute, never drops or rewrites a comment
// and never adds a field, which `format` does. See AGENTS.md's "The printer".
//
// - A body is a table: a field's columns are its name, type and attributes, a property's its name and
//   `= value`, an enum value's its name and attributes (concatenated, as `format` writes them).
//   Comments and block attributes are rows without columns. Each column but a row's last is padded to
//   the widest cell of its alignment group plus one space, measured in UTF-8 bytes as the engine
//   measures them; a blank line starts a new group.
// - Blank lines aren't nodes: a parsed tree's spans say where they were (`gap`). One is kept of a run;
//   none at a body's start or end; one always after a block at the top level.
// - A body's tail (the block attributes at its end, with the comments directly above them) prints
//   after one blank line with none inside it, where `format` puts the block attributes it moves.
import type { Span } from "@parser-kit/core";
import type { BlockAttribute } from "../grammar/attribute";
import type { Comment } from "../grammar/common";
import type { Property } from "../grammar/config";
import type { EnumValue } from "../grammar/enum";
import type { Field } from "../grammar/model";
import type { Block, PrismaDocument, TopMember } from "../grammar/root";
import { name, type Settings, unprintable } from "./context";
import { attribute, expression, fieldType } from "./values";

// --- Comments ---

const LINE_BREAK = /[\n\r]/;

/** A comment as written: `//` + text, `///` + text or `/*` + text + `*​/`. */
export const comment = (c: Comment): string => {
  const { text } = c;
  if (typeof text !== "string") return unprintable("bad-comment", "A comment's text must be a string", c);
  if (c.block === true) {
    if (c.doc === true) unprintable("bad-comment", "A comment can't be both a doc comment and a block comment", c);
    if (text.includes("*/")) unprintable("bad-comment", "A block comment can't hold */", c);
    return `/*${text}*/`;
  }
  if (LINE_BREAK.test(text)) unprintable("bad-comment", "A line comment can't hold a line break", c);
  if (c.doc === true) return `///${text}`;
  // `//` then `/` reads as a doc comment.
  if (text.startsWith("/")) unprintable("bad-comment", "A // comment's text can't start with /", c);
  return `//${text}`;
};

/** A declaration's documentation: `///` comments, one per line. */
const documentation = (docs: readonly Comment[]): string[] =>
  docs.map((d) => {
    if (d.doc !== true || d.block === true) {
      unprintable("bad-documentation", "Documentation is /// comments", d);
    }
    return comment(d);
  });

// --- Where the source had blank lines and shared lines ---

type Item = { span?: Span; documentation?: readonly Comment[]; comment?: Comment | null };

type Position = Span["start"];

/** Where an item's first line starts: its documentation's, or its own. */
const firstAt = (item: Item): Position | undefined => (item.documentation?.[0] ?? item).span?.start;

/** Where an item's last line ends: its trailing comment's, or its own. */
const lastAt = (item: Item): Position | undefined => (item.comment ?? item).span?.end;

/**
 * How many rows down `next` starts from where `previous` ends: only when both have spans and they are
 * in order, so a tree edited after parsing (reordered, merged from two parses) reads as having none.
 */
const gap = (previous: Item, next: Item): number | undefined => {
  const end = lastAt(previous);
  const start = firstAt(next);
  if (end === undefined || start === undefined) return undefined;
  if (start.row < end.row || (start.row === end.row && start.col < end.col)) return undefined;
  return start.row - end.row;
};

/** True when the source had a blank line between the two. */
const blankBetween = (previous: Item, next: Item): boolean => (gap(previous, next) ?? 0) >= 2;

const DOCUMENTED: ReadonlySet<string> = new Set(["field", "enumValue", "property"]);

/**
 * True when `previous` is a `///` comment that isn't documentation and the next item takes documentation
 * (`documented`): alone on the line directly above it, or its documentation, it would read back as
 * (part of) that documentation, so a blank line goes
 * between them.
 */
const keepApart = (previous: { type: string; doc?: true }, documented: boolean): boolean =>
  previous.type === "comment" && previous.doc === true && documented;

// --- The body table ---

/** A row: columns (a field, property or enum value) and the trailing comment, a row of text, or a blank line. */
type Row = { cells: string[]; suffix: string } | { text: string } | null;

const BLANK: Row = null;

/** UTF-8 bytes: the engine measures a column with Rust's `len()`. */
const width = (text: string): number => {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
};

/** The table's lines: each alignment group (rows between blank lines) padded to its own widths. */
const renderRows = (rows: readonly Row[], settings: Settings, indent: string): string[] => {
  const out: string[] = [];
  let start = 0;
  while (start < rows.length) {
    let end = start;
    while (end < rows.length && rows[end] !== BLANK) end++;
    const group = rows.slice(start, end);
    const widths: number[] = [];
    for (const row of group) {
      if (row === null || !("cells" in row)) continue;
      row.cells.forEach((cell, i) => {
        widths[i] = Math.max(widths[i] ?? 0, width(cell));
      });
    }
    for (const row of group) {
      if (row === null) continue;
      if ("text" in row) {
        out.push(indent + row.text);
        continue;
      }
      const last = row.cells.length - 1;
      let line = indent;
      row.cells.forEach((cell, i) => {
        line += cell;
        if (i < last) line += " ".repeat(settings.align ? widths[i]! - width(cell) + 1 : 1);
      });
      if (row.suffix !== "") line += (row.cells.length > 0 ? " " : "") + row.suffix;
      out.push(line);
    }
    if (end < rows.length) out.push("");
    start = end + 1;
  }
  return out;
};

const trailing = (c: Comment | null): string => (c === null ? "" : comment(c));

type Member = Field | EnumValue | Property | BlockAttribute | Comment;

/** A member's rows: its documentation, then itself. */
const memberRows = (m: Member): Row[] => {
  switch (m.type) {
    case "comment":
      return [{ text: comment(m) }];
    case "blockAttribute":
      return [{ text: attribute(m, "@@") + (m.comment === null ? "" : ` ${comment(m.comment)}`) }];
    case "field": {
      const attributes = m.attributes.map((a) => attribute(a, "@")).join(" ");
      const cells = [name(m.name.value, m.name), fieldType(m.fieldType)];
      if (attributes !== "") cells.push(attributes);
      return [...documentation(m.documentation).map((text) => ({ text })), { cells, suffix: trailing(m.comment) }];
    }
    case "enumValue": {
      const attributes = m.attributes.map((a) => attribute(a, "@")).join("");
      const cells = [name(m.name.value, m.name)];
      if (attributes !== "") cells.push(attributes);
      return [...documentation(m.documentation).map((text) => ({ text })), { cells, suffix: trailing(m.comment) }];
    }
    case "property": {
      const cells = [name(m.name.value, m.name), m.value === null ? "=" : `= ${expression(m.value)}`];
      return [...documentation(m.documentation).map((text) => ({ text })), { cells, suffix: trailing(m.comment) }];
    }
    default:
      // A hand-built member of a type no body holds.
      throw new TypeError(`No printer for member type "${String((m as { type: unknown }).type)}"`);
  }
};

/** Where a body's tail starts: its block attributes at the end, and the comments directly above them. */
const tailStart = (members: readonly Member[]): number => {
  let start = members.length;
  for (let i = members.length - 1; i >= 0; i--) {
    const m = members[i]!;
    if (m.type === "blockAttribute") start = i;
    else if (m.type === "comment" && start === i + 1 && start < members.length && !blankBetween(m, members[start]!))
      start = i;
    else break;
  }
  return start;
};

/** A body's lines, indented one level. */
const body = (members: readonly Member[], settings: Settings): string[] => {
  const rows: Row[] = [];
  const tail = tailStart(members);
  members.forEach((m, i) => {
    const previous = members[i - 1];
    if (i === tail) rows.push(BLANK);
    else if (
      previous !== undefined &&
      i < tail &&
      (blankBetween(previous, m) || keepApart(previous, DOCUMENTED.has(m.type)))
    )
      rows.push(BLANK);
    rows.push(...memberRows(m));
  });
  return renderRows(rows, settings, settings.unit);
};

// --- Blocks and the document ---

const header = (keyword: string, block: Block): string =>
  `${keyword} ${name(block.name.value, block.name)} {` +
  (block.comment === null ? "" : ` ${openComment(block.comment)}`);

/** The comment after `{` must end on its line (the grammar's D-2). */
const openComment = (c: Comment): string => {
  const text = comment(c);
  if (LINE_BREAK.test(text)) unprintable("bad-comment", "The comment after { must end on its line", c);
  return text;
};

const MODEL_MEMBERS: ReadonlySet<string> = new Set(["field", "blockAttribute", "comment"]);
const ENUM_MEMBERS: ReadonlySet<string> = new Set(["enumValue", "blockAttribute", "comment"]);
const CONFIG_MEMBERS: ReadonlySet<string> = new Set(["property", "comment"]);

const blockLines = (keyword: string, members: ReadonlySet<string>, block: Block, settings: Settings): string[] => {
  for (const m of block.members) {
    // A hand-built member of a type this block doesn't hold.
    if (!members.has(m.type)) throw new TypeError(`No printer for member type "${String(m.type)}" in a ${keyword}`);
  }
  return [
    ...documentation(block.documentation),
    header(keyword, block),
    ...body(block.members as readonly Member[], settings),
    "}",
  ];
};

// Per block kind, its keyword and the member types its body holds: keyed by every `Block` type, so a
// block the grammar adds breaks the build until it prints.
const BLOCK_KINDS: { readonly [K in Block["type"]]: readonly [K, ReadonlySet<string>] } = {
  datasource: ["datasource", CONFIG_MEMBERS],
  generator: ["generator", CONFIG_MEMBERS],
  model: ["model", MODEL_MEMBERS],
  enum: ["enum", ENUM_MEMBERS],
  type: ["type", MODEL_MEMBERS],
  view: ["view", MODEL_MEMBERS],
};

const itemLines = (m: TopMember, settings: Settings): string[] => {
  if (m.type === "comment") return [comment(m)];
  const kind = Object.hasOwn(BLOCK_KINDS, m.type) ? BLOCK_KINDS[m.type] : undefined;
  if (kind === undefined) throw new TypeError(`No printer for type "${String(m.type)}"`);
  const [keyword, members] = kind;
  return blockLines(keyword, members, m, settings);
};

/** The whole document, ending in one line break (`"\n"` when empty, as `format` writes it). */
export const document = (doc: PrismaDocument, settings: Settings): string => {
  const out: string[] = [];
  doc.members.forEach((m, i) => {
    const lines = itemLines(m, settings);
    const previous = doc.members[i - 1];
    if (previous !== undefined) {
      const documented = m.type !== "comment";
      if (previous.type !== "comment") {
        // An item on the `}` line stays there; `format` moves it down, which it then can't keep
        // without a blank line on a second run.
        if (gap(previous, m) === 0 && (m.type === "comment" || m.documentation.length === 0)) {
          out[out.length - 1] += ` ${lines.shift()}`;
          out.push(...lines);
          return;
        }
        out.push("");
      } else if (blankBetween(previous, m) || keepApart(previous, documented)) out.push("");
    }
    out.push(...lines);
  });
  return `${out.join("\n")}\n`;
};
