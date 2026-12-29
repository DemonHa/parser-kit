// The oracle's digest normalisation (oracle.test.ts's digest check), kept apart
// so digest-normalise.test.ts can hold it to cases without a server.

// The printer folds spellings the digest keeps apart (INDEX and KEY, CHARSET and
// CHARACTER SET, …), and joins adjacent strings the digest keeps as `? ?`. Each
// rewrite below maps such a spelling to one form, on both digests, in the
// context where the printer folds it: never a global deletion, which would hide
// the dropped keyword the check exists to catch. Then `(`, `)`, `,`, `=` and `;`
// go. Every rewrite must fire on some statement (the digest test checks it).

export interface Rewrite {
  name: string;
  /** The tokens rewritten, or null when the rewrite doesn't apply. */
  apply: (tokens: readonly string[], pipes: boolean) => string[] | null;
}

/** A rewrite of each token `match` accepts, given its neighbours. */
const each =
  (match: (token: string, before: string | undefined, after: string | undefined, pipes: boolean) => string[] | null) =>
  (tokens: readonly string[], pipes: boolean): string[] | null => {
    let changed = false;
    const out: string[] = [];
    tokens.forEach((token, i) => {
      const replaced = match(token, out.at(-1), tokens[i + 1], pipes);
      if (replaced === null) out.push(token);
      else {
        changed = true;
        out.push(...replaced);
      }
    });
    return changed ? out : null;
  };

const ELEMENT_START = new Set(["(", ","]);
/** What SIGNED follows in a column type: the type's last word or `)`, or another number option. */
const AFTER_TYPE =
  /^(\)|UNSIGNED|ZEROFILL|SIGNED|TINYINT|SMALLINT|MIDDLEINT|INTEGER|INT8|DECIMAL|NUMERIC|FIXED|FLOAT4|FLOAT8|REAL|PRECISION|YEAR)$/;
const INDEX_TYPES = new Set(["BTREE", "HASH", "RTREE"]);

