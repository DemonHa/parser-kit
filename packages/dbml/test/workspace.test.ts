import { ParseError } from "@parser-kit/core";
import { describe, expect, it } from "vitest";
import { dbml, type WorkspaceHost } from "../src/index";

// Loading a workspace: an entry file and every file its imports reach, read
// through a host. These tests use in-memory hosts.

const host = (files: Record<string, string>, reads: string[] = []): WorkspaceHost => ({
  read: (path) => {
    reads.push(path);
    return Object.hasOwn(files, path) ? files[path] : undefined;
  },
});
const paths = (files: Record<string, string>, entry = "/main.dbml") =>
  dbml.parseWorkspace(entry, host(files)).files.map((file) => file.path);
const errorsOf = (files: Record<string, string>, entry = "/main.dbml") =>
  dbml
    .diagnoseWorkspace(entry, host(files))
    .errors.map(({ path, error }) => `${path} ${error.msg} @${error.start.row}:${error.start.col}`);

describe("Loading a workspace", () => {
  it("loads the entry and every file it reaches, each once, breadth first", () => {
    const files = {
      "/main.dbml": "use * from './a'\nuse { table b } from './b'\nTable m {\n  id int\n}",
      "/a.dbml": "use * from './c'\nTable a {\n  id int\n}",
      "/b.dbml": "use * from './c'\nTable b {\n  id int\n}",
      "/c.dbml": "Table c {\n  id int\n}",
    };
    const reads: string[] = [];
    const workspace = dbml.parseWorkspace("/main.dbml", host(files, reads));
    expect(workspace.type).toBe("workspace");
    expect(workspace.entry).toBe("/main.dbml");
    expect(workspace.files.map((file) => file.path)).toEqual(["/main.dbml", "/a.dbml", "/b.dbml", "/c.dbml"]);
    expect(reads).toEqual(["/main.dbml", "/a.dbml", "/b.dbml", "/c.dbml"]);
    expect(workspace.files[0]!.document).toEqual(dbml.parse(files["/main.dbml"]));
    expect(workspace.files[0]!.imports.map(({ use, path, found }) => [use.path.value, path, found])).toEqual([
      ["./a", "/a.dbml", true],
      ["./b", "/b.dbml", true],
    ]);
  });

  it("follows reuse and loads every reachable file, whatever use makes visible", () => {
    expect(
      paths({
        "/main.dbml": "use * from './index'",
        "/index.dbml": "reuse * from './users'\nuse * from './private'",
        "/users.dbml": "Table users {\n  id int\n}",
        "/private.dbml": "Table secrets {\n  id int\n}",
      }),
    ).toEqual(["/main.dbml", "/index.dbml", "/users.dbml", "/private.dbml"]);
  });

  it("handles import cycles and a file importing itself", () => {
    expect(
      paths({
        "/main.dbml": "use * from './a'\nuse * from './main'",
        "/a.dbml": "use * from './main'\nTable a {\n  id int\n}",
      }),
    ).toEqual(["/main.dbml", "/a.dbml"]);
  });

  it("loads a file with no imports, and one only of front matter", () => {
    expect(paths({ "/main.dbml": "Table t {\n  id int\n}" })).toEqual(["/main.dbml"]);
    expect(
      dbml.parseWorkspace("/main.dbml", host({ "/main.dbml": "---\nk: v\n---\n" })).files[0]!.document.frontMatter,
    ).toBeDefined();
  });

  it("resolves paths as @dbml/core does: relative to the importer, .dbml added unless present", () => {
    const resolved = (importer: string, specifier: string) => {
      let seen = "";
      dbml.diagnoseWorkspace(importer, {
        read: (path) => {
          if (path === importer) return `use * from '${specifier}'`;
          seen = path;
          return "";
        },
      });
      return seen;
    };
    expect(resolved("/main.dbml", "./lib")).toBe("/lib.dbml");
    expect(resolved("/main.dbml", "./lib.dbml")).toBe("/lib.dbml");
    expect(resolved("/main.dbml", "lib")).toBe("/lib.dbml");
    expect(resolved("/main.dbml", "./lib.txt")).toBe("/lib.txt.dbml");
    expect(resolved("/main.dbml", "./lib.DBML")).toBe("/lib.DBML.dbml");
    expect(resolved("/a/b/main.dbml", "../lib")).toBe("/a/lib.dbml");
    expect(resolved("/a/main.dbml", "./b/../c/./lib")).toBe("/a/c/lib.dbml");
    expect(resolved("/main.dbml", "../../lib")).toBe("/lib.dbml");
    expect(resolved("main.dbml", "./lib")).toBe("lib.dbml");
    expect(resolved("dir/main.dbml", "../../lib")).toBe("lib.dbml");
  });

  it("doesn't resolve a use path that starts at the root, as @dbml/core doesn't", () => {
    const reads: string[] = [];
    const files = { "/a/main.dbml": "use * from '/lib'\nuse * from '/lib.dbml'", "/lib.dbml": "" };
    const { workspace, errors } = dbml.diagnoseWorkspace("/a/main.dbml", host(files, reads));
    expect(reads).toEqual(["/a/main.dbml"]);
    expect(workspace.files[0]!.imports.map(({ path, found }) => [path, found])).toEqual([
      [null, false],
      [null, false],
    ]);
    expect(errors.map(({ path, error }) => `${path} ${error.msg} @${error.start.row}:${error.start.col}`)).toEqual([
      '/a/main.dbml Cannot resolve "/lib" from "/a/main.dbml" @1:11',
      '/a/main.dbml Cannot resolve "/lib.dbml" from "/a/main.dbml" @2:11',
    ]);
  });

  it("normalizes the entry path as @dbml/core does: . and .. applied, never above the root, no .dbml added", () => {
    const reads: string[] = [];
    const files = { "/schema.txt": "use * from './x'", "/x.dbml": "" };
    const workspace = dbml.parseWorkspace("/schema.txt", host(files, reads));
    expect(workspace.entry).toBe("/schema.txt");
    expect(workspace.files.map((file) => file.path)).toEqual(["/schema.txt", "/x.dbml"]);
    expect(reads).toEqual(["/schema.txt", "/x.dbml"]);
    expect(errorsOf({ "/main.dbml": "" }, "/main")).toEqual(['/main Cannot find the entry file "/main" @1:0']);
    const nested = { "/a/main.dbml": "use * from '../x'", "/x.dbml": "" };
    expect(paths(nested, "/a/./b/../main.dbml")).toEqual(["/a/main.dbml", "/x.dbml"]);
    expect(paths({ "/main.dbml": "" }, "/../../main.dbml")).toEqual(["/main.dbml"]);
    expect(paths({ "main.dbml": "use * from '../x'", "x.dbml": "" }, "./sub/../main.dbml")).toEqual([
      "main.dbml",
      "x.dbml",
    ]);
  });

  it("doesn't resolve a use path that starts at a drive or with a backslash, as @dbml/core doesn't", () => {
    const specifiers = ["C:\\\\x", "C:/x", "c:/x", "\\\\x", "\\\\\\\\srv\\\\x"];
    const text = specifiers.map((specifier) => `use * from '${specifier}'`).join("\n");
    const { workspace } = dbml.diagnoseWorkspace("/main.dbml", host({ "/main.dbml": text }));
    expect(workspace.files[0]!.imports.map((link) => [link.use.path.value, link.path])).toEqual([
      ["C:\\x", null],
      ["C:/x", null],
      ["c:/x", null],
      ["\\x", null],
      ["\\\\srv\\x", null],
    ]);
    // Without a separator after the colon the path is relative, and so is one that starts with //.
    const relative = "use * from 'C:x'\nuse * from '1:/x'\nuse * from '//./y'";
    const loaded = dbml.diagnoseWorkspace("/main.dbml", host({ "/main.dbml": relative }));
    expect(loaded.workspace.files[0]!.imports.map((link) => link.path)).toEqual(["/C:x.dbml", "/1:/x.dbml", "/y.dbml"]);
  });

  it("reads a backslash as a separator, in a use path and in the entry, as @dbml/core does", () => {
    const files = {
      "/main.dbml": "use * from 'sub\\\\x'\nuse * from '.\\\\sub\\\\..\\\\y'",
      "/sub/x.dbml": "use * from '..\\\\z'",
      "/y.dbml": "",
      "/z.dbml": "",
    };
    expect(paths(files)).toEqual(["/main.dbml", "/sub/x.dbml", "/y.dbml", "/z.dbml"]);
    expect(paths({ "/a/main.dbml": "use * from './x'", "/a/x.dbml": "" }, "\\a\\main.dbml")).toEqual([
      "/a/main.dbml",
      "/a/x.dbml",
    ]);
  });

  it("doesn't resolve an empty use path, and doesn't ask the host for it", () => {
    const reads: string[] = [];
    const { workspace, errors } = dbml.diagnoseWorkspace("/main.dbml", host({ "/main.dbml": "use * from ''" }, reads));
    expect(reads).toEqual(["/main.dbml"]);
    expect(workspace.files[0]!.imports.map((link) => link.path)).toEqual([null]);
    expect(errors.map(({ error }) => error.msg)).toEqual(['Cannot resolve "" from "/main.dbml"']);
  });

  it("passes the entry to a host's own resolvePath as given, and lets it refuse a path", () => {
    const reads: string[] = [];
    const { errors } = dbml.diagnoseWorkspace("C:\\db\\main", {
      read: (path) => {
        reads.push(path);
        return path === "C:\\db\\main" ? "use * from 'a'\nuse * from 'b'" : "";
      },
      resolvePath: (importer, specifier) => (specifier === "a" ? `${importer}+a` : undefined),
    });
    expect(reads).toEqual(["C:\\db\\main", "C:\\db\\main+a"]);
    expect(errors.map(({ error }) => error.msg)).toEqual(['Cannot resolve "b" from "C:\\db\\main"']);
  });

  it("takes the host's own resolvePath", () => {
    const reads: string[] = [];
    dbml.parseWorkspace("main", {
      read: (path) => {
        reads.push(path);
        return path === "main" ? "use * from 'shared'" : "";
      },
      resolvePath: (importer, specifier) => `${importer}->${specifier}`,
    });
    expect(reads).toEqual(["main", "main->shared"]);
  });
});

