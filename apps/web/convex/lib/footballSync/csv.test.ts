/**
 * NEO-771 (S3): the streaming CSV reader, against hand-written inputs and the
 * synthetic nflverse fixtures (`__fixtures__/`, headers byte-exact copies of
 * the real files).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createCsvParser, csvDate, csvInt, csvMatch, csvText, parseCsv } from "./csv";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

/** Feeds `text` in pieces of `size` characters and collects the records. */
function parseInPieces<C extends string>(text: string, columns: readonly C[], size: number) {
  const records: Record<C, string>[] = [];
  const parser = createCsvParser(columns, (r) => {
    records.push({ ...r });
  });
  for (let i = 0; i < text.length; i += size) {
    if (!parser.push(text.slice(i, i + size))) break;
  }
  return { outcome: parser.end(), records };
}

describe("parseCsv: quoting", () => {
  test("a quoted field keeps its commas, and a doubled quote is one quote", () => {
    const r = parseCsv('a,b,c\n1,"x, y","say ""hi"""\n', ["a", "b", "c"]);
    expect(r).toEqual({ ok: true, records: [{ a: "1", b: "x, y", c: 'say "hi"' }] });
  });

  test("a quoted field may hold line breaks, CRLF included, kept as written", () => {
    const r = parseCsv('a,b\r\n"one\r\ntwo","x\ny"\r\n2,z\r\n', ["a", "b"]);
    expect(r).toEqual({
      ok: true,
      records: [
        { a: "one\r\ntwo", b: "x\ny" },
        { a: "2", b: "z" },
      ],
    });
  });

  test("an empty quoted field is the empty string", () => {
    expect(parseCsv('a,b,c\n"",,""\n', ["a", "b", "c"])).toEqual({
      ok: true,
      records: [{ a: "", b: "", c: "" }],
    });
  });

  test("a quote in the middle of an unquoted field is a literal character", () => {
    expect(parseCsv('a,b\nsix 6",x\n', ["a", "b"])).toEqual({
      ok: true,
      records: [{ a: 'six 6"', b: "x" }],
    });
  });

  test("text after a closing quote fails the file", () => {
    const r = parseCsv('a,b\n"x"y,1\n', ["a", "b"]);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/line 2 .*after a closing quote/) });
  });

  test("a quote that never closes fails the file instead of swallowing the rest", () => {
    const r = parseCsv('a,b\n1,"open\n2,3\n', ["a", "b"]);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/line 2 opens a quote that never closes/) });
  });
});

describe("parseCsv: lines", () => {
  test("CRLF, LF and a lone CR all end a row; blank lines are skipped", () => {
    const r = parseCsv("a,b\r\n1,2\n\n3,4\r5,6\r\n\r\n", ["a", "b"]);
    expect(r.ok && r.records.map((x) => x.a)).toEqual(["1", "3", "5"]);
  });

  test("the last row is read when the file does not end on a line break", () => {
    expect(parseCsv("a,b\n1,2", ["a", "b"])).toEqual({ ok: true, records: [{ a: "1", b: "2" }] });
    expect(parseCsv('a,b\n1,"2"', ["a", "b"])).toEqual({ ok: true, records: [{ a: "1", b: "2" }] });
  });

  test("a leading UTF-8 BOM is not part of the first column's name", () => {
    expect(parseCsv("﻿a,b\n1,2\n", ["a"])).toEqual({ ok: true, records: [{ a: "1" }] });
  });

  test("a header with no rows is zero rows; an empty body has no header and fails", () => {
    expect(parseCsv("a,b\n", ["a"])).toEqual({ ok: true, records: [] });
    expect(parseCsv("", ["a"])).toEqual({ ok: false, error: expect.stringMatching(/no header/) });
  });

  test("the row count is the data rows read", () => {
    const parser = createCsvParser(["a"], () => undefined);
    parser.push("a\n1\n2\n\n3\n");
    expect(parser.end()).toEqual({ ok: true, rows: 3 });
  });
});

describe("parseCsv: columns by header name", () => {
  test("only the requested columns are kept, whatever their position", () => {
    const r = parseCsv("z,b,a,y\n9,2,1,8\n", ["a", "b"]);
    expect(r).toEqual({ ok: true, records: [{ a: "1", b: "2" }] });
    expect(r.ok && Object.keys(r.records[0])).toEqual(expect.arrayContaining(["a", "b"]));
    expect(r.ok && Object.keys(r.records[0])).toHaveLength(2);
  });

  test("a requested column missing from the header fails the file", () => {
    expect(parseCsv("a,b\n1,2\n", ["a", "gsis_id"])).toEqual({
      ok: false,
      error: expect.stringMatching(/no "gsis_id" column/),
    });
  });

  test("a repeated header name fails the file", () => {
    expect(parseCsv("a,b,a\n1,2,3\n", ["b"])).toEqual({
      ok: false,
      error: expect.stringMatching(/repeats the column "a"/),
    });
  });

  test("a row with more or fewer fields than the header fails the file, with its line", () => {
    expect(parseCsv("a,b\n1,2\n1,2,3\n", ["a"])).toEqual({
      ok: false,
      error: expect.stringMatching(/line 3 has 3 fields, the header has 2/),
    });
    expect(parseCsv("a,b\n1\n", ["a"])).toEqual({
      ok: false,
      error: expect.stringMatching(/line 2 has 1 fields/),
    });
  });

  test("the line in an error counts the line breaks inside quoted fields", () => {
    expect(parseCsv('a,b\n"x\ny",1\n1,2,3\n', ["a"])).toEqual({
      ok: false,
      error: expect.stringMatching(/line 4 has 3 fields/),
    });
  });

  test("after a failure, push says stop and no further record is delivered", () => {
    const seen: string[] = [];
    const parser = createCsvParser(["a"], (r) => {
      seen.push(r.a);
    });
    expect(parser.push("a,b\n1,2\n1\n")).toBe(false);
    expect(parser.push("2,3\n")).toBe(false);
    expect(parser.end().ok).toBe(false);
    expect(seen).toEqual(["1"]);
  });
});

