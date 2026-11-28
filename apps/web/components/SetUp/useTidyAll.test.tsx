/**
 * NEO-681 (Tidy Up All): which row a run goes to next, and the target that
 * lands nowhere.
 */
import { describe, expect, it } from "vitest";
import { nextTidyRowId, nowhereToFocus } from "./useTidyAll";

const rows = (...flags: string[]) => flags.map((flag, i) => ({ id: `r${i + 1}`, tidy: flag === "t" }));

describe("nextTidyRowId", () => {
  it("is the first tidy row after the current one, in ledger order", () => {
    expect(nextTidyRowId(rows("t", "d", "t", "t"), "r1")).toBe("r3");
    expect(nextTidyRowId(rows("t", "t"), "r1")).toBe("r2");
  });

  it("never goes back: a tidy row before the current one is not offered", () => {
    expect(nextTidyRowId(rows("t", "d", "t"), "r3")).toBeNull();
    expect(nextTidyRowId(rows("t", "t", "d"), "r2")).toBeNull();
  });

  it("does not count the current row, tidy or not", () => {
    expect(nextTidyRowId(rows("t"), "r1")).toBeNull();
  });

  it("is null when the current row is not in the ledger (or there is none)", () => {
    expect(nextTidyRowId(rows("t", "t"), "gone")).toBeNull();
    expect(nextTidyRowId(rows("t", "t"), null)).toBeNull();
  });
});

describe("nowhereToFocus", () => {
  it("is one element that is not in the document, so a hand-back to it does nothing", () => {
    expect(nowhereToFocus()).toBe(nowhereToFocus());
    expect(document.contains(nowhereToFocus())).toBe(false);
  });
});
