import { describe, expect, it } from "vitest";
import { classify } from "./classes";

describe("classify", () => {
  it.each([
    ["Error validating: This line is not a valid field or attribute definition.", "syntax"],
    ["Error validating: This line is invalid. It does not start with any known Prisma schema keyword.", "syntax"],
    ['Type "Foo" is neither a built-in type, nor refers to another model, composite type, or enum.', "semantic"],
    [
      "The datasource property `url` is no longer supported in schema files. Move connection URLs for Migrate to `prisma.config.ts`",
      "config",
    ],
    ['Argument "url" is missing in data source block "db".', "config"],
    ["Exactly one string parameter must be passed to the env function.", "config"],
    ["Error validating: Composite types are not supported on Postgres.", "semantic"],
    ["Error validating: View definitions are only available with the `views` preview feature.", "preview"],
    ["Native type Timestamptz is not supported for mysql connector.", "not-checked"],
    [
      'Error parsing attribute "@unique": The length argument is not supported in an index definition with the current connector',
      "connector",
    ],
  ])("%s → %s", (message, expected) => {
    expect(classify(message).class).toBe(expected);
  });

  it("gives a semantic message its category", () => {
    expect(
      classify('Type "Foo" is neither a built-in type, nor refers to another model, composite type, or enum.'),
    ).toEqual({
      class: "semantic",
      category: "types",
    });
  });

  it("throws on a message no rule covers", () => {
    expect(() => classify("Something entirely new happened.")).toThrow(/no rule in classes\.ts covers/);
  });
});
