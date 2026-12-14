import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BigBoxFind, Card, Copy } from "../data/types";
import type { PileKey } from "./bigBoxTypes";
import {
  DRIFT_SETTLE_MS,
  HUNT_PAGES,
  PAGE_LINES,
  useBigBoxWindow,
  type BigBoxReader,
  type SectionsState,
  type UseBigBoxArgs,
} from "./useBigBoxWindow";

/**
 * NEO-815 — the window half of `useBigBoxWindow`: the paging cursor, short pages, the re-read triggers, the drift
 * check, the hunt, and one `start` per open. The reader is a fake over an in-memory pile; the clock is fake.
 */

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const line = (n: number): Copy => ({ id: `c${n}`, cardId: `k${n}`, quantity: 1 }) as unknown as Copy;
const cardOf = (c: Copy): Card => ({ id: c.cardId }) as unknown as Card;
const lines = (count: number): Copy[] => Array.from({ length: count }, (_, i) => line(i));

interface Call {
  pile: PileKey;
  fromSet: string | null;
  cursor: string | null;
  numItems: number;
}

/** A reader over one list of lines, `perPage` at a time (the cursor is the offset), recording every call. */
function fakeReader(source: { all: Copy[]; perPage: number }) {
  /** The window's reads. A row's one-line front read (row mode) is kept apart. */
  const calls: Call[] = [];
  const fronts: Call[] = [];
  const reader: BigBoxReader = {
    async page(pile, fromSet, cursor, numItems) {
      (numItems === 1 ? fronts : calls).push({ pile, fromSet, cursor, numItems });
      const from = cursor === null ? 0 : Number(cursor);
      const to = Math.min(from + Math.min(source.perPage, numItems), source.all.length);
      const copies = source.all.slice(from, to);
      return { copies, cards: copies.map(cardOf), cursor: String(to), done: to >= source.all.length };
    },
    sectionList: async () => ({ sections: [], version: 1, cursor: null, done: true }),
    labels: async () => [],
  };
  return { reader, calls, fronts };
}

const built = (lines: number, version = 1): SectionsState => ({
  state: "built",
  rows: [{ slot: 0, lines, copies: lines }],
  version,
});
const ROW0: PileKey = { kind: "row", slot: 0 };

function setup(over: Partial<UseBigBoxArgs> & { reader: BigBoxReader }) {
  const start = vi.fn();
  const rebuild = vi.fn();
  const base: UseBigBoxArgs = {
    boxId: "box",
    state: built(1000),
    sorted: false,
    find: null,
    refresh: 0,
    start,
    rebuild,
    ...over,
  };
  const hook = renderHook((p: UseBigBoxArgs) => useBigBoxWindow(p), { initialProps: base });
  const update = (next: Partial<UseBigBoxArgs>) => hook.rerender({ ...base, ...next });
  return { ...hook, update, start, rebuild };
}

/** Lets every pending read and timer scheduled for "now" run. */
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the paging cursor", () => {
  it("spread reads one page, then Show more continues from that page's cursor", async () => {
    const { reader, calls } = fakeReader({ all: lines(450), perPage: 200 });
    const { result } = setup({ reader });
    act(() => result.current!.spread(ROW0));
    await flush();
    expect(result.current!.window!.copies).toHaveLength(PAGE_LINES);
    expect(result.current!.window!.done).toBe(false);
    expect(calls.map((c) => c.cursor)).toEqual([null]);
    act(() => result.current!.showMore());
    await flush();
    expect(calls.map((c) => c.cursor)).toEqual([null, "200"]);
    expect(result.current!.window!.copies).toHaveLength(400);
    act(() => result.current!.showMore());
    await flush();
    expect(result.current!.window!.copies).toHaveLength(450);
    expect(result.current!.window!.done).toBe(true);
    // Done: another press reads nothing.
    act(() => result.current!.showMore());
    await flush();
    expect(calls).toHaveLength(3);
  });

  it("a page shorter than 200 that says it is not done keeps reading until a spread's worth is in", async () => {
    const { reader, calls } = fakeReader({ all: lines(900), perPage: 60 });
    const { result } = setup({ reader });
    act(() => result.current!.spread(ROW0));
    await flush();
    // 60 a call: 4 calls reach 240 lines, past one page's worth.
    expect(calls.map((c) => c.cursor)).toEqual([null, "60", "120", "180"]);
    expect(result.current!.window!.copies).toHaveLength(240);
    expect(result.current!.window!.done).toBe(false);
  });

  it("restacking (null) clears the window", async () => {
    const { reader } = fakeReader({ all: lines(10), perPage: 200 });
    const { result } = setup({ reader });
    act(() => result.current!.spread(ROW0));
    await flush();
    expect(result.current!.window).not.toBeNull();
    act(() => result.current!.spread(null));
    expect(result.current!.window).toBeNull();
  });
});

