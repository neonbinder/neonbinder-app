/**
 * NEO-656 / NEO-694 — the walk's in-memory store. The card is the only record of
 * a name's answer: nothing here is stored (not in Convex, `sessionStorage` or
 * `localStorage`). A name's lookup is a short-lived server row the walk queues
 * when it opens (`tidyLookups.enqueue`) and a tile reads live (`nameLookup`);
 * what the walk holds is which rows it asked for, the batched near-match answers
 * (display-only), the open pass's link state and the holds on the next-card pick.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../convex/_generated/api", () => {
  // A function reference is its dotted path ("tidyLookups.nameLookup").
  const path = (parts: string[]): unknown =>
    new Proxy(() => {}, {
      get: (_t, key) =>
        key === Symbol.toPrimitive || key === "toString"
          ? () => parts.join(".")
          : typeof key !== "string" || key === "then"
            ? undefined
            : path([...parts, key]),
    });
  return { api: path([]) };
});
const actions: Record<string, ReturnType<typeof vi.fn>> = {};
const mutations: Record<string, ReturnType<typeof vi.fn>> = {};
const queries: Record<string, unknown> = {};
const queryArgs: Array<{ ref: string; args: unknown }> = [];
const convexQuery = vi.fn(async (_ref: unknown, _args: unknown): Promise<unknown> => undefined);
vi.mock("convex/react", () => ({
  useAction: (ref: unknown) => (actions[String(ref)] ??= vi.fn(() => Promise.resolve(null))),
  useMutation: (ref: unknown) => (mutations[String(ref)] ??= vi.fn(() => Promise.resolve(null))),
  useQuery: (ref: unknown, args: unknown) => {
    queryArgs.push({ ref: String(ref), args });
    if (args === "skip") return undefined;
    const answer = queries[String(ref)];
    // A function answers per args (a query whose new args are still loading reads undefined).
    return typeof answer === "function" ? (answer as (a: unknown) => unknown)(args) : answer;
  },
  useConvex: () => ({ query: convexQuery }),
}));

import {
  WalkMemory,
  WalkMemoryProvider,
  lookupKeyOf,
  nameKeyOf,
  pendingNamesOf,
  RESOLVE_HOLD_MAX_MS,
  runOpenPass,
  SETTLE_GRACE_MS,
  enqueueParts,
  useLeafFacts,
  useLinkOnOpen,
  useNameLookup,
  useOpenPass,
  useWalkMemory,
  useWalkMemoryStore,
  type LeafFacts,
  type LookupIo,
} from "./walk-memory";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = () => act(async () => {});

let setItem: ReturnType<typeof vi.spyOn>;
let localSet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  for (const k of Object.keys(actions)) delete actions[k];
  for (const k of Object.keys(mutations)) delete mutations[k];
  for (const k of Object.keys(queries)) delete queries[k];
  queryArgs.length = 0;
  convexQuery.mockReset();
  setItem = vi.spyOn(Storage.prototype, "setItem");
  localSet = setItem;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("lookup keys", () => {
  it("are cardId|kind|name|sportId, the name through the shared matcher", () => {
    expect(lookupKeyOf("c1", "player", "  José  RAMÍREZ ", "s1")).toBe(lookupKeyOf("c1", "player", "jose ramirez", "s1"));
    expect(lookupKeyOf("c1", "player", "A B", "s1").startsWith("c1|player|")).toBe(true);
    expect(lookupKeyOf("c1", "player", "A B", "s1").endsWith("|s1")).toBe(true);
  });

  it("differ by card, kind and sport, and the same words as a team and as a player are two questions", () => {
    const base = lookupKeyOf("c1", "player", "Padres", "s1");
    expect(lookupKeyOf("c2", "player", "Padres", "s1")).not.toBe(base);
    expect(lookupKeyOf("c1", "team", "Padres", "s1")).not.toBe(base);
    expect(lookupKeyOf("c1", "player", "Padres", "s2")).not.toBe(base);
    expect(nameKeyOf("team", "Padres")).not.toBe(nameKeyOf("player", "Padres"));
  });
});

const io = (over: Partial<LookupIo> = {}): LookupIo => ({
  enqueue: vi.fn(async (args: Parameters<LookupIo["enqueue"]>[0]) => args.items.map((_, i) => `row-${i}` as never)),
  retry: vi.fn(async () => null),
  runNow: vi.fn(async () => null),
  ...over,
});
const ITEM = { kind: "player" as const, name: "Jackson Merrill", sportId: "sport-1" as never };

describe("WalkMemory lookup rows (NEO-694)", () => {
  it("runs a card's row once per sitting: queues it when the open pass has not, then runNow", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.enqueue).toHaveBeenCalledTimes(1);
    expect(calls.enqueue).toHaveBeenCalledWith({ leafId: "leaf-1", items: [{ ...ITEM, cardId: "c1" }] });
    expect(calls.runNow).toHaveBeenCalledTimes(1);
    expect(calls.runNow).toHaveBeenCalledWith({ rowId: "row-0" });
  });

  it("uses the row the open pass queued, and a guest card is keyed by its own leaf", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-9" as never]);
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.enqueue).not.toHaveBeenCalled();
    expect(calls.runNow).toHaveBeenCalledWith({ rowId: "row-9" });

    m.noteCardLeaf("guest", "leaf-home" as never);
    await m.ensureRun("guest", ITEM, calls);
    expect(calls.enqueue).toHaveBeenCalledWith({ leafId: "leaf-home", items: [{ ...ITEM, cardId: "guest" }] });
  });

  it("a player name is queued with its card and the set's facts for it, so the server can read the hold rule; a team goes plain", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const preselect = { playerId: "p9", sportId: "sport-1", sportValue: "Baseball", reason: "onlyNamesake" };
    m.loadFacts(
      async () =>
        ({
          gateItems: [
            { kind: "player", name: ITEM.name, sportId: ITEM.sportId, historyPlayerIds: ["p1", "p2"], preselect },
          ],
        }) as unknown as LeafFacts,
    );
    await flush();
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.enqueue).toHaveBeenCalledWith({
      leafId: "leaf-1",
      items: [{ ...ITEM, cardId: "c1", historyPlayerIds: ["p1", "p2"], preselect }],
    });
    const team = { kind: "team" as const, name: "Padres", sportId: ITEM.sportId };
    await m.ensureRun("c1", team, calls);
    expect(calls.enqueue).toHaveBeenLastCalledWith({ leafId: "leaf-1", items: [team] });
  });

  it("does nothing with no leaf to key by, and a call that throws is left to the pool", async () => {
    const m = new WalkMemory();
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.enqueue).not.toHaveBeenCalled();
    m.setLeaf("leaf-1" as never);
    await m.ensureRun("c1", ITEM, io({ enqueue: vi.fn(async () => Promise.reject(new Error("down"))) }));
  });

  it("Try again is retry plus runNow on the same row", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-9" as never]);
    const calls = io();
    await m.retryLookup("c1", ITEM, calls);
    expect(calls.retry).toHaveBeenCalledWith({ rowId: "row-9" });
    expect(calls.runNow).toHaveBeenCalledWith({ rowId: "row-9" });
    // The row was run by the retry: the open card's own pass does not run it again.
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.runNow).toHaveBeenCalledTimes(1);
  });

  it("a missing row (expired on the server) drops the cached id and the ran mark and queues the name again", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-old" as never]);
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.runNow).toHaveBeenLastCalledWith({ rowId: "row-old" });
    await m.ensureRun("c1", ITEM, calls, true);
    expect(calls.enqueue).toHaveBeenCalledTimes(1);
    expect(calls.runNow).toHaveBeenLastCalledWith({ rowId: "row-0" });
    expect(calls.runNow).toHaveBeenCalledTimes(2);
    // Back to once per row.
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.runNow).toHaveBeenCalledTimes(2);
  });

  it("a name the server holds back has no row (a null id): it is not run, and Add anyway queues it without the card's facts", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const held = io({ enqueue: vi.fn(async (args: Parameters<LookupIo["enqueue"]>[0]) => args.items.map(() => null)) });
    await m.ensureRun("c1", ITEM, held);
    expect(held.enqueue).toHaveBeenCalledTimes(1);
    expect(held.runNow).not.toHaveBeenCalled();
    expect(m.hasRow("leaf-1", ITEM)).toBe(false);
    // The operator asks for the real lookup: no card, no facts, so nothing holds it.
    const real = io();
    await m.retryLookup("c1", ITEM, real, undefined, true);
    expect(real.enqueue).toHaveBeenCalledWith({ leafId: "leaf-1", items: [ITEM] });
    expect(real.retry).toHaveBeenCalledWith({ rowId: "row-0" });
    expect(real.runNow).toHaveBeenCalledWith({ rowId: "row-0" });
  });

  it("chunks the open pass's names for enqueue: at most 200 a call, at most 50 of them with a card", () => {
    const withCard = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `c${i}`, cardId: "c" }));
    const plain = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `p${i}` }));
    expect(enqueueParts([...withCard(120)]).map((p) => p.length)).toEqual([50, 50, 20]);
    const mixed = enqueueParts([...withCard(60), ...plain(300)]);
    expect(mixed.every((p) => p.length <= 200)).toBe(true);
    expect(mixed.every((p) => p.filter((i) => "cardId" in i).length <= 50)).toBe(true);
    expect(mixed.flat()).toHaveLength(360);
    expect(enqueueParts([])).toEqual([]);
  });

  it("forgetting the rows (the walk closed) makes a later need queue them afresh", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const calls = io();
    await m.ensureRun("c1", ITEM, calls);
    m.forgetRows();
    await m.ensureRun("c1", ITEM, calls);
    expect(calls.enqueue).toHaveBeenCalledTimes(2);
    expect(calls.runNow).toHaveBeenCalledTimes(2);
  });

  it("notifies subscribers when something it holds changes, and stops after unsubscribe", () => {
    const m = new WalkMemory();
    const listener = vi.fn();
    const off = m.subscribe(listener);
    m.keepPick("c1", { field: "players", values: [], picked: [], typed: false });
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    m.keepPick("c1", { field: "teams", values: [], picked: [], typed: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("WalkMemory holds on the next-card pick (NEO-694)", () => {
  it("a card in the open pass's in-flight chunk is held until the chunk lands; a queued one is checked, not waited on", () => {
    const m = new WalkMemory();
    m.queueBulk(["a", "b"]);
    expect(m.pickHold("a", 1)).toBe("check");
    expect(m.pickHold("a", 0)).toBeNull();
    const epoch = m.sendBulk(["a"]);
    expect(m.pickHold("a", 1)).toBe("linking");
    expect(m.isLinkingOnOpen("a")).toBe(true);
    m.finishBulk(["a"], epoch);
    expect(m.pickHold("a", 1)).toBeNull();
    expect(m.isLinkingOnOpen("a")).toBe(false);
    expect(m.pickHold("b", 1)).toBe("check");
  });

  it("names waiting that were checked before the walk's last write are checked again", () => {
    const m = new WalkMemory();
    m.finishBulk(["a"], m.sendBulk(["a"]));
    expect(m.pickHold("a", 1)).toBeNull();
    m.noteWrite();
    expect(m.pickHold("a", 1)).toBe("check");
    expect(m.pickHold("a", 0)).toBeNull();
  });

  it("a card's own link on open, once it answers, marks it checked at the write count it started at", () => {
    const m = new WalkMemory();
    expect(m.pickHold("a", 1)).toBe("check");
    const epoch = m.writes();
    m.noteWrite();
    m.markChecked("a", epoch);
    // Written to while the call was out: it is looked at again.
    expect(m.pickHold("a", 1)).toBe("check");
    m.markChecked("a", m.writes());
    expect(m.pickHold("a", 1)).toBeNull();
    // An older answer never lowers what a newer one marked.
    m.markChecked("a", epoch);
    expect(m.pickHold("a", 1)).toBeNull();
  });

  describe("an Apply to all in flight", () => {
    beforeEach(() => vi.useFakeTimers());

    it("holds the cards it may resolve until their live row changes", () => {
      const m = new WalkMemory();
      m.noteRows(new Map([["a", { n: 1 }], ["b", { n: 1 }]]));
      const end = m.beginResolving(["a", "b"]);
      expect(m.pickHold("a", 0)).toBe("resolving");
      end();
      m.noteRows(new Map([["a", { n: 2 }], ["b", { n: 1 }]]));
      expect(m.pickHold("a", 0)).toBeNull();
      expect(m.pickHold("b", 0)).toBe("resolving");
      m.noteRows(new Map([["a", { n: 2 }]]));
      expect(m.pickHold("b", 0)).toBeNull();
    });

    it("lets go the settle grace after the call resolves when nothing changed", () => {
      const m = new WalkMemory();
      m.noteRows(new Map([["a", { n: 1 }]]));
      const end = m.beginResolving(["a"]);
      vi.advanceTimersByTime(SETTLE_GRACE_MS * 3);
      expect(m.pickHold("a", 0)).toBe("resolving");
      end();
      vi.advanceTimersByTime(SETTLE_GRACE_MS - 1);
      expect(m.pickHold("a", 0)).toBe("resolving");
      vi.advanceTimersByTime(1);
      expect(m.pickHold("a", 0)).toBeNull();
    });

    it("is never held forever, even when the call never comes back", () => {
      const m = new WalkMemory();
      m.noteRows(new Map([["a", { n: 1 }]]));
      m.beginResolving(["a"]);
      vi.advanceTimersByTime(RESOLVE_HOLD_MAX_MS);
      expect(m.pickHold("a", 0)).toBeNull();
    });

    it("with no cards named it holds every card the walk knows", () => {
      const m = new WalkMemory();
      m.noteRows(new Map([["a", { n: 1 }], ["b", { n: 1 }]]));
      m.beginResolving("all");
      expect(m.pickHold("a", 0)).toBe("resolving");
      expect(m.pickHold("b", 0)).toBe("resolving");
    });
  });
});

describe("the open pass (NEO-694)", () => {
  type Row = { _id: string; selectorOptionId?: string; pendingPlayerNames?: string[]; pendingTeamNames?: string[] };
  const rowsOf = (list: Row[]) => new Map(list.map((r) => [r._id, r as never]));

  function pass(over: {
    cardIds: string[];
    rows: () => Map<string, never>;
    link?: ReturnType<typeof vi.fn>;
    calls?: LookupIo;
    onLinked?: (m: string) => void;
  }) {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const calls = over.calls ?? io();
    const link = over.link ?? vi.fn(async () => ({ linked: [], unvisited: [] }));
    const onLinked = over.onLinked ?? vi.fn();
    const done = () =>
      runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: over.cardIds,
        rows: over.rows,
        link: link as never,
        io: calls,
        onLinked,
      });
    return { m, calls, link, onLinked, done };
  }

  it("links every pink card 50 at a time, one chunk at a time, in walk order", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `c${i}`);
    const rows = rowsOf(ids.map((id) => ({ _id: id, pendingPlayerNames: ["Max Muncy"] })));
    let inFlight = 0;
    let most = 0;
    const link = vi.fn(async (cards: Array<{ cardId: string }>) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 0));
      inFlight -= 1;
      return { linked: [], unvisited: [] };
    });
    const { done } = pass({ cardIds: ids, rows: () => rows, link });
    await done();
    expect(link).toHaveBeenCalledTimes(3);
    expect(link.mock.calls.map((c) => c[0].length)).toEqual([50, 50, 20]);
    expect(link.mock.calls[0][0][0].cardId).toBe("c0");
    expect(link.mock.calls[2][0][0].cardId).toBe("c100");
    expect(most).toBe(1);
  });

  it("feeds the cards a call did not reach back until none is left", async () => {
    const ids = ["a", "b", "c"];
    const rows = rowsOf(ids.map((id) => ({ _id: id, pendingPlayerNames: ["X Y"] })));
    const link = vi
      .fn()
      .mockResolvedValueOnce({ linked: [], unvisited: ["b", "c"] })
      .mockResolvedValueOnce({ linked: [], unvisited: ["c"] })
      .mockResolvedValueOnce({ linked: [], unvisited: [] });
    const { done } = pass({ cardIds: ids, rows: () => rows, link });
    await done();
    expect(link.mock.calls.map((c) => c[0].map((x: { cardId: string }) => x.cardId))).toEqual([["a", "b", "c"], ["b", "c"], ["c"]]);
  });

  it("sends each card's held-back names as skip, only those the card still waits on", async () => {
    const rows = rowsOf([{ _id: "a", pendingPlayerNames: ["Hye-Seong Kim", "Juan Soto"] }]);
    const { m, done, link } = pass({ cardIds: ["a"], rows: () => rows });
    m.holdBackFromLink("a", "player", "Hye-Seong Kim");
    m.holdBackFromLink("a", "player", "Gone From Card");
    await done();
    expect(link).toHaveBeenCalledWith([{ cardId: "a", skip: ["Hye-Seong Kim"] }]);
  });

  it("queues the names still waiting after the link, each in its default sport, once", async () => {
    let live = rowsOf([
      { _id: "a", pendingPlayerNames: ["Max Muncy", "Linked Away"], pendingTeamNames: ["Padres"] },
      { _id: "b", pendingPlayerNames: ["max  muncy"] },
    ]);
    const link = vi.fn(async () => {
      live = rowsOf([
        { _id: "a", pendingPlayerNames: ["Max Muncy"], pendingTeamNames: ["Padres"] },
        { _id: "b", pendingPlayerNames: ["max  muncy"] },
      ]);
      return { linked: [], unvisited: [] };
    });
    const { m, calls, done } = pass({ cardIds: ["a", "b"], rows: () => live, link });
    await done();
    expect(calls.enqueue).toHaveBeenCalledTimes(1);
    expect(calls.enqueue).toHaveBeenCalledWith({
      leafId: "leaf-1",
      items: [
        { kind: "player", name: "Max Muncy", sportId: "sport-set", cardId: "a" },
        { kind: "team", name: "Padres", sportId: "sport-set" },
      ],
    });
    expect(m.hasRow("leaf-1", { kind: "player", name: "Max Muncy", sportId: "sport-set" as never })).toBe(true);
  });

  it("leaves out names the server would refuse: empty, or over the limit", async () => {
    const rows = rowsOf([{ _id: "a", pendingPlayerNames: ["  ", "x".repeat(121), "Ok Name"] }]);
    const { calls, done } = pass({ cardIds: ["a"], rows: () => rows });
    await done();
    expect(calls.enqueue).toHaveBeenCalledWith({
      leafId: "leaf-1",
      items: [{ kind: "player", name: "Ok Name", sportId: "sport-set", cardId: "a" }],
    });
  });

  it("says what linked for the open card at once, and holds the note for a card that opens later", async () => {
    const rows = rowsOf([
      { _id: "a", pendingPlayerNames: ["Hyeseong Kim"] },
      { _id: "b", pendingPlayerNames: ["Juan Soto"] },
    ]);
    const link = vi.fn(async () => ({
      linked: [
        { cardId: "a", printed: "Hyeseong Kim", player: "Hye-Seong Kim" },
        { cardId: "b", printed: "Juan Soto", player: "Juan Soto Junior" },
      ],
      unvisited: [],
    }));
    const onLinked = vi.fn();
    const { m, done } = pass({ cardIds: ["a", "b"], rows: () => rows, link, onLinked });
    m.setOpenCard("a");
    await done();
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(onLinked).toHaveBeenCalledWith("Linked Hyeseong Kim to Hye-Seong Kim.");
    expect(m.takeLinkNote("b")).toBe("Linked Juan Soto to Juan Soto Junior.");
    expect(m.takeLinkNote("a")).toBeUndefined();
  });

  it("marks cards queued, then in flight, then done; a failed call releases them and still queues the names", async () => {
    const rows = rowsOf([{ _id: "a", pendingPlayerNames: ["Max Muncy"] }]);
    const call = deferred<never>();
    const link = vi.fn(() => call.promise);
    const { m, calls, done } = pass({ cardIds: ["a"], rows: () => rows, link });
    const run = done();
    await flush();
    expect(m.pickHold("a", 1)).toBe("linking");
    call.reject(new Error("offline"));
    await run;
    expect(m.pickHold("a", 1)).toBeNull();
    expect(calls.enqueue).toHaveBeenCalledTimes(1);
  });

  it("stops where it is when the walk closes", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `c${i}`);
    const rows = rowsOf(ids.map((id) => ({ _id: id, pendingPlayerNames: ["X Y"] })));
    const link = vi.fn(async () => ({ linked: [], unvisited: [] }));
    const { m, done, calls } = pass({ cardIds: ids, rows: () => rows, link });
    link.mockImplementationOnce(async () => {
      m.close();
      return { linked: [], unvisited: [] };
    });
    await done();
    expect(link).toHaveBeenCalledTimes(1);
    expect(calls.enqueue).not.toHaveBeenCalled();
  });
});

describe("WalkMemory leaf facts", () => {
  const facts = (over: Partial<LeafFacts["gateItems"][number]> = {}) =>
    ({
      gateItems: [
        {
          kind: "player",
          name: "Jackson Merrill",
          sportId: "sport-home",
          historyPlayerIds: ["p-hist"],
          preselect: { playerId: "p-1", sportId: "sport-home", sportValue: "Baseball", reason: "priorYearProduct" },
          ...over,
        },
      ],
    }) as unknown as LeafFacts;

  it("holds lookups while the facts load; the history and preselect then ride on the query", async () => {
    const m = new WalkMemory();
    const f = deferred<LeafFacts>();
    m.loadFacts(() => f.promise);
    expect(m.factsLoading()).toBe(true);
    expect(m.factsSettled()).toBe(false);
    const { rerender } = renderHook(() =>
      useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: "sport-home" as never }),
    );
    expect(queryArgs.at(-1)).toEqual({ ref: "tidyLookups.nameLookup", args: "skip" });
    await act(async () => f.resolve(facts()));
    expect(m.factsLoading()).toBe(false);
    expect(m.factsSettled()).toBe(true);
    rerender();
    expect(queryArgs.at(-1)).toEqual({
      ref: "tidyLookups.nameLookup",
      args: {
        cardId: "c1",
        kind: "player",
        name: "Jackson Merrill",
        sportId: "sport-home",
        historyPlayerIds: ["p-hist"],
        preselect: { playerId: "p-1", sportId: "sport-home", sportValue: "Baseball", reason: "priorYearProduct" },
      },
    });
  });

  it("a team name's query never carries the player preselect", async () => {
    const m = new WalkMemory();
    m.loadFacts(async () => facts({ kind: "team", name: "Padres" }) as LeafFacts);
    await flush();
    renderHook(() =>
      useNameLookup({ memory: m, cardId: "c1" as never, kind: "team", name: "Padres", sportId: "sport-home" as never }),
    );
    expect(queryArgs.at(-1)?.args).not.toHaveProperty("preselect");
  });

  it("facts that failed are not a claim: lookups go ahead without them", async () => {
    const m = new WalkMemory();
    m.loadFacts(() => Promise.reject(new Error("down")));
    await flush();
    expect(m.factsLoading()).toBe(false);
    expect(m.factsSettled()).toBe(true);
    renderHook(() =>
      useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: "sport-1" as never }),
    );
    const args = queryArgs.at(-1)?.args as Record<string, unknown>;
    expect(args).not.toBe("skip");
    expect(args).not.toHaveProperty("preselect");
    expect(args).not.toHaveProperty("historyPlayerIds");
  });

  it("is asked once per walk: a second load, or one after a failure, does nothing", async () => {
    const m = new WalkMemory();
    const run = vi.fn().mockRejectedValue(new Error("down"));
    m.loadFacts(run);
    m.loadFacts(run);
    await flush();
    m.loadFacts(run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a name is first asked in the facts' sport, else the set's", async () => {
    const m = new WalkMemory();
    m.loadFacts(async () => facts());
    await flush();
    expect(m.defaultSportFor("player", "Jackson Merrill", "sport-set" as never)).toBe("sport-home");
    expect(m.defaultSportFor("player", "Someone Else", "sport-set" as never)).toBe("sport-set");
  });

  describe("Edit on a linked name (a set-history link made at commit has no facts)", () => {
    const empty = () => ({ gateItems: [] }) as unknown as LeafFacts;

    it("asks the facts again once the write has re-opened the name, holds lookups meanwhile, then asks in the linked player's sport with the history pick", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValueOnce(empty());
      m.loadFacts(run);
      await flush();
      expect(m.defaultSportFor("player", "Kendry Morales", "sport-set" as never)).toBe("sport-set");

      const write = deferred<boolean>();
      const second = deferred<LeafFacts>();
      run.mockReturnValueOnce(second.promise);
      let result: Promise<boolean> | undefined;
      await act(async () => {
        result = m.reopenName("player", "Kendry Morales", () => write.promise);
      });
      // The write is in flight: lookups already wait, so nothing is asked in the set's sport.
      expect(m.factsLoading()).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);

      await act(async () => write.resolve(true));
      expect(run).toHaveBeenCalledTimes(2);
      expect(m.factsLoading()).toBe(true);
      await act(async () => second.resolve(facts({ name: "Kendry Morales", sportId: "sport-football" as never })));
      expect(await result).toBe(true);
      expect(m.factsLoading()).toBe(false);
      expect(m.defaultSportFor("player", "Kendry Morales", "sport-set" as never)).toBe("sport-football");

      renderHook(() =>
        useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Kendry Morales", sportId: "sport-football" as never }),
      );
      expect(queryArgs.at(-1)?.args).toMatchObject({
        sportId: "sport-football",
        historyPlayerIds: ["p-hist"],
        preselect: { playerId: "p-1" },
      });
    });

    it("does not ask when the write fails, and does not ask for a name the facts already hold", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValue(facts());
      m.loadFacts(run);
      await flush();
      expect(await m.reopenName("player", "Kendry Morales", async () => false)).toBe(false);
      expect(m.factsLoading()).toBe(false);
      expect(await m.reopenName("player", "Jackson Merrill", async () => true)).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it("a facts call that fails is not a claim: the name is asked in the set's sport", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValueOnce(empty());
      m.loadFacts(run);
      await flush();
      run.mockRejectedValueOnce(new Error("down"));
      expect(await m.reopenName("player", "Kendry Morales", async () => true)).toBe(true);
      expect(m.factsLoading()).toBe(false);
      expect(m.defaultSportFor("player", "Kendry Morales", "sport-set" as never)).toBe("sport-set");
    });

    it("with no walk facts (a tile alone) it is just the write", async () => {
      const m = new WalkMemory();
      const write = vi.fn().mockResolvedValue(true);
      expect(await m.reopenName("player", "Kendry Morales", write)).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
    });
  });
});

describe("WalkMemory answers on the open card", () => {
  it("remembers a ruling in the order given, forgets one, and drops everything when the walk leaves the card", () => {
    const m = new WalkMemory();
    m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
    m.rememberAnswer("c1", "player", "B Two", { kind: "notEntity", printed: "B Two" });
    m.rememberAnswer("c1", "team", "Padres", { kind: "linkTeam", printed: "Padres", teamId: "t1" as never });
    m.rememberAnswer("c2", "player", "C Three", { kind: "notEntity", printed: "C Three" });
    expect(m.answersOn("c1", "player").map((a) => a.printed)).toEqual(["A One", "B Two"]);
    expect(m.answersOn("c1", "team")).toHaveLength(1);
    m.forgetAnswer("c1", "player", "a one");
    expect(m.answersOn("c1", "player").map((a) => a.printed)).toEqual(["B Two"]);
    m.leaveCard("c1");
    expect(m.answersOn("c1", "player")).toEqual([]);
    expect(m.answersOn("c1", "team")).toEqual([]);
    expect(m.answersOn("c2", "player")).toHaveLength(1);
  });

  it("a player made on the open card is remembered for that card only, and goes when the walk leaves it (NEO-657)", () => {
    const m = new WalkMemory();
    m.rememberMadePlayer("c1", "p1");
    expect(m.madeOnCard("c1", "p1")).toBe(true);
    expect(m.madeOnCard("c1", "p2")).toBe(false);
    expect(m.madeOnCard("c2", "p1")).toBe(false);
    m.leaveCard("c1");
    expect(m.madeOnCard("c1", "p1")).toBe(false);
  });

  it("a cleared career gap is keyed by card, player AND team, and survives leaving the card (NEO-842)", () => {
    const m = new WalkMemory();
    expect(m.gapCleared("c1", "p1", "t1")).toBe(false);
    m.setGapCleared("c1", "p1", "t1", true);
    expect(m.gapCleared("c1", "p1", "t1")).toBe(true);
    expect(m.gapCleared("c1", "p1", "t2")).toBe(false);
    expect(m.gapCleared("c1", "p2", "t1")).toBe(false);
    expect(m.gapCleared("c2", "p1", "t1")).toBe(false);
    // Back to the card in the same sitting still reads it.
    m.leaveCard("c1");
    expect(m.gapCleared("c1", "p1", "t1")).toBe(true);
    m.setGapCleared("c1", "p1", "t1", false);
    expect(m.gapCleared("c1", "p1", "t1")).toBe(false);
  });

  it("clearing a gap tells subscribers once, and only on a change (NEO-842)", () => {
    const m = new WalkMemory();
    const heard = vi.fn();
    m.subscribe(heard);
    m.setGapCleared("c1", "p1", "t1", true);
    m.setGapCleared("c1", "p1", "t1", true);
    expect(heard).toHaveBeenCalledTimes(1);
    m.setGapCleared("c1", "p1", "t1", false);
    m.setGapCleared("c1", "p1", "t1", false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("leaving a card keeps the rows it queued for the sitting (the walk may come back)", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    await m.ensureRun("c1", ITEM, io());
    m.leaveCard("c1");
    expect(m.hasRow("leaf-1", ITEM)).toBe(true);
  });
});

describe("nothing is stored", () => {
  it("a whole sitting writes nothing to sessionStorage or localStorage", async () => {
    const m = new WalkMemory();
    m.loadFacts(async () => ({ gateItems: [] }) as unknown as LeafFacts);
    m.setLeaf("leaf-1" as never);
    await m.ensureRun("c1", ITEM, io());
    await m.retryLookup("c2", ITEM, io());
    m.queueBulk(["c1"]);
    m.noteWrite();
    m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
    m.keepPick("c1", { field: "teams", values: [], picked: ["Padres"], typed: false });
    m.forgetAnswer("c1", "player", "A One");
    m.dropPick("c1", "teams");
    m.leaveCard("c1");
    await flush();
    // Storage.prototype.setItem covers both areas.
    expect(localSet).not.toHaveBeenCalled();
    expect(window.sessionStorage.length).toBe(0);
    expect(window.localStorage.length).toBe(0);
  });
});

describe("hooks", () => {
  it("useNameLookup reads the row's answer with a live query once its sport is known, and not before", async () => {
    const m = new WalkMemory();
    queries["tidyLookups.nameLookup"] = { status: "ready", enrichment: { wikidataId: "Q1" } };
    const { result, rerender } = renderHook(
      ({ sportId }: { sportId: string | undefined }) =>
        useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: sportId as never }),
      { initialProps: { sportId: undefined as string | undefined } },
    );
    expect(queryArgs.at(-1)).toEqual({ ref: "tidyLookups.nameLookup", args: "skip" });
    expect(result.current.lookup).toBeUndefined();
    rerender({ sportId: "sport-1" });
    expect(queryArgs.at(-1)).toEqual({
      ref: "tidyLookups.nameLookup",
      args: { cardId: "c1", kind: "player", name: "Jackson Merrill", sportId: "sport-1" },
    });
    expect(result.current.lookup).toEqual({ status: "ready", enrichment: { wikidataId: "Q1" } });
  });

  it("useNameLookup runs the open card's row once while it reads pending (the open card goes first)", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-7" as never]);
    queries["tidyLookups.nameLookup"] = { status: "pending" };
    const { rerender } = renderHook(() =>
      useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: "sport-1" as never }),
    );
    await flush();
    rerender();
    await flush();
    expect(actions["tidyLookups.runNow"]).toHaveBeenCalledTimes(1);
    expect(actions["tidyLookups.runNow"]).toHaveBeenCalledWith({ rowId: "row-7" });
    expect(mutations["tidyLookups.enqueue"]).not.toHaveBeenCalled();
  });

  it("useNameLookup does not run a row that has landed", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    queries["tidyLookups.nameLookup"] = { status: "ready" };
    renderHook(() =>
      useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: "sport-1" as never }),
    );
    await flush();
    expect(actions["tidyLookups.runNow"]).not.toHaveBeenCalled();
    expect(mutations["tidyLookups.enqueue"]).not.toHaveBeenCalled();
  });

  it("a Sport chip change queues that one item and runs it", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    queries["tidyLookups.nameLookup"] = { status: "pending" };
    mutations["tidyLookups.enqueue"] = vi.fn(async () => ["row-2"]);
    const { rerender } = renderHook(
      ({ sportId }: { sportId: string }) =>
        useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: sportId as never }),
      { initialProps: { sportId: "sport-1" } },
    );
    await flush();
    rerender({ sportId: "sport-2" });
    await flush();
    expect(mutations["tidyLookups.enqueue"]).toHaveBeenLastCalledWith({
      leafId: "leaf-1",
      items: [{ kind: "player", name: "Jackson Merrill", sportId: "sport-2", cardId: "c1" }],
    });
    expect(actions["tidyLookups.runNow"]).toHaveBeenLastCalledWith({ rowId: "row-2" });
  });

  const CANDIDATES = {
    status: "ready",
    enrichment: { existingCandidates: [{ playerId: "p1" }, { playerId: "p2" }] },
  };
  const mountLookup = (m: WalkMemory) =>
    renderHook(
      ({ sportId }: { sportId: string }) =>
        useNameLookup({ memory: m, cardId: "c1" as never, kind: "player", name: "Jackson Merrill", sportId: sportId as never }),
      { initialProps: { sportId: "sport-1" } },
    );

  it("useNameLookup's retry is retry plus runNow, and Add anyway is the full flag on the query for this sport only", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-7" as never]);
    queries["tidyLookups.nameLookup"] = CANDIDATES;
    const { result, rerender } = mountLookup(m);
    await act(async () => result.current.retry());
    expect(mutations["tidyLookups.retry"]).toHaveBeenCalledWith({ rowId: "row-7" });
    expect(actions["tidyLookups.runNow"]).toHaveBeenCalledWith({ rowId: "row-7" });
    await act(async () => result.current.askFull());
    expect(queryArgs.at(-1)?.args).toMatchObject({ full: true });
    // The answer was held back: Add anyway queues the real lookup and runs it now.
    expect(mutations["tidyLookups.retry"]).toHaveBeenCalledTimes(2);
    expect(actions["tidyLookups.runNow"]).toHaveBeenCalledTimes(2);
    rerender({ sportId: "sport-2" });
    expect(queryArgs.at(-1)?.args).not.toHaveProperty("full");
  });

  it("Add anyway does nothing for a settled answer that held nothing back, and goes out full for a pending one, no answer yet, or a held-back one", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    const noFull = () => queryArgs.every((q) => !(q.args as object)?.hasOwnProperty?.("full"));
    for (const answer of [
      { status: "error" },
      { status: "ready" },
      { status: "ready", enrichment: { wikidataId: "Q1" } },
      { status: "ready", enrichment: { existingCandidates: [] } },
    ]) {
      queries["tidyLookups.nameLookup"] = answer;
      queryArgs.length = 0;
      const { result, unmount } = mountLookup(m);
      act(() => result.current.askFull());
      expect(noFull()).toBe(true);
      unmount();
    }
    for (const answer of [
      { status: "pending" },
      undefined,
      { status: "ready", enrichment: { preselect: { playerId: "p1", name: "Jackson Merrill" } } },
      CANDIDATES,
    ]) {
      queries["tidyLookups.nameLookup"] = answer;
      queryArgs.length = 0;
      const { result, unmount } = mountLookup(m);
      await act(async () => result.current.askFull());
      expect(queryArgs.at(-1)?.args).toMatchObject({ full: true });
      unmount();
    }
  });

  it("while the full query loads the last answer stays on screen as pending, then the full answer replaces it", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    let fullAnswer: unknown = undefined;
    queries["tidyLookups.nameLookup"] = (args: { full?: true }) => (args.full ? fullAnswer : CANDIDATES);
    const { result, rerender } = mountLookup(m);
    expect(result.current.lookup).toEqual(CANDIDATES);
    await act(async () => result.current.askFull());
    expect(result.current.lookup).toEqual({ ...CANDIDATES, status: "pending" });
    fullAnswer = { status: "ready", enrichment: { wikidataId: "Q9" } };
    rerender({ sportId: "sport-1" });
    expect(result.current.lookup).toEqual(fullAnswer);
  });

  it("a name the server has no row for (it expired) drops its cached row and ran mark and is queued afresh", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRowIds("leaf-1" as never, [ITEM], ["row-old" as never]);
    mutations["tidyLookups.enqueue"] = vi.fn(async () => ["row-new"]);
    queries["tidyLookups.nameLookup"] = { status: "pending" };
    const { rerender } = mountLookup(m);
    await flush();
    expect(actions["tidyLookups.runNow"]).toHaveBeenLastCalledWith({ rowId: "row-old" });
    expect(mutations["tidyLookups.enqueue"]).not.toHaveBeenCalled();
    // The row is reaped: the query now says it is missing.
    queries["tidyLookups.nameLookup"] = { status: "pending", missing: true };
    rerender({ sportId: "sport-1" });
    await flush();
    expect(mutations["tidyLookups.enqueue"]).toHaveBeenCalledTimes(1);
    expect(mutations["tidyLookups.enqueue"]).toHaveBeenCalledWith({
      leafId: "leaf-1",
      items: [{ kind: "player", name: "Jackson Merrill", sportId: "sport-1", cardId: "c1" }],
    });
    expect(actions["tidyLookups.runNow"]).toHaveBeenLastCalledWith({ rowId: "row-new" });
    // The new row reads queued: nothing is asked a third time.
    queries["tidyLookups.nameLookup"] = { status: "pending" };
    rerender({ sportId: "sport-1" });
    await flush();
    expect(mutations["tidyLookups.enqueue"]).toHaveBeenCalledTimes(1);
    expect(actions["tidyLookups.runNow"]).toHaveBeenCalledTimes(2);
  });

  it("useLeafFacts asks tidyLeafFacts once for the leaf", async () => {
    const m = new WalkMemory();
    const run = (actions["selectorOptions.tidyLeafFacts"] = vi.fn().mockResolvedValue({ gateItems: [] }));
    const { rerender } = renderHook(() => useLeafFacts(m, "leaf-1" as never));
    rerender();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ selectorOptionId: "leaf-1" });
  });

  it("useWalkMemory re-renders the caller when the memory changes, and works with no provider", async () => {
    const m = new WalkMemory();
    function Probe() {
      const memory = useWalkMemory();
      return <p>{`answers:${memory.answersOn("c1", "player").length}`}</p>;
    }
    render(
      <WalkMemoryProvider value={m}>
        <Probe />
      </WalkMemoryProvider>,
    );
    expect(screen.getByText("answers:0")).toBeTruthy();
    act(() => m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" }));
    expect(screen.getByText("answers:1")).toBeTruthy();
    render(<Probe />);
    expect(screen.getAllByText("answers:0")).toHaveLength(1);
  });
});

describe("pendingNamesOf", () => {
  it("lists a card's waiting players then teams, and skips blank names", () => {
    expect(
      pendingNamesOf({ pendingPlayerNames: ["A One", "  "], pendingTeamNames: ["Padres"] }),
    ).toEqual([
      { kind: "player", name: "A One" },
      { kind: "team", name: "Padres" },
    ]);
    expect(pendingNamesOf({})).toEqual([]);
  });
});

describe("useLinkOnOpen (NEO-680)", () => {
  type Card = { _id: never; pendingPlayerNames?: readonly string[] };
  const row = (id: string, waiting?: string[]): Card => ({ _id: id as never, pendingPlayerNames: waiting });
  const linkOnOpen = () => mutations["tidyCards.linkOnOpen"];
  const onLinked = vi.fn();
  beforeEach(() => onLinked.mockClear());

  it("asks once when a card with waiting names opens, however often it re-renders", async () => {
    const m = new WalkMemory();
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: row("c1", ["Hye-Seong Kim"]) },
    });
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
    expect(linkOnOpen()).toHaveBeenCalledWith({ cardId: "c1" });
    rerender({ card: row("c1", ["Hye-Seong Kim"]) });
    rerender({ card: row("c1", []) });
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
  });

  it("does not ask for a card with nothing waiting, or with no card open", async () => {
    const m = new WalkMemory();
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: undefined as Card | undefined },
    });
    rerender({ card: row("c1", []) });
    rerender({ card: row("c2") });
    await flush();
    expect(linkOnOpen()?.mock.calls ?? []).toEqual([]);
  });

  it("asks again when the card is opened again, and sends the names the operator took back (never re-linked)", async () => {
    const m = new WalkMemory();
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: row("c1", ["Hye-Seong Kim"]) as Card | undefined },
    });
    await flush();
    m.holdBackFromLink("c1", "player", "Hye-Seong Kim");
    // Edit is an answer, and an answer is a write: the card is looked at again when it is next opened.
    m.noteWrite();
    // Edit put the name back to waiting; the card stays open: no second call.
    rerender({ card: row("c1", ["Hye-Seong Kim"]) });
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
    // The walk moves on and comes back: the card is opened again, holding the name back.
    rerender({ card: row("c2", ["Juan Soto"]) });
    rerender({ card: row("c1", ["Hye-Seong Kim", "Juan Soto"]) });
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(3);
    expect(linkOnOpen()).toHaveBeenLastCalledWith({ cardId: "c1", skip: ["Hye-Seong Kim"] });
  });

  it("holds back only names this card still waits on, and leaving the card keeps the hold for the sitting", async () => {
    const m = new WalkMemory();
    m.holdBackFromLink("c1", "player", "Hye-Seong Kim");
    m.holdBackFromLink("c1", "player", "Gone From Card");
    m.holdBackFromLink("c2", "player", "Other Card");
    m.leaveCard("c1");
    renderHook(() => useLinkOnOpen(m, row("c1", ["hye-seong KIM", "Juan Soto"]), onLinked));
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledWith({ cardId: "c1", skip: ["Hye-Seong Kim"] });
  });

  it("a failed call is swallowed: the names simply stay waiting", async () => {
    const m = new WalkMemory();
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => Promise.reject(new Error("offline")));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hye-Seong Kim"]), onLinked));
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
  });

  it("says what it linked once the call returns, and says nothing when nothing linked", async () => {
    const m = new WalkMemory();
    mutations["tidyCards.linkOnOpen"] = vi.fn(() =>
      Promise.resolve([{ printed: "Hyeseong Kim", player: "Hye-Seong Kim" }]),
    );
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked));
    await flush();
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(onLinked).toHaveBeenCalledWith("Linked Hyeseong Kim to Hye-Seong Kim.");

    onLinked.mockClear();
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => Promise.resolve(null));
    renderHook(() => useLinkOnOpen(m, row("c9", ["Nobody"]), onLinked));
    await flush();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it("a card the open pass or the pick's check already looked at since the last write is not asked again, and says what was linked ahead (NEO-694)", async () => {
    const m = new WalkMemory();
    m.finishBulk(["c1"], m.sendBulk(["c1"]));
    m.addLinkNote("c1", "Linked Hyeseong Kim to Hye-Seong Kim.");
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked));
    await flush();
    expect(linkOnOpen()?.mock.calls ?? []).toEqual([]);
    expect(onLinked).toHaveBeenCalledWith("Linked Hyeseong Kim to Hye-Seong Kim.");
    expect(m.isLinkingOnOpen("c1")).toBe(false);
  });

  it("a card last looked at before a later write is asked again on open (NEO-694)", async () => {
    const m = new WalkMemory();
    m.finishBulk(["c1"], m.sendBulk(["c1"]));
    m.noteWrite();
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked));
    await flush();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
  });

  it("holds the card while the call is in flight, and lets go after it resolves (NEO-680)", async () => {
    const m = new WalkMemory();
    let finish: (v: unknown) => void = () => {};
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => new Promise((r) => (finish = r)));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked));
    expect(m.isLinkingOnOpen("c1")).toBe(true);
    expect(m.isLinkingOnOpen("c2")).toBe(false);
    finish(null);
    await flush();
    expect(m.isLinkingOnOpen("c1")).toBe(false);
  });

  it("holds a card from its very first render, before any effect runs (NEO-680)", () => {
    const m = new WalkMemory();
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => new Promise(() => {}));
    const seen: boolean[] = [];
    function Host({ card }: { card: Card }) {
      useLinkOnOpen(m, card, onLinked);
      return <Row />;
    }
    // Stands for a row below the walk: it reads the hold while it renders.
    function Row() {
      seen.push(m.isLinkingOnOpen("c1"));
      return null;
    }
    render(<Host card={row("c1", ["Hyeseong Kim"])} />);
    expect(seen[0]).toBe(true);
  });

  it("lets go after the call rejects (NEO-680)", async () => {
    const m = new WalkMemory();
    let fail: (e: unknown) => void = () => {};
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => new Promise((_r, rej) => (fail = rej)));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked));
    expect(m.isLinkingOnOpen("c1")).toBe(true);
    fail(new Error("offline"));
    await flush();
    expect(m.isLinkingOnOpen("c1")).toBe(false);
  });

  it("holds nothing when no call is made: no waiting names, or the card already opened (NEO-680)", async () => {
    const m = new WalkMemory();
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: row("c1") as Card | undefined },
    });
    expect(m.isLinkingOnOpen("c1")).toBe(false);
    rerender({ card: row("c2", ["Hyeseong Kim"]) });
    await flush();
    expect(m.isLinkingOnOpen("c2")).toBe(false);
    rerender({ card: row("c2", ["Hyeseong Kim"]) });
    expect(m.isLinkingOnOpen("c2")).toBe(false);
  });

  it("says nothing when the walk has left the card before the call returns", async () => {
    const m = new WalkMemory();
    let finish: (v: unknown) => void = () => {};
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => new Promise((r) => (finish = r)));
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: row("c1", ["Hyeseong Kim"]) as Card | undefined },
    });
    rerender({ card: row("c2") });
    finish([{ printed: "Hyeseong Kim", player: "Hye-Seong Kim" }]);
    await flush();
    expect(onLinked).not.toHaveBeenCalled();
  });
});

describe("WalkMemory Edit names (NEO-706)", () => {
  const facts = (over: Partial<LeafFacts["gateItems"][number]> = {}) =>
    ({
      gateItems: [{ kind: "player", name: "Jackson Merrill", sportId: "sport-home", ...over }],
    }) as unknown as LeafFacts;
  const empty = () => ({ gateItems: [] }) as unknown as LeafFacts;

  describe("reopenNames", () => {
    it("asks the facts again once the write has landed, holds lookups meanwhile, and returns the write's result", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValueOnce(empty());
      m.loadFacts(run);
      await flush();

      const write = deferred<{ linked: string[] }>();
      const second = deferred<LeafFacts>();
      run.mockReturnValueOnce(second.promise);
      let result: Promise<{ linked: string[] }> | undefined;
      await act(async () => {
        result = m.reopenNames("player", () => write.promise);
      });
      expect(m.factsLoading()).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);

      await act(async () => write.resolve({ linked: ["x"] }));
      expect(run).toHaveBeenCalledTimes(2);
      expect(m.factsLoading()).toBe(true);
      await act(async () => second.resolve(facts({ name: "Kendry Morales", sportId: "sport-football" as never })));
      expect(await result).toEqual({ linked: ["x"] });
      expect(m.factsLoading()).toBe(false);
      expect(m.defaultSportFor("player", "Kendry Morales", "sport-set" as never)).toBe("sport-football");
    });

    it("re-asks even for a name the facts already hold", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValue(facts());
      m.loadFacts(run);
      await flush();
      await m.reopenNames("player", async () => "ok");
      expect(run).toHaveBeenCalledTimes(2);
    });

    it("passes the write's throw through untouched, asks nothing and releases the lookups", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValue(empty());
      m.loadFacts(run);
      await flush();
      const boom = new Error("refused");
      await expect(
        m.reopenNames("player", async () => {
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(run).toHaveBeenCalledTimes(1);
      expect(m.factsLoading()).toBe(false);
    });

    it("a facts call that fails is not a claim: the write's result still comes back and lookups are released", async () => {
      const m = new WalkMemory();
      const run = vi.fn<() => Promise<LeafFacts>>().mockResolvedValueOnce(empty());
      m.loadFacts(run);
      await flush();
      run.mockRejectedValueOnce(new Error("down"));
      expect(await m.reopenNames("player", async () => "ok")).toBe("ok");
      expect(m.factsLoading()).toBe(false);
      expect(m.defaultSportFor("player", "Kendry Morales", "sport-set" as never)).toBe("sport-set");
    });

    it("with no walk facts (a tile alone) it is just the write", async () => {
      const m = new WalkMemory();
      const write = vi.fn().mockResolvedValue("ok");
      expect(await m.reopenNames("player", write)).toBe("ok");
      expect(write).toHaveBeenCalledTimes(1);
    });
  });

  describe("forgetAnswersOn", () => {
    it("removes every answer on that card and kind, and only those", () => {
      const m = new WalkMemory();
      m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
      m.rememberAnswer("c1", "player", "B Two", { kind: "notEntity", printed: "B Two" });
      m.rememberAnswer("c1", "team", "Padres", { kind: "linkTeam", printed: "Padres", teamId: "t1" as never });
      m.rememberAnswer("c2", "player", "C Three", { kind: "notEntity", printed: "C Three" });
      m.forgetAnswersOn("c1", "player");
      expect(m.answersOn("c1", "player")).toEqual([]);
      expect(m.answersOn("c1", "team")).toHaveLength(1);
      expect(m.answersOn("c2", "player")).toHaveLength(1);
    });

    it("does not touch a card whose id merely starts with the same text", () => {
      const m = new WalkMemory();
      m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
      m.rememberAnswer("c10", "player", "B Two", { kind: "notEntity", printed: "B Two" });
      m.forgetAnswersOn("c1", "player");
      expect(m.answersOn("c10", "player")).toHaveLength(1);
    });

    it("is a no-op that does not re-render when the card has no answers", () => {
      const m = new WalkMemory();
      const seen = vi.fn();
      const unsub = m.subscribe(seen);
      m.forgetAnswersOn("c1", "player");
      expect(seen).not.toHaveBeenCalled();
      unsub();
    });
  });
});

describe("WalkMemory hasOperatorWork (NEO-737)", () => {
  it("is true for a card with an answer, a kept source pick or a name taken back, and only for that card", () => {
    const m = new WalkMemory();
    expect(m.hasOperatorWork("c1")).toBe(false);
    m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
    expect(m.hasOperatorWork("c1")).toBe(true);
    expect(m.hasOperatorWork("c10")).toBe(false);
    m.keepPick("c2", { field: "teams", values: [], picked: ["Padres"], typed: false });
    expect(m.hasOperatorWork("c2")).toBe(true);
    m.holdBackFromLink("c3", "player", "B Two");
    expect(m.hasOperatorWork("c3")).toBe(true);
  });

  it("goes when the walk leaves the card's answers and picks", () => {
    const m = new WalkMemory();
    m.rememberAnswer("c1", "player", "A One", { kind: "notEntity", printed: "A One" });
    m.leaveCard("c1");
    expect(m.hasOperatorWork("c1")).toBe(false);
  });
});

/**
 * NEO-862 — a name the set already answered. The walk's calls are only a hint that
 * `tidyCards.linkSetPicks` is worth a scan: today's link goes first with today's
 * args, the action follows only for hinted names still waiting, and a trailing
 * link (a mutation resolves after the client has seen its writes, an action does
 * not) follows only when the action wrote.
 */
