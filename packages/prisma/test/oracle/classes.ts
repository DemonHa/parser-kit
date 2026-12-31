// Sorts the Prisma engine's errors by their message, as sql's SQLite oracle does (oracle-classes.ts).
//
// - syntax: the schema doesn't parse (`prismaSchema.diagnose` must report it, once the grammar exists);
// - semantic: a check `resolve()` will mirror, with its category (see ../../AGENTS.md);
// - connector: a capability of the datasource's connector;
// - config: a datasource or generator property, `url` included;
// - preview: a construct behind a preview feature (`resolve()` warns);
// - not-checked: a semantic check `resolve()` deliberately leaves out (native types per connector and
//   their arguments, database name lengths and constraint-name clashes, lint deprecations).
//
// A message no rule covers throws, so a new engine message is never silently misread. The rules are
// tried in order; the first match wins. They cover every message the corpus and its mutants give;
// later slices add rules and refine the categories as `resolve()` grows.

export type EngineClass = "syntax" | "semantic" | "connector" | "config" | "preview" | "not-checked";
export type SemanticCategory = "names" | "types" | "attributes" | "keys" | "defaults" | "relations" | "mapping";

export interface Classified {
  class: EngineClass;
  category?: SemanticCategory;
}

type Rule = [pattern: RegExp, classified: Classified];

const syntax: Classified = { class: "syntax" };
const config: Classified = { class: "config" };
const preview: Classified = { class: "preview" };
const connector: Classified = { class: "connector" };
const notChecked: Classified = { class: "not-checked" };
const semantic = (category: SemanticCategory): Classified => ({ class: "semantic", category });

