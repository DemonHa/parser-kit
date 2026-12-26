// The error a dialect printer throws for a statement kind it reads but cannot print yet.

/**
 * Thrown for a statement kind the parser reads but the printer can't print
 * yet, rather than printing something wrong. Every kind is printable today;
 * a statement the grammar learns before its printer does throws this until
 * the printer catches up. `kind` names the statement kind.
 */
export class NotPrintableError extends Error {
  readonly kind: string;
  constructor(kind: string) {
    super(`A "${kind}" statement is not yet printable`);
    this.kind = kind;
    this.name = "NotPrintableError";
  }
}