describe("a set pick on the open card (NEO-862, useLinkOnOpen)", () => {
  type Card = { _id: never; pendingPlayerNames?: readonly string[] };
  const row = (id: string, waiting?: string[]): Card => ({ _id: id as never, pendingPlayerNames: waiting });
  const linkOnOpen = () => mutations["tidyCards.linkOnOpen"];
  const linkSetPicks = () => actions["tidyCards.linkSetPicks"];
  const onLinked = vi.fn();
  // The hook waits a macrotask before the action (the rows must show the first call's writes).
  // Virtual time, not a wall-clock wait: a real 5 ms timer races the hook's own macrotask hops
  // (a loaded runner fires it first, before the rejection/release has happened). Advancing fake
  // timers runs every hop the hook schedules, with the microtasks between them, deterministically
  // (`shouldAdvanceTime` keeps a bare `await runOpenPass(...)` moving, as it did on real timers).
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(200)));
  const NOTE_A = { printed: "Kim H", player: "Hye-Seong Kim" };
  const hinted = async (names: string[] = ["Bo Jackson"]) => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.loadFacts(async () => ({ gateItems: [], setPickNames: names }) as unknown as LeafFacts);
    await flush();
    return m;
  };
  /** A leaf row that links "Bo Jackson" to the given players (what the leaf has answered). */
  const leafRows = (...players: string[]) =>
    new Map<string, unknown>(
      players.map((p, i) => [`other-${i}`, { playerLinks: [{ playerId: p, nameOnCard: "Bo Jackson" }] }]),
    );
  beforeEach(() => onLinked.mockClear());

  it("with no hint makes exactly today's call with today's args and never the action", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson", "Juan Soto"]), onLinked));
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
    expect(linkOnOpen()).toHaveBeenCalledWith({ cardId: "c1" });
    expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
  });

  it("makes today's link first, then the action for hinted names still waiting, and no trailing link when it wrote nothing", async () => {
    const m = await hinted(["Bo Jackson", "Kim H"]);
    const order: string[] = [];
    const first = deferred<unknown>();
    mutations["tidyCards.linkOnOpen"] = vi.fn(() => {
      order.push("link");
      return order.length === 1 ? first.promise : Promise.resolve([]);
    });
    actions["tidyCards.linkSetPicks"] = vi.fn(async () => {
      order.push("picks");
      return { linked: [], wrote: false };
    });
    const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
      initialProps: { card: row("c1", ["Kim H", "Bo Jackson", "Unhinted Name"]) },
    });
    await settle();
    expect(order).toEqual(["link"]);
    // The link took Kim H; the action is for Bo Jackson only (hinted and still waiting).
    rerender({ card: row("c1", ["Bo Jackson", "Unhinted Name"]) });
    first.resolve([NOTE_A]);
    await settle();
    expect(order).toEqual(["link", "picks"]);
    expect(linkSetPicks()).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "c1", names: ["Bo Jackson"] }] });
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
  });

  it("follows the action with one more link only when it wrote", async () => {
    const m = await hinted();
    actions["tidyCards.linkSetPicks"] = vi.fn(async () => ({ linked: [], wrote: true }));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledTimes(2);
  });

  it("holds the card until the last call settles, then releases it", async () => {
    const m = await hinted();
    const trailing = deferred<unknown>();
    const action = deferred<{ linked: never[]; wrote: boolean }>();
    mutations["tidyCards.linkOnOpen"] = vi.fn().mockResolvedValueOnce([]).mockReturnValueOnce(trailing.promise);
    actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(m.isLinkingOnOpen("c1")).toBe(true);
    action.resolve({ linked: [], wrote: true });
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledTimes(2);
    expect(m.isLinkingOnOpen("c1")).toBe(true);
    trailing.resolve([]);
    await settle();
    expect(m.isLinkingOnOpen("c1")).toBe(false);
  });

  it("keeps the first call's notes and releases the card when the action fails", async () => {
    const m = await hinted();
    mutations["tidyCards.linkOnOpen"] = vi.fn(async () => [NOTE_A]);
    actions["tidyCards.linkSetPicks"] = vi.fn(async () => {
      throw new Error("offline");
    });
    const { result } = renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    void result;
    await settle();
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(onLinked).toHaveBeenCalledWith("Linked Kim H to Hye-Seong Kim.");
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
    expect(m.isLinkingOnOpen("c1")).toBe(false);
    expect(m.isCheckedSinceWrite("c1")).toBe(true);
  });

  it("says each call's notes once: the link's, the action's and the trailing link's", async () => {
    const m = await hinted();
    mutations["tidyCards.linkOnOpen"] = vi
      .fn()
      .mockResolvedValueOnce([NOTE_A])
      .mockResolvedValueOnce([{ printed: "Z Z", player: "Zed Zee" }]);
    actions["tidyCards.linkSetPicks"] = vi.fn(async () => ({
      linked: [{ cardId: "c1", printed: "Soto J", player: "Juan Soto" }],
      wrote: true,
    }));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(onLinked.mock.calls.map((c) => c[0])).toEqual([
      "Linked Kim H to Hye-Seong Kim.",
      "Linked Soto J to Juan Soto.",
      "Linked Z Z to Zed Zee.",
    ]);
  });

  it("is triggered by the leaf's rows when they link the name to exactly one player", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRows(leafRows("p-1"));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkSetPicks()).toHaveBeenCalledTimes(1);
    expect(linkSetPicks()).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "c1", names: ["Bo Jackson"] }] });
  });

  it("is not triggered when the leaf links the name to two players", async () => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.noteRows(leafRows("p-1", "p-2"));
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledTimes(1);
    expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
  });

  it("is not triggered for a name the facts do not list and no row links", async () => {
    const m = await hinted(["Someone Else"]);
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
  });

  it("never sends a name the operator took back with Edit before the calls", async () => {
    const m = await hinted();
    m.holdBackFromLink("c1", "player", "Bo Jackson");
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledWith({ cardId: "c1", skip: ["Bo Jackson"] });
    expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
  });

  it("holds a name back from the trailing link when Edit took it back while the action ran", async () => {
    const m = await hinted();
    const action = deferred<{ linked: never[]; wrote: boolean }>();
    actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkSetPicks()).toHaveBeenCalledTimes(1);
    m.holdBackFromLink("c1", "player", "Bo Jackson");
    action.resolve({ linked: [], wrote: true });
    await settle();
    expect(linkOnOpen()).toHaveBeenCalledTimes(2);
    expect(linkOnOpen()).toHaveBeenLastCalledWith({ cardId: "c1", skip: ["Bo Jackson"] });
  });

  describe("names left waiting are read from the memory's live row (NEO-862)", () => {
    /** The row as the walk sees it once the first call has linked Bo Jackson: only Kim H still waits. */
    const afterLink = new Map<string, unknown>([["c1", { _id: "c1", pendingPlayerNames: ["Kim H"] }]]);

    it("the walk has left the card before the first call returns: a name that call linked is not sent", async () => {
      const m = await hinted(["Bo Jackson", "Kim H"]);
      const first = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue([]);
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson", "Kim H"]) },
      });
      await settle();
      rerender({ card: row("c2", ["Juan Soto"]) });
      m.noteRows(afterLink);
      first.resolve([NOTE_A]);
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledTimes(1);
      expect(linkSetPicks()).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "c1", names: ["Kim H"] }] });
    });

    it("Skip, Back, then Edit on the name still waiting: nothing is sent, so the Edit is not undone", async () => {
      const m = await hinted(["Bo Jackson", "Kim H"]);
      const first = deferred<unknown>();
      const again = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce([])
        .mockReturnValueOnce(again.promise)
        .mockResolvedValue([]);
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson", "Kim H"]) },
      });
      await settle();
      rerender({ card: row("c2", ["Juan Soto"]) });
      rerender({ card: row("c1", ["Bo Jackson", "Kim H"]) });
      await settle();
      m.noteRows(afterLink);
      m.holdBackFromLink("c1", "player", "Kim H");
      first.resolve([NOTE_A]);
      again.resolve([]);
      await settle();
      expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
    });

    it("with no row for the card, the names from when it opened are used", async () => {
      const m = await hinted(["Bo Jackson"]);
      renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "c1", names: ["Bo Jackson"] }] });
    });
  });

  it("is never sent for the same card and name by the open card and the open pass at once", async () => {
    const m = await hinted();
    const action = deferred<{ linked: never[]; wrote: boolean }>();
    actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
    renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
    await settle();
    expect(linkSetPicks()).toHaveBeenCalledTimes(1);
    const rows = new Map([["c1", { _id: "c1", pendingPlayerNames: ["Bo Jackson"] }]]);
    const passPicks = vi.fn(async () => ({ linked: [], wrote: false }));
    await runOpenPass(m, {
      leafId: "leaf-1" as never,
      setSportId: "sport-set" as never,
      cardIds: ["c1"],
      rows: () => rows as never,
      link: vi.fn(async () => ({ linked: [], unvisited: [] })) as never,
      linkSetPicks: passPicks,
      io: io(),
      onLinked: vi.fn(),
    });
    expect(passPicks).not.toHaveBeenCalled();
    action.resolve({ linked: [], wrote: false });
    await settle();
  });
});