describe("the window is read again when something moves it", () => {
  async function spreadFive() {
    const source = { all: lines(5), perPage: 200 };
    const fake = fakeReader(source);
    const s = setup({ reader: fake.reader, state: built(5) });
    act(() => s.result.current!.spread(ROW0));
    await flush();
    expect(fake.calls).toHaveLength(1);
    return { ...s, ...fake, source };
  }

  it("after a move: the line leaves at once, and the pile is read again from its start", async () => {
    const { result, calls, source } = await spreadFive();
    source.all = source.all.filter((c) => c.id !== "c1");
    act(() => result.current!.moved("c1" as never));
    expect(result.current!.window!.copies.map((c) => c.id)).toEqual(["c0", "c2", "c3", "c4"]);
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1].cursor).toBeNull();
  });

  it("when the drawer closes (refresh bumps)", async () => {
    const { update, calls } = await spreadFive();
    update({ refresh: 1, state: built(5) });
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1].cursor).toBeNull();
  });

  it("when this pile's row totals change", async () => {
    const { update, calls, source } = await spreadFive();
    source.all = lines(6);
    update({ state: built(6, 2) });
    await flush();
    expect(calls).toHaveLength(2);
  });

  it("not when another row's totals change", async () => {
    const { update, calls } = await spreadFive();
    update({ state: { state: "built", rows: [{ slot: 0, lines: 5, copies: 5 }, { slot: 1, lines: 9, copies: 9 }], version: 2 } });
    await flush();
    expect(calls).toHaveLength(1);
  });

  it("a re-read keeps the length the window had (a Show more is not lost)", async () => {
    const source = { all: lines(450), perPage: 200 };
    const { reader, calls } = fakeReader(source);
    const { result, update } = setup({ reader, state: built(450) });
    act(() => result.current!.spread(ROW0));
    await flush();
    act(() => result.current!.showMore());
    await flush();
    expect(result.current!.window!.copies).toHaveLength(400);
    const before = calls.length;
    update({ refresh: 1, state: built(450) });
    await flush();
    expect(calls.length - before).toBe(2);
    expect(result.current!.window!.copies).toHaveLength(400);
  });
});

