// The `@parser-kit/dbml/resolve` entry: the semantic pass, apart from the
// parser so that a bundle which only parses leaves it out.

export type * from "./model";
export { resolve } from "./resolve";
