/**
 * NEO-681 (Tidy Up All): which row a run goes to next, and the target that
 * lands nowhere.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { nextTidyRowId, nowhereToFocus, useTidyAll } from "./useTidyAll";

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

describe("useTidyAll's run progress", () => {
  const walk = () => ({
    location: { kind: "card", cardId: "x" } as never,
    open: vi.fn(),
    restart: vi.fn(),
    close: vi.fn(),
  });
  const counted = [
    { id: "r1", tidy: true, count: 3 },
    { id: "r2", tidy: false, count: 9 },
    { id: "r3", tidy: true, count: 2 },
    { id: "r4", tidy: true, count: 4 },
  ];
  const params = new URLSearchParams("tidyAll=1");

  it("counts the tidy rows after the open one, live, and the open row's own count apart", () => {
    const view = renderHook(({ rows }) => useTidyAll({ walk: walk(), params, rowId: "r1", rows }), {
      initialProps: { rows: counted },
    });
    expect(view.result.current.run).toEqual({ before: 0, here: 3, after: 6 });
    // A card is fixed elsewhere: the count follows.
    view.rerender({ rows: counted.map((row) => (row.id === "r4" ? { ...row, count: 1 } : row)) });
    expect(view.result.current.run).toEqual({ before: 0, here: 3, after: 3 });
  });

  it("adds each row's cleared cards to what is done, and starting a run starts it over", () => {
    const view = renderHook(({ rowId }) => useTidyAll({ walk: walk(), params, rowId, rows: counted }), {
      initialProps: { rowId: "r1" },
    });
    act(() => view.result.current.onFinished(2));
    view.rerender({ rowId: "r3" });
    expect(view.result.current.run).toEqual({ before: 2, here: 2, after: 4 });
    act(() => view.result.current.onFinished(1));
    view.rerender({ rowId: "r4" });
    expect(view.result.current.run).toEqual({ before: 3, here: 4, after: 0 });
    act(() => view.result.current.start("r1"));
    expect(view.result.current.run?.before).toBe(0);
  });

  it("is none when the walk is not a run", () => {
    const { result } = renderHook(() =>
      useTidyAll({ walk: walk(), params: new URLSearchParams(), rowId: "r1", rows: counted }),
    );
    expect(result.current.run).toBeUndefined();
  });
});
