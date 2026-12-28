import { fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cards as fixtureCards } from "@/app/collection/prototypes/_shared/data";
import { binderPages } from "@/app/collection/final/binders/model";
import { demoCard } from "@/app/collection/final/data/demoStore";
import type { Card, CollectionSummary, Container, ContainerCopies, Copy, SetRef, Want } from "@/app/collection/final/data/types";
import { RUN_PARAM } from "@/app/collection/final/intake/RealAddCardsTab";
import { toDash } from "../dash-card";
import { bindersOf as demoBindersOf, getDashboard, type DashboardData } from "../fake-data";
import DashboardScreen from "../screen/DashboardScreen";
import { PocketTitle } from "../screen/PocketPage";
import { pageCount, POCKETS_PER_PAGE, shelfOrder } from "../screen/shelf-model";
import { labelOf, PLAIN_LABEL } from "@/app/collection/final/binders/label";
import { SHELF_CAP } from "../screen/Shelf";
import { NEED_NAMED } from "../screen/Boards";
import type {
  CompletionRaw,
  CouldFitRaw,
  FreshPullsRaw,
  IntakeRaw,
  NewListingsRaw,
  NewSetRaw,
  NewSinceRaw,
  SalesRaw,
  SalesTotalsRaw,
  SetBoardRaw,
  SyncAlertsRaw,
} from "./useDashboardServer";
import {
  ADD_CARDS_RUN_PARAM,
  boxesInUseOf,
  BOARD_SETS,
  buildingSetOf,
  CHASE_CAP,
  chaseOf,
  completedChecklistOf,
  completionWindowStart,
  couldFitByBinder,
  couldFitPreviewIds,
  daysSinceSold,
  FRESH_PULLS_CARDS,
  freshPullIds,
  freshPullsOf,
  freshPullsWindowStart,
  heldBackReason,
  NEW_LISTINGS_CARDS,
  newListingIds,
  newListingsOf,
  shelfBoxesOf,
  syncCardIdsOf,
  syncStatusOf,
  intakeOf,
  lastScanLabel,
  JUST_COMPLETED_DAYS,
  justCompletedOf,
  localDay,
  localDayStart,
  namedNeedsOf,
  newCardsByHome,
  newSetsOf,
  pullDayLabel,
  smartBindersOf,
  pocketsOfPages,
  realDashboardData,
  recentCompletions,
  runHrefOf,
  saleCardIdsOf,
  saleLineOf,
  salesDataOf,
  shelfBinderOf,
  TRADE_PREVIEW,
  tradePileOf,
  unlistedBoxesOf,
  unshippedSaleOf,
  useRealDashboard,
  wantCardsOf,
  type CompletedChecklist,
} from "./useRealDashboard";

// The store's hooks, answered by the test: the real ones need a mounted Convex store.
const store = vi.hoisted(() => ({
  containers: undefined as Container[] | undefined,
  summary: undefined as CollectionSummary | undefined,
  copies: new Map<string, ContainerCopies>(),
  copiesAsked: [] as (string | null)[],
  wants: undefined as Want[] | undefined,
  trade: undefined as ContainerCopies | undefined,
  tradeLimits: [] as (number | undefined)[],
  building: [] as SetRef[] | undefined,
  /** NEO-845: a card read held pending (the map answers `undefined`) when this says so for the ids asked. */
  cardsHeld: null as ((ids: readonly string[]) => boolean) | null,
}));

// The dashboard's own Convex reads (`./useDashboardServer`), answered by the test.
const server = vi.hoisted(() => ({
  since: undefined as number | null | undefined,
  fresh: undefined as NewSinceRaw | undefined,
  completions: [] as CompletionRaw[] | undefined,
  boards: undefined as Map<string, SetBoardRaw | null> | undefined,
  smart: undefined as Map<string, { have: number; total: number } | null> | undefined,
  boardsAsked: [] as (readonly string[] | null)[],
  smartAsked: [] as (readonly string[] | null)[],
  couldFit: undefined as Map<string, CouldFitRaw | null> | undefined,
  couldFitAsked: [] as (readonly string[] | null)[],
  intake: undefined as IntakeRaw | undefined,
  sales: undefined as SalesRaw | undefined,
  salesTotals: undefined as SalesTotalsRaw | undefined,
  inPerson: undefined as number | undefined,
  pulls: undefined as FreshPullsRaw | undefined,
  pullsAsked: [] as number[],
  newSets: undefined as NewSetRaw[] | undefined,
  listings: undefined as NewListingsRaw | undefined,
  listingsAsked: [] as number[],
  sync: undefined as SyncAlertsRaw | undefined,
  stuck: undefined as DashboardData["stuckListings"],
}));

vi.mock("./useDashboardServer", () => ({
  useVisitSince: () => server.since,
  useNewSince: (sinceMs: number | null | undefined) => (typeof sinceMs === "number" ? server.fresh : undefined),
  useJustCompletedRaw: () => server.completions,
  useSetBoards: (ids: readonly string[] | null) => {
    server.boardsAsked.push(ids);
    return server.boards;
  },
  useSmartChecklists: (ids: readonly string[] | null) => {
    server.smartAsked.push(ids);
    return server.smart;
  },
  useCouldFit: (ids: readonly string[] | null) => {
    server.couldFitAsked.push(ids);
    return server.couldFit;
  },
  useIntakeRaw: () => server.intake,
  useSalesRaw: () => server.sales,
  useSalesTotalsRaw: () => server.salesTotals,
  usePendingInPersonCount: () => server.inPerson,
  useFreshPullLines: (sinceMs: number) => {
    server.pullsAsked.push(sinceMs);
    return server.pulls;
  },
  useNewSets: () => server.newSets,
  useNewListingLines: (sinceMs: number) => {
    server.listingsAsked.push(sinceMs);
    return server.listings;
  },
  useSyncAlertsRaw: () => server.sync,
  useSetProblemsReader: () => async () => ({ problems: [], problemsTotal: 0 }),
  useStuckListings: () => server.stuck,
}));

vi.mock("@/app/collection/final/data/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/collection/final/data/store")>();
  return {
    ...actual,
    useContainers: () => store.containers,
    useSummary: () => store.summary,
    useContainerCopies: (id: string | null) => {
      store.copiesAsked.push(id);
      return id === null ? undefined : store.copies.get(id);
    },
    useWants: () => store.wants,
    useBuildingSets: () => store.building,
    useTradeCopies: (options?: { limit?: number }) => {
      store.tradeLimits.push(options?.limit);
      return store.trade;
    },
  };
});

vi.mock("@/app/collection/final/binders/hooks", () => ({
  useCardMap: (ids: readonly string[] | null) => {
    if (ids === null) return undefined;
    if (store.cardsHeld?.(ids)) return undefined;
    const map = new Map<string, Card>();
    for (const id of ids) {
      const card = demoCard(id);
      if (card) map.set(id, card);
    }
    return map;
  },
}));

/** Two real catalog cards, as the store would hand them over. */
const [cardA, cardB] = fixtureCards
  .filter((c) => c.setId === "1996-playoff-contenders" && c.variantPath.type === "Base" && c.variation === null)
  .slice(0, 2)
  .map((c) => demoCard(c.id)!);

let seq = 0;
const copy = (card: Card, over: Partial<Copy> = {}): Copy => ({
  id: `copy-${++seq}`,
  cardId: card.id,
  variantId: card.variant.id,
  setId: card.set.id,
  homeId: "binder-1",
  homeKind: "binder",
  upForTrade: false,
  quantity: 1,
  acquiredAt: "2026-01-01",
  notes: "",
  ...over,
});

const container = (over: Partial<Container> & Pick<Container, "id">): Container => ({
  kind: "binder",
  name: over.id,
  count: null,
  ...over,
});

const SUMMARY: CollectionSummary = { copies: 3, cards: 2, exact: true, offBuild: 0 };

const NOT_A_DEALER: SalesRaw = { dealer: false, orders: [], more: false };

const NO_INTAKE_ANSWER: IntakeRaw = { needsYou: 0, unidentified: 0, runs: [], sortedThisWeek: 0, sortedToday: 0, truncated: false };

const NOTHING_TO_SYNC: SyncAlertsRaw = { pending: [], sets: [], more: false };

/** NEO-982: the stuck listings' read, answered with none. One object, as the hook memoizes it. */
const NOTHING_STUCK: NonNullable<DashboardData["stuckListings"]> = {
  items: [],
  more: false,
  markFixed: async () => ({ ok: true }),
};

function wrapper(url: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>;
  };
}

beforeEach(() => {
  store.containers = undefined;
  store.summary = undefined;
  store.copies = new Map();
  store.copiesAsked = [];
  store.wants = [];
  store.trade = undefined;
  store.tradeLimits = [];
  store.building = [];
  store.cardsHeld = null;
  // NEO-845: every section draws once its own read has answered, so every read answers (empty) unless a test holds it pending.
  server.since = null;
  server.fresh = undefined;
  server.completions = [];
  server.boards = new Map();
  server.smart = new Map();
  server.boardsAsked = [];
  server.smartAsked = [];
  server.couldFit = new Map();
  server.couldFitAsked = [];
  server.intake = NO_INTAKE_ANSWER;
  server.sales = NOT_A_DEALER;
  server.salesTotals = undefined;
  server.inPerson = 0;
  server.stuck = NOTHING_STUCK;
  server.pulls = { lines: [], truncated: false };
  server.pullsAsked = [];
  server.newSets = [];
  server.listings = { lines: [], truncated: false };
  server.listingsAsked = [];
  server.sync = NOTHING_TO_SYNC;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pocketsOfPages: a binder's slots become the screen's pockets", () => {
  it("puts a copy at slot 0 in the first pocket and an unslotted copy in the next, nine to a page", () => {
    const copies = [copy(cardB), copy(cardA, { slot: 0 })];
    const cards = new Map([
      [cardA.id, cardA],
      [cardB.id, cardB],
    ]);
    const pages = binderPages({ binderId: "binder-1", copies, cards, followed: null });
    const pockets = pocketsOfPages(pages);

    expect(pockets.length).toBe(pages.length * POCKETS_PER_PAGE);
    expect(pockets[0]).toMatchObject({ kind: "card", isNew: false, key: "p0-s0" });
    expect(pockets[0].card?.id).toBe(cardA.id);
    expect(pockets[0].card?.title).toContain(cardA.players[0].name);
    // The copy with no slot takes the first pocket after the last slotted one.
    expect(pockets[1]).toMatchObject({ kind: "card", key: "p0-s1" });
    expect(pockets[1].card?.id).toBe(cardB.id);
    expect(pockets.slice(2).every((p) => p.kind === "empty" && p.card === null)).toBe(true);
    // The page count is the pages binderPages laid out (with its fresh page at the back).
    expect(pageCount(shelfBinderOf(container({ id: "binder-1" }), pockets))).toBe(pages.length);
  });
});

describe("shelfBinderOf: a container as a spine", () => {
  it("wears the binder's own label, its copies count and no news", () => {
    const b = shelfBinderOf(
      container({ id: "b1", name: "Packers", label: { background: "#203731", text: "#ffb612", fontId: "x" }, count: { copies: 7, lines: 5 } }),
    );
    expect(b).toMatchObject({ kind: "manual", ruleText: null, cardCount: 7, vinyl: "#203731", stripe: "#ffb612" });
    expect(b.label).toEqual({ background: "#203731", text: "#ffb612", fontId: "x" });
    expect(b.newCards).toEqual([]);
    expect(b.pockets).toEqual([]);
  });

  it("wears My Binders' default label when it has none (Main its green, any other the plain one), and reads a not-yet-counted binder as 0", () => {
    const main = shelfBinderOf(container({ id: "main", system: "main", name: "Main" }));
    expect(main.cardCount).toBe(0);
    expect(main.label).toEqual(labelOf({ kind: "binder", system: "main" }));
    expect(main.vinyl).toBe(main.label.background);
    expect(shelfBinderOf(container({ id: "b2", name: "Plain" })).label).toEqual(PLAIN_LABEL);
  });

  it("is a smart spine, its rule in words, when the binder has a rule", () => {
    const b = shelfBinderOf(
      container({
        id: "smart",
        smartRule: { version: 1, match: "all", terms: [{ test: { kind: "player", playerIds: ["p1"] } }] },
        ruleNames: { p1: "Reggie White" },
      }),
    );
    expect(b.kind).toBe("smart");
    expect(b.ruleText).toBe("Reggie White");
  });
});

