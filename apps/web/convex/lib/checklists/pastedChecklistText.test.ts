/**
 * NEO-941 — pasted-text refusals (plan R-table, "Pasted text"): hidden
 * characters, size, blank text, and the file name that rides with the paste.
 */
import { describe, expect, test } from "vitest";
import {
  IMPORT_FILE_NAME_MAX,
  TEXT_IS_BLANK,
  TEXT_TOO_BIG,
  checkPastedChecklistText,
  cleanImportFileName,
  fileNameFromUrl,
  hiddenCharacterCount,
} from "./pastedChecklistText";
import { PASTED_FILE_NAME } from "./checklistPreview";

describe("checkPastedChecklistText", () => {
  test("a plain checklist passes, tabs and every kind of line break included", () => {
    const text = "FUTURE STARS\r\n1\tJuan Soto\tNew York Mets\n2\tAaron Judge\tNew York Yankees\rNNO\tA B\tC D\n";
    expect(hiddenCharacterCount(text)).toBe(0);
    expect(checkPastedChecklistText(text)).toEqual({ ok: true });
  });

  test("accents, curly quotes and a non-breaking space are not hidden", () => {
    expect(checkPastedChecklistText("1\tJosé Ramírez\tD’Backs AZ\n")).toEqual({ ok: true });
  });

  test.each([
    ["a zero-width space", "1\tJuan​ Soto\tNew York Mets"],
    ["a right-to-left override", "1\tJuan Soto‮\tNew York Mets"],
    ["a bidi isolate", "⁦FUTURE STARS⁩\n1\tA B\tC D"],
    ["a byte-order mark inside the text", "1\tA BÂ﻿\tC D"],
    ["a soft hyphen", "1\tAar­on Judge\tNew York Yankees"],
    ["a tag character", "1\tA B\u{E0041}\tC D"],
    ["a NUL", "1\tA B\u0000\tC D"],
    ["an escape", "1\tA B\u001b[0m\tC D"],
    ["a line separator", "1\tA B C D"],
    ["a variation selector", "1\tA B️\tC D"],
  ])("refuses %s, and says how many", (_what, text) => {
    const count = hiddenCharacterCount(text);
    expect(count).toBeGreaterThan(0);
    const out = checkPastedChecklistText(text);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain("hidden");
      expect(out.message).toContain(String(count));
    }
  });

  test("blank text and a paste over the 2 MB limit are refused", () => {
    expect(checkPastedChecklistText("  \n\t \r\n")).toEqual({ ok: false, message: TEXT_IS_BLANK });
    expect(checkPastedChecklistText("a".repeat(2 * 1024 * 1024 + 1))).toEqual({ ok: false, message: TEXT_TOO_BIG });
    expect(checkPastedChecklistText("a".repeat(2 * 1024 * 1024))).toEqual({ ok: true });
  });
});

describe("cleanImportFileName", () => {
  test("none given: the pasted-checklist name (or the caller's own fallback)", () => {
    expect(cleanImportFileName(undefined)).toEqual({ ok: true, name: PASTED_FILE_NAME });
    expect(cleanImportFileName("   ", "x")).toEqual({ ok: true, name: "x" });
  });

  test("spacing is cleaned, control characters go", () => {
    expect(cleanImportFileName("  2026   Donruss\u0007 .csv ")).toEqual({ ok: true, name: "2026 Donruss .csv" });
  });

  test("a hidden direction or zero-width character is refused with the panel's own sentence", () => {
    const out = cleanImportFileName("2026‮drof.csv");
    expect(out).toEqual({
      ok: false,
      message: "This file's name has sneaky invisible characters. Rename the file and try again.",
    });
  });

  test("over 80 characters is refused; exactly 80 is kept", () => {
    expect(cleanImportFileName("a".repeat(IMPORT_FILE_NAME_MAX)).ok).toBe(true);
    expect(cleanImportFileName("a".repeat(IMPORT_FILE_NAME_MAX + 1)).ok).toBe(false);
  });
});

describe("fileNameFromUrl", () => {
  test("the last path segment, decoded", () => {
    expect(fileNameFromUrl(new URL("https://h.test/a/2026%20Topps%20Chrome.xlsx?x=1"))).toBe("2026 Topps Chrome.xlsx");
  });
  test("a bare path gets a name; a long one keeps its end", () => {
    expect(fileNameFromUrl(new URL("https://h.test/"))).toBe("Checklist from a link");
    const long = fileNameFromUrl(new URL(`https://h.test/${"x".repeat(200)}.pdf`));
    expect(long.length).toBe(IMPORT_FILE_NAME_MAX);
    expect(long.endsWith(".pdf")).toBe(true);
  });
});
