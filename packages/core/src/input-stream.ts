import { ParseError } from "./error";
import type { Position } from "./position";

// Character-level input contract. v1 ships the string implementation below;
// any other source (bytes, ropes, ...) can implement the same interface.
export interface InputStream {
  next: () => string;
  peek: () => string;
  eof: () => boolean;
  croak: (msg: string, start: Position, end: Position) => never;
  position: () => Position;
  snapshot: () => void;
  reload: () => void;
}

export function createInputStream(input: string): InputStream {
  let [pos, line, col] = [0, 1, 0];

  let snapshots: [number, number, number] = [pos, line, col];

  const next = () => {
    const ch = input.charAt(pos++);

    if (ch === "\n") {
      line++;
      col = 0;
    } else {
      col++;
    }

    return ch;
  };

  const peek = () => {
    return input.charAt(pos);
  };

  const eof = () => {
    return peek() === "";
  };

  const croak = (msg: string, start: Position, end: Position) => {
    throw new ParseError(msg, start, end);
  };

  const position = () => {
    return {
      row: line,
      col,
    };
  };

  const reload = () => {
    [pos, line, col] = snapshots;
  };

  const snapshot = () => {
    snapshots = [pos, line, col];
  };

  const stream = { next, peek, eof, croak, position, snapshot, reload };
  // The lexer's fast path: reads the run `test` accepts (`ascii` answers codes
  // below 128) as a loop of peek()/next() would, moving rows and columns alike.
  SCANS.set(stream, [
    { ...stream },
    (ascii, test) => {
      const start = pos;
      for (let code: number; pos < input.length; pos++) {
        code = input.charCodeAt(pos);
        if (!(ascii && code < 128 ? ascii[code] : test(input.charAt(pos)))) break;
        if (code === 10) {
          line++;
          col = 0;
        } else col++;
      }
      return input.slice(start, pos);
    },
  ]);
  return stream;
}

/** Reads the run of characters `test` accepts; `ascii`, when given, answers for codes below 128. */
export type Scan = (ascii: Uint8Array | null, test: (char: string) => boolean) => string;

// Internal, not exported from the package: each createInputStream stream's own
// methods and its scan.
const SCANS = new WeakMap<object, [InputStream, Scan]>();

/**
 * The scan of a stream createInputStream made, while its `eof`, `peek` and
 * `next` are still the ones it was made with; otherwise undefined, and the
 * caller goes through the stream's methods.
 */
export const fastScan = (stream: InputStream): Scan | undefined => {
  const [own, scan] = SCANS.get(stream) ?? [];
  // The scan stands in for a loop of eof()/peek()/next(), so those three must
  // be the stream's own. (The lexer's one-unit punctuation shortcut also skips
  // a snapshot()/reload() pair, which only a stream that doesn't restore what it
  // saved could tell apart.)
  return own && stream.next === own.next && stream.peek === own.peek && stream.eof === own.eof ? scan : undefined;
};
