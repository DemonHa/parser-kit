import type { InputStream, Span, TokenStream } from "@parser-kit/core";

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

// --- nested block comments ---
// `/* … */` comments that nest, as PostgreSQL's and SQL Server's do: each `/*`
// inside one opens a level and each `*/` closes one. Each dialect keeps its own
// reader around this (its token type, its message for running off the end); a
// shared reader factory cost PostgreSQL's parse-only entry bytes, and so did a
// module of its own, which is why this sits here.

/**
 * Skips a `/* … *\/` body with the cursor just past its opener. Returns true
 * with the cursor past the matching `*\/`, or false, with the cursor at the end,
 * when the input ends first. `onChar` gets the body's text piece by piece: a
 * nested `/*` or `*\/` as one piece, the outermost closer not at all.
 */
export const skipBlockComment = (stream: InputStream, onChar?: (text: string) => void): boolean => {
  let depth = 1;
  for (;;) {
    // Peek first: `next()` at the end of input still advances the position.
    const char = stream.peek();
    if (char === "") return false;
    stream.next();
    if (char === "*" && stream.peek() === "/") {
      stream.next();
      depth -= 1;
      if (depth === 0) return true;
      onChar?.("*/");
    } else if (char === "/" && stream.peek() === "*") {
      stream.next();
      depth += 1;
      onChar?.("/*");
    } else {
      onChar?.(char);
    }
  }
};
