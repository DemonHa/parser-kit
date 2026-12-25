import { custom, type Infer, ParseError, type Position, type Span, type Token } from "@parser-kit/core";
import {
  type Ctx,
  fail,
  isName,
  isNewline,
  isPunc,
  isWord,
  lookAhead,
  quoteOptions,
  skipNewlines,
  type TT,
} from "./common";
import { depElement } from "./dep";
import { diagramViewElement } from "./diagram-view";
import { enumElement } from "./enum";
import { architectureType, type FrontMatter, readFrontMatter } from "./front-matter";
import { tableGroupElement } from "./group";
import { metadataElement } from "./metadata";
import { stickyNoteElement } from "./note";
import { tablePartialElement } from "./partial";
import { projectElement } from "./project";
import { recordsElement } from "./records";
import { registerElementStart, report, skipElement, takeOrphanClose, wasReported } from "./recovery";
import { refElement } from "./ref";
import { tableElement } from "./table";
import { reuseElement, useElement } from "./use";

// The top level: a document is a run of elements, each led by its keyword (any
// case). A new element kind is one line in `ELEMENTS`.

export const ELEMENTS = [
  projectElement,
  tableElement,
  refElement,
  enumElement,
  tableGroupElement,
  stickyNoteElement,
  tablePartialElement,
  recordsElement,
  depElement,
  diagramViewElement,
  metadataElement,
  useElement,
  reuseElement,
] as const;

export type Element = Infer<(typeof ELEMENTS)[number]["rule"]>;

export interface DbmlDocument {
  type: "document";
  elements: Element[];
  /** The `---` block at the top of the file, when there is one. */
  frontMatter?: FrontMatter;
  span: Span;
}

const EXPECTED_ELEMENT = quoteOptions(ELEMENTS.map((element) => `"${element.display}"`));

// Where `diagnose` may resume after a bad element: an element keyword whose
// line, read ahead, holds a `{` (or, for a `colonHeader` element such as a
// short-form `Ref` or `Dep`, a `:`) the way an element header does, and,
// unless the element's name is optional, a name right after it; or `use` /
// `reuse` with `*` or `{` right after it on its line. That keeps body lines
// such as `note text`, `Note: '…'`, `Note { '…' }` or `records (a) { … }`,
// met while skipping a table whose `{` is missing, from passing for elements.
//
// A later keyword's scan would stop where an earlier one's on the same line
// did, at the same token, so `cache` remembers where and on what: a keyword
// before that place gets the answer without rescanning, and a line of stray
// `} Table t` runs stays linear whatever ends it.
interface ScanCache {
  /** Where the last scan stopped: at a `{`, a `:`, a line break or the end of input, or at a lexer error. */
  until: Position | null;
  stop: "{" | ":" | "end" | "error";
}

const before = (a: Position, b: Position): boolean => a.row < b.row || (a.row === b.row && a.col < b.col);

const BY_KEYWORD = new Map<string, (typeof ELEMENTS)[number]>(ELEMENTS.map((element) => [element.keyword, element]));

// How a body asks (see `startsElementInBody`): its scan stays on the
// keyword's line and outside brackets, so a header with a settings list
// doesn't count, and it ends at a `}` that closes the body
// (`use { table b } from './y' Table c {`); `keyed` bodies take
// `ref: 'x'` as a key, so a `:` makes no header there; `Note` and `records`,
// which are body items too, don't count; and a lexer error met on the way
// answers no.
interface BodyCheck {
  keyed: boolean;
}
const BODY_ITEMS = new Set(["note", "records"]);

const startsElement = (ctx: Ctx, token: Token<TT>, cache?: ScanCache, body?: BodyCheck): boolean => {
  const element = token.type === "ident" ? BY_KEYWORD.get(token.value) : undefined;
  if (element === undefined || (body !== undefined && BODY_ITEMS.has(element.keyword))) return false;
  const colonHeader = element.colonHeader === true && body?.keyed !== true;
  // A lexer error met reading ahead is recorded there; at the top level the
  // element then reports what follows, but a body keeps reading its own items.
  const errorYes = body === undefined;
  // A lookahead that runs into a lexer error records it and gives up there,
  // answering yes (the element then reports what follows). The cache keeps
  // that answer too, for later keywords before the error: inside an open `[`
  // a scan crosses lines, and would otherwise rerun to the same place.
  const peekAt = (n: number): Token<TT> | null | ParseError => {
    try {
      return ctx.peekAhead(n);
    } catch (error) {
      if (!(error instanceof ParseError) || !report(ctx, error)) throw error;
      return error;
    }
  };
  if (element.importHeader === true) {
    const next = peekAt(1);
    return next instanceof ParseError ? errorYes : isPunc(next, "*") || isPunc(next, "{");
  }
  if (element.nameOptional !== true) {
    const name = peekAt(1);
    if (name instanceof ParseError) return errorYes;
    if (!isName(name)) return false;
  }
  if (cache?.until != null && before(token.position.start, cache.until)) {
    return cache.stop === "{" || (cache.stop === "error" && errorYes) || (cache.stop === ":" && colonHeader);
  }
  // A `:` inside a settings list (`Table t [note: 'x'] {`) doesn't count.
  let depth = 0;
  for (let n = 1; ; n++) {
    const next = peekAt(n);
    const stop = (at: ScanCache["stop"]): boolean => {
      if (cache !== undefined) {
        cache.until =
          next === null
            ? { row: Number.POSITIVE_INFINITY, col: 0 }
            : next instanceof ParseError
              ? next.start
              : next.position.start;
        cache.stop = at;
      }
      return at === "{" || (at === "error" && errorYes) || (at === ":" && colonHeader);
    };
    if (next instanceof ParseError) return stop("error");
    if (next === null || isNewline(next)) return stop("end");
    // A body's scan stays outside brackets, where line breaks are tokens, so
    // it never lexes a later line (a lexer error met there couldn't be put
    // back); it ends at a `[`, a `(` and a `}`.
    if (body !== undefined && (isPunc(next, "}") || isPunc(next, "[") || isPunc(next, "("))) return stop("end");
    if (isPunc(next, "{")) return stop("{");
    if (isPunc(next, "[") || isPunc(next, "(")) depth++;
    else if (isPunc(next, "]") || isPunc(next, ")")) depth--;
    else if (depth <= 0 && isPunc(next, ":")) return stop(":");
  }
};

