// One-line output without the general renderer: what `stringify` does at its
// default width, and what `render` gives at width Infinity. Inside a group
// every `line` is a space, every soft line nothing and every `ifBreak` its flat
// branch. Where `render` would break instead (a hard line, a group built to
// break, or a line or `ifBreak` outside every group, which `render` lays out
// broken), this returns null and leaves the doc to `render`.
//
// With a finite `max` it is also `render`'s output at width `max` whenever it
// returns a string: it returns null once its untrimmed output passes `max`,
// and on an `ifBreak` met before the first line of a top-level group other
// than the first. `render` then lays every top-level group flat, because each
// `fits` measures a prefix of this output: the group flat, then the text after
// it up to the next group's first line, read in that group's broken mode,
// where only an `ifBreak` (taking its broken branch) would print differently.
import type { Doc, DocCommand } from "@parser-kit/core/print";

// Pops back out of a group's contents.
const LEAVE = Symbol("leave");

export const flat = (doc: Doc, max = Number.POSITIVE_INFINITY): string | null => {
  const finite = max !== Number.POSITIVE_INFINITY;
  let out = "";
  let depth = 0;
  // Top-level groups entered so far, and whether the current one has had a line.
  let tops = 0;
  let lined = true;
  const todo: (Doc | typeof LEAVE)[] = [doc];
  while (todo.length > 0) {
    const d = todo.pop()!;
    if (d === LEAVE) {
      depth--;
    } else if (typeof d === "string") {
      out += d;
      if (out.length > max) return null;
    } else if (Array.isArray(d)) {
      for (let i = d.length - 1; i >= 0; i--) todo.push(d[i]!);
    } else {
      const c = d as DocCommand;
      switch (c.type) {
        case "group":
          if (c.break) return null;
          if (depth === 0 && tops++ > 0) lined = false;
          depth++;
          todo.push(LEAVE, c.contents);
          break;
        case "indent":
          todo.push(c.contents);
          break;
        case "ifBreak":
          if (depth === 0 || (finite && !lined)) return null;
          todo.push(c.flatContents);
          break;
        case "line":
          if (c.hard || depth === 0) return null;
          lined = true;
          if (!c.soft) {
            out += " ";
            if (out.length > max) return null;
          }
          break;
        default: {
          // A command this doesn't know (one core adds later): leave it to `render`.
          const unknown: never = c;
          void unknown;
          return null;
        }
      }
    }
  }
  // A NaN or negative `max` takes nothing, not even "".
  if (!(out.length <= max)) return null;
  // `render` drops trailing spaces and tabs; so does this.
  let end = out.length;
  while (end > 0 && (out.charCodeAt(end - 1) === 32 || out.charCodeAt(end - 1) === 9)) end--;
  return end === out.length ? out : out.slice(0, end);
};