describe("shelfOrder on real binders", () => {
  it("stands the fullest first (no binder has news yet), ties in the store's order", () => {
    const ordered = shelfOrder([
      shelfBinderOf(container({ id: "main", system: "main", name: "Main", count: { copies: 2, lines: 2 } })),
      shelfBinderOf(container({ id: "a", count: { copies: 10, lines: 4 } })),
      shelfBinderOf(container({ id: "b", count: null })),
      shelfBinderOf(container({ id: "c", count: { copies: 2, lines: 1 } })),
    ]);
    expect(ordered.map((b) => b.id)).toEqual(["a", "main", "c", "b"]);
  });
});

describe("useRealDashboard", () => {
  it("is there at once, every section loading, while the shelf and the reads are out", () => {
    store.containers = undefined;
    store.wants = undefined;
    store.building = undefined;
    server.since = undefined;
    server.sales = undefined;
    server.sync = undefined;
    server.intake = undefined;
    server.pulls = undefined;
    server.listings = undefined;
    server.newSets = undefined;
    server.completions = undefined;
    server.boards = undefined;
    server.smart = undefined;
    server.couldFit = undefined;
    server.inPerson = undefined;
    server.stuck = undefined;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect(result.current.binders).toEqual([]);
    expect([...result.current.loading!].sort()).toEqual(
      ["binders", "boards", "chase", "couldFit", "hopper", "listings", "look", "news", "pulls", "rail", "sales", "summary", "sync"].sort(),
    );
  });

  it("shelves Main and the collector's binders, never a box, the Want List or the trade pile", () => {
    store.containers = [
      container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }),
      container({ id: "want", system: "want", name: "Want List" }),
      container({ id: "trade", system: "trade", name: "Up for Trade" }),
      container({ id: "unsorted", system: "unsorted", kind: "box", name: "Unsorted", count: { copies: 0, lines: 0 } }),
      container({ id: "box", kind: "box", name: "Show box" }),
      container({ id: "binder-1", name: "Packers" }),
    ];
    store.summary = SUMMARY;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(data.binders?.map((b) => b.id)).toEqual(["main", "binder-1"]);
    // The Show box is in use (Unsorted, empty, is not): the third shelf carries no starter.
    expect(data.totals).toEqual({ cards: 2, binders: 2, boxes: 1, exact: true });
    expect(data.sales).toBeNull();
    // Nothing open: no copies read.
    expect(store.copiesAsked.every((id) => id === null)).toBe(true);
  });

  it("lays out the open binder's pockets, and only that binder's", () => {
    store.containers = [container({ id: "main", system: "main", name: "Main" }), container({ id: "binder-1", name: "Packers" })];
    store.summary = SUMMARY;
    store.copies.set("binder-1", { copies: [copy(cardA, { slot: 0 }), copy(cardB)], truncated: false });
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard?binder=binder-1") });
    const [main, open] = result.current!.binders!;
    expect(main.pockets).toEqual([]);
    expect(open.pockets[0].card?.id).toBe(cardA.id);
    expect(open.pockets[1].card?.id).toBe(cardB.id);
  });

  it("reads nothing for a binder id that is not on the shelf", () => {
    store.containers = [container({ id: "main", system: "main", name: "Main" })];
    store.summary = SUMMARY;
    renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard?binder=someone-elses") });
    expect(store.copiesAsked.every((id) => id === null)).toBe(true);
  });
});

describe("tradePileOf: the copies flagged up for trade", () => {
  const cards = new Map([
    [cardA.id, cardA],
    [cardB.id, cardB],
  ]);
  const pile = (copies: number | null) =>
    container({ id: "trade", system: "trade", name: "Up for Trade", count: copies === null ? null : { copies, lines: copies } });

  it("counts the pile's own physical cards, not the copies listed, and draws each card once", () => {
    const listed = { copies: [copy(cardA, { upForTrade: true }), copy(cardA, { upForTrade: true }), copy(cardB, { upForTrade: true })], truncated: true };
    const result = tradePileOf(pile(40), listed, cards);
    expect(result.count).toBe(40);
    expect(result.cards.map((c) => c.id)).toEqual([cardA.id, cardB.id]);
  });

  it("reads an uncounted or empty pile as nothing, whatever is listed", () => {
    const listed = { copies: [copy(cardA)], truncated: false };
    expect(tradePileOf(pile(null), listed, cards)).toEqual({ count: 0, cards: [] });
    expect(tradePileOf(pile(0), listed, cards)).toEqual({ count: 0, cards: [] });
    expect(tradePileOf(undefined, listed, cards)).toEqual({ count: 0, cards: [] });
  });

  it("keeps the count while the cards load, and skips a card gone from the catalog", () => {
    expect(tradePileOf(pile(2), undefined, undefined)).toEqual({ count: 2, cards: [] });
    const gone = { copies: [copy(cardA, { cardId: "gone" }), copy(cardB)], truncated: false };
    expect(tradePileOf(pile(2), gone, cards).cards.map((c) => c.id)).toEqual([cardB.id]);
  });
});

describe("unlistedBoxesOf: boxes held off the marketplaces", () => {
  it("lists only in-person boxes holding cards, Unsorted first, with the box's own count", () => {
    const boxes = unlistedBoxesOf([
      container({ id: "main", system: "main", name: "Main", listedOnMarketplaces: false, count: { copies: 9, lines: 9 } }),
      container({ id: "show", kind: "box", name: "Show box", listedOnMarketplaces: false, count: { copies: 3, lines: 2 } }),
      container({ id: "listed", kind: "box", name: "eBay box", count: { copies: 50, lines: 50 } }),
      container({ id: "empty", kind: "box", name: "Empty box", listedOnMarketplaces: false, count: { copies: 0, lines: 0 } }),
      container({ id: "uncounted", kind: "box", name: "New box", listedOnMarketplaces: false, count: null }),
      container({ id: "unsorted", system: "unsorted", kind: "box", name: "Unsorted", listedOnMarketplaces: false, count: { copies: 12, lines: 10 } }),
    ]);
    expect(boxes).toEqual([
      { id: "unsorted", name: "Unsorted", unlisted: 12 },
      { id: "show", name: "Show box", unlisted: 3 },
    ]);
  });

  it("is empty when every box lists", () => {
    expect(unlistedBoxesOf([container({ id: "box", kind: "box", count: { copies: 5, lines: 5 } })])).toEqual([]);
  });
});

describe("the chase: the Want List's newest wants", () => {
  it("takes the newest first, at most CHASE_CAP, a just-set want (no stamp) on top", () => {
    const wants: Want[] = Array.from({ length: 20 }, (_, i) => ({ cardId: `c${i}`, binderId: null, lastUpdated: i }));
    wants.push({ cardId: "fresh", binderId: null });
    const chase = chaseOf(wants);
    expect(chase).toHaveLength(CHASE_CAP);
    expect(chase.map((w) => w.cardId).slice(0, 3)).toEqual(["fresh", "c19", "c18"]);
  });

  it("names the binder each want is for, null when just wanted or that binder is gone, and skips a gone card", () => {
    const containers = [container({ id: "binder-1", name: "Packers" })];
    const cards = new Map([
      [cardA.id, cardA],
      [cardB.id, cardB],
    ]);
    const result = wantCardsOf(
      [
        { cardId: cardA.id, binderId: "binder-1" },
        { cardId: "gone", binderId: null },
        { cardId: cardB.id, binderId: "deleted-binder" },
      ],
      containers,
      cards,
    );
    expect(result.map((w) => [w.id, w.forBinder])).toEqual([
      [cardA.id, "Packers"],
      [cardB.id, null],
    ]);
    expect(result[0].title).toBe(toDash(cardA).title);
  });
});

describe("just completed: the last 10 days", () => {
  const done = (id: string, completedOn: string): CompletedChecklist => ({
    id,
    label: `1996 Playoff Contenders ${id}`,
    setLabel: "1996 Playoff Contenders",
    checklistName: null,
    cards: [toDash(cardA), toDash(cardB)],
    lastCard: toDash(cardB),
    completedOn,
  });

  it("keeps day 0 through day 10, newest first, at most three; never a later day or a future date", () => {
    const list = [
      done("eleven", "2026-10-29"),
      done("ten", "2026-10-30"),
      done("today", "2026-11-09"),
      done("future", "2026-11-10"),
      done("three", "2026-11-06"),
      done("one", "2026-11-08"),
    ];
    expect(recentCompletions(list, "2026-11-09").map((c) => c.id)).toEqual(["today", "one", "three"]);
    expect(recentCompletions([done("ten", "2026-10-30"), done("eleven", "2026-10-29")], "2026-11-09").map((c) => c.id)).toEqual([
      "ten",
    ]);
  });

  it("cheers the newest, says when, and counts the checklist", () => {
    const cheer = justCompletedOf([done("three", "2026-11-06"), done("one", "2026-11-08")], "2026-11-09");
    expect(cheer).toMatchObject({ id: "one", total: 2, whenLabel: "Yesterday" });
    expect(cheer?.lastCard.id).toBe(cardB.id);
    expect(justCompletedOf([done("x", "2026-10-01")], "2026-11-09")).toBeNull();
    expect(justCompletedOf([], "2026-11-09")).toBeNull();
  });

  it("counts calendar days across a month end", () => {
    expect(justCompletedOf([done("x", "2026-10-31")], "2026-11-02")?.whenLabel).toBe("2 days ago");
  });
});

describe("useRealDashboard: the Want List chase, the trade pile and boxes held off the marketplaces", () => {
  const shelf = () => [
    container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }),
    container({ id: "want", system: "want", name: "Want List", count: { copies: 2, lines: 2 } }),
    container({ id: "trade", system: "trade", name: "Up for Trade", count: { copies: 7, lines: 4 } }),
    container({ id: "show", kind: "box", name: "Show box", listedOnMarketplaces: false, count: { copies: 3, lines: 3 } }),
    container({ id: "binder-1", name: "Packers" }),
  ];

  it("waits for the wants, so the Want List never reads as empty while it loads", () => {
    store.containers = shelf();
    store.summary = SUMMARY;
    store.wants = undefined;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect(result.current.loading?.has("chase")).toBe(true);
    expect(result.current.wantList).toEqual([]);
    render(<DashboardScreen data={result.current} />, { wrapper: wrapper("/dashboard") });
    expect(screen.queryByRole("heading", { name: "The Chase" })).toBeNull();
  });

  it("fills the chase, the trade pile and the in-person boxes from the store", () => {
    store.containers = shelf();
    store.summary = SUMMARY;
    store.wants = [
      { cardId: cardA.id, binderId: "binder-1", lastUpdated: 1 },
      { cardId: cardB.id, binderId: null, lastUpdated: 2 },
    ];
    store.trade = { copies: [copy(cardB, { upForTrade: true })], truncated: true };
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(data.wantList.map((w) => [w.id, w.forBinder])).toEqual([
      [cardB.id, null],
      [cardA.id, "Packers"],
    ]);
    expect(data.tradePile.count).toBe(7);
    expect(data.tradePile.cards.map((c) => c.id)).toEqual([cardB.id]);
    expect(data.unlistedBoxes).toEqual([{ id: "show", name: "Show box", unlisted: 3 }]);
    expect(data.justCompleted).toBeNull();
    // Only the first few trade copies are asked for.
    expect(store.tradeLimits.every((l) => l === TRADE_PREVIEW)).toBe(true);
  });

  it("draws the chase, the pile and the box on the screen", () => {
    store.containers = shelf();
    store.summary = SUMMARY;
    store.wants = [{ cardId: cardA.id, binderId: "binder-1", lastUpdated: 1 }];
    store.trade = { copies: [copy(cardB, { upForTrade: true })], truncated: true };
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    render(<DashboardScreen data={result.current!} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByRole("heading", { name: "The Chase" })).toBeTruthy();
    expect(screen.getByText("For Packers")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Odds and Ends" })).toBeTruthy();
    expect(screen.getByText("7 cards up for trade")).toBeTruthy();
    expect(screen.getAllByText("Show box").length).toBeGreaterThan(0);
  });
});