describe("a set pick in the open pass (NEO-862, runOpenPass)", () => {
  type Row = {
    _id: string;
    selectorOptionId?: string;
    pendingPlayerNames?: string[];
    pendingTeamNames?: string[];
    playerLinks?: Array<{ nameOnCard: string; playerId?: string }>;
  };
  const rowsOf = (list: Row[]) => new Map(list.map((r) => [r._id, r as never]));
  const NOTE = { cardId: "a", printed: "Kim H", player: "Hye-Seong Kim" };
  const none = { linked: [], unvisited: [] as string[] };

  async function setup(
    rows: () => Map<string, never>,
    over: {
      link?: ReturnType<typeof vi.fn>;
      picks?: ReturnType<typeof vi.fn>;
      cardIds?: string[];
      hint?: string[];
      m?: WalkMemory;
    } = {},
  ) {
    const m = over.m ?? new WalkMemory();
    m.setLeaf("leaf-1" as never);
    if (over.hint) {
      m.loadFacts(async () => ({ gateItems: [], setPickNames: over.hint }) as unknown as LeafFacts);
      await flush();
    }
    const calls = io();
    const link = over.link ?? vi.fn(async () => none);
    const picks = over.picks ?? vi.fn(async () => ({ linked: [], wrote: false }));
    const run = () =>
      runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: over.cardIds ?? ["a"],
        rows,
        link: link as never,
        linkSetPicks: picks as never,
        io: calls,
        onLinked: vi.fn(),
      });
    return { m, calls, link, picks, run };
  }
  const bo = (id: string, extra: Partial<Row> = {}): Row => ({ _id: id, pendingPlayerNames: ["Bo Jackson"], ...extra });

  it("with no hint makes today's link call with today's args and never the action", async () => {
    const rows = rowsOf([bo("a", { pendingPlayerNames: ["Bo Jackson", "Juan Soto"] })]);
    const { link, picks, run, m } = await setup(() => rows);
    await run();
    expect(link).toHaveBeenCalledTimes(1);
    expect(link).toHaveBeenCalledWith([{ cardId: "a" }]);
    expect(picks).not.toHaveBeenCalled();
    expect(m.isLinkingOnOpen("a")).toBe(false);
  });

  it("links first, then asks the action for the hinted cards still waiting, and no trailing link when it wrote nothing", async () => {
    let live = rowsOf([bo("a"), { _id: "b", pendingPlayerNames: ["Unhinted Name"] }, bo("c")]);
    const order: string[] = [];
    const link = vi.fn(async () => {
      order.push("link");
      // The link took card c's name by itself: only a still waits on a hinted name.
      live = rowsOf([bo("a"), { _id: "b", pendingPlayerNames: ["Unhinted Name"] }, { _id: "c" }]);
      return none;
    });
    const picks = vi.fn(async () => {
      order.push("picks");
      return { linked: [], wrote: false };
    });
    const { run } = await setup(() => live, { link, picks, cardIds: ["a", "b", "c"], hint: ["Bo Jackson"] });
    await run();
    expect(order).toEqual(["link", "picks"]);
    expect(picks).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "a", names: ["Bo Jackson"] }] });
  });

  it("follows the action with one more link, for the asked cards only, when it wrote", async () => {
    const rows = rowsOf([bo("a"), { _id: "b", pendingPlayerNames: ["Unhinted Name"] }]);
    const picks = vi.fn(async () => ({ linked: [], wrote: true }));
    const { link, run } = await setup(() => rows, { picks, cardIds: ["a", "b"], hint: ["Bo Jackson"] });
    await run();
    expect(link).toHaveBeenCalledTimes(2);
    expect(link.mock.calls[0][0].map((c: { cardId: string }) => c.cardId)).toEqual(["a", "b"]);
    expect(link.mock.calls[1][0].map((c: { cardId: string }) => c.cardId)).toEqual(["a"]);
  });

  it("releases the cards with no hinted leftover before the scan, and holds the asked card until the last call", async () => {
    const rows = rowsOf([bo("a"), { _id: "b", pendingPlayerNames: ["Unhinted Name"] }]);
    const action = deferred<{ linked: never[]; wrote: boolean }>();
    const trailing = deferred<typeof none>();
    const link = vi.fn().mockResolvedValueOnce(none).mockReturnValueOnce(trailing.promise);
    const picks = vi.fn(() => action.promise);
    const { m, calls, run } = await setup(() => rows, { link, picks, cardIds: ["a", "b"], hint: ["Bo Jackson"] });
    const done = run();
    await vi.waitFor(() => expect(picks).toHaveBeenCalled());
    expect(m.isLinkingOnOpen("b")).toBe(false);
    expect(calls.enqueue).toHaveBeenCalledWith({
      leafId: "leaf-1",
      items: [{ kind: "player", name: "Unhinted Name", sportId: "sport-set", cardId: "b" }],
    });
    expect(m.isLinkingOnOpen("a")).toBe(true);
    action.resolve({ linked: [], wrote: true });
    await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
    expect(m.isLinkingOnOpen("a")).toBe(true);
    trailing.resolve(none);
    await done;
    expect(m.isLinkingOnOpen("a")).toBe(false);
  });

  it("keeps the first call's links and notes and releases the card when the action fails", async () => {
    const rows = rowsOf([bo("a")]);
    const link = vi.fn(async () => ({ linked: [NOTE], unvisited: [] }));
    const picks = vi.fn(async () => {
      throw new Error("offline");
    });
    const { m, run } = await setup(() => rows, { link, picks, hint: ["Bo Jackson"] });
    await run();
    expect(link).toHaveBeenCalledTimes(1);
    expect(m.takeLinkNote("a")).toBe("Linked Kim H to Hye-Seong Kim.");
    expect(m.isLinkingOnOpen("a")).toBe(false);
  });

  it("says each call's notes once", async () => {
    const rows = rowsOf([bo("a")]);
    const link = vi
      .fn()
      .mockResolvedValueOnce({ linked: [NOTE], unvisited: [] })
      .mockResolvedValueOnce({ linked: [{ cardId: "a", printed: "Z Z", player: "Zed Zee" }], unvisited: [] });
    const picks = vi.fn(async () => ({
      linked: [{ cardId: "a", printed: "Soto J", player: "Juan Soto" }],
      wrote: true,
    }));
    const { m, run } = await setup(() => rows, { link, picks, hint: ["Bo Jackson"] });
    await run();
    expect(m.takeLinkNote("a")).toBe(
      "Linked Kim H to Hye-Seong Kim. Linked Soto J to Juan Soto. Linked Z Z to Zed Zee.",
    );
  });

  it("is triggered by the leaf's rows when they link the name to exactly one player", async () => {
    const rows = rowsOf([bo("a"), { _id: "done", playerLinks: [{ playerId: "p-1", nameOnCard: "Bo Jackson" }] }]);
    const { picks, run } = await setup(() => rows);
    await run();
    expect(picks).toHaveBeenCalledWith({ leafId: "leaf-1", cards: [{ cardId: "a", names: ["Bo Jackson"] }] });
  });

  it("is not triggered when the leaf's rows link the name to two players", async () => {
    const rows = rowsOf([
      bo("a"),
      { _id: "d1", playerLinks: [{ playerId: "p-1", nameOnCard: "Bo Jackson" }] },
      { _id: "d2", playerLinks: [{ playerId: "p-2", nameOnCard: "Bo Jackson" }] },
    ]);
    const { picks, run } = await setup(() => rows);
    await run();
    expect(picks).not.toHaveBeenCalled();
  });

  it("never sends a name taken back with Edit before the calls", async () => {
    const rows = rowsOf([bo("a")]);
    const m = new WalkMemory();
    m.holdBackFromLink("a", "player", "Bo Jackson");
    const { picks, link, run } = await setup(() => rows, { m, hint: ["Bo Jackson"] });
    await run();
    expect(picks).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledWith([{ cardId: "a", skip: ["Bo Jackson"] }]);
  });

  it("holds a name back from the trailing link when Edit took it back while the action ran", async () => {
    const rows = rowsOf([bo("a")]);
    const action = deferred<{ linked: never[]; wrote: boolean }>();
    const picks = vi.fn(() => action.promise);
    const { m, link, run } = await setup(() => rows, { picks, hint: ["Bo Jackson"] });
    const done = run();
    await vi.waitFor(() => expect(picks).toHaveBeenCalled());
    m.holdBackFromLink("a", "player", "Bo Jackson");
    action.resolve({ linked: [], wrote: true });
    await done;
    expect(link).toHaveBeenCalledTimes(2);
    expect(link).toHaveBeenLastCalledWith([{ cardId: "a", skip: ["Bo Jackson"] }]);
  });

  it("asks again after a failed call, which is not a claim", async () => {
    const rows = rowsOf([bo("a")]);
    const picks = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ linked: [], wrote: false });
    const { run } = await setup(() => rows, { picks, hint: ["Bo Jackson"] });
    await run();
    await run();
    expect(picks).toHaveBeenCalledTimes(2);
  });
});

