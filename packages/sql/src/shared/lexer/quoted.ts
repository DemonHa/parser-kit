import type { InputStream, Position } from "@parser-kit/core";

// --- quoted bodies ---
// The body of a quoted literal or identifier, read by hand rather than with
// core's `readers.string`: running off the end croaks (a dialect that lets an
// unterminated literal run to the end of input would turn `SELECT 'abc FROM t`
// into one string), and the doubled-quote rule is per form.

export interface QuotedForm {
  quote: string;
  /** A doubled quote (`''`, `""`, ` `` `) inside the body is one quote character. */
  doubling: boolean;
  /**
   * Tried with the cursor just past a closing quote: returns true, with the
   * cursor past the next opening quote, when the literal goes on in another
   * quoted piece; otherwise leaves the cursor where it was and returns false.
   */
  continuation?: (stream: InputStream) => boolean;
  /** The message for running off the end. */
  unterminated: string;
}

// Scan a quoted body with the cursor on the opening quote, leaving it past the
// closing one (past the last one, when continuations joined several). The
// returned span covers the body, not the quotes — from the first body's start
// to the last body's end. Every croak here runs to the end of input, so the
// stream is past the literal and recovery resumes after it.
export const readQuotedBody = (stream: InputStream, form: QuotedForm, tokenStart: Position) => {
  stream.next(); // opening quote
  const start = stream.position();
  let value = "";
  for (;;) {
    const char = stream.peek();
    if (char === "") stream.croak(form.unterminated, tokenStart, stream.position());
    if (char !== form.quote) {
      value += stream.next();
      continue;
    }
    const end = stream.position();
    stream.next(); // the terminator — or, with doubling, the first of a pair
    if (form.doubling && stream.peek() === form.quote) {
      stream.next();
      value += form.quote;
      continue;
    }
    if (form.continuation?.(stream)) continue;
    return { value, start, end };
  }
};
