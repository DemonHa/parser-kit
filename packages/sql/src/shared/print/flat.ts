// One-line output without the general renderer: what `render` gives, at any
// width, for a doc this takes. Inside a group every `line` is a space, every
// soft line nothing and every `ifBreak` its flat branch. Where `render` could
// print something else, this returns null and leaves the doc to `render`:
// - where `render` would break: a hard line, a group built to break, or a line
//   or `ifBreak` outside every group, which `render` lays out broken;
// - once its output, trailing spaces included, is longer than `max`;
// - on an `ifBreak` before the first line of a top-level group other than the
//   first. At a finite width `render` lays a top-level group flat when `fits`
//   says so, and `fits` measures the group flat, then the text after it up to
//   the next group's first line, read in that group's broken mode, where only
//   an `ifBreak` (taking its broken branch) prints differently. Without one,
//   what it measures is a prefix of this output, so every top-level group fits
//   and `render` prints this output. (At width Infinity `render` measures
//   nothing; such a doc goes to `render` all the same, which keeps this short.)
import type { Doc, DocCommand } from "@parser-kit/core/print";

// Pops back out of a group's contents.
const LEAVE = Symbol("leave");

export const flat = (doc: Doc, max = Number.POSITIVE_INFINITY): string | null => {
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
      if ((out += d).length > max) return null;
    } else if (Array.isArray(d)) {
      for (let i = d.length - 1; i >= 0; i--) todo.push(d[i]!);
    } else {
      const c = d as DocCommand;
      switch (c.type) {
        case "group":
          if (c.break) return null;
          if (!depth++ && tops++) lined = false;
          todo.push(LEAVE, c.contents);
          break;
        case "indent":
          todo.push(c.contents);
          break;
        case "ifBreak":
          if (!depth || !lined) return null;
          todo.push(c.flatContents);
          break;
        case "line":
          if (c.hard || !depth) return null;
          lined = true;
          if (!c.soft) out += " ";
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
  // `render` drops trailing spaces and tabs; so does this. A NaN or negative
  // `max` takes nothing, not even "".
  return out.length <= max ? out.replace(/[ \t]+$/, "") : null;
};
