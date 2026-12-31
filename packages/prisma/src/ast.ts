// The AST's types. Each grammar module defines the types of what it reads; this module only
// re-exports them, so `export type * from "./ast"` in the entry gives them all.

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
export type { Block, PrismaDocument, TopMember } from "./grammar/root";