describe("boxesInUseOf: the boxes that end the Inventory starter", () => {
  it("counts a box the collector made, and Unsorted only once a card is in it (or its count is unknown)", () => {
    const unsorted = (count: Container["count"]) => container({ id: "u", system: "unsorted", kind: "box", name: "Unsorted", count });
    expect(boxesInUseOf([container({ id: "main", system: "main", name: "Main" }), unsorted({ copies: 0, lines: 0 })])).toBe(0);
    expect(boxesInUseOf([unsorted({ copies: 2, lines: 1 })])).toBe(1);
    expect(boxesInUseOf([unsorted(null)])).toBe(1);
    expect(boxesInUseOf([unsorted({ copies: 0, lines: 0 }), container({ id: "b", kind: "box", name: "Show box", count: { copies: 0, lines: 0 } })])).toBe(1);
  });
});

describe("the empty shelf", () => {
  const COLLECTION_STARTER = "We all have a shoebox. Sort it into binders";
  const INVENTORY_STARTER = "That to-list pile won't list itself. Add cards to sell";
  const main = shelfBinderOf(container({ id: "main", system: "main", name: "Main" }));

  it("with only Main and no box: shelf 2 leads into Collection's Add cards, shelf 3 into Inventory's", () => {
    const data = realDashboardData({ binders: [main], summary: { copies: 0, cards: 0, exact: true, offBuild: 0 } });
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByRole("heading", { name: "Your binders" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Main, 0 cards/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: COLLECTION_STARTER }).getAttribute("href")).toBe("/collection?tab=add");
    expect(screen.getByRole("link", { name: INVENTORY_STARTER }).getAttribute("href")).toBe("/inventory?tab=add");
    // The starters say it now; the old line is gone.
    expect(screen.queryByRole("link", { name: "Add a card on Collection" })).toBeNull();
    // Each stands on its own shelf, read out (not the aria-hidden room left in the case).
    const shelves = screen.getByRole("list", { name: "Binders on the shelf" });
    expect(shelves.querySelectorAll(":scope > li").length).toBe(3);
  });

  it("draws Jason's pick: the shoebox on Collection's shelf, the to-list pile on Inventory's, each named by its words", () => {
    const data = realDashboardData({ binders: [main], summary: SUMMARY });
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    // WCAG 2.5.3: the name is the visible copy (the arrow is not read).
    expect(screen.getByRole("link", { name: COLLECTION_STARTER }).textContent).toContain("We all have a shoebox.");
    expect(screen.getByRole("link", { name: INVENTORY_STARTER }).textContent).toContain("That to-list pile won't list itself.");
    // The losing designs are gone, and no `?starter=` brings them back.
    expect(screen.queryByText("Fresh pages. Zero cards.")).toBeNull();
    expect(screen.queryByText("Every dealer starts with a dollar box.")).toBeNull();
  });

  it("once there is a box, shelf 3 carries the boxes instead", () => {
    const boxes = shelfBoxesOf([container({ id: "box-1", kind: "box", name: "Show box", count: { copies: 48, lines: 30 } })]);
    render(<DashboardScreen data={realDashboardData({ binders: [main], summary: SUMMARY, boxes: 1, shelfBoxes: boxes })} />, {
      wrapper: wrapper("/dashboard"),
    });
    expect(screen.getByRole("link", { name: COLLECTION_STARTER })).toBeTruthy();
    expect(screen.queryByRole("link", { name: INVENTORY_STARTER })).toBeNull();
    expect(screen.getByRole("heading", { name: "Your binders and boxes" })).toBeTruthy();
    // A name that already says box is not told so twice (WCAG 2.5.3: the name leads with what the end shows).
    expect(screen.getByRole("link", { name: "Show box, 48 cards for sale" }).getAttribute("href")).toBe(
      "/inventory?tab=boxes&b=box-1",
    );
  });

  it("a box counted but not passed to the shelf still puts the starter away", () => {
    render(<DashboardScreen data={{ ...realDashboardData({ binders: [main], summary: SUMMARY, boxes: 1 }), shelfBoxes: undefined }} />, {
      wrapper: wrapper("/dashboard"),
    });
    expect(screen.queryByRole("link", { name: INVENTORY_STARTER })).toBeNull();
  });

  it("a full first shelf leaves shelf 2 holding binders, so no Collection starter", () => {
    const nine = [main, ...Array.from({ length: 8 }, (_, i) => shelfBinderOf(container({ id: `b${i}`, name: `Binder ${i}` })))];
    render(<DashboardScreen data={realDashboardData({ binders: nine, summary: SUMMARY })} />, { wrapper: wrapper("/dashboard") });
    expect(screen.queryByRole("link", { name: COLLECTION_STARTER })).toBeNull();
    expect(screen.getByRole("link", { name: INVENTORY_STARTER })).toBeTruthy();
  });

  it("with no binder open, the first one stands shut beside the shelf, and opening it pushes `?binder=`", async () => {
    const seen: string[] = [];
    function Probe() {
      const { search } = useLocation();
      seen.push(search);
      return null;
    }
    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <DashboardScreen data={realDashboardData({ binders: [main], summary: SUMMARY })} />
        <Probe />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Crack open Main" }));
    expect(seen.at(-1)).toBe("?binder=main");
  });

  it("an open binder with no card in it stays shut, with the way to fill it", () => {
    render(<DashboardScreen data={realDashboardData({ binders: [main], summary: SUMMARY })} />, {
      wrapper: wrapper("/dashboard?binder=main"),
    });
    expect(screen.getByRole("heading", { level: 3, name: "Main" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fill this binder" }).getAttribute("href")).toBe("/collection?tab=add");
    expect(screen.queryByRole("list", { name: /^Main, page/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Crack open Main" })).toBeNull();
  });

  it("with no wants, no trade pile and no in-person box: the empty chase, no Odds and Ends, no Needs a Look", () => {
    const data = realDashboardData({ binders: [main], summary: SUMMARY, wantList: [], tradePile: { count: 0, cards: [] }, unlistedBoxes: [] });
    expect(data).toEqual(realDashboardData({ binders: [main], summary: SUMMARY }));
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByText(/Your Want List is empty/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Odds and Ends" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Needs a Look" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "On the Bubble" })).toBeNull();
  });
});

describe("the demo's shelf", () => {
  it("still stands its ten binders, every one laid out, within the shelf's cap", () => {
    const binders = demoBindersOf(getDashboard());
    // The seed's nine, and the sample's '89 Score binder.
    expect(binders.length).toBe(10);
    expect(binders.some((b) => b.name === "'89 Score")).toBe(true);
    expect(binders.length).toBeLessThanOrEqual(SHELF_CAP);
    expect(binders.every((b) => b.pockets.length > 0)).toBe(true);
    // The demo hands the screen its shelf, laid out by `bindersOf`: the screen
    // derives none (so the signed-in page never loads the demo's data).
    expect(getDashboard().binders).toEqual(binders);
  });
});

// ---------------------------------------------------------------------------
// Slice 3: the set boards, just completed, smart binders, since the last visit
// ---------------------------------------------------------------------------

/** Eight base cards of one real catalog set, in checklist order. */
const base8 = fixtureCards
  .filter((c) => c.setId === "1996-playoff-contenders" && c.variantPath.type === "Base" && c.variation === null)
  .slice(0, 8)
  .map((c) => demoCard(c.id)!);
const contenders = cardA.set;
const cardsById = new Map(base8.map((c) => [c.id, c]));

/** A set board: the first `have` cards held. */
function board(have: number, cards: Card[] = base8): SetBoardRaw {
  return {
    cards: cards.map((c, i) => ({ cardId: c.id as SetBoardRaw["cards"][number]["cardId"], cardNumber: c.cardNumber, owned: i < have })),
    truncated: false,
  };
}

function completion(over: Partial<CompletionRaw> = {}): CompletionRaw {
  return {
    setId: contenders.id as CompletionRaw["setId"],
    setLabel: "1996 Playoff Contenders",
    checklistName: null,
    total: 120,
    whenMs: Date.UTC(2026, 10, 7, 12),
    whenDay: "2026-11-07",
    lastCardId: cardB.id as CompletionRaw["lastCardId"],
    cardIds: [cardB.id, cardA.id] as CompletionRaw["cardIds"],
    ...over,
  };
}

describe("buildingSetOf: a set on the board from its base checklist", () => {
  it("counts the base checklist, floors the percent and lets every bulb know its card", () => {
    const set = buildingSetOf(contenders, board(5), cardsById, new Set())!;
    expect(set).toMatchObject({ setId: contenders.id, setLabel: "1996 Playoff Contenders", have: 5, total: 8, need: 3, percent: 62 });
    expect(set.neededNumbers).toEqual(base8.slice(5).map((c) => c.cardNumber));
    expect(set.baseBulbs.map((b) => b.cardId)).toEqual(base8.map((c) => c.id));
    expect(set.baseBulbs.filter((b) => b.owned)).toHaveLength(5);
    expect(set.checklists).toEqual([{ name: "Base", kind: "base", have: 5, total: 8 }]);
  });

  it("names only the needs the board shows: Want List cards first, then checklist order, at most NEED_NAMED", () => {
    const wanted = new Set([base8[7].id]);
    const named = namedNeedsOf(board(0), wanted);
    expect(named).toHaveLength(NEED_NAMED);
    expect(named[0]).toBe(base8[7].id);
    expect(named.slice(1)).toEqual(base8.slice(0, NEED_NAMED - 1).map((c) => c.id));
    const set = buildingSetOf(contenders, board(0), cardsById, wanted)!;
    expect(set.neededCards.map((c) => c.id)).toEqual(named);
    expect(set.need).toBe(8);
  });

  it("is no board for a set with no base cards, or none at all", () => {
    expect(buildingSetOf(contenders, null, cardsById, new Set())).toBeNull();
    expect(buildingSetOf(contenders, { cards: [], truncated: false }, cardsById, new Set())).toBeNull();
  });

  it("never reads 100% while a card is needed", () => {
    const many = Array.from({ length: 300 }, (_, i) => base8[i % 8]);
    expect(buildingSetOf(contenders, board(299, many), cardsById, new Set())?.percent).toBe(99);
  });
});

describe("just completed, from the server's completions", () => {
  it("cheers a base checklist finished within the 10 days with the server's count, labelled by when", () => {
    const done = completedChecklistOf(completion(), cardsById)!;
    expect(done).toMatchObject({ checklistName: null, total: 120, completedOn: "2026-11-07" });
    expect(done.cards.map((c) => c.id)).toEqual([cardB.id, cardA.id]);
    const cheer = justCompletedOf([done], "2026-11-09");
    expect(cheer).toMatchObject({ label: "1996 Playoff Contenders", total: 120, whenLabel: "2 days ago" });
    expect(cheer?.lastCard.id).toBe(cardB.id);
  });

  it("keeps day 10 and drops day 11, by calendar day", () => {
    const at = (day: string) => completedChecklistOf(completion({ whenDay: day }), cardsById)!;
    expect(justCompletedOf([at("2026-10-30")], "2026-11-09")?.whenLabel).toBe(`${JUST_COMPLETED_DAYS} days ago`);
    expect(justCompletedOf([at("2026-10-29")], "2026-11-09")).toBeNull();
  });

  it("waits for its last card; with no acquired day it reads the instant on this device's calendar", () => {
    expect(completedChecklistOf(completion({ lastCardId: "gone" as CompletionRaw["lastCardId"] }), cardsById)).toBeNull();
    const ms = new Date(2026, 10, 8, 23, 30).getTime();
    expect(completedChecklistOf(completion({ whenDay: null, whenMs: ms }), cardsById)?.completedOn).toBe("2026-11-08");
  });

  it("asks the server from the start of the oldest day kept, a day early", () => {
    const now = new Date(2026, 10, 9, 15, 0).getTime();
    expect(localDay(now)).toBe("2026-11-09");
    expect(completionWindowStart(now)).toBe(new Date(2026, 9, 29, 0, 0).getTime());
  });
});

describe("since the last visit", () => {
  it("groups the lines by binder, newest first, each card once", () => {
    const lines = [
      { homeId: "b1", cardId: cardB.id, filedAt: 3 },
      { homeId: "b2", cardId: cardA.id, filedAt: 2 },
      { homeId: "b1", cardId: cardB.id, filedAt: 2 },
      { homeId: "b1", cardId: cardA.id, filedAt: 1 },
    ] as unknown as NewSinceRaw["lines"];
    const byHome = newCardsByHome(lines, cardsById);
    expect(byHome.get("b1")?.map((c) => c.id)).toEqual([cardB.id, cardA.id]);
    expect(byHome.get("b2")?.map((c) => c.id)).toEqual([cardA.id]);
    expect(newCardsByHome(lines, undefined).size).toBe(0);
  });
});

describe("smart binders", () => {
  const rule = { version: 1 as const, match: "all" as const, terms: [{ test: { kind: "set" as const, setIds: ["s"] } }] };

  it("a smart spine wears its checklist percent; a manual binder never does", () => {
    const smart = shelfBinderOf(container({ id: "smart", smartRule: rule, ruleNames: { s: "1996 Playoff Contenders" } }), [], {
      checklist: { have: 24, total: 40 },
    });
    expect(smart.checklist).toEqual({ have: 24, total: 40, percent: 60 });
    expect(shelfBinderOf(container({ id: "plain" }), [], { checklist: { have: 1, total: 2 } }).checklist).toBeNull();
    expect(shelfBinderOf(container({ id: "smart", smartRule: rule }), [], { checklist: null }).checklist).toBeNull();
  });

  it("NEO-528: a binder that includes cameos counts them apart, beside its own percent", () => {
    const cameoRule = { ...rule, secondaryPlayers: true as const };
    const smart = shelfBinderOf(container({ id: "smart", smartRule: cameoRule }), [], {
      checklist: { have: 24, total: 40, secondary: { have: 2, total: 5 } },
    });
    expect(smart.checklist).toEqual({ have: 24, total: 40, percent: 60 });
    expect(smart.cameos).toEqual({ have: 2, total: 5 });
    render(<PocketTitle binder={smart} headingRef={{ current: null }} />);
    expect(screen.getByText(/of the checklist\./)).toBeTruthy();
    expect(screen.getByText(/Cameos:/).textContent).toBe(" Cameos: 2 of 5");
    // Only cameos fit so far: no percent of nothing, the cameo count still shows.
    const cameoOnly = shelfBinderOf(container({ id: "smart2", smartRule: cameoRule }), [], {
      checklist: { have: 0, total: 0, secondary: { have: 1, total: 3 } },
    });
    expect(cameoOnly.checklist).toBeNull();
    expect(cameoOnly.cameos).toEqual({ have: 1, total: 3 });
    // Without the option the server sends no `secondary`, and nothing is said about cameos.
    expect(shelfBinderOf(container({ id: "s3", smartRule: rule }), [], { checklist: { have: 1, total: 2 } }).cameos).toBeUndefined();
  });

  it("summarises only the smart binders, with no percent where there is no checklist, and no candidates", () => {
    const withList = shelfBinderOf(container({ id: "a", name: "Contenders", smartRule: rule, count: { copies: 5, lines: 5 } }), [], {
      checklist: { have: 5, total: 10 },
      newCards: [toDash(cardA)],
    });
    const player = shelfBinderOf(container({ id: "b", name: "Reggie", smartRule: rule }));
    const plain = shelfBinderOf(container({ id: "c" }));
    const summaries = smartBindersOf([withList, player, plain]);
    expect(summaries.map((s) => s.id)).toEqual(["a", "b"]);
    expect(summaries[0]).toMatchObject({ cardCount: 5, newCount: 1, checklist: { have: 5, total: 10, percent: 50 } });
    expect(summaries[1].checklist).toBeUndefined();
    expect(withList.couldFit).toEqual([]);
  });
});

describe("useRealDashboard: set boards, the finished-set cheer, smart binders and what is new", () => {
  const shelf = () => [
    container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }),
    container({
      id: "smart",
      name: "Contenders, every card",
      smartRule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [contenders.id] } }] },
      ruleNames: { [contenders.id]: "1996 Playoff Contenders" },
    }),
  ];

  it("asks for at most BOARD_SETS boards, and builds the board, the cheer, the smart percent and the news", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 12));
    store.containers = shelf();
    store.summary = SUMMARY;
    store.building = Array.from({ length: BOARD_SETS + 2 }, (_, i) => (i === 0 ? contenders : { ...contenders, id: `other-${i}` }));
    server.boards = new Map([[contenders.id, board(6)]]);
    server.smart = new Map([["smart", { have: 3, total: 4 }]]);
    server.completions = [completion()];
    server.since = 1;
    server.fresh = { lines: [{ homeId: "main", cardId: cardA.id, filedAt: 2 }], truncated: false } as unknown as NewSinceRaw;

    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(server.boardsAsked.at(-1)).toHaveLength(BOARD_SETS);
    expect(server.smartAsked.at(-1)).toEqual(["smart"]);
    expect(data.building.map((b) => [b.setId, b.have, b.total])).toEqual([[contenders.id, 6, 8]]);
    expect(data.justCompleted).toMatchObject({ label: "1996 Playoff Contenders", whenLabel: "2 days ago", total: 120 });
    const smart = data.binders!.find((b) => b.id === "smart")!;
    expect(smart).toMatchObject({ kind: "smart", ruleText: "1996 Playoff Contenders", checklist: { have: 3, total: 4, percent: 75 } });
    expect(data.smartBinders.map((s) => s.id)).toEqual(["smart"]);
    expect(data.binders!.find((b) => b.id === "main")!.newCards.map((c) => c.id)).toEqual([cardA.id]);
  });

  it("marks the open binder's new cards new in their pockets", () => {
    store.containers = shelf();
    store.summary = SUMMARY;
    store.copies.set("main", { copies: [copy(cardA, { homeId: "main", slot: 0 }), copy(cardB, { homeId: "main", slot: 1 })], truncated: false });
    server.since = 1;
    server.fresh = { lines: [{ homeId: "main", cardId: cardA.id, filedAt: 2 }], truncated: false } as unknown as NewSinceRaw;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard?binder=main") });
    const main = result.current!.binders!.find((b) => b.id === "main")!;
    expect(main.pockets.slice(0, 2).map((p) => (p.kind === "card" ? p.isNew : null))).toEqual([true, false]);
  });

  it("with nothing built, finished, smart or new: no board, no cheer, no smart binder, no news", () => {
    store.containers = [container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } })];
    store.summary = SUMMARY;
    server.since = null;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(data.building).toEqual([]);
    expect(data.justCompleted).toBeNull();
    expect(data.smartBinders).toEqual([]);
    expect(data.binders!.every((b) => b.newCards.length === 0)).toBe(true);
    expect(data).toEqual(realDashboardData({ binders: data.binders!, summary: SUMMARY, wantList: [], unlistedBoxes: [], stuckListings: NOTHING_STUCK, loading: new Set() }));
  });

  it("draws the board with the full need count, the set's own wall and the cheer", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 9, 12));
    store.containers = shelf();
    store.summary = SUMMARY;
    store.building = [contenders];
    server.boards = new Map([[contenders.id, board(1)]]);
    server.completions = [completion()];
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    render(<DashboardScreen data={result.current!} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByRole("heading", { name: "On the Bubble" })).toBeTruthy();
    expect(screen.getByText("7 cards to go.")).toBeTruthy();
    // Seven needed, five named: the other two are "+2 more".
    expect(screen.getByText("+2 more")).toBeTruthy();
    expect(screen.getByRole("link", { name: "1996 Playoff Contenders" }).getAttribute("href")).toBe(
      `/collection?tab=cards&set=${encodeURIComponent(contenders.id)}`,
    );
    expect(screen.getByRole("heading", { name: /Every bulb lit! 1996 Playoff Contenders is done\./ })).toBeTruthy();
  });
});