/**
 * NEO-862 — the last fixes: no memory of a declined name, an Edit during a scan is never undone,
 * Skip then Back never releases a card early, the rows are fresh when read, and a later chunk
 * never waits for an earlier chunk's scan.
 */
describe("a set pick: the claim and the hold (NEO-862)", () => {
  type Card = { _id: never; pendingPlayerNames?: readonly string[] };
  const row = (id: string, waiting?: string[]): Card => ({ _id: id as never, pendingPlayerNames: waiting });
  const linkOnOpen = () => mutations["tidyCards.linkOnOpen"];
  const linkSetPicks = () => actions["tidyCards.linkSetPicks"];
  const onLinked = vi.fn();
  // Virtual time, not a wall-clock wait: a real 5 ms timer races the hook's own macrotask hops
  // (a loaded runner fires it first, before the rejection/release has happened). Advancing fake
  // timers runs every hop the hook schedules, with the microtasks between them, deterministically
  // (`shouldAdvanceTime` keeps a bare `await runOpenPass(...)` moving, as it did on real timers).
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(200)));
  const hinted = async (names: string[] = ["Bo Jackson"]) => {
    const m = new WalkMemory();
    m.setLeaf("leaf-1" as never);
    m.loadFacts(async () => ({ gateItems: [], setPickNames: names }) as unknown as LeafFacts);
    await flush();
    return m;
  };
  /** Mutation calls answered in order: a value, or a promise the test holds. */
  const answers = (...list: Array<unknown>) => {
    let n = 0;
    return vi.fn(() => {
      const next = list[Math.min(n, list.length - 1)];
      n += 1;
      return next instanceof Promise ? next : Promise.resolve(next);
    });
  };
  beforeEach(() => onLinked.mockClear());

  describe("no memory of a declined name", () => {
    it("asks again for the same card and name after the server answered with nothing", async () => {
      const m = await hinted();
      actions["tidyCards.linkSetPicks"] = vi.fn(async () => ({ linked: [], wrote: false }));
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson"]) },
      });
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledTimes(1);
      // The card is opened again with the same answers (a write since): asked again, nothing was remembered.
      m.noteWrite();
      rerender({ card: row("c2", ["Juan Soto"]) });
      rerender({ card: row("c1", ["Bo Jackson"]) });
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledTimes(2);
    });

    it("the open pass asks again after a scan that linked nothing (a pick corrected mid-scan is not skipped)", async () => {
      const rows = new Map([["a", { _id: "a", pendingPlayerNames: ["Bo Jackson"] }]]);
      const m = await hinted();
      const picks = vi.fn(async () => ({ linked: [], wrote: false }));
      const run = () =>
        runOpenPass(m, {
          leafId: "leaf-1" as never,
          setSportId: "sport-set" as never,
          cardIds: ["a"],
          rows: () => rows as never,
          link: vi.fn(async () => ({ linked: [], unvisited: [] })) as never,
          linkSetPicks: picks,
          io: io(),
          onLinked: vi.fn(),
        });
      await run();
      await run();
      expect(picks).toHaveBeenCalledTimes(2);
    });
  });

  describe("a name the leaf links to two or more players is never scanned for", () => {
    const leafRows = () =>
      new Map<string, unknown>([
        ["x1", { playerLinks: [{ playerId: "p-1", nameOnCard: "Bo Jackson" }] }],
        ["x2", { playerLinks: [{ playerId: "p-2", nameOnCard: "Bo Jackson" }] }],
      ]);

    it("even when the facts name it", async () => {
      const m = await hinted(["Bo Jackson"]);
      m.noteRows(leafRows());
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual([]);
      renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
    });

    it("in the open pass too", async () => {
      const m = await hinted(["Bo Jackson"]);
      const rows = new Map<string, unknown>([["a", { _id: "a", pendingPlayerNames: ["Bo Jackson"] }], ...leafRows()]);
      const picks = vi.fn(async () => ({ linked: [], wrote: false }));
      await runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: ["a"],
        rows: () => rows as never,
        link: vi.fn(async () => ({ linked: [], unvisited: [] })) as never,
        linkSetPicks: picks,
        io: io(),
        onLinked: vi.fn(),
      });
      expect(picks).not.toHaveBeenCalled();
    });

    it("still claims a name the facts name and the rows link to one player", async () => {
      const m = await hinted(["Bo Jackson"]);
      m.noteRows(new Map([["x1", { playerLinks: [{ playerId: "p-1", nameOnCard: "Bo Jackson" }] }]]));
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual(["Bo Jackson"]);
    });
  });

  describe("an Edit during the scan is never undone (the later link calls carry every held-back name)", () => {
    it("the first call keeps production's args; a name linked when the card opened and taken back during the scan is skipped by the trailing link", async () => {
      const m = await hinted(["Bo Jackson"]);
      const action = deferred<{ linked: never[]; wrote: boolean }>();
      mutations["tidyCards.linkOnOpen"] = answers([]);
      actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
      renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      expect(linkOnOpen()).toHaveBeenNthCalledWith(1, { cardId: "c1" });
      expect(linkSetPicks()).toHaveBeenCalledTimes(1);
      // Kim A was linked when the card opened (so it is not among the names waiting); Edit takes it back now.
      m.holdBackFromLink("c1", "player", "Kim A");
      action.resolve({ linked: [], wrote: true });
      await settle();
      expect(linkOnOpen()).toHaveBeenCalledTimes(2);
      expect(linkOnOpen()).toHaveBeenLastCalledWith({ cardId: "c1", skip: ["Kim A"] });
    });

    it("sends at most 20 names, the newest, as Edit names does", async () => {
      const m = await hinted(["Bo Jackson"]);
      const action = deferred<{ linked: never[]; wrote: boolean }>();
      actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
      renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      const held = Array.from({ length: 25 }, (_, i) => `Held ${i}`);
      for (const name of held) m.holdBackFromLink("c1", "player", name);
      action.resolve({ linked: [], wrote: true });
      await settle();
      const sent = (linkOnOpen().mock.calls.at(-1)?.[0] as { skip: string[] }).skip;
      expect(sent).toEqual(held.slice(-20));
    });

    it("in the open pass: the first call keeps production's args, the call after the scan carries the held-back names", async () => {
      const m = await hinted(["Bo Jackson"]);
      const rows = new Map([["a", { _id: "a", pendingPlayerNames: ["Bo Jackson"] }]]);
      const action = deferred<{ linked: never[]; wrote: boolean }>();
      const link = vi.fn(async () => ({ linked: [], unvisited: [] as string[] }));
      const picks = vi.fn(() => action.promise);
      const done = runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: ["a"],
        rows: () => rows as never,
        link: link as never,
        linkSetPicks: picks as never,
        io: io(),
        onLinked: vi.fn(),
      });
      await vi.waitFor(() => expect(picks).toHaveBeenCalled());
      expect(link).toHaveBeenNthCalledWith(1, [{ cardId: "a" }]);
      m.holdBackFromLink("a", "player", "Kim A");
      action.resolve({ linked: [], wrote: true });
      await done;
      expect(link).toHaveBeenCalledTimes(2);
      expect(link).toHaveBeenLastCalledWith([{ cardId: "a", skip: ["Kim A"] }]);
    });

    it("in the open pass: a follow-up round for unvisited cards carries them too", async () => {
      const m = new WalkMemory();
      m.setLeaf("leaf-1" as never);
      const rows = new Map([["a", { _id: "a", pendingPlayerNames: ["Max Muncy"] }]]);
      const link = vi
        .fn()
        .mockImplementationOnce(async () => {
          m.holdBackFromLink("a", "player", "Kim A");
          return { linked: [], unvisited: ["a"] };
        })
        .mockResolvedValue({ linked: [], unvisited: [] });
      await runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: ["a"],
        rows: () => rows as never,
        link: link as never,
        io: io(),
        onLinked: vi.fn(),
      });
      expect(link).toHaveBeenNthCalledWith(1, [{ cardId: "a" }]);
      expect(link).toHaveBeenNthCalledWith(2, [{ cardId: "a", skip: ["Kim A"] }]);
    });
  });

  describe("Skip then Back while a card's call is in flight", () => {
    it("keeps the card held until every call for it has settled", async () => {
      const m = new WalkMemory();
      const first = deferred<unknown>();
      const second = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = answers(first.promise, second.promise);
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson"]) },
      });
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      // Skip, then Back: the card opens again while its first call is still out.
      rerender({ card: row("c2", ["Juan Soto"]) });
      rerender({ card: row("c1", ["Bo Jackson"]) });
      await settle();
      expect(linkOnOpen()).toHaveBeenCalledTimes(3);
      first.resolve(null);
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      second.resolve(null);
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("a card with a claim out is not released by an effect that has nothing to ask", async () => {
      const m = new WalkMemory();
      const first = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = answers(first.promise);
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson"]) as Card },
      });
      await settle();
      m.markChecked("c1", m.writes());
      rerender({ card: row("c2", ["Juan Soto"]) });
      rerender({ card: row("c1", ["Bo Jackson"]) });
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      first.resolve(null);
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("never sends the same card and name again while the trailing link is out, and releases the claim after it, with a bump", async () => {
      const m = await hinted();
      const trailing = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = answers([], trailing.promise, []);
      actions["tidyCards.linkSetPicks"] = vi.fn(async () => ({ linked: [], wrote: true }));
      const { rerender } = renderHook(({ card }) => useLinkOnOpen(m, card, onLinked), {
        initialProps: { card: row("c1", ["Bo Jackson"]) },
      });
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledTimes(1);
      expect(linkOnOpen()).toHaveBeenCalledTimes(2);
      // Skip, then Back, while the trailing link is out: the claim is still held.
      rerender({ card: row("c2", ["Juan Soto"]) });
      rerender({ card: row("c1", ["Bo Jackson"]) });
      await settle();
      expect(linkSetPicks()).toHaveBeenCalledTimes(1);
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual([]);
      const bumps = vi.fn();
      m.subscribe(bumps);
      trailing.resolve([]);
      await settle();
      expect(bumps).toHaveBeenCalled();
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual(["Bo Jackson"]);
    });
  });

  describe("no path leaves a card held for good", () => {
    it("unmounted while the calls are out", async () => {
      const m = await hinted();
      const action = deferred<{ linked: never[]; wrote: boolean }>();
      actions["tidyCards.linkSetPicks"] = vi.fn(() => action.promise);
      const view = renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      view.unmount();
      action.resolve({ linked: [], wrote: false });
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual(["Bo Jackson"]);
    });

    it("the trailing link throws", async () => {
      const m = await hinted();
      mutations["tidyCards.linkOnOpen"] = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("offline"));
      actions["tidyCards.linkSetPicks"] = vi.fn(async () => ({ linked: [], wrote: true }));
      renderHook(() => useLinkOnOpen(m, row("c1", ["Bo Jackson"]), onLinked));
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
      expect(m.claimSetPickNames("c1", ["Bo Jackson"])).toEqual(["Bo Jackson"]);
    });

    it("the open pass: the walk closes while a scan is out", async () => {
      const m = await hinted(["Bo Jackson"]);
      const rows = new Map([["a", { _id: "a", pendingPlayerNames: ["Bo Jackson"] }]]);
      const action = deferred<{ linked: never[]; wrote: boolean }>();
      const picks = vi.fn(() => action.promise);
      const done = runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: ["a"],
        rows: () => rows as never,
        link: vi.fn(async () => ({ linked: [], unvisited: [] })) as never,
        linkSetPicks: picks as never,
        io: io(),
        onLinked: vi.fn(),
      });
      await vi.waitFor(() => expect(picks).toHaveBeenCalled());
      expect(m.isLinkingOnOpen("a")).toBe(true);
      m.close();
      action.resolve({ linked: [], wrote: true });
      await done;
      expect(m.isLinkingOnOpen("a")).toBe(false);
      expect(m.claimSetPickNames("a", ["Bo Jackson"])).toEqual(["Bo Jackson"]);
    });

    it("the open pass: the walk closed before a queued scan began", async () => {
      const m = await hinted(["Bo Jackson"]);
      const rows = new Map(
        Array.from({ length: 60 }, (_, i) => [`c${i}`, { _id: `c${i}`, pendingPlayerNames: ["Bo Jackson"] }] as const),
      );
      const first = deferred<{ linked: never[]; wrote: boolean }>();
      const picks = vi.fn(() => first.promise);
      const link = vi.fn(async () => {
        // The second chunk's link finds the walk closed.
        if (link.mock.calls.length === 2) m.close();
        return { linked: [], unvisited: [] as string[] };
      });
      const done = runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: [...rows.keys()],
        rows: () => rows as never,
        link: link as never,
        linkSetPicks: picks as never,
        io: io(),
        onLinked: vi.fn(),
      });
      await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
      first.resolve({ linked: [], wrote: false });
      await done;
      for (const id of rows.keys()) expect(m.isLinkingOnOpen(id)).toBe(false);
    });
  });

  describe("the rows are fresh when read (the store is bumped before each tick)", () => {
    it("the open card: a name its first link took is not sent to the scan", async () => {
      const m = await hinted(["Bo Jackson"]);
      let live: Card = row("c1", ["Bo Jackson"]);
      // The card's live row reaches the hook on the render the store's change causes, as the walk's does.
      mutations["tidyCards.linkOnOpen"] = vi.fn(async () => {
        live = row("c1", []);
        return null;
      });
      const view = renderHook(() => useLinkOnOpen(m, live, onLinked));
      m.subscribe(() => view.rerender());
      // Not inside `act`: a render the store causes must commit (and run its effects) before the tick ends.
      // Virtual time (the block's fake timers), so the hook's own setTimeout(0) hop always runs first.
      await vi.advanceTimersByTimeAsync(200);
      expect(linkOnOpen()).toHaveBeenCalledTimes(1);
      expect(linkSetPicks()?.mock.calls ?? []).toEqual([]);
    });

    it("the open pass: a bump comes before the rows are read after a link", async () => {
      const m = new WalkMemory();
      m.setLeaf("leaf-1" as never);
      const events: string[] = [];
      let afterLink = false;
      m.subscribe(() => {
        if (afterLink) events.push("bump");
      });
      const rows = new Map([["a", { _id: "a", pendingPlayerNames: ["Max Muncy"] }]]);
      await runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: ["a"],
        rows: () => {
          if (afterLink) events.push("rows");
          return rows as never;
        },
        link: vi.fn(async () => {
          afterLink = true;
          return { linked: [], unvisited: [] };
        }) as never,
        io: io(),
        onLinked: vi.fn(),
      });
      expect(events.indexOf("bump")).toBeGreaterThanOrEqual(0);
      expect(events.indexOf("bump")).toBeLessThan(events.indexOf("rows"));
    });
  });

  describe("a later chunk never waits for an earlier chunk's scan", () => {
    it("links and queues lookups for chunk two while chunk one's scan is out, and the pass ends after it", async () => {
      const m = await hinted(["Bo Jackson"]);
      const rows = new Map<string, { _id: string; pendingPlayerNames: string[] }>(
        Array.from({ length: 60 }, (_, i) => [
          `c${i}`,
          { _id: `c${i}`, pendingPlayerNames: [i === 0 ? "Bo Jackson" : `Player ${i}`] },
        ]),
      );
      const scan = deferred<{ linked: never[]; wrote: boolean }>();
      const picks = vi.fn(() => scan.promise);
      const link = vi.fn(async () => ({ linked: [], unvisited: [] as string[] }));
      const calls = io();
      let finished = false;
      const done = runOpenPass(m, {
        leafId: "leaf-1" as never,
        setSportId: "sport-set" as never,
        cardIds: [...rows.keys()],
        rows: () => rows as never,
        link: link as never,
        linkSetPicks: picks as never,
        io: calls,
        onLinked: vi.fn(),
      }).then(() => {
        finished = true;
      });
      await vi.waitFor(() => expect(picks).toHaveBeenCalledTimes(1));
      // Chunk two (c50..c59) is linked and its lookups are queued with the scan still out.
      await vi.waitFor(() => expect(link).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect(calls.enqueue).toHaveBeenCalledWith(
          expect.objectContaining({
            items: expect.arrayContaining([expect.objectContaining({ cardId: "c59", name: "Player 59" })]),
          }),
        ),
      );
      expect(finished).toBe(false);
      expect(m.isLinkingOnOpen("c0")).toBe(true);
      expect(m.isLinkingOnOpen("c55")).toBe(false);
      scan.resolve({ linked: [], wrote: false });
      await done;
      expect(finished).toBe(true);
      expect(m.isLinkingOnOpen("c0")).toBe(false);
    });
  });
});

