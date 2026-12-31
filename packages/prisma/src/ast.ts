// The AST's types. Each grammar module defines the types of what it reads; this module only
// re-exports them, so `export type * from "./ast"` in the entry gives them all.

export type { BlockAttribute, FieldAttribute } from "./grammar/attribute";
export type {
  Argument,
  ArrayValue,
  Comment,
  ConstantValue,
  Expression,
  FunctionValue,
  Name,
  NumberValue,
  ObjectMember,
  ObjectValue,
  StringValue,
} from "./grammar/common";
export type { ConfigBlock, Datasource, Generator, Property } from "./grammar/config";
export type { Enum, EnumMember, EnumValue } from "./grammar/enum";
export type {
  CompositeType,
  Field,
  FieldType,
  Model,
  ModelBlock,
  ModelMember,
  NamedType,
  UnsupportedType,
  View,
} from "./grammar/model";
export type { Block, PrismaDocument, TopMember } from "./grammar/root";