// ───────────────────────────────────────────────────────────────────────────
// Slice 4: could fit, the hopper, the dealer layout
// ───────────────────────────────────────────────────────────────────────────

type SaleRaw = SalesRaw["orders"][number];
const DAY_MS = 86_400_000;

function saleRaw(over: Partial<SaleRaw> = {}): SaleRaw {
  return {
    id: "sale-1" as SaleRaw["id"],
    platform: "bsc",
    orderNo: "BSC-1",
    orderDate: new Date(2026, 10, 9, 9).getTime(),
    lines: [{ cardId: cardA.id as never, quantity: 1 }],
    cardCount: 1,
    oversoldPastCut: false,
    ...over,
  };
}

const cardsAB = () =>
  new Map<string, Card>([
    [cardA.id, cardA],
    [cardB.id, cardB],
  ]);

describe("daysSinceSold", () => {
  it("counts calendar days since the order date, never below 0", () => {
    const now = new Date(2026, 10, 9, 8).getTime();
    expect(daysSinceSold(new Date(2026, 10, 9, 1).getTime(), now)).toBe(0);
    expect(daysSinceSold(new Date(2026, 10, 8, 23).getTime(), now)).toBe(1);
    expect(daysSinceSold(new Date(2026, 10, 6, 12).getTime(), now)).toBe(3);
    expect(daysSinceSold(now + DAY_MS, now)).toBe(0);
  });
});