describe("the hold from open until the linking pass finishes (NEO-913)", () => {
  describe("WalkMemory", () => {
    it("holds a card the open pass has queued, and one it has in flight", () => {
      const m = new WalkMemory();
      m.queueBulk(["a", "b"]);
      expect(m.isLinkingOnOpen("a")).toBe(true);
      expect(m.isLinkingOnOpen("b")).toBe(true);
      m.sendBulk(["a"]);
      expect(m.isLinkingOnOpen("a")).toBe(true);
      expect(m.isLinkingOnOpen("c")).toBe(false);
    });

    it("endPass releases cards still queued or waiting for the pass, leaves in-flight ones, and notifies", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("pre");
      m.queueBulk(["q", "f"]);
      m.sendBulk(["f"]);
      m.holdForOpenPass("late");
      const listener = vi.fn();
      m.subscribe(listener);
      m.endPass();
      for (const id of ["pre", "q", "late"]) expect(m.isLinkingOnOpen(id)).toBe(false);
      expect(m.isLinkingOnOpen("f")).toBe(true);
      expect(listener).toHaveBeenCalled();
    });

    it("endPass keeps a card whose own link call is still out", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForLinkOnOpen("a");
      m.endPass();
      expect(m.isLinkingOnOpen("a")).toBe(true);
    });

    it("a card left in flight by endPass is released when its link call returns", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.queueBulk(["a"]);
      const epoch = m.sendBulk(["a"]);
      m.endPass();
      expect(m.isLinkingOnOpen("a")).toBe(true);
      const listener = vi.fn();
      m.subscribe(listener);
      m.finishBulk(["a"], epoch);
      expect(m.isLinkingOnOpen("a")).toBe(false);
      expect(listener).toHaveBeenCalled();
    });

    it("a memory built without expectsPass never holds a card for a pass", () => {
      const m = new WalkMemory();
      m.holdForOpenPass("a");
      expect(m.isLinkingOnOpen("a")).toBe(false);
    });

    it("a memory that expects a pass holds a card from holdForOpenPass until queueBulk", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("a");
      expect(m.isLinkingOnOpen("a")).toBe(true);
      m.queueBulk(["b"]);
      expect(m.isLinkingOnOpen("a")).toBe(false);
      expect(m.isLinkingOnOpen("b")).toBe(true);
    });

    it("holdForOpenPass does nothing once the pass has started", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.queueBulk(["b"]);
      m.holdForOpenPass("a");
      expect(m.isLinkingOnOpen("a")).toBe(false);
    });

    it("holdForOpenPass does nothing once the pass is over", () => {
      const m = new WalkMemory({ expectsPass: true });
      m.endPass();
      m.holdForOpenPass("a");
      expect(m.isLinkingOnOpen("a")).toBe(false);
    });

    it("a pass that is skipped (startPipeline false) holds nothing", () => {
      const m = new WalkMemory({ expectsPass: true });
      expect(m.startPipeline()).toBe(true);
      expect(m.startPipeline()).toBe(false);
      m.holdForOpenPass("a");
      expect(m.isLinkingOnOpen("a")).toBe(false);
    });
  });

  describe("useOpenPass and useWalkMemoryStore wiring", () => {
    // The pass waits a macrotask between chunks: virtual time runs every hop deterministically.
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(200)));
    const passRows = () => new Map([["c1", { _id: "c1", pendingPlayerNames: ["Bo Jackson"] }]]);
    const args = (over: Record<string, unknown> = {}) => ({
      leafId: "leaf-1" as never,
      setSportId: "sport-1" as never,
      ready: true,
      cardIds: ["c1"],
      rows: passRows() as never,
      onLinked: vi.fn(),
      ...over,
    });

    it("releases a card the pass queued but never sent when the walk closes under it", async () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("c1");
      m.close();
      const link = vi.fn(() => Promise.resolve({ linked: [], unvisited: [] }));
      mutations["tidyCards.linkOnOpenCards"] = link;
      renderHook(() => useOpenPass(m, args()));
      await settle();
      expect(link).not.toHaveBeenCalled();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("releases a held card when the pass resolves normally", async () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("c1");
      mutations["tidyCards.linkOnOpenCards"] = vi.fn(() => Promise.resolve({ linked: [], unvisited: [] }));
      renderHook(() => useOpenPass(m, args()));
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("releases a held card when the pass throws before it queues anything", async () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("c1");
      class Broken extends Map<string, never> {
        get(): never {
          throw new Error("rows unreadable");
        }
      }
      renderHook(() => useOpenPass(m, args({ rows: new Broken([["c1", {} as never]]) })));
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("keeps a held card held while the facts are not ready, then releases it on an empty pass", async () => {
      const m = new WalkMemory({ expectsPass: true });
      m.holdForOpenPass("c1");
      const { rerender } = renderHook((p: { ready: boolean }) => useOpenPass(m, args({ ...p, cardIds: [] })), {
        initialProps: { ready: false },
      });
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      rerender({ ready: true });
      await settle();
      expect(m.isLinkingOnOpen("c1")).toBe(false);
    });

    it("useWalkMemoryStore builds a memory that expects a pass: holds until endPass", () => {
      const { result } = renderHook(() => useWalkMemoryStore());
      result.current.holdForOpenPass("a");
      expect(result.current.isLinkingOnOpen("a")).toBe(true);
      act(() => result.current.endPass());
      expect(result.current.isLinkingOnOpen("a")).toBe(false);
    });

    it("the standalone useWalkMemory has no pass to wait for, so holdForOpenPass has no effect", () => {
      const { result } = renderHook(() => useWalkMemory());
      result.current.holdForOpenPass("a");
      expect(result.current.isLinkingOnOpen("a")).toBe(false);
    });
  });

  describe("a card's render path, from open to the end of the pass", () => {
    type Card = { _id: never; pendingPlayerNames?: readonly string[] };
    const row = (id: string, waiting?: string[]): Card => ({ _id: id as never, pendingPlayerNames: waiting });
    const onLinked = vi.fn();
    beforeEach(() => onLinked.mockClear());

    // The card's hook path plus a row below it that records the hold on EVERY render.
    const setup = (m: WalkMemory) => {
      const seen: boolean[] = [];
      function Host() {
        useSyncExternalStore(m.subscribe, m.getVersion, m.getVersion);
        useLinkOnOpen(m, row("c1", ["Hyeseong Kim"]), onLinked);
        seen.push(m.isLinkingOnOpen("c1"));
        return null;
      }
      render(<Host />);
      return seen;
    };

    it("is never unheld between the card's own link call and the pass finishing it", async () => {
      const m = new WalkMemory({ expectsPass: true });
      const own = deferred<unknown>();
      mutations["tidyCards.linkOnOpen"] = vi.fn(() => own.promise);
      const seen = setup(m);
      expect(seen[0]).toBe(true);

      // The card's own call answers; the leaf facts are still out, so the pass has not queued it.
      own.resolve(null);
      await flush();
      expect(m.isLinkingOnOpen("c1")).toBe(true);

      // The leaf facts land and the pass queues, sends, then finishes the card.
      act(() => m.queueBulk(["c1"]));
      let epoch = 0;
      act(() => {
        epoch = m.sendBulk(["c1"]);
      });
      expect(m.isLinkingOnOpen("c1")).toBe(true);
      expect(seen.length).toBeGreaterThan(3);
      expect(seen).not.toContain(false);

      act(() => m.finishBulk(["c1"], epoch));
      expect(seen.slice(0, -1)).not.toContain(false);
      expect(seen[seen.length - 1]).toBe(false);
    });

    it("is released on the render after queueBulk when the pass leaves the card out", async () => {
      const m = new WalkMemory({ expectsPass: true });
      mutations["tidyCards.linkOnOpen"] = vi.fn(() => Promise.resolve(null));
      const seen = setup(m);
      await flush();
      expect(seen).not.toContain(false);
      act(() => m.queueBulk(["other"]));
      expect(seen[seen.length - 1]).toBe(false);
      expect(seen.slice(0, -1)).not.toContain(false);
    });

    it("is released by endPass when the pass ends early", async () => {
      const m = new WalkMemory({ expectsPass: true });
      mutations["tidyCards.linkOnOpen"] = vi.fn(() => Promise.resolve(null));
      const seen = setup(m);
      await flush();
      expect(seen).not.toContain(false);
      act(() => m.endPass());
      expect(seen[seen.length - 1]).toBe(false);
      expect(seen.slice(0, -1)).not.toContain(false);
    });
  });
});
