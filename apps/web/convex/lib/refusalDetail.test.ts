/**
 * NEO-762 — the one line a refused card carries: control characters read as
 * spaces, format characters dropped, whitespace collapsed, finished with a
 * full stop, capped with an ellipsis, and null when nothing is left.
 */
import { describe, expect, test } from "vitest";
import { REFUSAL_DETAIL_MAX, refusalDetail } from "./refusalDetail";

describe("refusalDetail", () => {
  test("control characters become spaces so the words around them stay apart", () => {
    expect(refusalDetail("Bad\u0000price\u0007here")).toBe("Bad price here.");
    expect(refusalDetail("line one\nline two\tend")).toBe("line one line two end.");
  });

  test("format characters (zero-width, bidirectional) are dropped without leaving a gap", () => {
    expect(refusalDetail("pri​ce‮ is bad")).toBe("price is bad.");
    expect(refusalDetail("﻿hello")).toBe("hello.");
  });

  test("runs of whitespace collapse and the ends are trimmed", () => {
    expect(refusalDetail("   too    many    spaces   ")).toBe("too many spaces.");
  });

  test("a full stop is added unless the line already ends in . ! or ?", () => {
    expect(refusalDetail("Needs a title")).toBe("Needs a title.");
    expect(refusalDetail("Needs a title.")).toBe("Needs a title.");
    expect(refusalDetail("Needs a title!")).toBe("Needs a title!");
    expect(refusalDetail("Needs a title?")).toBe("Needs a title?");
    expect(refusalDetail("Needs a title;")).toBe("Needs a title;.");
  });

  test("the ending is judged after trailing whitespace is gone", () => {
    expect(refusalDetail("Needs a title.  \n")).toBe("Needs a title.");
  });

  test("a line longer than the cap is cut to the cap, ending in an ellipsis", () => {
    const out = refusalDetail("word ".repeat(100)) as string;
    expect(out).toHaveLength(REFUSAL_DETAIL_MAX);
    expect(out.endsWith("…")).toBe(true);
    expect(out.endsWith(" …")).toBe(false);
  });

  test("the cap is a parameter, and a line exactly at the cap is kept whole", () => {
    expect(refusalDetail("abcdefghi", 10)).toBe("abcdefghi.");
    expect(refusalDetail("abcdefghij", 10)).toBe("abcdefghi…");
    expect(refusalDetail("a".repeat(20), 10)).toHaveLength(10);
  });

  test("empty, whitespace-only, control-only and non-string input is null", () => {
    expect(refusalDetail("")).toBeNull();
    expect(refusalDetail("  \n\t ")).toBeNull();
    expect(refusalDetail("\u0000​‮")).toBeNull();
    expect(refusalDetail(null)).toBeNull();
    expect(refusalDetail(undefined)).toBeNull();
  });

  test("an emoji at the cut never leaves half a pair, and the result is a valid string", () => {
    const max = 10;
    // The emoji's first half sits at index max - 2, so a UTF-16 cut at max - 1 would split it.
    const line = `${"a".repeat(max - 2)}😀😀 and more words`;
    const out = refusalDetail(line, max) as string;
    expect(out).toBe(out.toWellFormed());
    expect(Array.from(out)).toHaveLength(max);
    expect(out.endsWith("…")).toBe(true);
    const long = refusalDetail(`${"😀".repeat(200)}`) as string;
    expect(long).toBe(long.toWellFormed());
    expect(Array.from(long)).toHaveLength(REFUSAL_DETAIL_MAX);
  });

  test("lone surrogates are dropped, paired ones kept", () => {
    expect(refusalDetail("bad \ud83d half \ude00 here")).toBe("bad half here.");
    expect(refusalDetail("fine 😀 emoji")).toBe("fine 😀 emoji.");
    expect(refusalDetail("\ud83d\ude00")).toBe("😀.");
    expect(refusalDetail("\ud83d")).toBeNull();
  });
});