describe("streaming: a chunk boundary anywhere reads the same", () => {
  const tricky = '﻿a,b,c\r\n"q, ""x""","line\r\nbreak",3\r\n"",x"y,\r\n7,8,"9"';
  const whole = parseCsv(tricky, ["a", "b", "c"]);

  test("the tricky input parses as expected in one piece", () => {
    expect(whole).toEqual({
      ok: true,
      records: [
        { a: 'q, "x"', b: "line\r\nbreak", c: "3" },
        { a: "", b: 'x"y', c: "" },
        { a: "7", b: "8", c: "9" },
      ],
    });
  });

  test.each([1, 2, 3, 5, 7])("pieces of %i characters", (size) => {
    const r = parseInPieces(tricky, ["a", "b", "c"], size);
    expect(r.outcome).toEqual({ ok: true, rows: 3 });
    expect(whole.ok && r.records).toEqual(whole.ok && whole.records);
  });

  test.each(["roster_2025.csv", "roster_2026.csv", "games.csv", "players.csv", "teams.csv"])(
    "%s parses identically one character at a time",
    (name) => {
      const text = fixture(name);
      const header = text.slice(0, text.indexOf("\n")).split(",");
      const all = parseCsv(text, header);
      const piecewise = parseInPieces(text, header, 1);
      expect(all.ok).toBe(true);
      expect(piecewise.outcome.ok).toBe(true);
      expect(all.ok && piecewise.records).toEqual(all.ok && all.records);
    },
  );
});

describe("the fixtures", () => {
  test("every headshot URL keeps its comma, and the quoted college reads whole", () => {
    const r = parseCsv(fixture("roster_2026.csv"), ["gsis_id", "college", "headshot_url"]);
    if (!r.ok) throw new Error(r.error);
    expect(r.records).toHaveLength(10);
    for (const row of r.records) expect(row.headshot_url).toContain("f_auto,q_auto");
    expect(r.records.find((x) => x.gsis_id === "00-0090006")?.college).toBe("East Marrow, Upper State");
  });

  test("every row of every fixture has the header's field count", () => {
    for (const [name, columns] of [
      ["players.csv", 39],
      ["roster_2025.csv", 36],
      ["roster_2026.csv", 36],
      ["teams.csv", 16],
      ["games.csv", 46],
    ] as const) {
      const text = fixture(name);
      const header = text.slice(0, text.indexOf("\n")).split(",");
      expect(header, name).toHaveLength(columns);
      expect(parseCsv(text, header).ok, name).toBe(true);
    }
  });
});

describe("narrowing helpers", () => {
  test("csvText: blank is absent, anything else is kept exactly, never trimmed", () => {
    expect(csvText("")).toBeUndefined();
    expect(csvText("   ")).toBeUndefined();
    expect(csvText(" Ben Johnson ")).toBe(" Ben Johnson ");
  });

  test("csvInt: plain digits only", () => {
    expect(csvInt("2026")).toBe(2026);
    expect(csvInt("-3")).toBe(-3);
    expect(csvInt("0")).toBe(0);
    for (const bad of ["", "1.5", "1e3", " 7", "7 ", "NA", "0x10", "1,000", "9999999999999999"]) {
      expect(csvInt(bad), bad).toBeUndefined();
    }
  });

  test("csvDate: a real YYYY-MM-DD day only", () => {
    expect(csvDate("2001-11-18")).toBe("2001-11-18");
    expect(csvDate("2000-02-29")).toBe("2000-02-29");
    for (const bad of ["", "2001-02-29", "2001-13-01", "2001-1-1", "11/18/2001", "NA", "2001-11-18T00:00"]) {
      expect(csvDate(bad), bad).toBeUndefined();
    }
  });

  test("csvMatch: the whole field must match", () => {
    expect(csvMatch("00-0039918", /^\d{2}-\d{7}$/)).toBe("00-0039918");
    expect(csvMatch("WIL176897", /^\d{2}-\d{7}$/)).toBeUndefined();
    expect(csvMatch("", /^\d*$/)).toBe("");
  });
});
