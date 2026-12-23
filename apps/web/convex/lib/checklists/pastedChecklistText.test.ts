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
  remainingHiddenCount,
  stripInvisibleKeepingLines,
} from "./pastedChecklistText";
import { PASTED_FILE_NAME } from "./checklistPreview";

describe("checkPastedChecklistText", () => {
  test("a plain checklist passes unchanged, tabs and every kind of line break included", () => {
    const text = "FUTURE STARS\r\n1\tJuan Soto\tNew York Mets\n2\tAaron Judge\tNew York Yankees\rNNO\tA B\tC D\n";
    expect(remainingHiddenCount(text)).toBe(0);
    expect(checkPastedChecklistText(text)).toEqual({ ok: true, text });
  });

  test("accents, curly quotes and a non-breaking space are not hidden", () => {
    const text = "1\tJosé Ramírez\tD’Backs AZ\n";
    expect(checkPastedChecklistText(text)).toEqual({ ok: true, text });
  });

  test.each([
    ["a soft hyphen", "1\tAar\u00ADon Judge\tNew York Yankees\n", "1\tAaron Judge\tNew York Yankees\n"],
    ["a zero-width space", "1\tJuan\u200B Soto\tNew York Mets\r\n2\tA B\tC D", "1\tJuan Soto\tNew York Mets\r\n2\tA B\tC D"],
    ["a zero-width joiner and word joiner", "1\tA\u200DB\u2060 C\tD E", "1\tAB C\tD E"],
    ["a byte-order mark", "\uFEFFFUTURE STARS\n1\tA B\tC D", "FUTURE STARS\n1\tA B\tC D"],
    ["a variation selector", "1\tA B\uFE0F\tC D", "1\tA B\tC D"],
    ["a bidi override and isolate", "\u2066FUTURE STARS\u2069\n1\tA B\u202E\tC D", "FUTURE STARS\n1\tA B\tC D"],
    ["a tag character", "1\tA B\u{E0041}\tC D", "1\tA B\tC D"],
    ["a NUL and an escape", "1\tA B\u0000\tC\u001b D", "1\tA B\tC D"],
  ])("%s is stripped and the paste is accepted, line breaks and tabs kept", (_what, text, cleaned) => {
    expect(checkPastedChecklistText(text)).toEqual({ ok: true, text: cleaned });
  });

  test("the stripped text is what is read: the line breaks stay where they were", () => {
    const out = checkPastedChecklistText("A\u200B\r\nB\u00AD\nC\r");
    expect(out).toEqual({ ok: true, text: "A\r\nB\nC\r" });
    expect(stripInvisibleKeepingLines("x\t\u200By\n")).toBe("x\ty\n");
  });

  test("text that is only invisible characters is blank", () => {
    expect(checkPastedChecklistText("\u200B\u00AD\n\t")).toEqual({ ok: false, message: TEXT_IS_BLANK });
  });

  test("a Cc or Cf character other than a tab or line break counts as still hidden, and refuses", () => {
    // Everything stripInvisible names is removed first, so the residual check is the plan's
    // "refuse remaining Cc/Cf" guard: pinned on its own count here.
    expect(remainingHiddenCount("a\tb\r\nc\n")).toBe(0);
    expect(remainingHiddenCount("a\u0000b\u200Bc\u00ADd\u202Ee\u000B")).toBe(5);
  });

  test("blank text and a paste over the 2 MB limit are refused", () => {
    expect(checkPastedChecklistText("  \n\t \r\n")).toEqual({ ok: false, message: TEXT_IS_BLANK });
    expect(checkPastedChecklistText("a".repeat(2 * 1024 * 1024 + 1))).toEqual({ ok: false, message: TEXT_TOO_BIG });
    expect(checkPastedChecklistText("a".repeat(2 * 1024 * 1024))).toEqual({ ok: true, text: "a".repeat(2 * 1024 * 1024) });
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