describe("sales: shipped vs still to ship, and the lines", () => {
  const now = new Date(2026, 10, 9, 12).getTime();

  it("a line with no card, or a card gone from the catalog, has no card and no problem: never a guess", () => {
    expect(saleLineOf({ quantity: 2 }, cardsAB())).toEqual({ card: null, quantity: 2 });
    expect(saleLineOf({ cardId: "gone" as never, quantity: 1 }, cardsAB())).toEqual({ card: null, quantity: 1 });
  });

  it("a cardless eBay line is named by its listing title", () => {
    const line = saleLineOf({ quantity: 1, listed: { title: "2023 Topps Chrome #121 Gunnar Henderson RC" } }, cardsAB());
    expect(line).toEqual({ card: null, quantity: 1, title: "2023 Topps Chrome #121 Gunnar Henderson RC" });
    expect(line.problem).toBeUndefined();
  });

  it("a cardless BSC line is named by the words it describes", () => {
    const line = saleLineOf({ quantity: 1, listed: { year: "2024", setName: "Score", cardNo: "333", players: "Rome Odunze" } }, cardsAB());
    expect(line.card).toBeNull();
    expect(line.title).toBe("2024 Score #333 · Rome Odunze");
  });

  it("a cardless line with no listed words, or blank ones, has no title", () => {
    expect(saleLineOf({ quantity: 1 }, cardsAB())).not.toHaveProperty("title");
    expect(saleLineOf({ quantity: 1, listed: {} }, cardsAB())).not.toHaveProperty("title");
    expect(saleLineOf({ quantity: 1, listed: { title: "   ", players: " " } }, cardsAB())).not.toHaveProperty("title");
  });

  it("a line that has a card carries no title, even when the sale had words", () => {
    const line = saleLineOf({ cardId: cardA.id as never, quantity: 1, listed: { title: "Some listing" } }, cardsAB());
    expect(line.card?.id).toBe(cardA.id);
    expect(line).not.toHaveProperty("title");
  });

  it("an oversold line says how many sold and how many the boxes held", () => {
    const line = saleLineOf({ cardId: cardA.id as never, quantity: 3, problem: "oversold", shortBy: 2 }, cardsAB());
    expect(line.card?.id).toBe(cardA.id);
    expect(line.problem).toEqual({ kind: "oversold", sold: 3, inBoxes: 1 });
  });

  it("NEO-851: a line with a card carries the photo the server read; none, none; a cardless line never", () => {
    const photo = { front: { imageUrl: "https://x/i", thumbUrl: "https://x/t" } };
    expect(saleLineOf({ cardId: cardA.id as never, quantity: 1, photo }, cardsAB())).toMatchObject({ card: { id: cardA.id }, photo });
    expect(saleLineOf({ cardId: cardA.id as never, quantity: 1 }, cardsAB())).not.toHaveProperty("photo");
    // An oversold line keeps it too.
    expect(saleLineOf({ cardId: cardA.id as never, quantity: 3, problem: "oversold", shortBy: 2, photo }, cardsAB()).photo).toEqual(photo);
    // No card in the catalog: the empty box, never a photo.
    expect(saleLineOf({ cardId: "gone" as never, quantity: 1, photo }, cardsAB())).toEqual({ card: null, quantity: 1 });
  });

  it("NEO-851: the order's lead photo is the photo of the line that supplies its first card", () => {
    const photo = { back: { imageUrl: "https://x/bi", thumbUrl: "https://x/bt" } };
    const order = unshippedSaleOf(
      saleRaw({
        lines: [
          { quantity: 1, photo },
          { cardId: cardA.id as never, quantity: 1 },
          { cardId: cardB.id as never, quantity: 1, photo },
        ],
      }),
      cardsAB(),
      now,
    );
    // The first line has no card, so its photo is not the lead's; the first tied line has none.
    expect(order.firstCard?.id).toBe(cardA.id);
    expect(order).not.toHaveProperty("firstCardPhoto");
    const photographed = unshippedSaleOf(
      saleRaw({ lines: [{ quantity: 1 }, { cardId: cardB.id as never, quantity: 1, photo }, { cardId: cardA.id as never, quantity: 1 }] }),
      cardsAB(),
      now,
    );
    expect(photographed.firstCard?.id).toBe(cardB.id);
    expect(photographed.firstCardPhoto).toEqual(photo);
  });

  it("an order leads with its first tied card, counts every line and flags a problem past the cut", () => {
    const order = unshippedSaleOf(
      saleRaw({
        platform: "ebay",
        orderNo: "14-1",
        lines: [{ quantity: 1 }, { cardId: cardB.id as never, quantity: 1, problem: "oversold", shortBy: 1 }],
        cardCount: 5,
        oversoldPastCut: false,
        orderDate: new Date(2026, 10, 7, 12).getTime(),
      }),
      cardsAB(),
      now,
    );
    expect(order).toMatchObject({ marketplace: "ebay", orderNumber: "14-1", daysSinceSold: 2, cardCount: 5, hasProblem: true });
    expect(order.firstCard?.id).toBe(cardB.id);
    expect(unshippedSaleOf(saleRaw({ oversoldPastCut: true }), cardsAB(), now).hasProblem).toBe(true);
    expect(unshippedSaleOf(saleRaw(), cardsAB(), now).hasProblem).toBe(false);
    // No line tied to a card: no first card, nothing guessed, and not a problem.
    const cardless = unshippedSaleOf(saleRaw({ lines: [{ quantity: 1, listed: { title: "A listing" } }] }), cardsAB(), now);
    expect(cardless.firstCard).toBeNull();
    expect(cardless.lines).toEqual([{ card: null, quantity: 1, title: "A listing" }]);
    expect(cardless.hasProblem).toBe(false);
  });

  it("not a dealer: no sales panel; a dealer: the orders oldest first", () => {
    expect(salesDataOf(NOT_A_DEALER, cardsAB(), now)).toBeNull();
    expect(salesDataOf({ dealer: true, orders: [], more: false }, cardsAB(), now)).toEqual({ unshipped: [] });
    const data = salesDataOf(
      {
        dealer: true,
        orders: [
          saleRaw({ id: "new" as never, orderDate: now - DAY_MS }),
          saleRaw({ id: "old" as never, orderDate: now - 4 * DAY_MS }),
        ],
        more: false,
      },
      cardsAB(),
      now,
    )!;
    expect(data.unshipped.map((o) => o.id)).toEqual(["old", "new"]);
  });

  it("names the cards its orders hold, or nothing", () => {
    expect(saleCardIdsOf(undefined)).toBeNull();
    expect(saleCardIdsOf(NOT_A_DEALER)).toBeNull();
    expect(saleCardIdsOf({ dealer: true, orders: [saleRaw({ lines: [{ quantity: 1 }, { cardId: cardB.id as never, quantity: 1 }] })], more: false })).toEqual([
      cardB.id,
    ]);
  });
});

describe("Fresh Pulls: freshPullsOf", () => {
  // Wednesday 2026-11-11, 3 PM local.
  const NOW = new Date(2026, 10, 11, 15).getTime();
  const at = (daysBack: number, hour = 10) => new Date(2026, 10, 11 - daysBack, hour).getTime();
  const cards = new Map([
    [cardA.id, cardA],
    [cardB.id, cardB],
  ]) as never;
  const homes = new Map([
    ["main", "Main"],
    ["var", "Variations"],
  ]);
  const line = (homeId: string, cardId: string, addedAt: number) => ({ homeId, cardId, addedAt }) as never;

  it("looks back two weeks from local midnight, today included", () => {
    expect(freshPullsWindowStart(NOW)).toBe(new Date(2026, 10, 11 - 13).getTime());
  });

  it("names a day the way a collector says it: Today, Yesterday, the weekday, then Last <weekday>", () => {
    expect(pullDayLabel(at(0), NOW)).toBe("Today");
    expect(pullDayLabel(at(1), NOW)).toBe("Yesterday");
    expect(pullDayLabel(at(2), NOW)).toBe("Monday");
    expect(pullDayLabel(at(8), NOW)).toBe("Last Tuesday");
  });

  it("one batch a day, newest first, each card once per binder, every way it was added; a home off the shelf is left out", () => {
    const batches = freshPullsOf(
      [
        line("var", cardB.id, at(0, 14)),
        line("main", cardA.id, at(0, 13)),
        line("main", cardA.id, at(0, 12)),
        line("gone", cardB.id, at(0, 11)),
        line("main", cardB.id, at(3)),
      ],
      cards,
      homes,
      at(2),
      NOW,
    );
    expect(batches.map((b) => [b.whenLabel, b.cards.map((c) => `${c.id}@${c.binderName}`), b.sinceLastVisit])).toEqual([
      ["Today", [`${cardB.id}@Variations`, `${cardA.id}@Main`], true],
      ["Sunday", [`${cardB.id}@Main`], false],
    ]);
    expect(batches[0].binders).toEqual([
      { name: "Variations", count: 1 },
      { name: "Main", count: 1 },
    ]);
  });

  it("nothing added, or cards not hydrated yet: no batches, so no section", () => {
    expect(freshPullsOf([], cards, homes, null, NOW)).toEqual([]);
    expect(freshPullsOf([line("main", cardA.id, at(0))], undefined, homes, null, NOW)).toEqual([]);
    expect(freshPullIds([])).toBeNull();
    expect(freshPullIds(Array.from({ length: FRESH_PULLS_CARDS + 5 }, () => line("main", cardA.id, at(0))))).toHaveLength(
      FRESH_PULLS_CARDS,
    );
  });

  it("the first visit ever: every batch is new", () => {
    expect(freshPullsOf([line("main", cardA.id, at(4))], cards, homes, null, NOW)[0].sinceLastVisit).toBe(true);
    expect(freshPullsOf([line("main", cardA.id, at(4))], cards, homes, undefined, NOW)[0].sinceLastVisit).toBe(false);
  });
});

describe("New on NeonBinder: newSetsOf", () => {
  const SET1 = { _id: "s1", name: "Topps Chrome", season: "2024", sport: { _id: "sp", name: "Baseball" }, year: null, manufacturer: null };
  const ref = (over: Record<string, unknown>) => ({
    kind: null,
    variantType: null,
    insert: null,
    parallel: null,
    cardCount: null,
    baseCardCount: null,
    ...over,
  });

  it("a whole set's load is named for the set and opens on its Base; its sport and count; the cover once hydrated", () => {
    const raw = [
      {
        set: SET1,
        opens: ref({ _id: "base", level: "variantType", name: "Base", kind: "base", variantType: { _id: "base", name: "Base" } }),
        wholeSet: true,
        cardCount: 220,
        coverCardId: cardA.id,
        addedAt: 2,
      },
    ] as never;
    const [entry] = newSetsOf(raw, new Map([[cardA.id, cardA]]) as never);
    expect([entry.id, entry.label, entry.variant, entry.sport, entry.cardCount, entry.cover?.id]).toEqual([
      "s1",
      "2024 Topps Chrome",
      null,
      "Baseball",
      220,
      cardA.id,
    ]);
    expect(entry.checklist).toEqual({ tab: "checklists", set: "s1", type: "base" });
    expect(newSetsOf(raw, undefined)[0].cover).toBeNull();
    expect(newSetsOf(undefined, undefined)).toEqual([]);
  });

  it("NEO-527: a set under the year's brand-unknown row is named alone; a real brand is named", () => {
    const opens = ref({ _id: "base", level: "variantType", name: "Base", kind: "base", variantType: { _id: "base", name: "Base" } });
    const entry = (set: Record<string, unknown>) =>
      newSetsOf([{ set, opens, wholeSet: true, cardCount: 1, coverCardId: null, addedAt: 1 }] as never, undefined)[0].label;
    const bowman = { ...SET1, name: "Bowman", season: "2026", manufacturer: { _id: "unk", name: "Unknown" } };
    expect(entry({ ...bowman, manufacturerBrandUnknown: true })).toBe("2026 Bowman");
    // Only the flag hides it: a real brand row is named whatever it is called.
    expect(entry(bowman)).toBe("2026 Unknown Bowman");
    expect(entry({ ...SET1, name: "Finest", season: "1993", manufacturer: { _id: "t", name: "Topps" } })).toBe("1993 Topps Finest");
  });

  it("a lone variant is named for the set and itself, and opens on its own checklist, however deep it sits", () => {
    const parallels = { _id: "pt", name: "Parallels" };
    const raw = [
      // A parallel under the Parallels type: type, then the parallel.
      {
        set: SET1,
        opens: ref({ _id: "gold", level: "insert", name: "Gold Refractor", kind: "parallel", variantType: parallels }),
        wholeSet: false,
        cardCount: 50,
        coverCardId: null,
        addedAt: 3,
      },
      // A parallel of an insert: type, then the insert, then the parallel.
      {
        set: SET1,
        opens: ref({
          _id: "fs-gold",
          level: "parallel",
          name: "Gold",
          kind: "insert",
          variantType: { _id: "it", name: "Inserts" },
          insert: { _id: "fs", name: "Future Stars" },
        }),
        wholeSet: false,
        cardCount: null,
        coverCardId: null,
        addedAt: 2,
      },
    ] as never;
    const out = newSetsOf(raw, undefined);
    expect(out.map((n) => [n.id, n.label, n.variant])).toEqual([
      ["s1:gold", "2024 Topps Chrome", "Gold Refractor"],
      ["s1:fs-gold", "2024 Topps Chrome", "Future Stars Gold"],
    ]);
    expect(out[0].checklist).toEqual({ tab: "checklists", set: "s1", type: "pt", variant: "gold" });
    expect(out[1].checklist).toEqual({ tab: "checklists", set: "s1", type: "it", variant: "fs", sub: "fs-gold" });
  });
});

