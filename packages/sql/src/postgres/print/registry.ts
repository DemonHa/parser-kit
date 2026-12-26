// How statement families plug into the statement printer, kept apart from
// `index.ts` so a family module never imports the module that imports it. The
// machinery is the dialect-neutral one in `src/shared/print/registry.ts`,
// typed here on PostgreSQL's `Stmt`.
import type { Doc } from "@parser-kit/core/print";
import {
  type DefineFamily,
  defineFamily as defineAnyFamily,
  type Family as SharedFamily,
} from "../../shared/print/registry";
import type { Stmt } from "../ast";

/** One statement family: the kinds it prints, and the kinds it will print but doesn't yet. */
export type Family<K extends Stmt["kind"], P extends readonly Stmt["kind"][]> = SharedFamily<Stmt, K, P>;

/**
 * Declares a statement family. Each handler's node is typed from its key, a
 * key that is no statement kind is an error, and so is a kind both printed
 * and pending. `index.ts` checks the families against each other: every kind
 * must belong to exactly one. Printing a kind means moving it from `pending`
 * to `statements`.
 */
export const defineFamily = defineAnyFamily as DefineFamily<Stmt>;

/**
 * The statement printer, for a family that prints a statement nested in
 * another (a data-modifying CTE body). `index.ts` installs it when loaded.
 */
export const statementPrinter: { print: (stmt: Stmt) => Doc } = {
  print: () => {
    throw new Error("The statement printer is not installed: import it from print/index");
  },
};