describe("Workspace errors", () => {
  it("reports a missing import in the importing file, at its path", () => {
    expect(errorsOf({ "/main.dbml": "Table m {\n  id int\n}\nuse * from './gone'" })).toEqual([
      '/main.dbml Cannot find "./gone" (resolved to "/gone.dbml") @4:11',
    ]);
    const { workspace } = dbml.diagnoseWorkspace("/main.dbml", host({ "/main.dbml": "use * from './gone'" }));
    expect(workspace.files[0]!.imports[0]!.found).toBe(false);
  });

  it("reports a missing entry file", () => {
    const { workspace, errors } = dbml.diagnoseWorkspace("/main.dbml", host({}));
    expect(workspace).toEqual({ type: "workspace", entry: "/main.dbml", files: [] });
    expect(errors.map(({ path, error }) => [path, error.msg, error.start, error.end])).toEqual([
      ["/main.dbml", 'Cannot find the entry file "/main.dbml"', { row: 1, col: 0 }, { row: 1, col: 0 }],
    ]);
  });

  it("reports each file's errors in it, files in load order, each file's in source order", () => {
    expect(
      errorsOf({
        "/main.dbml": "use * from './a'\nTable m {\n  id\n}\nuse * from './gone'\nTable n {\n  x\n}",
        "/a.dbml": "Table a {\n  id\n}",
      }),
    ).toEqual([
      "/main.dbml Expected a column type but found a new line @3:4",
      '/main.dbml Cannot find "./gone" (resolved to "/gone.dbml") @5:11',
      "/main.dbml Expected a column type but found a new line @7:3",
      "/a.dbml Expected a column type but found a new line @2:4",
    ]);
  });

  it("parseWorkspace throws diagnoseWorkspace's first error, a ParseError", () => {
    const files = { "/main.dbml": "use * from './a'\nTable m {\n  id int\n}", "/a.dbml": "Table a {\n  id\n}" };
    const first = dbml.diagnoseWorkspace("/main.dbml", host(files)).errors[0]!.error;
    expect(() => dbml.parseWorkspace("/main.dbml", host(files))).toThrow(first);
    expect(first).toBeInstanceOf(ParseError);
    expect(() => dbml.parseWorkspace("/main.dbml", host({}))).toThrow('Cannot find the entry file "/main.dbml"');
  });

  it("keeps what it read of a file with errors and loads its imports", () => {
    const { workspace } = dbml.diagnoseWorkspace(
      "/main.dbml",
      host({ "/main.dbml": "Table m {\n  id\n}\nuse * from './a'", "/a.dbml": "Table a {\n  id int\n}" }),
    );
    expect(workspace.files.map((file) => [file.path, file.document.elements.length])).toEqual([
      ["/main.dbml", 2],
      ["/a.dbml", 1],
    ]);
  });

  it("passes an error the host throws through", () => {
    const failing: WorkspaceHost = {
      read: () => {
        throw new Error("disk on fire");
      },
    };
    expect(() => dbml.diagnoseWorkspace("/main.dbml", failing)).toThrow("disk on fire");
  });

  it("throws a TypeError naming the async API when a sync read returns a promise", async () => {
    // An untyped caller's async `read` passed to the sync API.
    const asyncRead = { read: async () => "Table a {\n  id int\n}" } as unknown as WorkspaceHost;
    const message =
      'The host\'s read("/main.dbml") returned a promise: use dbml.parseWorkspaceAsync or dbml.diagnoseWorkspaceAsync';
    for (const load of [dbml.parseWorkspace, dbml.diagnoseWorkspace]) {
      expect(() => load("/main.dbml", asyncRead)).toThrow(new TypeError(message));
    }
    // A read that rejects leaves no unhandled rejection behind.
    const rejected: unknown[] = [];
    const onRejection = (reason: unknown) => rejected.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const failing = { read: () => Promise.reject(new Error("offline")) } as unknown as WorkspaceHost;
      expect(() => dbml.diagnoseWorkspace("/main.dbml", failing)).toThrow(new TypeError(message));
      await new Promise((done) => setTimeout(done, 10));
    } finally {
      process.off("unhandledRejection", onRejection);
    }
    expect(rejected).toEqual([]);
  });

  it("throws a TypeError when a read returns something other than a string or undefined", async () => {
    for (const value of [null, 42, new Uint8Array([65])]) {
      const odd = { read: () => value } as unknown as WorkspaceHost;
      const message = `The host's read("/main.dbml") returned ${value === null ? "null" : typeof value}, not a string or undefined`;
      expect(() => dbml.diagnoseWorkspace("/main.dbml", odd)).toThrow(new TypeError(message));
      await expect(dbml.diagnoseWorkspaceAsync("/main.dbml", { read: async () => value as never })).rejects.toThrow(
        new TypeError(message),
      );
    }
  });
});