describe("the drift check", () => {
  it("a finished pile that disagrees with its counts is read once more after the settle, then sorts the box again", async () => {
    const source = { all: lines(4), perPage: 200 };
    const { reader, calls } = fakeReader(source);
    const { result, rebuild } = setup({ reader, state: built(5) });
    act(() => result.current!.spread(ROW0));
    await flush();
    // Not yet: the counts may still be settling.
    expect(rebuild).not.toHaveBeenCalled();
    await advance(DRIFT_SETTLE_MS - 1);
    expect(rebuild).not.toHaveBeenCalled();
    await advance(1);
    expect(calls).toHaveLength(2);
    expect(rebuild).toHaveBeenCalledTimes(1);
  });

  it("a pile that agrees on the second read asks for no rebuild", async () => {
    const source = { all: lines(4), perPage: 200 };
    const { reader } = fakeReader(source);
    const { result, rebuild } = setup({ reader, state: built(5) });
    act(() => result.current!.spread(ROW0));
    await flush();
    source.all = lines(5);
    await advance(DRIFT_SETTLE_MS);
    expect(rebuild).not.toHaveBeenCalled();
  });

  it("calls rebuild once per disagreement: the same one again does not, a different one does", async () => {
    const source = { all: lines(4), perPage: 200 };
    const { reader } = fakeReader(source);
    const { result, update, rebuild } = setup({ reader, state: built(5) });
    act(() => result.current!.spread(ROW0));
    await flush();
    await advance(DRIFT_SETTLE_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
    // The drawer closes; the same 4-against-5 is seen again.
    update({ refresh: 1, state: built(5) });
    await flush();
    await advance(DRIFT_SETTLE_MS);
    expect(rebuild).toHaveBeenCalledTimes(1);
    // A different disagreement (3 against 5) is its own.
    source.all = lines(3);
    update({ refresh: 2, state: built(5) });
    await flush();
    await advance(DRIFT_SETTLE_MS);
    expect(rebuild).toHaveBeenCalledTimes(2);
  });

  it("never checks a pile still being read, or one spread from a set", async () => {
    const { reader } = fakeReader({ all: lines(450), perPage: 200 });
    const { result, rebuild } = setup({ reader, state: built(900) });
    act(() => result.current!.spread(ROW0));
    await flush();
    await advance(DRIFT_SETTLE_MS * 3);
    expect(rebuild).not.toHaveBeenCalled();
  });
});

describe("the hunt", () => {
  const find = (over: Partial<BigBoxFind> = {}): BigBoxFind => ({ copyId: "c250" as never, slot: 0, setId: "set-1", variantId: null, ...over });

  it("spreads the card's row from its set, pages until the copy shows, and says it is in", async () => {
    const { reader, calls } = fakeReader({ all: lines(450), perPage: 200 });
    const { result } = setup({ reader, state: built(450), find: find() });
    await flush();
    expect(calls.map((c) => [c.pile, c.fromSet, c.cursor])).toEqual([
      [ROW0, "set-1", null],
      [ROW0, "set-1", "200"],
    ]);
    expect(result.current!.hunt).toEqual({ copyId: "c250", state: "in" });
    expect(result.current!.window!.copies.some((c) => c.id === "c250")).toBe(true);
  });

  it("a sorted box spreads the card's section, from no set", async () => {
    const { reader, calls } = fakeReader({ all: lines(10), perPage: 200 });
    const { result } = setup({ reader, state: built(10), sorted: true, find: find({ copyId: "c3" as never, slot: null, setId: "set-1", variantId: "var-1" }) });
    await flush();
    expect(calls[0]).toMatchObject({ pile: { kind: "section", setId: "set-1", variantId: "var-1" }, fromSet: null });
    expect(result.current!.hunt).toEqual({ copyId: "c3", state: "in" });
  });

  it("gives up after HUNT_PAGES pages and says it missed, so the drawer opens instead", async () => {
    const { reader, calls } = fakeReader({ all: lines(3000), perPage: 200 });
    const { result } = setup({ reader, state: built(3000), find: find({ copyId: "nope" as never }) });
    await flush();
    expect(calls).toHaveLength(HUNT_PAGES);
    expect(result.current!.hunt).toEqual({ copyId: "nope", state: "missed" });
    expect(result.current!.window!.copies).toHaveLength(HUNT_PAGES * PAGE_LINES);
  });

  it("a pile read to its end without the copy misses before the bound", async () => {
    const { reader, calls } = fakeReader({ all: lines(300), perPage: 200 });
    const { result } = setup({ reader, state: built(300), find: find({ copyId: "nope" as never }) });
    await flush();
    expect(calls).toHaveLength(2);
    expect(result.current!.hunt).toEqual({ copyId: "nope", state: "missed" });
  });

  it("a box still being sorted misses at once and reads nothing", async () => {
    const { reader, calls } = fakeReader({ all: lines(10), perPage: 200 });
    const { result } = setup({ reader, state: { state: "building", sortedLines: 5, totalLines: 2001 }, find: find() });
    await flush();
    expect(calls).toHaveLength(0);
    expect(result.current!.hunt).toEqual({ copyId: "c250", state: "missed" });
  });

  it("a copy already in the spread pile is found without another read", async () => {
    const { reader, calls } = fakeReader({ all: lines(300), perPage: 200 });
    const { result, update } = setup({ reader, state: built(300) });
    act(() => result.current!.spread(ROW0));
    await flush();
    update({ find: find({ copyId: "c7" as never }) });
    await flush();
    expect(calls).toHaveLength(1);
    expect(result.current!.hunt).toEqual({ copyId: "c7", state: "in" });
  });
});

describe("start: sorting a box that is not sorted", () => {
  const ABSENT: SectionsState = { state: "absent" };
  const BUILDING: SectionsState = { state: "building", sortedLines: 0, totalLines: null };

  it("an absent box calls start once, and building after it does not call again", async () => {
    const { reader } = fakeReader({ all: [], perPage: 200 });
    const { update, start } = setup({ reader, state: ABSENT });
    expect(start).toHaveBeenCalledTimes(1);
    update({ state: BUILDING });
    update({ state: ABSENT });
    update({ state: BUILDING });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("a box that opens already building calls start once", async () => {
    const { reader } = fakeReader({ all: [], perPage: 200 });
    const { update, start } = setup({ reader, state: BUILDING });
    expect(start).toHaveBeenCalledTimes(1);
    update({ state: { ...BUILDING, sortedLines: 500 } });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("a built box never calls start, and one that is built and later cleared (drift) asks again", async () => {
    const { reader } = fakeReader({ all: [], perPage: 200 });
    const { update, start } = setup({ reader, state: built(5) });
    expect(start).not.toHaveBeenCalled();
    update({ state: ABSENT });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("another box is another open", async () => {
    const { reader } = fakeReader({ all: [], perPage: 200 });
    const { update, start } = setup({ reader, state: ABSENT });
    update({ boxId: "other", state: ABSENT });
    expect(start).toHaveBeenCalledTimes(2);
  });
});
