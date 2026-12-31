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
    // The engine's parser errors on a field line (the models slice): syntax, apart from `Type[]?`.
    ["Field declarations don't require a `:`.", "syntax"],
    ["Fields are required by default, `!` is no longer required.", "syntax"],
    ["To specify a list, please use `Type[]` instead of `[Type]`.", "syntax"],
    [
      "Error validating: Invalid type definition. Please check the documentation in https://pris.ly/d/composite-types",
      "syntax",
    ],
    ["Optional lists are not supported. Use either `Type[]` or `Type?`.", "semantic"],
    // From the models slice's corpus mutants.
    ['Field "geo" is already defined on composite type "Address".', "semantic"],
    ['Value "DRAFT" is already defined on enum "InvoiceState".', "semantic"],
    ['Error parsing attribute "@@unique": Index already exists in the model.', "semantic"],
    ["Unexpected token. Expected one of: Asc, Desc", "semantic"],
    ['Error validating model "AuditLog": This model is missing an `@@schema` attribute.', "config"],
  ])("%s → %s", (message, expected) => {
    expect(classify(message).class).toBe(expected);
  });

  // From the resolve slice's SEMANTIC and PREVIEW entries.
  it.each([
    ["Error validating: The character `-` is not allowed in Field names.", "semantic", "names"],
    ["Error validating: The character `-` is not allowed in Enum Value names.", "semantic", "names"],
    [
      'Error validating model "PrismaClient": The model name `PrismaClient` is invalid. It is a reserved name. Please change it. Read more at https://pris.ly/d/naming-models',
      "semantic",
      "names",
    ],
    [
      "Error validating enum `async`: The enum name `async` is invalid. It is a reserved name. Please change it. Read more at https://www.prisma.io/docs/reference/tools-and-interfaces/prisma-schema/data-model#naming-enums",
      "semantic",
      "names",
    ],
    ['"String" is a reserved scalar type name and cannot be used.', "semantic", "names"],
    [
      "Error validating datasource `db`: You defined more than one datasource. This is not allowed yet because support for multiple databases has not been implemented yet.",
      "semantic",
      "names",
    ],
    ['The source "db" cannot be defined because a source with that name already exists.', "semantic", "names"],
    ['The generator "a" cannot be defined because a generator with that name already exists.', "semantic", "names"],
    [
      'Type "string" is neither a built-in type, nor refers to another model, composite type, or enum. Did you mean "String"?',
      "semantic",
      "types",
    ],
    [
      'Error validating composite type "T": A refers to a model, making this a relation field. Relation fields inside composite types are not supported.',
      "semantic",
      "types",
    ],
    ["Expected a string value, but received numeric value `1`.", "semantic", "attributes"],
    [
      'Error parsing attribute "@map": You provided multiple unnamed arguments. This is not possible. Did you forget the brackets? Did you mean `["a", "b"]`?',
      "semantic",
      "attributes",
    ],
    [
      "The prefix pg is invalid. It must be equal to the name of an existing datasource e.g. db. Did you mean to use db.Text?",
      "semantic",
      "attributes",
    ],
    ['Error parsing attribute "@id": Fields that are marked as id must be required.', "semantic", "keys"],
    [
      'Error validating model "A": The id definition refers to the optional field `a`. ID definitions must reference only required fields.',
      "semantic",
      "keys",
    ],
    [
      'Error validating model "A": The custom name `b` specified for the `@@unique` attribute is already used as a name for a field. Please choose a different name.',
      "semantic",
      "names",
    ],
    [
      'Error parsing attribute "@@unique": The given custom name `x` has to be unique on the model. Please provide a different name for the `name` argument.',
      "semantic",
      "names",
    ],
    [
      'Error validating model "A": The `name` property within the `@@unique` attribute only allows for the following characters: `_a-zA-Z0-9`.',
      "semantic",
      "names",
    ],
    [
      "Error validating field `t` in composite type `T`: The type is the same as the parent and causes an endless cycle. Please change the field to be either optional or a list.",
      "semantic",
      "types",
    ],
    ['Error parsing attribute "@index": Unknown index type: BTreemodel.', "semantic", "attributes"],
    [
      'Error parsing attribute "@updatedAt": Fields that are marked with @updatedAt must be of type DateTime.',
      "semantic",
      "defaults",
    ],
    [
      'Error parsing attribute "@updatedAt": Fields that are marked with @updatedAt cannot be lists.',
      "semantic",
      "defaults",
    ],
    [
      'Error parsing attribute "@@index": Partial indexes are a preview feature. Add "partialIndexes" to previewFeatures in your generator block.',
      "preview",
      undefined,
    ],
    ["Defining shard keys requires enabling the `shardKeys` preview feature.", "preview", undefined],
    [
      "The `extensions` property is only available with the `postgresqlExtensions` preview feature.",
      "preview",
      undefined,
    ],
    [
      'The preview feature "partialIndexes" is not known. Expected one of: fullTextSearchPostgres, metrics, views',
      "config",
      undefined,
    ],
  ])("%s → %s %s", (message, expectedClass, category) => {
    expect(classify(message)).toEqual(
      category === undefined ? { class: expectedClass } : { class: expectedClass, category },
    );
  });

  // The relations slice: its own rules, and the connector checks it leaves out.
  it.each([
    [
      "Error validating: Invalid referential action: `Restrict`. Allowed values: (`Cascade`, `NoAction`, `SetNull`, `SetDefault`)",
      "connector",
      undefined,
    ],
    ['Error parsing attribute "@relation": Invalid referential action: `Explode`', "semantic", "relations"],
    // Before the broad `Error parsing attribute "@relation": ` rule, which would class it `relations`.
    ['Error parsing attribute "@relation": Your provider does not support named foreign keys.', "connector", undefined],
    [
      "Error validating: The argument `references` must refer to a unique criterion in the related model `User` using the same order of fields. Please check the ordering in the following fields: `b, a`.",
      "connector",
      undefined,
    ],
    [
      "Error validating: A self-relation must have `onDelete` and `onUpdate` referential actions set to `NoAction` in one of the @relation attributes. (Implicit default `onUpdate`: `Cascade`) Read more at https://pris.ly/d/cyclic-referential-actions",
      "connector",
      undefined,
    ],
    [
      "Error validating: Reference causes a cycle. One of the @relation attributes in this cycle must have `onDelete` and `onUpdate` referential actions set to `NoAction`. Cycle path: A.b → B.a.",
      "connector",
      undefined,
    ],
    [
      "Error validating: When any of the records in model `C` is updated or deleted, the referential actions on the relations cascade to model `A` through multiple paths.",
      "connector",
      undefined,
    ],
    [
      "Error validating: Implicit many-to-many relations are not supported on MongoDB. Please use the syntax defined in https://pris.ly/d/document-database-many-to-many",
      "connector",
      undefined,
    ],
    [
      'Error validating model "User": Ambiguous relation detected. The fields `a` and `b` in model `User` both refer to `Post`.',
      "semantic",
      "relations",
    ],
    [
      'Error validating model "User": Unnamed self relation detected. The fields `a`, `b` and `c` in model `User` have no relation name.',
      "semantic",
      "relations",
    ],
    [
      "Error validating: The relation field `author` uses the scalar fields authorId. At least one of those fields is optional. Hence the relation field must be optional as well.",
      "semantic",
      "relations",
    ],
    [
      'Error parsing attribute "@ignore": The relation field `author` on Model `Post` must specify the `@ignore` attribute, because the model User it is pointing to is marked ignored.',
      "semantic",
      "relations",
    ],
    [
      "Error validating: Implicit many-to-many relations must always reference the id field of the related model. Change the argument `references` to use the id field of the related model `B`.",
      "semantic",
      "relations",
    ],
    [
      "Error validating: Referential actions on implicit many-to-many relations are not supported",
      "semantic",
      "relations",
    ],
    [
      "Error validating: Referential actions on two-way embedded many-to-many relations are not supported",
      "semantic",
      "relations",
    ],
    [
      'Error validating model "Post": The unique index definition refers to the field authorId multiple times.',
      "semantic",
      "keys",
    ],
  ])("%s → %s %s", (message, expectedClass, category) => {
    expect(classify(message)).toEqual(
      category === undefined ? { class: expectedClass } : { class: expectedClass, category },
    );
  });

  it("gives a semantic message its category", () => {
    expect(
      classify('Type "Foo" is neither a built-in type, nor refers to another model, composite type, or enum.'),
    ).toEqual({
      class: "semantic",
      category: "types",
    });
  });

  it("classes only the sort-order token message as semantic, not every engine parser error", () => {
    expect(() => classify("Unexpected token. Expected one of: identifier")).toThrow(/no rule in classes\.ts covers/);
  });

  it("throws on a message no rule covers", () => {
    expect(() => classify("Something entirely new happened.")).toThrow(/no rule in classes\.ts covers/);
  });
});