describe("the hopper: intakeOf", () => {
  const NOW = new Date(2026, 10, 9, 15, 0).getTime();
  const run1 = {
    runId: "run-1" as never,
    homeName: "Main",
    side: "collection" as const,
    needsYou: 2,
    unidentified: 3,
    lastActivityAt: NOW - 86_400_000,
    guesses: [cardA.id as never, "gone" as never],
  };
  const raw = (over: Partial<IntakeRaw> = {}): IntakeRaw => ({
    needsYou: 2,
    unidentified: 3,
    runs: [run1],
    sortedThisWeek: 2,
    sortedToday: 1,
    truncated: false,
    ...over,
  });

  it("counts every open scan, per run too; a run's thumbnails are its hydrated guesses; the week's sorted count passes through", () => {
    const intake = intakeOf(raw(), cardsAB(), NOW);
    expect(intake).toMatchObject({
      total: 5,
      needsYou: 2,
      unidentified: 3,
      sortedThisWeek: 2,
      sortedToday: 1,
      uploads: [
        {
          id: "run-1",
          name: "Main",
          needsYou: 2,
          unidentified: 3,
          side: "collection",
          href: "/collection?tab=add&run=run-1",
          lastScan: "Last scan yesterday",
        },
      ],
    });
    expect(intake.uploads[0].guesses.map((g) => g.id)).toEqual([cardA.id]);
  });

  it("a run finishes where its cards go: a binder's on Collection, a box's on Inventory, on the Add cards tab's own run param", () => {
    expect(ADD_CARDS_RUN_PARAM).toBe(RUN_PARAM);
    expect(runHrefOf("collection", "abc")).toBe("/collection?tab=add&run=abc");
    expect(runHrefOf("inventory", "abc")).toBe("/inventory?tab=add&run=abc");
    const intake = intakeOf(raw({ runs: [{ ...run1, runId: "run-2" as never, homeName: "Show box", side: "inventory" }] }), cardsAB(), NOW);
    expect(intake.uploads.map((u) => [u.side, u.href])).toEqual([["inventory", "/inventory?tab=add&run=run-2"]]);
  });

  it("nothing open but runs sorted: the stats alone; nothing at all, or not read yet: empty, so the hopper stays hidden", () => {
    const empty = { total: 0, needsYou: 0, unidentified: 0, uploads: [], sortedThisWeek: 0, sortedToday: 0 };
    expect(intakeOf(undefined, cardsAB(), NOW)).toEqual(empty);
    expect(intakeOf(raw({ needsYou: 0, unidentified: 0, runs: [], sortedThisWeek: 0 }), cardsAB(), NOW)).toEqual(empty);
    expect(intakeOf(raw({ needsYou: 0, unidentified: 0, runs: [], sortedThisWeek: 1 }), cardsAB(), NOW)).toEqual({
      ...empty,
      sortedThisWeek: 1,
      sortedToday: 1,
    });
  });

  it("each run reads apart by its last scan: a time today, yesterday, then days ago, by the local calendar day", () => {
    expect(lastScanLabel(NOW - 60_000, NOW)).toMatch(/^Last scan \d{1,2}:\d{2}/);
    expect(lastScanLabel(new Date(2026, 10, 9, 0, 5).getTime(), NOW)).toMatch(/^Last scan (12|00?):05/);
    expect(lastScanLabel(new Date(2026, 10, 8, 23, 59).getTime(), NOW)).toBe("Last scan yesterday");
    expect(lastScanLabel(new Date(2026, 10, 6, 9).getTime(), NOW)).toBe("Last scan 3 days ago");
  });
});

describe("could fit: couldFitByBinder", () => {
  it("hydrates only each strip's preview, in the server's order, and counts every card; a binder with no answer gets none", () => {
    const raw = new Map<string, CouldFitRaw | null>([
      ["smart", { cardIds: [cardB.id, "gone", cardA.id, "fourth", "fifth"] as never, more: true, boxed: [] }],
      ["other", null],
      ["empty", { cardIds: [], more: false, boxed: [] }],
    ]);
    expect(couldFitPreviewIds(raw)).toEqual([cardB.id, "gone", cardA.id]);
    const out = couldFitByBinder(raw, cardsAB());
    expect(out.get("smart")?.cards.map((c) => c.id)).toEqual([cardB.id, cardA.id]);
    expect(out.get("smart")).toMatchObject({ count: 4, more: true });
    expect(out.has("other")).toBe(false);
    expect(out.has("empty")).toBe(false);
    expect(couldFitByBinder(raw, undefined).size).toBe(0);
  });

  it("NEO-925: carries the server's boxed cards among the shown ones, onto a smart spine only", () => {
    const raw = new Map<string, CouldFitRaw | null>([
      [
        "smart",
        {
          cardIds: [cardB.id, cardA.id, "fourth", "fifth"] as never,
          more: false,
          boxed: [
            { cardId: cardA.id, boxName: "Dime Box" },
            { cardId: "fifth", boxName: "Show Box" },
          ] as never,
        },
      ],
    ]);
    const out = couldFitByBinder(raw, cardsAB());
    // "fifth" is past the preview: only the shown ones are carried, with their box.
    expect(out.get("smart")?.boxed).toEqual([cardA.id]);
    expect(out.get("smart")?.boxNames).toEqual({ [cardA.id]: "Dime Box" });
    const rule = { version: 1 as const, match: "all" as const, terms: [{ test: { kind: "player" as const, playerIds: ["p1"] } }] };
    const smart = shelfBinderOf(container({ id: "smart", smartRule: rule }), [], { couldFit: out.get("smart") });
    expect(smart.couldFitBoxed).toEqual([cardA.id]);
    expect(smart.couldFitBoxNames).toEqual({ [cardA.id]: "Dime Box" });
    const plain = shelfBinderOf(container({ id: "plain" }), [], { couldFit: out.get("smart") });
    expect(plain.couldFitBoxed).toBeUndefined();
    const none = shelfBinderOf(container({ id: "smart", smartRule: rule }), [], {
      couldFit: { cards: [toDash(cardA)], count: 1, more: false, boxed: [], boxNames: {} },
    });
    expect(none.couldFitBoxed).toBeUndefined();
  });

  it("only a smart spine carries could-fit cards", () => {
    const fit = { cards: [toDash(cardA)], count: 7, more: false, boxed: [], boxNames: {} };
    const plain = shelfBinderOf(container({ id: "plain" }), [], { couldFit: fit });
    expect(plain.couldFit).toEqual([]);
    expect(plain.couldFitTotal).toBeUndefined();
    const smart = shelfBinderOf(
      container({ id: "smart", smartRule: { version: 1, match: "all", terms: [{ test: { kind: "player", playerIds: ["p1"] } }] } }),
      [],
      { couldFit: fit },
    );
    expect(smart.couldFit).toEqual(fit.cards);
    expect(smart.couldFitTotal).toEqual({ count: 7, more: false });
  });
});

describe("useRealDashboard: sales to ship, the hopper and what could fit", () => {
  const smartShelf = () => [
    container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }),
    container({
      id: "smart",
      name: "Contenders, every card",
      smartRule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [contenders.id] } }] },
      ruleNames: { [contenders.id]: "1996 Playoff Contenders" },
    }),
  ];

  it("waits for the sales read, so the layout never jumps", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.sales = undefined;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    // The sales (and what leads, says or needs a look at) are loading; the rest has filled.
    expect([...result.current.loading!].sort()).toEqual(["look", "sales", "summary"]);
    expect(result.current.binders!.length).toBeGreaterThan(0);
  });

  it("NEO-831: passes the in-person sales waiting to confirm; only Needs a Look waits for them", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.inPerson = undefined;
    const { result, rerender } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect([...result.current.loading!]).toEqual(["look"]);
    expect(result.current!.inPersonToConfirm).toBe(0);
    server.inPerson = 3;
    rerender();
    expect(result.current!.inPersonToConfirm).toBe(3);
    expect([...result.current.loading!]).toEqual([]);
  });

  it("NEO-982: passes the stuck listings through; only Needs a Look waits for them", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.stuck = undefined;
    const { result, rerender } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect([...result.current.loading!]).toEqual(["look"]);
    expect(result.current!.stuckListings).toBeUndefined();
    const stuck = { ...NOTHING_STUCK, more: true };
    server.stuck = stuck;
    rerender();
    expect(result.current!.stuckListings).toBe(stuck);
    expect([...result.current.loading!]).toEqual([]);
  });

  it("asks could-fit for the smart binders only, and draws the strip", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.couldFit = new Map([["smart", { cardIds: [cardA.id, cardB.id, "c3", "c4", "c5"] as never, more: true, boxed: [] }]]);
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect(server.couldFitAsked.at(-1)).toEqual(["smart"]);
    const data = result.current!;
    // "c3" is not in the catalog: left out of the preview and the count.
    expect(data.binders!.find((b) => b.id === "smart")!.couldFit.map((c) => c.id)).toEqual([cardA.id, cardB.id]);
    expect(data.binders!.find((b) => b.id === "main")!.couldFit).toEqual([]);
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByRole("heading", { name: "Could fit your smart binders" })).toBeTruthy();
    expect(screen.getByText("4+ could fit")).toBeTruthy();
    expect(screen.getByText("+2")).toBeTruthy();
  });

  it("NEO-925: a boxed could-fit card names its box and opens on the Inventory side; the rest open on Collection", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.couldFit = new Map([
      ["smart", { cardIds: [cardA.id, cardB.id] as never, more: false, boxed: [{ cardId: cardB.id, boxName: "Dime Box" }] as never }],
    ]);
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    render(<DashboardScreen data={result.current!} />, { wrapper: wrapper("/dashboard") });
    const strip = screen.getByRole("list", { name: "Cards that could fit Contenders, every card" });
    const links = within(strip).getAllByRole("link");
    expect(links).toHaveLength(2);
    const [filed, boxed] = links;
    expect(filed.getAttribute("href")).toBe(`/dashboard?detail=${encodeURIComponent(cardA.id)}`);
    expect(filed.textContent).not.toMatch(/\bIn /);
    expect(boxed.getAttribute("href")).toBe(`/dashboard?detail=${encodeURIComponent(cardB.id)}&side=inventory`);
    expect(within(boxed).getByText("In Dime Box")).toBeTruthy();
  });

  it("NEO-925: a boxed card the server could not name a box for says it is in a box", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    server.couldFit = new Map([["smart", { cardIds: [cardB.id] as never, more: false, boxed: [{ cardId: cardB.id }] as never }]]);
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    render(<DashboardScreen data={result.current!} />, { wrapper: wrapper("/dashboard") });
    const strip = screen.getByRole("list", { name: "Cards that could fit Contenders, every card" });
    expect(within(strip).getByText("In a box")).toBeTruthy();
  });

  it("fills the hopper from the intake read, and draws it", () => {
    store.containers = smartShelf();
    store.summary = SUMMARY;
    // A seller with nothing to ship: the all-shipped tile leads, and the sales totals have answered (nothing sold),
    // so the stat widgets are on offer beside it.
    server.sales = { dealer: true, orders: [], more: false };
    // happy-dom has no layout, and its window is wide: stack the page, where every widget draws unmeasured.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    server.salesTotals = { today: { cents: 0, orders: 0, more: false }, week: { cents: 0, orders: 0, more: false } };
    server.intake = {
      needsYou: 1,
      unidentified: 2,
      runs: [
        {
          runId: "run-1" as never,
          homeName: "Show box",
          side: "inventory",
          needsYou: 1,
          unidentified: 2,
          lastActivityAt: Date.now() - 3 * 86_400_000,
          guesses: [cardA.id as never],
        },
      ],
      sortedThisWeek: 1,
      sortedToday: 0,
      truncated: false,
    };
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(data.intake).toMatchObject({ total: 3, needsYou: 1, unidentified: 2 });
    expect(data.intake.uploads[0].guesses.map((g) => g.id)).toEqual([cardA.id]);
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    expect(screen.getByRole("heading", { name: "In the Hopper" })).toBeTruthy();
    expect(screen.getByText(/^1 scan needs your yes/).textContent).toBe("1 scan needs your yes · , 2 to identify");
    expect(screen.queryByText(/processing/)).toBeNull();
    const run = screen.getByRole("link", { name: "Finish this run into Show box on Inventory" });
    expect(run.getAttribute("href")).toBe("/inventory?tab=add&run=run-1");
    // NEO-912: the real run count reaches the screen as a stat widget beside the lead, never as part of the hopper.
    expect(within(screen.getByRole("region", { name: "In the Hopper" })).queryByText(/sorted this week/)).toBeNull();
    const totals = screen.getByRole("list", { name: "Totals" });
    const stat = within(totals).getByText("run sorted this week").closest("p")!;
    expect(stat.textContent).toBe("1 run sorted this week");
    expect(stat.querySelector(".cb-numeral")?.textContent).toBe("1");
    expect(screen.queryByText(/all-time/)).toBeNull();
  });

  it("with no sales, no scans and nothing that could fit: no Out the Door, no hopper, no could-fit strip", () => {
    store.containers = [container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } })];
    store.summary = SUMMARY;
    server.since = null;
    server.intake = {
      needsYou: 0,
      unidentified: 0,
      runs: [],
      sortedThisWeek: 0,
      sortedToday: 0,
      truncated: false,
    };
    server.couldFit = new Map();
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(data.sales).toBeNull();
    expect(data.intake.total).toBe(0);
    expect(data).toEqual(realDashboardData({ binders: data.binders!, summary: SUMMARY, wantList: [], unlistedBoxes: [], stuckListings: NOTHING_STUCK, loading: new Set() }));
    render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    expect(screen.queryByRole("heading", { name: "In the Hopper" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Could fit your smart binders" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Out the Door" })).toBeNull();
  });
});