export const REWRITES: readonly Rewrite[] = [
  { name: "CHARSET is CHARACTER SET", apply: each((t) => (t === "CHARSET" ? ["CHARACTER", "SET"] : null)) },
  {
    // Only outside the element list's parentheses, where the table options are.
    name: "a table option's DEFAULT before CHARACTER SET or COLLATE",
    apply: (tokens) => {
      let depth = 0;
      let changed = false;
      const out = tokens.filter((t, i) => {
        if (t === "(") depth++;
        if (t === ")") depth--;
        const next = tokens[i + 1];
        const drop = t === "DEFAULT" && depth === 0 && (next === "CHARACTER" || next === "COLLATE");
        changed ||= drop;
        return !drop;
      });
      return changed ? out : null;
    },
  },

  {
    name: "INDEX is KEY in a table, after ALTER TABLE's ADD, or after UNIQUE, FULLTEXT, SPATIAL",
    // Not INDEX DIRECTORY, a table option, which a comma may lead too.
    apply: each((t, b, a) =>
      t === "INDEX" &&
      a !== "DIRECTORY" &&
      b !== undefined &&
      (ELEMENT_START.has(b) || ["UNIQUE", "FULLTEXT", "SPATIAL", "ADD"].includes(b))
        ? ["KEY"]
        : null,
    ),
  },
  {
    name: "FULLTEXT and SPATIAL are FULLTEXT KEY and SPATIAL KEY",
    apply: each((t, _b, a) =>
      (t === "FULLTEXT" || t === "SPATIAL") && a !== "KEY" && a !== "INDEX" ? [t, "KEY"] : null,
    ),
  },
  {
    name: "UNIQUE is UNIQUE KEY",
    apply: each((t, _b, a) => (t === "UNIQUE" && a !== "KEY" && a !== "INDEX" ? ["UNIQUE", "KEY"] : null)),
  },
  {
    name: "a column's KEY is PRIMARY KEY",
    apply: each((t, b) =>
      t === "KEY" &&
      b !== undefined &&
      !ELEMENT_START.has(b) &&
      !["PRIMARY", "UNIQUE", "FULLTEXT", "SPATIAL", "FOREIGN", "BY", "LINEAR"].includes(b)
        ? ["PRIMARY", "KEY"]
        : null,
    ),
  },
  { name: "STORAGE ENGINE is ENGINE", apply: each((t, _b, a) => (t === "STORAGE" && a === "ENGINE" ? [] : null)) },
  {
    name: "SIGNED changes nothing after a type",
    apply: each((t, b) => (t === "SIGNED" && b !== undefined && AFTER_TYPE.test(b) ? [] : null)),
  },
  {
    name: "a generated column's AS is GENERATED ALWAYS AS",
    apply: each((t, b, a) => (t === "AS" && a === "(" && b !== "ALWAYS" ? ["GENERATED", "ALWAYS", "AS"] : null)),
  },
  {
    name: "an index's TYPE is USING",
    apply: each((t, _b, a) => (t === "TYPE" && a !== undefined && INDEX_TYPES.has(a) ? ["USING"] : null)),
  },
  { name: "TABLE_CHECKSUM is CHECKSUM", apply: each((t) => (t === "TABLE_CHECKSUM" ? ["CHECKSUM"] : null)) },
  { name: "&& is AND", apply: each((t) => (t === "&&" ? ["AND"] : null)) },
  {
    name: "|| is OR outside PIPES_AS_CONCAT",
    apply: each((t, _b, _a, pipes) => (t === "||" && !pipes ? ["OR"] : null)),
  },
  { name: "the MOD operator is %", apply: each((t, _b, a) => (t === "MOD" && a !== "(" ? ["%"] : null)) },
  { name: "RLIKE is REGEXP", apply: each((t) => (t === "RLIKE" ? ["REGEXP"] : null)) },
  {
    // The tree keeps the name, not whether it was written as a string; the execution check sees the set.
    name: "a character set or collation is a name, written as a string or not",
    apply: (tokens) => {
      let changed = false;
      const out = tokens.map((t, i) => {
        let k = i - 1;
        if (tokens[k] === "=") k--;
        const after =
          (tokens[k] === "SET" && tokens[k - 1] === "CHARACTER") || tokens[k] === "COLLATE" || tokens[k] === "NAMES";
        // DEFAULT is no set's name (`SET NAMES DEFAULT`).
        if (!after || t === "DEFAULT" || !(t === "?" || t.startsWith("`") || /^\w+$/.test(t))) return t;
        changed = true;
        return "<charset>";
      });
      return changed ? out : null;
    },
  },

  {
    // The digest prints the USER keyword (ALTER USER's, CREATE USER's) as SYSTEM_USER, its lexer's token, and
    // so a bare account named `user` too, where the printer backticks the name: `` `user` `` digests as USER.
    // Not before `(`: SYSTEM_USER() and USER() are different functions.
    name: "USER, the keyword or a bare name, digests as SYSTEM_USER",
    apply: each((t, _b, a) => (t === "SYSTEM_USER" && a !== "(" ? ["USER"] : null)),
  },
  {
    // MySQL compares column and index names without case; the digest prints a bare name that is a
    // keyword as that keyword, and a backticked one with its backticks.
    name: "a name is the same backticked or not, in any case",
    apply: each((t) => (t.startsWith("`") ? [t.slice(1, -1).replace(/``/g, "`").toUpperCase()] : null)),
  },
  {
    // A `?` right after `?` or after a folded list's `...` is a string joined to the one before it: a
    // separate value would need a comma (JSON_TABLE's `'$' '[*]'` after `'[]',` digests `?, ... ?`).
    name: "adjacent strings are one string",
    apply: (tokens) => {
      const out = tokens.filter((t, i) => !(t === "?" && (tokens[i - 1] === "?" || tokens[i - 1] === "...")));
      return out.length === tokens.length ? null : out;
    },
  },
  {
    // The digest backticks a plain `@@` name itself (`@@sql_mode` is `` @@`sql_mode` ``) but prints a
    // bare keyword-named one as the keyword (`@@timestamp` is `@@TIMESTAMP`), and the printer prints a
    // plain name bare: a backticked `@@` name is its bare name, in upper case (one token: `tokenise`
    // keeps `@@` on it).
    name: "a backticked @@ name is the bare name",
    apply: each((t) => {
      const m = /^@@`((?:[^`]|``)*)`$/.exec(t);
      return m === null ? null : [`@@${m[1]!.replace(/``/g, "`").toUpperCase()}`];
    }),
  },
  {
    // The digest prints `@x`, `@'x'` and `@"x"` as `@?`, but keeps a backticked user variable as written.
    name: "a backticked user variable is @?",
    apply: each((t) => (/^@`(?:[^`]|``)*`$/.test(t) ? ["@?"] : null)),
  },
  {
    // The digest folds a list of literals to `(...)`, but keeps `( ? )` for a parenthesised literal, and
    // adjacent strings break its list pattern (`( ? ? )`, `( ?, ... ? )`). A group holding only literals
    // is one literal, innermost first: so `(1, (2))` meets `(1, 2)`, and a list meets its joined form.
    // What this gives up (`DEFAULT (1)` against `DEFAULT 1`) the execution check sees.
    name: "a group of literals is one literal",
    apply: (tokens) => {
      let current = [...tokens];
      let changed = false;
      for (;;) {
        const out: string[] = [];
        let folded = false;
        for (let i = 0; i < current.length; i++) {
          if (current[i] === "(") {
            let j = i + 1;
            while (j < current.length && ["?", ",", "..."].includes(current[j]!)) j++;
            if (current[j] === ")" && j > i + 1) {
              out.push("?");
              folded = true;
              i = j;
              continue;
            }
          }
          out.push(current[i] === "..." ? "?" : current[i]!);
          if (current[i] === "...") folded = true;
        }
        if (!folded) break;
        changed = true;
        current = out;
      }
      return changed ? current : null;
    },
  },
];

/** A digest's tokens: words, names, `?`, `...` and each parenthesis and comma on its own. */
const tokenise = (digest: string): string[] => digest.match(/`(?:[^`]|``)*`|\.\.\.|[(),]|[^\s(),]+/g) ?? [];

/** The rewrites that changed some digest in this run. */
export const FIRED = new Set<string>();

/** A digest as the check compares it: the rewrites applied in order, then the punctuation dropped. */
export const normaliseDigest = (digest: string, pipes: boolean): string => {
  let tokens = tokenise(digest);
  for (const rewrite of REWRITES) {
    const out = rewrite.apply(tokens, pipes);
    if (out !== null) {
      FIRED.add(rewrite.name);
      tokens = out;
    }
  }
  return tokens.filter((t) => !["(", ")", ",", "=", ";", ""].includes(t)).join(" ");
};
