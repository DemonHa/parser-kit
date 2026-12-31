import { ParseError, stripSpans } from "@parser-kit/core";
import { expect } from "vitest";
import { type PrismaDocument, prismaSchema, type TopMember } from "../src/index";

/** The document's members with spans stripped. */
export const members = (text: string): TopMember[] => stripSpans(prismaSchema.parse(text)).members;

/** The only member of `text`, spans stripped. */
export const only = <T extends TopMember["type"]>(text: string, type: T): Extract<TopMember, { type: T }> => {
  const all = members(text);
  expect(all).toHaveLength(1);
  expect(all[0]!.type).toBe(type);
  return all[0] as Extract<TopMember, { type: T }>;
};

/** The full tree, spans included. */
export const parse = (text: string): PrismaDocument => prismaSchema.parse(text);

/** The error `prismaSchema.parse` throws for `text`: its message and where it starts. */
export const parseError = (text: string): { msg: string; start: { row: number; col: number } } => {
  try {
    prismaSchema.parse(text);
  } catch (error) {
    expect(error).toBeInstanceOf(ParseError);
    const { msg, start } = error as ParseError;
    return { msg, start };
  }
  throw new Error(`expected ${JSON.stringify(text)} to fail`);
};

/** Every error `diagnose` reports: message and start. */
export const diagnosed = (text: string): { msg: string; start: { row: number; col: number } }[] =>
  prismaSchema.diagnose(text).errors.map(({ msg, start }) => ({ msg, start }));

export const at = (row: number, col: number) => ({ row, col });
export const span = (startRow: number, startCol: number, endRow: number, endCol: number) => ({
  start: at(startRow, startCol),
  end: at(endRow, endCol),
});

/** A name, spans stripped. */
export const name = (value: string) => ({ value });

/** A generator with one property `o = <value>`, as text. */
export const valueDoc = (value: string): string => `generator g {\n  o = ${value}\n}\n`;

/** The value of `o` in `valueDoc(value)`, spans stripped. */
export const value = (text: string) => {
  const block = only(valueDoc(text), "generator");
  const property = block.members[0];
  if (property?.type !== "property") throw new Error("no property");
  return property.value;
};