describe("the third shelf's boxes: shelfBoxesOf", () => {
  it("stands the boxes in use, Unsorted first and only with a card in it (or not counted yet), each in its label", () => {
    const unsorted = (count: Container["count"]) => container({ id: "u", kind: "box", system: "unsorted", name: "Unsorted", count });
    const show = container({ id: "show", kind: "box", name: "Show box", count: { copies: 48, lines: 30 } });
    const main = container({ id: "main", system: "main", name: "Main" });
    expect(shelfBoxesOf([main, show, unsorted({ copies: 0, lines: 0 })]).map((b) => b.id)).toEqual(["show"]);
    const boxes = shelfBoxesOf([show, unsorted({ copies: 2, lines: 1 })]);
    expect(boxes.map((b) => [b.id, b.cardCount, b.unsorted])).toEqual([
      ["u", 2, true],
      ["show", 48, false],
    ]);
    expect(boxes[1].label).toEqual(labelOf(show));
    expect(shelfBoxesOf([unsorted(null)]).map((b) => b.cardCount)).toEqual([0]);
  });
});

describe("New Listings: newListingsOf", () => {
  const NOW = new Date(2026, 10, 11, 15).getTime();
  const at = (daysBack: number) => new Date(2026, 10, 11 - daysBack, 10).getTime();
  const cards = new Map([
    [cardA.id, cardA],
    [cardB.id, cardB],
  ]) as never;
  const boxNames = new Map([["box-1", "Show box"]]);
  const line = (id: string, cardId: string, listedAt: number, priceCents: number | null, homeId = "box-1", quantity = 1) =>
    ({ id, homeId, cardId, listedAt, quantity, priceCents }) as NewListingsRaw["lines"][number];

  it("each line once, in its box, with the quantity, the price and how long ago; a box not on the list is left out", () => {
    const listings = newListingsOf(
      [line("l1", cardA.id, at(0), 4500), line("l2", cardB.id, at(3), null, "box-1", 3), line("l3", cardA.id, at(1), 75, "gone")],
      cards,
      boxNames,
      NOW,
    );
    expect(listings.map((l) => [l.lineId, l.id, l.boxId, l.boxName, l.quantity, l.priceCents, l.daysAgo])).toEqual([
      ["l1", cardA.id, "box-1", "Show box", 1, 4500, 0],
      ["l2", cardB.id, "box-1", "Show box", 3, null, 3],
    ]);
    expect(listings[0].title).toBe(toDash(cardA).title);
  });

  it("nothing new, or cards not hydrated yet: nothing, so no section; at most NEW_LISTINGS_CARDS asked for", () => {
    expect(newListingsOf([], cards, boxNames, NOW)).toEqual([]);
    expect(newListingsOf([line("l1", cardA.id, at(0), 1)], undefined, boxNames, NOW)).toEqual([]);
    expect(newListingIds([])).toBeNull();
    expect(newListingIds(undefined)).toBeNull();
    const lots = Array.from({ length: NEW_LISTINGS_CARDS + 4 }, (_, i) => line(`l${i}`, cardA.id, at(0), 1));
    expect(newListingIds(lots)).toHaveLength(NEW_LISTINGS_CARDS);
  });
});

describe("the sync status: syncStatusOf", () => {
  const cards = new Map([[cardA.id, cardA]]) as never;
  const raw = {
    pending: [{ platform: "bsc", cards: 4, more: false }],
    sets: [
      {
        platform: "ebay",
        variantId: "v1",
        setLabel: "1996 Playoff Contenders Base",
        failed: true,
        message: "The marketplace didn't answer.",
        lastRunAt: 1,
        heldBack: 3,
        cards: [
          { cardId: cardA.id, reason: "noPrice" },
          { cardId: cardB.id, reason: "noPrice" },
        ],
      },
      { platform: "bsc", variantId: "v2", setLabel: "Other set", failed: false, heldBack: 0, cards: [] },
    ],
    more: false,
  } as unknown as SyncAlertsRaw;

  it("nothing waiting and nothing wrong (or not read yet): null, so no section", () => {
    expect(syncStatusOf(undefined, undefined)).toBeNull();
    expect(syncStatusOf(NOTHING_TO_SYNC, undefined)).toBeNull();
    expect(syncCardIdsOf(NOTHING_TO_SYNC)).toBeNull();
  });

  it("maps the read: the marketplaces, the failure sentence, the held-back cards in NB's words; a card not hydrated is counted, not named", () => {
    const status = syncStatusOf(raw, cards)!;
    expect(status.pending).toEqual([{ marketplace: "bsc", cards: 4, more: false }]);
    expect(status.problems.map((p) => [p.id, p.marketplace, p.setLabel, p.failure, p.heldBack])).toEqual([
      ["sync-ebay-v1", "ebay", "1996 Playoff Contenders Base", "The marketplace didn't answer.", 3],
      ["sync-bsc-v2", "bsc", "Other set", null, 0],
    ]);
    expect(status.problems[0].cards.map((c) => [c.card.id, c.reason])).toEqual([
      [cardA.id, "No price yet. Set one on the card, or a common price for the set."],
    ]);
    expect(syncCardIdsOf(raw)).toEqual([cardA.id, cardB.id]);
  });

  it("NEO-759: a card held back for an informational reason is dropped and counted out; a set left with nothing goes", () => {
    const mixed = {
      pending: [],
      sets: [
        {
          platform: "ebay",
          variantId: "v1",
          setLabel: "Mixed",
          failed: false,
          heldBack: 4,
          cards: [
            { cardId: cardA.id, reason: "graded" },
            { cardId: cardB.id, reason: "noPrice" },
            { cardId: cardA.id, reason: "graderNotTaken" },
          ],
        },
        { platform: "ebay", variantId: "v2", setLabel: "Only graded", failed: false, heldBack: 1, cards: [{ cardId: cardA.id, reason: "graded" }] },
      ],
      more: false,
    } as unknown as SyncAlertsRaw;
    const status = syncStatusOf(mixed, cards)!;
    expect(status.problems.map((p) => [p.setLabel, p.heldBack])).toEqual([["Mixed", 2]]);
    expect(syncCardIdsOf(mixed)).toEqual([cardB.id]);
    const onlyGraded = { ...mixed, sets: [mixed.sets[1]] };
    expect(syncStatusOf(onlyGraded, cards)).toBeNull();
    // A failed set stays, however its cards read.
    expect(syncStatusOf({ ...onlyGraded, sets: [{ ...mixed.sets[1], failed: true }] } as SyncAlertsRaw, cards)!.problems).toHaveLength(1);
  });

  it("NEO-759: Show all reads the set once through the reader: only cards with an id, none informational, each named by its label", async () => {
    const readAll = vi.fn(async () => ({
      problems: [
        { cardId: "c1", cardNo: "12", cardLabel: "Ken Griffey Jr.", reason: "noPrice" },
        { cardId: "c2", cardNo: "13", reason: "graded" },
        { reason: "noLink" },
        { cardId: "c3", cardNo: "14", cardLabel: "Frank Thomas", reason: "noLink" },
      ],
      problemsTotal: 4,
    }));
    const status = syncStatusOf(raw, cards, readAll as never)!;
    const got = await status.problems[0].loadAll!();
    expect(readAll).toHaveBeenCalledWith("v1", "ebay");
    expect(got.map((c) => [c.cardId, c.title, c.code])).toEqual([
      ["c1", "#12 Ken Griffey Jr.", "noPrice"],
      ["c3", "#14 Frank Thomas", "noLink"],
    ]);
    expect(syncStatusOf(raw, cards)!.problems[0].loadAll).toBeUndefined();
  });

  it("a failed run with no message still says so", () => {
    const quiet = { ...raw, sets: [{ ...raw.sets[0], message: undefined }] };
    expect(syncStatusOf(quiet, cards)!.problems[0].failure).toBe("The last sync didn't go through.");
  });

  it("a held-back reason other than a price reads as the Sync status tab says it", () => {
    expect(heldBackReason({ reason: "noPrice" }, "bsc")).toMatch(/^No price yet/);
    expect(heldBackReason({ reason: "noLink" }, "bsc").length).toBeGreaterThan(0);
    // NEO-569: the dashboard has the Report button, so noLeague just says "Report it".
    expect(heldBackReason({ reason: "noLeague" }, "ebay")).toBe(
      "eBay listings need a league, and this card doesn't have one yet. Report it and our crew sets it.",
    );
  });

  it("a refused card's detail follows \"Reason:\", the way Sync status says it (NEO-762)", () => {
    expect(heldBackReason({ reason: "rejected", detail: "It didn't go live." }, "ebay")).toBe(
      "eBay turned this one down. Reason: It didn't go live.",
    );
    expect(
      heldBackReason({ reason: "rejected", detail: "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync." }, "ebay"),
    ).toBe(
      "eBay turned this one down. Reason: No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.",
    );
    // No detail, no Reason.
    expect(heldBackReason({ reason: "rejected" }, "ebay")).toBe("eBay turned this one down.");
  });

  it("a card whose fix is in eBay's settings is marked, on the page's cards and on 'Show all' (NEO-762)", async () => {
    const refusal = "No shipping service on the shipping policy this listing uses. Check your shipping policies in Profile → Credentials → eBay, then press Sync.";
    const mk = (cardList: unknown[]) =>
      ({ ...raw, sets: [{ ...raw.sets[0], failed: false, heldBack: cardList.length, cards: cardList }] }) as unknown as SyncAlertsRaw;
    const [setup, shipping, other, plain] = [
      { cardId: cardA.id, reason: "setupIncomplete" },
      { cardId: cardA.id, reason: "rejected", detail: refusal },
      { cardId: cardA.id, reason: "rejected", detail: "It didn't go live." },
      { cardId: cardA.id, reason: "noPrice" },
    ];
    const marked = (c: unknown) => syncStatusOf(mk([c]), cards)!.problems[0].cards[0].inEbaySettings;
    expect(marked(setup)).toBe(true);
    expect(marked(shipping)).toBe(true);
    expect(marked(other)).toBeUndefined();
    expect(marked(plain)).toBeUndefined();
    const readAll = vi.fn(async () => ({ problems: [{ cardId: cardB.id, reason: "rejected", detail: refusal }], problemsTotal: 1 }));
    const status = syncStatusOf(mk([plain]), cards, readAll as never)!;
    const more = await status.problems[0].loadAll!();
    expect(more.map((m) => m.inEbaySettings)).toEqual([true]);
  });

  it("a refused set is reportable but not a crew fix: no crewFix, a Report", () => {
    const refused = { ...raw, sets: [{ ...raw.sets[0], failed: false, cards: [{ cardId: cardA.id, reason: "rejected" }] }] } as unknown as SyncAlertsRaw;
    const [problem] = syncStatusOf(refused, cards)!.problems;
    expect(problem.crewFix).toBeUndefined();
    expect(problem.reportable).toBe(true);
  });
});

