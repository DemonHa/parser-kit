import { describe, expect, it } from "vitest";
import { normalise } from "./normalise";

const ds6 = 'datasource db {\n  provider = "sqlite"\n}\nmodel A {\n  id Int @id\n}\n';
const ds7 = 'datasource db {\n  provider = "sqlite"\n  url      = env("DATABASE_URL")\n  directUrl = env("D")\n}\n';

describe("normalise", () => {
  it("blanks the url lines of a datasource for 7, keeping the lines", () => {
    const n = normalise(ds7, "7");
    expect(n.text).toBe('datasource db {\n  provider = "sqlite"\n\n\n}\n');
    expect(n.line(3)).toBe(3);
  });

  it("leaves a url line outside a datasource alone", () => {
    const text = 'generator c {\n  url = "x"\n}\n';
    expect(normalise(text, "7").text).toBe(text);
  });

  it("inserts a url after the datasource's { line for 6, and maps later lines back", () => {
    const n = normalise(ds6, "6");
    expect(n.text).toBe(
      'datasource db {\n  url = env("DATABASE_URL")\n  provider = "sqlite"\n}\nmodel A {\n  id Int @id\n}\n',
    );
    expect(n.line(1)).toBe(1);
    expect(n.line(2)).toBe(1); // the inserted line maps to the { line
    expect(n.line(3)).toBe(2);
    expect(n.line(6)).toBe(5);
  });

  it("inserts nothing for 6 when the datasource has a url", () => {
    const n = normalise(ds7, "6");
    expect(n.text).toBe(ds7);
    expect(n.line(4)).toBe(4);
  });

  it("changes nothing without a datasource", () => {
    const text = "model A {\n  id Int @id\n}\n";
    expect(normalise(text, "6").text).toBe(text);
    expect(normalise(text, "7").text).toBe(text);
  });

  it("maps lines past two inserted urls for 6", () => {
    const n = normalise(`${ds6}datasource b {\n  provider = "mysql"\n}\n`, "6");
    // Original: 1-3 the first block, 4-6 the model, 7-9 the second block. Inserted: output lines 2 and 9.
    expect(n.text.split("\n")[1]).toBe('  url = env("DATABASE_URL")');
    expect(n.text.split("\n")[8]).toBe('  url = env("DATABASE_URL")');
    expect([1, 2, 3, 7, 8, 9, 10, 11].map((line) => n.line(line))).toEqual([1, 1, 2, 6, 7, 7, 8, 9]);
  });

  it("keeps CRLF line ends", () => {
    const n = normalise('datasource db {\r\n  provider = "sqlite"\r\n}\r\n', "6");
    expect(n.text).toBe('datasource db {\r\n  url = env("DATABASE_URL")\r\n  provider = "sqlite"\r\n}\r\n');
  });
});