export const RULES: readonly Rule[] = [
  // The parser's own messages: the line doesn't parse.
  [/^Error validating: This line is not a valid field or attribute definition\.$/, syntax],
  [/^Error validating: This line is invalid\. It does not start with any known Prisma schema keyword\.$/, syntax],
  [/^Error validating: This line is not an enum value definition\.$/, syntax],
  [/^Error validating: This line is not a valid definition within a (datasource|generator)\.$/, syntax],
  [/^Error validating: This block is invalid\. It does not start with any known Prisma schema keyword\./, syntax],
  [
    /^Error validating (model|view|type) "[^"]*": This field declaration is invalid\. It is either missing a name or a type\.$/,
    syntax,
  ],
  // The engine's parser errors on a field line, and a type alias: lines the grammar can't read.
  [/^Field declarations don't require a `:`\.$/, syntax],
  [/^Fields are required by default, `!` is no longer required\.$/, syntax],
  [/^To specify a list, please use `Type\[\]` instead of `\[Type\]`\.$/, syntax],
  [/^Error validating: Invalid type definition\. Please check the documentation in /, syntax],

  // Datasource and generator configuration: version-specific setup that resolve() doesn't check.
  [/^The datasource property `\w+` is no longer supported in schema files\./, config],
  [/^Argument "\w+" is missing in (data source|generator) block "[^"]*"\.$/, config],
  [/^Property \w+ in (generator|datasource) \w+ needs to be assigned a value$/, config],
  [/^Key "[^"]*" is already defined in (generator|source) "[^"]*"\.$/, config],
  [/^Datasource provider not known: "[^"]*"\.$/, config],
  [/^Expected a String value, but received functional value `[^`]*`\.$/, config],
  [/^This schema is not defined in the datasource\./, config],
  [/^Error validating model "[^"]*": This model is missing an `@@schema` attribute\.$/, config],
  [/^Exactly one string parameter must be passed to the env function\.$/, config],
  // A preview feature the engine doesn't know (6.19.3 lacks some of 7.10.1's).
  [/^The preview feature "\w+" is not known\. Expected one of: /, config],

  // A construct behind a preview feature: resolve() warns rather than errs.
  [/ (is|are) only available with the `\w+` preview feature\.$/, preview],
  [/^Error parsing attribute "@@?\w+": Partial indexes are a preview feature\./, preview],
  [/^Defining shard keys requires enabling the `shardKeys` preview feature\.$/, preview],

  // Connector capabilities, apart from composite types outside MongoDB.
  [
    /^Error parsing attribute "@@?\w+": The length argument is not supported in an index definition with the current connector$/,
    connector,
  ],
  [
    /^Error parsing attribute "@default": The `\w+\(\)` default value is used with a datasource that does not support it\.$/,
    connector,
  ],
  [/^Invalid model: MongoDB models require exactly one identity field annotated with @id$/, connector],
  // Relations' connector checks, which resolve() leaves out. Named foreign keys must come before the broad
  // `Error parsing attribute "@relation": ` relations rule below (the first match wins).
  [/^Error validating: Invalid referential action: `\w+`\. Allowed values: \(/, connector],
  [/^Error parsing attribute "@relation": Your provider does not support named foreign keys\.$/, connector],
  [
    /^Error validating: The argument `references` must refer to a unique criterion in the related model `[^`]*` using the same order of fields\./,
    connector,
  ],
  [
    /^Error validating: (A self-relation must have `onDelete` and `onUpdate`|Reference causes a cycle\.|When any of the records in models? )/,
    connector,
  ],
  [/^Error validating: (Implicit|Embedded) many-to-many relations are not supported on \w+\./, connector],

  // Checks resolve() deliberately leaves out: native types per connector, constraint-name clashes.
  [/^Native type \w* is not supported for \w+ connector\.$/, notChecked],
  [/^Native type \w+ is not compatible with declared field type \w+, expected field type \w+\.$/, notChecked],
  [/^Function "\w+" takes \d+ arguments, but received \d+\.$/, notChecked],
  [
    /^Error parsing attribute "@@?\w+": The given constraint name `[^`]*` has to be unique in the following namespace: /,
    notChecked,
  ],
  [/^Error validating model "[^"]*": The field `[^`]*` clashes with the `[^`]*` name\./, notChecked],

  // Names.
  [/^Field "[^"]*" is already defined on (model|view|type|composite type) "[^"]*"\.$/, semantic("names")],
  [/^Value "[^"]*" is already defined on enum "[^"]*"\.$/, semantic("names")],
  [
    /^The (model|view|enum|type) "[^"]*" cannot be defined because a (model|view|enum|type) with that name already exists\.$/,
    semantic("names"),
  ],
  [/^Error validating: The name of a [\w ]+ must not start with a number\.$/, semantic("names")],
  [/^Error validating: The character `-` is not allowed in [\w ]+ names\.$/, semantic("names")],
  [
    /^Error validating (model|view) "[^"]*": The (model|view) name `[^`]*` is invalid\. It is a reserved name\./,
    semantic("names"),
  ],
  [/^Error validating enum `[^`]*`: The enum name `[^`]*` is invalid\. It is a reserved name\./, semantic("names")],
  [/^"[^"]*" is a reserved scalar type name and cannot be used\.$/, semantic("names")],
  [/^Error validating datasource `[^`]*`: You defined more than one datasource\./, semantic("names")],
  [
    /^Error validating (model|view) "[^"]*": The custom name `[^`]*` specified for the `@@\w+` attribute is already used as a name for a field\./,
    semantic("names"),
  ],
  [
    /^Error parsing attribute "@@\w+": The given custom name `[^`]*` has to be unique on the model\./,
    semantic("names"),
  ],
  [
    /^Error validating model "[^"]*": The `name` property within the `@@\w+` attribute only allows for the following characters: /,
    semantic("names"),
  ],
  [
    /^The (source|generator) "[^"]*" cannot be defined because a \1 with that name already exists\.$/,
    semantic("names"),
  ],

  // Types. Composite types outside MongoDB look like a connector check, but resolve() mirrors it: the provider is known and the check is cheap.
  [/^Error validating: Composite types are not supported on \w+\.$/, semantic("types")],
  [/^Optional lists are not supported\. Use either `Type\[\]` or `Type\?`\.$/, semantic("types")],
  [
    /^Type "[^"]*" is neither a built-in type, nor refers to another model, composite type, or enum\.( Did you mean "[^"]*"\?)?$/,
    semantic("types"),
  ],

  [
    /^Error validating composite type "[^"]*": \w+ refers to a model, making this a relation field\. Relation fields inside composite types are not supported\.$/,
    semantic("types"),
  ],

  [
    /^Error validating field `[^`]*` in composite type `[^`]*`: The types? (is the same as the parent and causes|cause) an endless cycle/,
    semantic("types"),
  ],

  // Mapping.
  [
    /^The model with database name "[^"]*" could not be defined because another model or view with this name exists: "[^"]*"$/,
    semantic("mapping"),
  ],

  // Keys and indexes.
  [/^Error parsing attribute "@id": Fields that are marked as id must be required\.$/, semantic("keys")],
  [/^Error validating model "[^"]*": The id definition refers to the optional fields? /, semantic("keys")],
  [
    /^Error validating model "[^"]*": At most one field must be marked as the id field with the `@id` attribute\.$/,
    semantic("keys"),
  ],
  [
    /^Error validating model "[^"]*": Each model must have at least one unique criteria that has only required fields\./,
    semantic("keys"),
  ],
  [/^Error validating model "[^"]*": Each model must have at most one id criteria\./, semantic("keys")],
  [
    /^Error validating model "[^"]*": The multi field id declaration refers to the unknown field `[^`]*`\.$/,
    semantic("keys"),
  ],
  [
    /^Error validating model "[^"]*": The (unique )?index definition refers to the (unknown|relation) fields/,
    semantic("keys"),
  ],
  [/^Error parsing attribute "@@?\w+": The list of fields in an index cannot be empty\./, semantic("keys")],
  [/^Error validating: A composite type cannot define an id\.$/, semantic("keys")],
  [/^Error parsing attribute "@@?\w+": Index already exists in the model\.$/, semantic("keys")],
  [
    /^Error validating: An? (fulltext index|index|unique constraint) should be defined in the model containing the embed\.$/,
    semantic("keys"),
  ],

  // Relations.
  [
    /^Error validating field `[^`]*` in (model|view) `[^`]*`: The relation field `[^`]*` on (model|view) `[^`]*` /,
    semantic("relations"),
  ],
  [/^Error parsing attribute "@relation": /, semantic("relations")],
  [/^Error validating: The argument `?(fields|references)`? must refer only to /, semantic("relations")],
  [
    /^Error validating: You must specify the same number of fields in `fields` and `references`\.$/,
    semantic("relations"),
  ],
  [/^Error validating: Implicit many-to-many relations are not supported for views\.$/, semantic("relations")],
  [/^Argument "(fields|references)" is missing\.$/, semantic("relations")],
  [
    /^Error validating model "[^"]*": (Ambiguous (self )?relation detected|Unnamed self relation detected|Wrongly named (self )?relation detected)\./,
    semantic("relations"),
  ],
  [
    /^Error validating: The relation field `[^`]*` uses the scalar fields .* At least one of those fields is optional\./,
    semantic("relations"),
  ],
  [
    /^Error parsing attribute "@ignore": The relation field `[^`]*` on Model `[^`]*` must specify the `@ignore` attribute/,
    semantic("relations"),
  ],
  [/^Error validating: Implicit many-to-many relations must always reference the id field /, semantic("relations")],
  [
    /^Error validating: Referential actions on (implicit|two-way embedded) many-to-many relations are not supported$/,
    semantic("relations"),
  ],
  // The same text as an index's field named twice: so `keys`, for both.
  [
    /^Error validating model "[^"]*": The unique index definition refers to the field \w+ multiple times\.$/,
    semantic("keys"),
  ],

  // Defaults (`@updatedAt`'s type and arity among them).
  [/^Error parsing attribute "@updatedAt": Fields that are marked with @updatedAt /, semantic("defaults")],
  [/^Unknown function in @default\(\): `[^`]*` is not known\./, semantic("defaults")],
  [/^Error parsing attribute "@default": /, semantic("defaults")],

  // Attributes: unknown, repeated, misplaced, or with bad arguments.
  [/^Attribute not known: "@@?[^"]*"\.$/, semantic("attributes")],
  [/^Attribute "@@?[^"]*" can only be defined once\.$/, semantic("attributes")],
  [
    /^Error validating: Defining `@\w+` attribute for a field in a composite type is not allowed\.$/,
    semantic("attributes"),
  ],
  [
    /^Error parsing attribute "@@?\w+": The attribute `@@?\w+` cannot be used on relation fields\.$/,
    semantic("attributes"),
  ],
  [/^Error parsing attribute "@@?\w+": The `\w+` argument is missing a value\.$/, semantic("attributes")],
  [/^No such argument\.$/, semantic("attributes")],
  [/^Unexpected token\. Expected one of: Asc, Desc$/, semantic("attributes")],
  [/^Argument "\w+" is missing\.$/, semantic("attributes")],
  [/^Expected an? \w+ value, but received [\w ]+ value `/, semantic("attributes")],
  [/^Error parsing attribute "@@?[\w.]+": You provided multiple unnamed arguments\./, semantic("attributes")],
  [/^The prefix \w+ is invalid\. It must be equal to the name of an existing datasource /, semantic("attributes")],
  [/^Error parsing attribute "@@?\w+": Unknown index type: \w+\.$/, semantic("attributes")],
];

export const classify = (message: string): Classified => {
  for (const [pattern, classified] of RULES) if (pattern.test(message)) return classified;
  throw new Error(`An engine message no rule in classes.ts covers: ${JSON.stringify(message)}`);
};