describe("Async workspaces", () => {
  const files = {
    "/main.dbml": "use * from './a'\nTable m {\n  id int\n}",
    "/a.dbml": "use * from './main'\nTable a {\n  id\n}",
  };

  it("matches the sync API, with sync or async reads", async () => {
    const sync = dbml.diagnoseWorkspace("/main.dbml", host(files));
    const asyncRead = { read: async (path: string) => host(files).read(path) };
    expect(await dbml.diagnoseWorkspaceAsync("/main.dbml", asyncRead)).toEqual(sync);
    expect(await dbml.diagnoseWorkspaceAsync("/main.dbml", host(files))).toEqual(sync);
    await expect(dbml.parseWorkspaceAsync("/main.dbml", asyncRead)).rejects.toThrow(sync.errors[0]!.error);
    const clean = { "/main.dbml": "use * from './a'", "/a.dbml": "Table a {\n  id int\n}" };
    expect(
      await dbml.parseWorkspaceAsync("/main.dbml", { read: async (path) => clean[path as keyof typeof clean] }),
    ).toEqual(dbml.parseWorkspace("/main.dbml", host(clean)));
  });

  it("passes a rejected read through", async () => {
    await expect(
      dbml.diagnoseWorkspaceAsync("/main.dbml", { read: () => Promise.reject(new Error("offline")) }),
    ).rejects.toThrow("offline");
  });
});