describe("useRealDashboard: the sync status and New Listings", () => {
  const boxes = [
    container({ id: "main", system: "main", name: "Main" }),
    container({ id: "box-1", kind: "box", name: "Show box", count: { copies: 2, lines: 1 } }),
  ];

  it("waits for the sync read, so the status never pops in above everything", () => {
    store.containers = boxes;
    store.summary = SUMMARY;
    server.sync = undefined;
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    expect([...result.current.loading!]).toEqual(["sync"]);
    expect(result.current.binders!.length).toBeGreaterThan(0);
  });

  it("asks New Listings for Fresh Pulls' two weeks, and fills it, the sync status and the boxes' shelf", () => {
    store.containers = boxes;
    store.summary = SUMMARY;
    server.listings = {
      lines: [{ id: "l1", homeId: "box-1", cardId: cardA.id, listedAt: Date.now(), quantity: 2, priceCents: 150 }],
      truncated: false,
    } as unknown as NewListingsRaw;
    server.sync = { pending: [{ platform: "ebay", cards: 1, more: false }], sets: [], more: false };
    const { result } = renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
    const data = result.current!;
    expect(server.listingsAsked.at(-1)).toBe(freshPullsWindowStart(Date.now()));
    expect(data.newListings.map((l) => [l.id, l.boxName, l.quantity, l.priceCents])).toEqual([[cardA.id, "Show box", 2, 150]]);
    expect(data.syncStatus?.pending).toEqual([{ marketplace: "ebay", cards: 1, more: false }]);
    expect(data.shelfBoxes?.map((b) => b.id)).toEqual(["box-1"]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-845: each section fills in on its own
// ───────────────────────────────────────────────────────────────────────────

describe("useRealDashboard: sections fill in on their own", () => {
  const smart = container({
    id: "smart",
    name: "Contenders",
    smartRule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [contenders.id] } }] },
    ruleNames: { [contenders.id]: "1996 Playoff Contenders" },
  });
  const shelf = () => [container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }), smart];

  function ready() {
    store.containers = shelf();
    store.summary = SUMMARY;
    store.wants = [{ cardId: cardA.id, binderId: "main", lastUpdated: 1 }];
    store.building = [contenders];
    server.boards = new Map([[contenders.id, board(1)]]);
    server.sync = { pending: [{ platform: "ebay", cards: 1, more: false }], sets: [], more: false };
  }
  const drawHook = () => renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
  const loadingOf = (data: DashboardData) => [...(data.loading ?? [])].sort();

  it("has nothing loading once every read has answered", () => {
    ready();
    const { result } = drawHook();
    expect(loadingOf(result.current)).toEqual([]);
    expect(result.current.wantList.map((w) => w.id)).toEqual([cardA.id]);
  });

  // Each slow read held pending names only the sections that read feeds; every other section is filled.
  const SLOW: Array<[string, () => void, string[]]> = [
    ["the sync status", () => (server.sync = undefined), ["sync"]],
    ["the sales", () => (server.sales = undefined), ["look", "sales", "summary"]],
    ["the in-person sales to confirm", () => (server.inPerson = undefined), ["look"]],
    ["the intake", () => (server.intake = undefined), ["hopper"]],
    ["New on NeonBinder", () => (server.newSets = undefined), ["news"]],
    ["Fresh Pulls", () => (server.pulls = undefined), ["pulls"]],
    ["New Listings", () => (server.listings = undefined), ["listings"]],
    ["the set boards", () => (server.boards = undefined), ["boards", "summary"]],
    ["the completions", () => (server.completions = undefined), ["boards", "summary"]],
    ["the smart checklists", () => (server.smart = undefined), ["boards", "summary"]],
    ["could fit", () => (server.couldFit = undefined), ["couldFit"]],
    ["the visit stamp", () => (server.since = undefined), ["binders", "boards", "couldFit", "rail", "summary"]],
  ];
  it.each(SLOW)("with %s still out, only its own sections load", (_name, hold, sections) => {
    ready();
    hold();
    const { result } = drawHook();
    expect(loadingOf(result.current)).toEqual([...sections].sort());
    // The chase never waited on any of them.
    expect(result.current.wantList.map((w) => w.id)).toEqual([cardA.id]);
  });

  it("draws the screen with a section's skeleton and the rest filled, then fills it when its read answers", () => {
    ready();
    server.sales = undefined;
    const { result, rerender } = drawHook();
    const screenOf = (data: DashboardData) => render(<DashboardScreen data={data} />, { wrapper: wrapper("/dashboard") });
    const first = screenOf(result.current);
    expect(screen.getByRole("heading", { name: "The Chase" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sync status" })).toBeTruthy();
    expect(screen.queryByText("Nothing to ship.")).toBeNull();
    first.unmount();

    server.sales = { dealer: true, orders: [], more: false };
    rerender();
    expect(loadingOf(result.current)).toEqual([]);
    screenOf(result.current);
    expect(screen.getByText(/Nothing to ship\./)).toBeTruthy();
  });

  it("keeps a section's last answer while a read it depends on starts over", () => {
    ready();
    const { result, rerender } = drawHook();
    const sync = result.current.syncStatus;
    const building = result.current.building;
    expect(sync?.pending).toHaveLength(1);
    expect(building).toHaveLength(1);

    // The set boards are asked again (a set starred): the read has no answer for a moment.
    server.sync = undefined;
    server.boards = undefined;
    rerender();
    expect(loadingOf(result.current)).toEqual([]);
    expect(result.current.syncStatus).toBe(sync);
    expect(result.current.building).toBe(building);

    // Then the new answer replaces it.
    server.boards = new Map([[contenders.id, board(2)]]);
    rerender();
    expect(result.current.building[0]?.have).toBe(2);
  });

  it("an empty answer takes the section out of loading and leaves it empty", () => {
    ready();
    server.pulls = undefined;
    const { result, rerender } = drawHook();
    expect(result.current.loading?.has("pulls")).toBe(true);
    server.pulls = { lines: [], truncated: false };
    rerender();
    expect(result.current.loading?.has("pulls")).toBe(false);
    expect(result.current.additions).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-845: a section's card hydration holds only the sections that draw those cards
// ───────────────────────────────────────────────────────────────────────────

describe("useRealDashboard: card hydration is held per section", () => {
  // One card for each list, so a held read names exactly one section's cards.
  const [saleCard, syncCard, chaseCard, freshCard, ownedCard, neededCard, fitCard, intakeCard] = base8;
  const smart = container({
    id: "smart",
    name: "Contenders",
    smartRule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [contenders.id] } }] },
    ruleNames: { [contenders.id]: "1996 Playoff Contenders" },
  });
  const drawHook = () => renderHook(() => useRealDashboard(), { wrapper: wrapper("/dashboard") });
  const loadingOf = (data: DashboardData) => [...(data.loading ?? [])].sort();
  const holding = (card: Card) => (ids: readonly string[]) => ids.includes(card.id);

  function ready() {
    store.containers = [container({ id: "main", system: "main", name: "Main", count: { copies: 3, lines: 3 } }), smart];
    store.summary = SUMMARY;
    store.wants = [{ cardId: chaseCard.id, binderId: "main", lastUpdated: 1 }];
    store.building = [contenders];
    server.boards = new Map([[contenders.id, board(1, [ownedCard, neededCard])]]);
    server.since = 1;
    server.fresh = { lines: [{ homeId: "main", cardId: freshCard.id, filedAt: 2 }], truncated: false } as unknown as NewSinceRaw;
    server.sales = { dealer: true, orders: [saleRaw({ lines: [{ cardId: saleCard.id as never, quantity: 1 }] })], more: false };
    server.sync = {
      pending: [],
      sets: [
        {
          platform: "ebay",
          variantId: "v1",
          setLabel: "1996 Playoff Contenders Base",
          failed: false,
          heldBack: 1,
          cards: [{ cardId: syncCard.id, reason: "noPrice" }],
        },
      ],
      more: false,
    } as unknown as SyncAlertsRaw;
    server.couldFit = new Map([["smart", { cardIds: [fitCard.id] as never, more: false, boxed: [] }]]);
    server.intake = {
      needsYou: 1,
      unidentified: 0,
      runs: [
        {
          runId: "run-1" as never,
          homeName: "Show box",
          side: "inventory",
          needsYou: 1,
          unidentified: 0,
          lastActivityAt: Date.now(),
          guesses: [intakeCard.id as never],
        },
      ],
      sortedThisWeek: 0,
      sortedToday: 0,
      truncated: false,
    };
  }

  it("with every card read answered, nothing is loading", () => {
    ready();
    expect(loadingOf(drawHook().result.current)).toEqual([]);
  });

  it("NEO-853: the sales totals are their own read: unanswered, nothing loads and the page is not held back; answered, they ride on the data", () => {
    ready();
    server.salesTotals = undefined;
    const waiting = drawHook().result.current;
    expect(loadingOf(waiting)).toEqual([]);
    expect(waiting.salesTotals).toBeUndefined();
    const answer = { today: { cents: 4250, orders: 3, more: false }, week: { cents: 31000, orders: 11, more: false } };
    server.salesTotals = answer;
    expect(drawHook().result.current.salesTotals).toEqual(answer);
    expect(loadingOf(drawHook().result.current)).toEqual([]);
  });

  it("a want starred, so the chase's cards are read again: the want list and the binders stay, nothing loads", () => {
    ready();
    const { result, rerender } = drawHook();
    const wantList = result.current.wantList;
    const binders = result.current.binders;
    expect(wantList.map((w) => w.id)).toEqual([chaseCard.id]);
    expect(binders!.length).toBeGreaterThan(0);

    store.wants = [...(store.wants ?? []), { cardId: freshCard.id, binderId: "main", lastUpdated: 2 }];
    store.cardsHeld = holding(freshCard);
    rerender();
    expect(loadingOf(result.current)).toEqual([]);
    expect(result.current.wantList).toBe(wantList);
    expect(result.current.binders!.map((b) => b.id)).toEqual(binders!.map((b) => b.id));

    // The cards arrive: the starred card leads, the older one follows.
    store.cardsHeld = null;
    rerender();
    expect(result.current.wantList.map((w) => w.id)).toEqual([freshCard.id, chaseCard.id]);
    expect(loadingOf(result.current)).toEqual([]);
  });

  const HELD: Array<[string, Card, string[]]> = [
    ["the sale cards", saleCard, ["look", "sales", "summary"]],
    ["the sync cards", syncCard, ["sync"]],
    ["the chase cards", chaseCard, ["boards", "chase", "couldFit", "hopper", "rail"]],
    ["the fresh cards", freshCard, ["binders", "boards", "couldFit", "rail", "summary"]],
    ["the board cards", neededCard, ["boards", "summary"]],
    ["the could-fit cards", fitCard, ["couldFit"]],
    ["the intake cards", intakeCard, ["hopper"]],
  ];
  it.each(HELD)("with %s held pending, only the sections that draw them load", (_name, card, sections) => {
    ready();
    store.cardsHeld = holding(card);
    expect(loadingOf(drawHook().result.current)).toEqual([...sections].sort());
  });
});

describe("NEO-853: localDayStart", () => {
  it("is the first instant of the device's own calendar day, so 'today' is the viewer's, not UTC's", () => {
    const at = new Date(2026, 10, 9, 15, 42, 7, 123).getTime();
    expect(localDayStart(at)).toBe(new Date(2026, 10, 9, 0, 0, 0, 0).getTime());
    expect(localDay(localDayStart(at))).toBe(localDay(at));
    // A moment one millisecond before midnight belongs to the day before it.
    expect(localDayStart(localDayStart(at) - 1)).toBe(new Date(2026, 10, 8).getTime());
    // Never in the future, and never more than a day and an hour before the instant.
    expect(localDayStart(at)).toBeLessThanOrEqual(at);
    expect(at - localDayStart(at)).toBeLessThan(25 * 3_600_000);
  });
});
