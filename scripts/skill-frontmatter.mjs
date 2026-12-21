// Reads the YAML frontmatter of the plugin's SKILL.md files and of changeset
// files. It accepts only the subset those files use, so the repo needs no YAML
// dependency: `key: value` lines with plain or quoted scalar values, and one
// level of nesting for a map such as `metadata:`. Anything else (lists, block
// scalars, anchors, deeper nesting) is an error rather than a silent misread.
//
// Shared by `scripts/sync-skill-versions.mjs` and the tests in `test/skills/`,
// so the two can't disagree about what a file says. Plain `.mjs` because the
// release script runs on Node without a TypeScript loader.

/**
 * Splits `text` into its frontmatter block and the body after it.
 * @param {string} text
 * @returns {{ frontmatter: string, body: string, bodyStart: number }}
 */
export function splitFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error("no frontmatter: the file must start with a --- line and close it with another");
  return { frontmatter: match[1], body: text.slice(match[0].length), bodyStart: match[0].length };
}

const NON_STRING =
  /^(?:~|null|true|false|yes|no|on|off|[-+]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|0x[0-9a-f_]+|0o[0-7_]+|0b[01_]+|[-+]?\.inf|\.nan)$/i;

/** @param {string} raw */
function scalar(raw) {
  const value = raw.trim();
  if (value === "") throw new Error("empty value");
  if (value.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(value)) throw new Error(`malformed double-quoted value: ${value}`);
    return JSON.parse(value);
  }
  if (value.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(value)) throw new Error(`malformed single-quoted value: ${value}`);
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[[{>|&*!%@`#]/.test(value) || /: |\s#/.test(value)) {
    throw new Error(`unsupported YAML in value (quote it): ${value}`);
  }
  // A plain scalar YAML reads as something other than this string (a boolean,
  // null or number; `1.10` is the number 1.1) must be quoted, so every loader
  // sees the same string the tests check.
  if (NON_STRING.test(value)) throw new Error(`YAML reads ${value} as a non-string: quote it`);
  return value;
}

/** @param {string} raw */
function key(raw) {
  const k = raw.trim();
  if (k.startsWith('"') || k.startsWith("'")) return String(scalar(k));
  if (!/^[A-Za-z0-9_@/.-]+$/.test(k)) throw new Error(`unsupported key: ${k}`);
  return k;
}

/**
 * Parses frontmatter text (without the --- fences) into an object. Values are
 * strings, or for a nested map, an object of strings.
 * @param {string} frontmatter
 * @returns {Record<string, string | Record<string, string>>}
 */
export function parseFrontmatter(frontmatter) {
  /** @type {Record<string, string | Record<string, string>>} */
  const data = {};
  /** @type {Record<string, string> | null} */
  let map = null;
  const lines = frontmatter.split(/\r?\n/);
  lines.forEach((line, index) => {
    const where = `frontmatter line ${index + 1}`;
    if (line.trim() === "" || /^\s*#/.test(line)) return;
    const nested = /^( +)(\S.*)$/.exec(line);
    const text = nested ? nested[2] : line;
    const colon = splitKey(text);
    if (!colon) throw new Error(`${where}: expected "key: value", got ${JSON.stringify(line)}`);
    const [rawKey, rawValue] = colon;
    try {
      if (nested) {
        if (!map) throw new Error("indented line outside a map");
        const k = key(rawKey);
        if (k in map) throw new Error(`duplicate key ${k}`);
        map[k] = scalar(rawValue);
        return;
      }
      const k = key(rawKey);
      if (k in data) throw new Error(`duplicate key ${k}`);
      if (rawValue.trim() === "") {
        map = {};
        data[k] = map;
      } else {
        map = null;
        data[k] = scalar(rawValue);
      }
    } catch (error) {
      throw new Error(`${where}: ${/** @type {Error} */ (error).message}`);
    }
  });
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === "object" && Object.keys(v).length === 0) throw new Error(`frontmatter: map ${k} is empty`);
  }
  return data;
}

/**
 * Splits `key: value` at the colon that ends the key, allowing a quoted key
 * that itself contains a colon.
 * @param {string} text
 * @returns {[string, string] | null}
 */
function splitKey(text) {
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(?:\s|$)/.exec(text);
  if (quoted) return [quoted[1], text.slice(quoted[0].length)];
  const plain = /^([^:\s][^:]*?)\s*:(?:\s|$)/.exec(text);
  if (plain) return [plain[1], text.slice(plain[0].length)];
  return null;
}

/**
 * Reads a file's frontmatter.
 * @param {string} text
 */
export function readFrontmatter(text) {
  return parseFrontmatter(splitFrontmatter(text).frontmatter);
}

/**
 * The packages a changeset file bumps, with their bump types.
 * @param {string} text the changeset's Markdown
 * @returns {Record<string, string>}
 */
export function changesetPackages(text) {
  const data = readFrontmatter(text);
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, bump] of Object.entries(data)) {
    if (typeof bump !== "string" || !["major", "minor", "patch", "none"].includes(bump)) {
      throw new Error(`changeset: ${name} has bump ${JSON.stringify(bump)}`);
    }
    out[name] = bump;
  }
  return out;
}

/**
 * Returns `text` with one key of a frontmatter map set to `value`. Only that
 * line changes, so the rest of the file, comments and quoting included, stays
 * byte for byte.
 * @param {string} text the whole file
 * @param {string} mapKey e.g. "metadata"
 * @param {string} entryKey e.g. "package-version"
 * @param {string} value
 */
export function setMapEntry(text, mapKey, entryKey, value) {
  const { frontmatter } = splitFrontmatter(text);
  const data = parseFrontmatter(frontmatter);
  const map = data[mapKey];
  if (typeof map !== "object" || !(entryKey in map)) throw new Error(`frontmatter has no ${mapKey}.${entryKey}`);
  const lines = frontmatter.split("\n");
  let inMap = false;
  let done = false;
  const updated = lines.map((line) => {
    if (/^\S/.test(line)) inMap = line.replace(/\s*:.*$/, "") === mapKey;
    const entry = /^( +)([^:]+?)(\s*:\s*)(.*?)(\r?)$/.exec(line);
    if (!done && inMap && entry && key(entry[2]) === entryKey) {
      done = true;
      return `${entry[1]}${entry[2]}${entry[3]}${JSON.stringify(value)}${entry[5]}`;
    }
    return line;
  });
  const start = text.indexOf(frontmatter);
  return text.slice(0, start) + updated.join("\n") + text.slice(start + frontmatter.length);
}