// The bodies' checks (`keyed` given) share one scan cache per parse, as the
// top level's loop does: the cursor only moves forward. The other callers
// (recovery after a swallowed `}`) scan as before, uncached.
const bodyCaches = new WeakMap<Ctx, ScanCache>();
registerElementStart((ctx, token, keyed) => {
  if (keyed === undefined) return startsElement(ctx, token);
  let cache = bodyCaches.get(ctx);
  if (cache === undefined) {
    cache = { until: null, stop: "end" };
    bodyCaches.set(ctx, cache);
  }
  return startsElement(ctx, token, cache, { keyed });
});

// An architecture file (front matter with `diagram_type: arch`) is another
// language: its first token fails, and under `diagnose` that one error is
// reported and nothing after the front matter is read, lexer errors included.
const rejectArchitecture = (ctx: Ctx, type: string): void => {
  const expected = `a schema element but found an architecture file (diagram_type: ${type})`;
  try {
    skipNewlines(ctx);
    if (ctx.eof()) return;
    ctx.croak(`Expected ${expected}`);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    // A lexer error in the way: the file still fails as an architecture file.
    const failure = error.fromLexer ? new ParseError(`Expected ${expected}`, error.start, error.end) : error;
    if (!report(ctx, failure)) throw failure;
  }
  for (;;) {
    try {
      if (ctx.eof()) return;
      ctx.next();
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
    }
  }
};

// Front matter may open the file; elements follow. Elements may share a line
// (`} Table b {`) and blank lines may separate them. The span runs from the
// front matter, or else the first element, to the last element (or the end of
// the front matter when there are none). Under `diagnose`, a bad element is
// dropped and parsing resumes at the next element keyword that starts a line
// outside any braces (see `recovery.ts`).
export const document = custom<DbmlDocument, TT>(
  (ctx) => {
    const elements: Element[] = [];
    let start: Position | null = null;
    let frontMatter: FrontMatter | undefined;
    const first = lookAhead(ctx, 0);
    if (first?.type === "frontMatter") {
      ctx.next();
      frontMatter = readFrontMatter(first);
      start = frontMatter.span.start;
      const architecture = architectureType(frontMatter);
      if (architecture !== null) rejectArchitecture(ctx, architecture);
    }
    // One for the whole document: the cursor only moves forward.
    const cache: ScanCache = { until: null, stop: "end" };
    for (;;) {
      try {
        skipNewlines(ctx);
        if (ctx.eof()) break;
        start ??= ctx.position();
        // The `}` of a body that ended at an element written inside it.
        if (isPunc(ctx.peek(), "}") && takeOrphanClose(ctx)) {
          ctx.next();
          continue;
        }
        const element = ELEMENTS.find((candidate) => isWord(ctx.peek(), candidate.keyword));
        if (element === undefined) fail(ctx, EXPECTED_ELEMENT);
        elements.push(element.rule.parse(ctx));
      } catch (error) {
        // An element that resynchronised past its own `}` has nothing left to skip.
        const resynchronised = wasReported(ctx, error);
        if (!report(ctx, error)) throw error;
        if (!resynchronised) skipElement(ctx, (token) => startsElement(ctx, token, cache));
      }
    }
    const last = elements[elements.length - 1];
    const begin = start ?? ctx.position();
    const end = last?.span.end ?? frontMatter?.span.end ?? begin;
    return {
      type: "document",
      elements,
      ...(frontMatter !== undefined && { frontMatter }),
      span: { start: begin, end },
    };
  },
  {
    expected: EXPECTED_ELEMENT,
    first: [
      { type: "frontMatter" as const },
      ...ELEMENTS.map((element) => ({ type: "ident" as const, value: element.keyword })),
    ],
  },
);
