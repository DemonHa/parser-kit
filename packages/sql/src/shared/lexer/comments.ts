import type { Span, TokenStream } from "@parser-kit/core";

// --- comments set aside ---
// A dialect's parse lexers drop every comment token, and some of its readers
// skip comments inside other tokens (PostgreSQL's string continuations, for
// one). While `collectComments` runs, every comment those lexers pass over is
// reported by span, with the span of each `;` token, for the dialect's
// `format`. Nothing else is affected, and the AST doesn't change.
//
// One sink serves every dialect. That is safe because a collection is
// synchronous and scoped: it nests (the outer collection is restored when the
// inner one returns or throws), and only the lexers of the parse it wraps run
// inside it. Reports outside any collection are dropped. A per-dialect sink
// object would cost every bundle its property names, which minifiers keep.
let sink: ((span: Span, semicolon?: boolean) => void) | undefined;

/** Reports comments a reader skipped inside another token. */
export const reportComments = (spans: readonly Span[]) => {
  for (const span of spans) sink?.(span);
};

/** Runs `run` (a parse), returning its result and the spans of the comments and `;`s its lexers read. */
export const collectComments = <T>(run: () => T): { result: T; comments: Span[]; semicolons: Span[] } => {
  const comments: Span[] = [];
  const semicolons: Span[] = [];
  const outer = sink;
  sink = (span, semicolon) => (semicolon ? semicolons : comments).push(span);
  try {
    return { result: run(), comments, semicolons };
  } finally {
    sink = outer;
  }
};

/** `tokens` with its `comment` tokens skipped and reported, and each `;` punctuation token reported. */
export const withoutComments = <T extends string>(tokens: TokenStream<T>): TokenStream<T> => {
  const peek = () => {
    let token = tokens.peek();
    while (token !== null && token.type === "comment") {
      sink?.(token.position);
      tokens.next();
      token = tokens.peek();
    }
    return token;
  };
  return {
    next: () => {
      peek();
      const token = tokens.next();
      if (token?.type === "punc" && token.value === ";") sink?.(token.position, true);
      return token;
    },
    peek,
    eof: () => peek() === null,
    croak: tokens.croak,
    position: tokens.position,
  };
};
