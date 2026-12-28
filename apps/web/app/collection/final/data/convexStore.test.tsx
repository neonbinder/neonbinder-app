import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConvexCollectionProvider, UNSAVED_LINE_MESSAGE, __test, ownStatusOf, toCardWithPath } from "./convexStore";
import { isOptimisticId, OPTIMISTIC_ID_PREFIX } from "../lineKeys";
import {
  BIG_BOX_LINES,
  BOX_LINES_PAGE,
  collectionCopiesIn,
  collectionCopiesOfCards,
  ScopeProvider,
  useBinderNeeds,
  useCapabilities,
  useCards,
  useChangeVersion,
  useCopyPhotos,
  useCollectionActions, useCollectionStore,
  useListing,
  useContainerCopies,
  useContainers,
  useCopiesInVariant,
  useCopiesOf,
  useCopiesOfCards,
  useDemoExtension,
  useInventoryCards,
  useSetCompletion,
  useOwnedCards,
  useOwnedSearch,
  useRuleMatches,
  useSearch,
  useSetCards,
  useSuggestions,
  useSummary,
  useTradeCopies,
  useVariantCompletion,
  useWants,
  writeErrorMessage,
  type CopyVersions,
} from "./store";
import { variantLabel } from "./labels";
import { installFakeXhr } from "@/lib/testing/fake-xhr";
import { isTakeDownDeclined, TakeDownPartly } from "@/lib/marketplace/take-down";
import { REAL_CAPABILITIES, type Card, type Copy } from "./types";

/**
 * NEO-358 — the Convex store: how the server's shapes become the view model,
 * and that every write's undo is the inverse write. The Convex client is a
 * mock: queries stay loading, each mutation is a spy keyed by function name.
 * No test here reaches a server.
 */
const calls = vi.hoisted(() => ({ list: [] as { name: string; args: unknown }[], answers: new Map<string, unknown>() }));
/** What a public action answers, by function name: a value, or a function of the args. */
const actionAnswers = vi.hoisted(() => new Map<string, unknown>());
const queried = vi.hoisted(() => [] as { name: string; args: unknown }[]);
/** What a query answers once loaded, by function name: a value, or a function of the args. */
const loaded = vi.hoisted(() => new Map<string, unknown>());
/**
 * The paginated reads, by function name: the server's pages in order (absent
 * = the first page is still loading). The mock shows one page more per
 * `loadMore`, and records what each `loadMore` asked for.
 */
const paged = vi.hoisted(() => ({
  pages: new Map<string, unknown[][]>(),
  loadMore: [] as number[],
  /** A status to answer instead of the one the pages imply (e.g. "LoadingMore"), by function name. */
  status: new Map<string, string>(),
}));
/**
 * The client's optimistic layer, faithfully small: `withOptimisticUpdate`
 * runs the store's updater against `local.data` BEFORE the mutation is sent
 * and restores the snapshot if the mutation rejects (as Convex does). Seed
 * `local.data` through `local.set`, read it back through `local.get`.
 */
const local = vi.hoisted(() => ({
  data: new Map<string, { name: string; args: unknown; value: unknown }>(),
  /** A string rejects with a plain Error; an object rejects as a ConvexError carrying it as `data`. */
  failures: new Map<string, string | { code: string; message: string }>(),
  key(name: string, args: unknown) {
    return `${name}|${JSON.stringify(args)}`;
  },
  set(name: string, args: unknown, value: unknown) {
    this.data.set(this.key(name, args), { name, args, value });
  },
  get(name: string, args: unknown) {
    return this.data.get(this.key(name, args))?.value;
  },
  all(name: string) {
    return [...this.data.values()].filter((q) => q.name === name);
  },
  snapshot() {
    return new Map(this.data);
  },
  clear() {
    this.data.clear();
    this.failures.clear();
  },
}));

vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const { useState } = await import("react");
  return {
    usePaginatedQuery: (ref: Parameters<typeof nameOf>[0], args: unknown) => {
      const name = nameOf(ref);
      queried.push({ name, args });
      const [shown, setShown] = useState(1);
      const pages = paged.pages.get(name);
      const loadMore = (n: number) => {
        paged.loadMore.push(n);
        setShown((k) => k + 1);
      };
      if (!pages) return { results: [], status: "LoadingFirstPage", isLoading: true, loadMore };
      return {
        results: pages.slice(0, shown).flat(),
        status: paged.status.get(name) ?? (shown < pages.length ? "CanLoadMore" : "Exhausted"),
        isLoading: false,
        loadMore,
      };
    },
    useQuery: (ref: Parameters<typeof nameOf>[0], args: unknown) => {
      const name = nameOf(ref);
      queried.push({ name, args });
      if (args === "skip") return undefined;
      const answer = loaded.get(name);
      return typeof answer === "function" ? answer(args) : answer;
    },
    useQueries: (requests: Record<string, { query: Parameters<typeof nameOf>[0]; args: unknown }>) =>
      Object.fromEntries(
        Object.entries(requests).map(([key, { query, args }]) => {
          const answer = loaded.get(nameOf(query));
          return [key, typeof answer === "function" ? answer(args) : answer];
        }),
      ),
    // NEO-370: the client the Sync status tab reads a set's held-back list with.
    useConvex: () => ({
      query: async (ref: Parameters<typeof nameOf>[0], args: unknown) => {
        const answer = loaded.get(nameOf(ref));
        return typeof answer === "function" ? answer(args) : answer;
      },
    }),
    // NEO-377: the copy-photo actions; no test here reaches them.
    useAction: (ref: Parameters<typeof nameOf>[0]) => async (args: unknown) => {
      const name = nameOf(ref);
      if (!actionAnswers.has(name)) throw new Error(`unexpected action ${name}`);
      const answer = actionAnswers.get(name);
      return typeof answer === "function" ? answer(args) : answer;
    },
    useMutation: (ref: Parameters<typeof nameOf>[0]) => {
      const name = nameOf(ref);
      const send = async (args: unknown) => {
        calls.list.push({ name, args });
        const failure = local.failures.get(name);
        if (failure) {
          if (typeof failure === "string") throw new Error(failure);
          const { ConvexError } = await import("convex/values");
          throw new ConvexError(failure);
        }
        const answer = calls.answers.get(name);
        return (typeof answer === "function" ? answer(args) : answer) ?? null;
      };
      const store = {
        getQuery: (query: Parameters<typeof nameOf>[0], args: unknown) => local.get(nameOf(query), args),
        getAllQueries: (query: Parameters<typeof nameOf>[0]) =>
          local.all(nameOf(query)).map(({ args, value }) => ({ args, value })),
        setQuery: (query: Parameters<typeof nameOf>[0], args: unknown, value: unknown) =>
          local.set(nameOf(query), args, value),
      };
      return Object.assign(send, {
        withOptimisticUpdate: (update: (s: typeof store, args: unknown) => void) => async (args: unknown) => {
          const before = local.snapshot();
          update(store, args);
          try {
            return await send(args);
          } catch (error) {
            local.data = before;
            throw error;
          }
        },
      });
    },
  };
});

const wrapper = ({ children }: { children: ReactNode }) => <ConvexCollectionProvider>{children}</ConvexCollectionProvider>;

const { toVariantRef, toCopy, toRawDetails, fromRawDetails, toDrillItem, toSummaryVariant, foldsInto, toContainer, toWant, applyBoxQuantity, applyBoxSteps, isPlainRow, patchInventory } = __test;

const node = (id: string, name: string) => ({ _id: id, name }) as never;

const CARD: Card = {
  id: "card1",
  set: { id: "set1", name: "Topps Chrome", season: "2024", year: 2024, brand: { id: "b", name: "Topps" }, sport: { id: "s", name: "Baseball" } },
  variant: toVariantRef({ _id: "base1", level: "variantType", name: "Base", kind: "base", variantType: node("base1", "Base"), insert: null } as never),
  cardNumber: "12",
  players: [{ id: "p1", name: "Elly De La Cruz" }],
  teams: [{ id: "t1", name: "Reds", location: "Cincinnati" }],
  printRun: null,
  unnumberedPrintRun: null,
  features: [],
  cardVariation: null,
  isVariation: false,
  sortOrder: 12,
  finish: { kind: "standard" },
};

const COPY: Copy = {
  id: "copy1",
  cardId: "card1",
  variantId: "base1",
  setId: "set1",
  homeId: "home1",
  homeKind: "binder",
  upForTrade: false,
  quantity: 2,
  condition: "Mint",
  costBasis: 1.25,
  acquiredAt: "2026-10-01",
  notes: "",
};

/** The listing gate's refusal as the server throws it (`convex/listingGate.ts`). */
const GATE = {
  code: "LISTING_NEEDS_DETAILS",
  message:
    "Show box sells on your marketplaces, so cards going in need a price first. Set a common price for the checklist, or give the card a price of its own.",
};

vi.mock("@/lib/collection/copy-photo-resize", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resizeCopyPhoto: vi.fn(async () => ({
    contentType: "image/jpeg",
    image: new Blob(["image"], { type: "image/jpeg" }),
    thumb: new Blob(["thumb"], { type: "image/jpeg" }),
  })),
}));

beforeEach(() => {
  actionAnswers.clear();
  calls.list.length = 0;
  calls.answers.clear();
  queried.length = 0;
  loaded.clear();
  paged.pages.clear();
  paged.status.clear();
  paged.loadMore.length = 0;
  local.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the server's variant rows, in the view's terms", () => {
  it("reads Base from its variant type", () => {
    const v = toVariantRef({ _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null } as never);
    expect(v).toMatchObject({ kind: "base", name: null, path: { typeId: "vt", variantId: null, subVariantId: null } });
    expect(v.finish).toEqual({ kind: "standard" });
  });

  it("reads an insert under an Inserts type", () => {
    const v = toVariantRef({ _id: "i", level: "insert", name: "Future Stars", kind: "insert", variantType: node("vt", "Inserts"), insert: node("i", "Future Stars") } as never);
    expect(v).toMatchObject({ kind: "insert", name: "Future Stars", insertName: null, path: { typeId: "vt", variantId: "i", subVariantId: null } });
  });

  it("reads an insert-level row under a Parallels type as a parallel", () => {
    const v = toVariantRef({ _id: "g", level: "insert", name: "Gold Refractor", kind: "parallel", variantType: node("vt", "Parallels"), insert: node("g", "Gold Refractor") } as never);
    expect(v).toMatchObject({ kind: "parallel", name: "Gold Refractor", path: { typeId: "vt", variantId: "g", subVariantId: null } });
    expect(v.finish).toEqual({ kind: "gold" });
  });

  it("reads a sub-parallel under an insert, naming its insert", () => {
    const v = toVariantRef({ _id: "sp", level: "parallel", name: "Refractor", kind: "insert", variantType: node("vt", "Inserts"), insert: node("i", "Future Stars") } as never);
    expect(v).toMatchObject({ kind: "parallel", name: "Refractor", insertName: "Future Stars", path: { typeId: "vt", variantId: "i", subVariantId: "sp" } });
  });

  it("gives a variant type of no kind its own title", () => {
    const v = toVariantRef({ _id: "p", level: "variantType", name: "Promo", kind: null, variantType: node("p", "Promo"), insert: null } as never);
    expect(v).toMatchObject({ kind: "other", name: "Promo" });
  });
});

describe("NEO-367 a card's notes", () => {
  const raw = (extra: object) =>
    ({
      _id: "c1",
      cardNumber: "7",
      cardName: "Mantle",
      sortOrder: 0,
      variantId: "vt",
      features: [],
      listingTitle: "#7",
      players: [],
      teams: [],
      ...extra,
    }) as never;
  const variant = toVariantRef({ _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null } as never);
  const { toCard } = __test;

  it("carries the server's note onto the view's card", () => {
    expect(toCard(raw({ notes: "Short print" }), null as never, variant).notes).toBe("Short print");
  });

  it("leaves the key off a card with no note", () => {
    expect("notes" in toCard(raw({}), null as never, variant)).toBe(false);
  });
});

describe("NEO-714 a card's print run that is not numbered", () => {
  const raw = (extra: object) =>
    ({
      _id: "c1",
      cardNumber: "7",
      cardName: "Mantle",
      sortOrder: 0,
      variantId: "vt",
      features: [],
      listingTitle: "#7",
      players: [],
      teams: [],
      ...extra,
    }) as never;
  const variant = toVariantRef({ _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null } as never);
  const { toCard } = __test;

  it("carries the server's value onto the view's card, apart from the numbered run", () => {
    const card = toCard(raw({ unnumberedPrintRun: 25812, printRun: 99 }), null as never, variant);
    expect(card.unnumberedPrintRun).toBe(25812);
    expect(card.printRun).toBe(99);
  });

  it("reads a card without one as null, and never as the numbered run", () => {
    const card = toCard(raw({ printRun: 99 }), null as never, variant);
    expect(card.unnumberedPrintRun).toBeNull();
  });

  it("a value alone never becomes the card's numbered run", () => {
    expect(toCard(raw({ unnumberedPrintRun: 25812 }), null as never, variant).printRun).toBeNull();
  });
});

describe("NEO-528 cameos: who else is pictured, and the cards a binder takes in only as a cameo", () => {
  const variant = toVariantRef({ _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null } as never);
  const raw = (extra: object) =>
    ({ _id: "c1", cardNumber: "7", cardName: "Clayton", sortOrder: 0, variantId: "vt", features: [], listingTitle: "#7", players: [], teams: [], ...extra }) as never;
  const { toCard } = __test;

  it("carries the card's pictured players, and leaves the key off a card that pictures no one else", () => {
    expect(toCard(raw({ secondaryPlayers: [{ _id: "p9", name: "Dan Marino" }] }), null as never, variant).secondaryPlayers).toEqual([
      { id: "p9", name: "Dan Marino" },
    ]);
    expect("secondaryPlayers" in toCard(raw({}), null as never, variant)).toBe(false);
    expect("secondaryPlayers" in toCard(raw({ secondaryPlayers: [] }), null as never, variant)).toBe(false);
  });

  it("carries the card's own name, trimmed, for naming a card with no player; blank leaves the key off", () => {
    expect(toCard(raw({ cardName: "  Dolphins Leaders " }), null as never, variant).cardName).toBe("Dolphins Leaders");
    expect("cardName" in toCard(raw({ cardName: "  " }), null as never, variant)).toBe(false);
  });

  it("rule matches read ruleFits: every fit, and the cameo fits apart", () => {
    loaded.set("binderRules:ruleFits", (args: { cardIds: string[] }) =>
      args.cardIds.flatMap((id) => (id === "own" ? [{ cardId: id }] : id === "cameo" ? [{ cardId: id, secondary: true }] : [])),
    );
    const { result } = renderHook(() => useRuleMatches("b1", ["own", "cameo", "neither"]), { wrapper });
    expect([...(result.current?.fits ?? [])]).toEqual(["own", "cameo"]);
    expect([...(result.current?.secondary ?? [])]).toEqual(["cameo"]);
    expect(queried.some((q) => q.name === "binderRules:matchingCards")).toBe(false);
  });

  it("a binder's needs mark the cameo ones", () => {
    const need = (id: string, secondary?: true) => ({
      card: { ...(raw({ _id: id }) as object), set: { _id: "s", name: "Score", year: "1990" }, variant: { _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null } },
      held: false,
      ...(secondary ? { secondary } : {}),
    });
    loaded.set("binderRules:needs", { needs: [need("n1"), need("n2", true)], supported: true, truncated: false });
    const { result } = renderHook(() => useBinderNeeds("b1"), { wrapper });
    expect(result.current?.cards.map((c) => c.id)).toEqual(["n1", "n2"]);
    expect([...(result.current?.secondary ?? [])]).toEqual(["n2"]);
  });

  it("a binder's needs carry the whole count past the slot cap", () => {
    loaded.set("binderRules:needs", { needs: [], supported: true, truncated: true, total: 940, secondaryTotal: 7 });
    const { result } = renderHook(() => useBinderNeeds("b1"), { wrapper });
    expect(result.current).toMatchObject({ truncated: true, total: 940, secondaryTotal: 7 });
    loaded.set("binderRules:needs", { needs: [], supported: true, truncated: true });
    const again = renderHook(() => useBinderNeeds("b1"), { wrapper });
    expect(again.result.current?.total).toBeUndefined();
  });
});

describe("the drill", () => {
  const item = (over: object) =>
    ({ _id: "x", level: "variantType", name: "Base", kind: "base", childCount: 0, cardCount: 335, baseCardCount: 330, ...over }) as never;

  it("a card-bearing row with nothing beneath it is a checklist", () => {
    expect(toDrillItem("variantType", item({}))).toMatchObject({ variantId: "x", hasChildren: false, cardCount: 335, baseCardCount: 330 });
  });

  it("an Inserts type that only holds inserts is a step, not a checklist", () => {
    const d = toDrillItem("variantType", item({ kind: "insert", name: "Inserts", childCount: 12, cardCount: 0, baseCardCount: 0 }));
    expect(d.variantId).toBeUndefined();
    expect(d.hasChildren).toBe(true);
  });

  it("an insert with its own cards and sub-parallels is both", () => {
    const d = toDrillItem("variant", item({ level: "insert", kind: null, childCount: 3, cardCount: 25 }));
    expect(d).toMatchObject({ variantId: "x", hasChildren: true });
  });

  it("rows above a set carry no counts", () => {
    const d = toDrillItem("year", item({ level: "year", name: "2024", kind: null, childCount: 4, cardCount: null, baseCardCount: null }));
    expect(d).toEqual({ id: "x", level: "year", name: "2024", hasChildren: true });
  });

  it("NEO-527: a set listed in a brand column in place of the brand-unknown row is a set carrying that row's id", () => {
    const d = toDrillItem(
      "brand",
      item({ _id: "set9", level: "setName", name: "Starline", kind: null, childCount: 2, cardCount: null, baseCardCount: null, brandId: "unk" }),
    );
    expect(d).toEqual({ id: "set9", level: "set", name: "Starline", hasChildren: true, brandId: "unk" });
    expect(toDrillItem("brand", item({ level: "manufacturer", name: "Topps", kind: null, childCount: 4 })).brandId).toBeUndefined();
  });
});

describe("NEO-616: a row's print run", () => {
  const row = (over: object) =>
    ({ _id: "x", level: "insert", name: "Gold Refractor", kind: "parallel", childCount: 0, cardCount: 10, baseCardCount: 10, ...over }) as never;

  it("rides the drill's one extra line as /N, with its spoken form and the run itself", () => {
    expect(toDrillItem("variant", row({ printRun: 5 }))).toMatchObject({
      description: "/5",
      descriptionSpoken: "numbered to 5",
      printRun: 5,
    });
    expect(toDrillItem("variant", row({ printRun: 50 })).description).toBe("/50");
  });

  it("a one-of-one reads 1/1 and is said one of one", () => {
    expect(toDrillItem("variant", row({ printRun: 1 }))).toMatchObject({
      description: "1/1",
      descriptionSpoken: "one of one",
      printRun: 1,
    });
  });

  it("absent stays absent: no description, spoken form or run key", () => {
    const d = toDrillItem("variant", row({}));
    for (const key of ["description", "descriptionSpoken", "printRun"]) expect(key in d).toBe(false);
  });

  it("the set summary's variant carries it, else null", () => {
    const variant = (over: object) =>
      ({ ...(row(over) as object), variantType: { _id: "vt", name: "Parallels" }, insert: null, parentId: "vt" }) as never;
    expect(toSummaryVariant(variant({ printRun: 5 }), 0).printRun).toBe(5);
    expect(toSummaryVariant(variant({}), 0).printRun).toBeNull();
  });
});

describe("NEO-527: the brand-unknown row's name never reaches the view", () => {
  const raw = (setExtra: object) =>
    ({
      _id: "c1",
      cardNumber: "87",
      cardName: "Purdy",
      sortOrder: 0,
      variantId: "vt",
      features: [],
      listingTitle: "#87",
      players: [],
      teams: [],
      set: {
        _id: "set1",
        name: "Bowman",
        season: "2026",
        sport: node("sp", "Football"),
        year: node("y", "2026"),
        manufacturer: node("unk", "Unknown"),
        ...setExtra,
      },
      variant: { _id: "vt", level: "variantType", name: "Base", kind: "base", variantType: node("vt", "Base"), insert: null, parallel: null, cardCount: null, baseCardCount: null },
    }) as never;

  it("keeps the flagged brand's id for navigation but never its name", () => {
    const card = toCardWithPath(raw({ manufacturerBrandUnknown: true }));
    expect(card?.set.brand).toEqual({ id: "unk", name: "" });
    expect(card?.set.brandUnknown).toBe(true);
  });

  it("a real brand keeps its name and carries no flag", () => {
    const card = toCardWithPath(raw({ manufacturer: node("b", "Topps") }));
    expect(card?.set.brand).toEqual({ id: "b", name: "Topps" });
    expect(card?.set.brandUnknown).toBeUndefined();
  });
});

describe("copies between the view and the server", () => {
  it("reads cents as dollars, the acquired date and an absent note", () => {
    const raw = { _id: "c", cardId: "k", variantId: "v", setId: "s", homeId: "h", quantity: 3, costCents: 1999, acquiredOn: "2026-10-23", grading: { grader: "PSA", grade: "10" }, lastUpdated: 1 };
    expect(toCopy(raw as never)).toEqual({
      id: "c",
      cardId: "k",
      variantId: "v",
      setId: "s",
      homeId: "h",
      homeKind: "binder",
      upForTrade: false,
      quantity: 3,
      graded: { grader: "PSA", grade: "10" },
      costBasis: 19.99,
      acquiredAt: "2026-10-23",
      notes: "",
    });
  });

  it("names a copy's home and kind from the shelf, so a box reads as for sale", () => {
    const homes = new Map([
      ["box1", { kind: "box" as const, name: "Show box" }],
      ["home1", { kind: "binder" as const, name: "Main" }],
    ]);
    const raw = { _id: "c", cardId: "k", variantId: "v", setId: "s", homeId: "box1", quantity: 1, slot: 2, upForTrade: true, lastUpdated: 1 };
    expect(toCopy(raw as never, homes)).toMatchObject({ homeKind: "box", homeName: "Show box", slot: 2, upForTrade: true });
    expect(toCopy({ ...raw, homeId: "home1" } as never, homes)).toMatchObject({ homeKind: "binder", homeName: "Main" });
  });

  it("falls back to a binder with no name while the shelf is loading", () => {
    const raw = { _id: "c", cardId: "k", variantId: "v", setId: "s", homeId: "h", quantity: 1, lastUpdated: 1 };
    const copy = toCopy(raw as never);
    expect(copy.homeKind).toBe("binder");
    expect(copy).not.toHaveProperty("homeName");
  });

  it("writes dollars as whole cents and blank text as absent", () => {
    const out = toRawDetails(
      { quantity: 1, costBasis: 0.1 + 0.2, acquiredAt: "2026-10-23", notes: "   ", location: " ", serialNumber: "" },
      "home1",
    );
    expect(out).toEqual({ quantity: 1, costCents: 30, acquiredOn: "2026-10-23", homeId: "home1" });
    expect(fromRawDetails(out)).toEqual({ quantity: 1, costBasis: 0.3, acquiredAt: "2026-10-23", notes: "", homeId: "home1" });
  });

  it("carries the pocket or row and the trade flag out and back, and writes a cleared flag as absent", () => {
    const out = toRawDetails({ quantity: 1, acquiredAt: "2026-10-23", notes: "", slot: 4, upForTrade: true }, "home1");
    expect(out).toMatchObject({ slot: 4, upForTrade: true, homeId: "home1" });
    expect(fromRawDetails(out)).toMatchObject({ slot: 4, upForTrade: true });
    expect(toRawDetails({ quantity: 1, acquiredAt: "", notes: "", upForTrade: false }, "home1")).not.toHaveProperty("upForTrade");
  });

  it("reads a shelf row with its count, or null when the server has not counted it", () => {
    expect(toContainer({ _id: "b", kind: "box", name: "Show box", count: { copies: 7, lines: 3 } } as never)).toEqual({
      id: "b",
      kind: "box",
      name: "Show box",
      count: { copies: 7, lines: 3 },
    });
    expect(toContainer({ _id: "m", kind: "binder", system: "main", name: "Main" } as never)).toMatchObject({ system: "main", count: null });
  });

  it("NEO-765: a box carries sortBySet only when the server says true; a binder never does", () => {
    expect(toContainer({ _id: "b", kind: "box", name: "Box", sortBySet: true } as never)).toMatchObject({ sortBySet: true });
    expect(toContainer({ _id: "b", kind: "box", name: "Box" } as never)).not.toHaveProperty("sortBySet");
    expect(toContainer({ _id: "m", kind: "binder", name: "Binder", sortBySet: true } as never)).not.toHaveProperty("sortBySet");
  });

  it("reads a want with no binder as unscoped", () => {
    expect(toWant({ cardId: "k" } as never)).toEqual({ cardId: "k", binderId: null });
    expect(toWant({ cardId: "k", binderId: "b" } as never)).toEqual({ cardId: "k", binderId: "b" });
  });

  it("keeps a want's server stamp, and leaves it off an optimistic want that has none", () => {
    expect(toWant({ cardId: "k", lastUpdated: 42 } as never)).toEqual({ cardId: "k", binderId: null, lastUpdated: 42 });
    expect(toWant({ cardId: "k" } as never)).not.toHaveProperty("lastUpdated");
  });

  it("folds like the server: identical details only, never a cert or a serial", () => {
    const row = { quantity: 1, acquiredOn: "2026-10-23", homeId: "h" } as never;
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23" } as never)).toBe(true);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23", homeId: "other" } as never)).toBe(false);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23", slot: 3 } as never)).toBe(false);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23", upForTrade: true } as never)).toBe(false);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-22" } as never)).toBe(false);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23", serialNumber: "3/50" } as never)).toBe(false);
    expect(foldsInto({ ...(row as object), grading: { grader: "PSA", grade: "10", cert: "1" } } as never, row)).toBe(false);
    // NEO-377: a line with photos is one of a kind, either way.
    expect(foldsInto({ ...(row as object), hasPhotos: true } as never, row)).toBe(false);
    expect(foldsInto(row, { quantity: 1, acquiredOn: "2026-10-23", hasPhotos: true } as never)).toBe(false);
  });
});

describe("the real store's capabilities and reads", () => {
  it("turns on binders, wants, trade, scope, card requests and Inventory, and leaves the demo-only features off", () => {
    const { result } = renderHook(() => ({ caps: useCapabilities(), demo: useDemoExtension() }), { wrapper });
    expect(result.current.caps).toEqual(REAL_CAPABILITIES);
    expect(result.current.caps).toMatchObject({
      binders: true,
      wants: true,
      trade: true,
      scope: true,
      smartBinders: false,
      share: false,
      cardRequests: true,
      demoChrome: false,
      inventory: true,
      copyPhotos: true,
    });
    expect(result.current.demo).toBeUndefined();
  });

  it("never asks the server about text too short to search", () => {
    const { result } = renderHook(() => ({ s: useSearch(" o "), g: useSuggestions("o") }), { wrapper });
    expect(result.current).toEqual({ s: { cards: [], truncated: false }, g: [] });
    expect(queried.filter((q) => q.name.startsWith("collectionCatalog:") && q.args !== "skip")).toEqual([]);
  });

  it("trims what it searches, and asks for the server's page", () => {
    renderHook(() => useSearch('  "topps chrome" ohtani '), { wrapper });
    expect(queried).toContainEqual({ name: "collectionCatalog:search", args: { q: '"topps chrome" ohtani', limit: 50 } });
  });
});

describe("completion", () => {
  it("reads a total the server could not count as 0 (unknown), never as complete", () => {
    loaded.set("collection:variantCompletion", { owned: 3, total: null, ownedAll: 4, totalAll: null });
    const { result } = renderHook(() => useVariantCompletion("v1"), { wrapper });
    expect(result.current).toEqual({ owned: 3, total: 0, percent: 0, ownedAll: 4, totalAll: 0, percentAll: 0 });
  });

  it("keeps both counted pairs", () => {
    loaded.set("collection:variantCompletion", { owned: 3, total: 330, ownedAll: 4, totalAll: 335 });
    const { result } = renderHook(() => useVariantCompletion("v1"), { wrapper });
    expect(result.current).toMatchObject({ owned: 3, total: 330, ownedAll: 4, totalAll: 335 });
  });

  it("reads a row that is not a checklist as nothing owned of nothing", () => {
    loaded.set("collection:variantCompletion", null);
    const { result } = renderHook(() => useVariantCompletion("v1"), { wrapper });
    expect(result.current).toMatchObject({ owned: 0, total: 0, ownedAll: 0, totalAll: 0 });
  });
});

describe("everything I own", () => {
  const SET = { _id: "set1", name: "Topps Chrome", season: "2024", sport: node("sp", "Baseball"), year: node("y", "2024"), manufacturer: node("b", "Topps") };
  const VARIANT = { _id: "base1", level: "variantType", name: "Base", kind: "base", variantType: node("base1", "Base"), insert: null, parallel: null, cardCount: 335, baseCardCount: 330 };
  const catalogCard = (id: string, number: string) => ({
    _id: id,
    cardNumber: number,
    cardName: "",
    sortOrder: Number(number),
    variantId: "base1",
    features: [],
    players: [],
    teams: [],
    set: SET,
    variant: VARIANT,
  });
  const tally = (distinctCards: number, exact = true) => ({
    copies: distinctCards * 2,
    lines: distinctCards,
    distinctCards,
    buildingSets: 0,
    exact,
    offBuildCards: distinctCards,
    offBuildExact: exact,
  });
  /** One server page: each card once, newest first, two copies on one line. */
  const page = (ids: string[]) => ids.map((cardId, i) => ({ cardId, quantity: 2, lines: 1, lastUpdated: 100 - i }));
  const catalogAnswers = () => {
    loaded.set("collectionCatalog:cards", ({ cardIds }: { cardIds: string[] }) =>
      cardIds.map((id) => (id === "gone" || id.startsWith("own") ? null : catalogCard(id, id.slice(1)))),
    );
    // NEO-361: what the catalog doesn't hold is asked of the collector's own cards.
    loaded.set("collectionRequests:privateCards", ({ ids }: { ids: string[] }) =>
      ids.map((id) =>
        id.startsWith("own")
          ? {
              _id: id,
              requestId: "req1",
              status: "waiting",
              cardNumber: "77",
              player: "Rookie Nobody",
              variantName: "Gold Foil",
              set: null,
              variant: null,
              privateSet: {
                _id: "ps1",
                requestId: "req1",
                status: "waiting",
                sport: { _id: "s1", name: "Football" },
                year: "1996",
                brand: "Playoff",
                name: "Contenders",
              },
            }
          : null,
      ),
    );
  };

  it("hydrates the first page's cards, newest first, with how many of each, and the tally's total", () => {
    loaded.set("collection:summary", tally(2));
    paged.pages.set("collection:ownedCards", [page(["k3", "k1"])]);
    catalogAnswers();
    const { result } = renderHook(() => useOwnedCards(), { wrapper });
    expect(result.current!.cards.map((c) => c.id)).toEqual(["k3", "k1"]);
    expect(result.current!.copiesByCard).toEqual({ k3: { quantity: 2, lines: 1 }, k1: { quantity: 2, lines: 1 } });
    expect(result.current).toMatchObject({ total: 2, totalExact: true, goneCardIds: [], truncated: false });
    expect(paged.loadMore).toEqual([]);
  });

  it("pages the server until it has the cards the limit asks for, and no further", () => {
    loaded.set("collection:summary", tally(6));
    paged.pages.set("collection:ownedCards", [page(["k1", "k2"]), page(["k3", "k4"]), page(["k5", "k6"])]);
    catalogAnswers();
    const { result, rerender } = renderHook(({ limit }) => useOwnedCards({ limit }), {
      wrapper,
      initialProps: { limit: 3 },
    });
    expect(result.current!.cards.map((c) => c.id)).toEqual(["k1", "k2", "k3"]);
    expect(paged.loadMore).toEqual([60]);
    expect(result.current).toMatchObject({ total: 6, truncated: true });

    // "Show more": a higher limit pages on to the end, and says so.
    rerender({ limit: 6 });
    expect(result.current!.cards.map((c) => c.id)).toEqual(["k1", "k2", "k3", "k4", "k5", "k6"]);
    expect(paged.loadMore).toEqual([60, 60]);
    expect(result.current!.truncated).toBe(false);
  });

  it("lists a card once even when two pages both carry it (a Have between their answers)", () => {
    loaded.set("collection:summary", tally(3));
    paged.pages.set("collection:ownedCards", [page(["k2", "k1"]), page(["k1", "k3"])]);
    catalogAnswers();
    const { result } = renderHook(() => useOwnedCards({ limit: 10 }), { wrapper });
    expect(result.current!.cards.map((c) => c.id)).toEqual(["k2", "k1", "k3"]);
  });

  it("lists a held card that left the catalog apart, and stops at the limit", () => {
    loaded.set("collection:summary", tally(3));
    paged.pages.set("collection:ownedCards", [page(["k1", "gone", "k2"])]);
    catalogAnswers();
    const { result } = renderHook(() => useOwnedCards({ limit: 2 }), { wrapper });
    expect(result.current!.cards.map((c) => c.id)).toEqual(["k1"]);
    expect(result.current).toMatchObject({ goneCardIds: ["gone"], truncated: true, total: 3 });
  });

  it("hydrates a card of the collector's own from their requests, marked unlisted (NEO-361)", () => {
    loaded.set("collection:summary", tally(2));
    paged.pages.set("collection:ownedCards", [page(["own1", "k1"])]);
    catalogAnswers();
    const { result } = renderHook(() => useOwnedCards(), { wrapper });
    const own = result.current!.cards.find((c) => c.id === "own1")!;
    expect(own.own).toMatchObject({ requestId: "req1", status: "waiting", nbSet: false });
    expect(own).toMatchObject({ cardNumber: "77", players: [{ name: "Rookie Nobody" }] });
    expect(own.variant.name).toBe("Gold Foil");
    expect(own.set.name).toContain("Contenders");
    expect(result.current!.goneCardIds).toEqual([]);
  });

  it("asks the catalog in pages the server accepts", () => {
    const ids = Array.from({ length: 450 }, (_, i) => `k${i}`);
    loaded.set("collection:summary", tally(450));
    paged.pages.set("collection:ownedCards", [page(ids)]);
    const asked: number[] = [];
    loaded.set("collectionCatalog:cards", ({ cardIds }: { cardIds: string[] }) => {
      asked.push(cardIds.length);
      return cardIds.map((id) => catalogCard(id, id.slice(1)));
    });
    const { result } = renderHook(() => useOwnedCards({ limit: 450 }), { wrapper });
    expect(asked).toEqual([200, 200, 50]);
    expect(result.current!.cards).toHaveLength(450);
  });

  it("passes on a tally the server could only count part of", () => {
    loaded.set("collection:summary", tally(5000, false));
    paged.pages.set("collection:ownedCards", [page(["k1"]), page(["k2"])]);
    catalogAnswers();
    const { result } = renderHook(() => useOwnedCards({ limit: 1 }), { wrapper });
    expect(result.current).toMatchObject({ total: 5000, totalExact: false, truncated: true });
  });

  it("passes on the server's off-build count, and none when it could not count it exactly", () => {
    loaded.set("collection:summary", { ...tally(9), offBuildCards: 4, offBuildExact: true });
    expect(renderHook(() => useSummary(), { wrapper }).result.current).toEqual({
      copies: 18,
      cards: 9,
      exact: true,
      offBuild: 4,
    });
    cleanup();
    loaded.set("collection:summary", { ...tally(9), offBuildCards: 4, offBuildExact: false });
    expect(renderHook(() => useSummary(), { wrapper }).result.current).toMatchObject({ offBuild: null });
  });

  it("waits while the first page or the tally loads", () => {
    loaded.set("collection:summary", tally(1));
    const { result } = renderHook(() => useOwnedCards(), { wrapper });
    expect(result.current).toBeUndefined();
    cleanup();
    loaded.delete("collection:summary");
    paged.pages.set("collection:ownedCards", [page(["k1"])]);
    catalogAnswers();
    expect(renderHook(() => useOwnedCards(), { wrapper }).result.current).toBeUndefined();
  });
});

describe("NEO-979: a copy's title add-on between the view and the server", () => {
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const typed = "  FOX   silver dress ";
  const stored = "FOX silver dress";

  it("an add and an edit send it one-spaced and trimmed; a blank one is not sent", async () => {
    calls.answers.set("collection:addLineItem", { copyId: "new1", merged: false });
    calls.answers.set("collection:updateCopy", { previous: { quantity: 1, homeId: "home1" } });
    const a = actions();
    await a.addLineItem(CARD, { quantity: 1, acquiredAt: "", notes: "", listingLabel: typed });
    await a.updateCopy(COPY, { listingLabel: typed });
    await a.updateCopy({ ...COPY, listingLabel: stored }, { listingLabel: "   " });
    const sent = writes().map((w) => (w.args as { details: { listingLabel?: string } }).details);
    expect(sent.map((d) => d.listingLabel)).toEqual([stored, stored, undefined]);
    expect(sent[2]).not.toHaveProperty("listingLabel");
  });

  it("a copy read from the server carries it, and so does the server's `previous`", () => {
    const raw = { _id: "c", cardId: "k", variantId: "v", setId: "s", homeId: "h", quantity: 1, listingLabel: stored, lastUpdated: 1 };
    expect(toCopy(raw as never).listingLabel).toBe(stored);
    expect(fromRawDetails({ quantity: 1, listingLabel: stored } as never).listingLabel).toBe(stored);
    expect(toCopy({ ...raw, listingLabel: undefined } as never)).not.toHaveProperty("listingLabel");
  });

  it("an edit's undo puts the old words back", async () => {
    const previous = { quantity: 1, listingLabel: "GQ backdrop", homeId: "home1" };
    calls.answers.set("collection:updateCopy", { previous });
    const result = await actions().updateCopy({ ...COPY, listingLabel: "GQ backdrop" }, { listingLabel: stored });
    await act(result.undo);
    expect(writes()[1]).toEqual({ name: "collection:updateCopy", args: { copyId: "copy1", details: previous, undo: true } });
  });

  it("copies with different add-ons never fold, and a labelled one is not a plain copy", () => {
    const row = { quantity: 1, homeId: "h", condition: "Near Mint" };
    const fox = { ...row, listingLabel: "FOX" };
    expect(foldsInto(fox as never, { ...fox } as never)).toBe(true);
    expect(foldsInto(fox as never, { ...row, listingLabel: "GQ" } as never)).toBe(false);
    expect(foldsInto(fox as never, row as never)).toBe(false);
    expect(foldsInto(row as never, fox as never)).toBe(false);
    expect(isPlainRow(row as never, "Near Mint")).toBe(true);
    expect(isPlainRow(fox as never, "Near Mint")).toBe(false);
  });

  it("NEO-982: a card's stuck listings are read for that card, and 'fixed' sends the link", async () => {
    const stuck = [{ linkId: "link1" }];
    loaded.set("stuckListings:forCard", stuck);
    const ext = renderHook(() => useCollectionStore().listing!, { wrapper }).result.current;
    queried.length = 0;
    const read = renderHook(({ id }: { id: string | null }) => ext.useStuckListings!(id), {
      initialProps: { id: "card1" as string | null },
      wrapper,
    });
    expect(read.result.current).toBe(stuck);
    expect(queried.filter((q) => q.name === "stuckListings:forCard")).toEqual([
      { name: "stuckListings:forCard", args: { cardId: "card1" } },
    ]);
    read.rerender({ id: null });
    expect(read.result.current).toBeUndefined();
    calls.list.length = 0;
    await ext.markStuckListingFixed!("myslabs", "link1");
    expect(calls.list).toEqual([{ name: "stuckListings:markFixed", args: { platform: "myslabs", linkId: "link1" } }]);
  });

  it("the card panel's two reads ask for this card, and nothing for none", () => {
    loaded.set("cardListedOn:titleFacts", { listingTitle: "T" });
    loaded.set("cardListedOn:sharedTitleCopy", "copy9");
    const ext = renderHook(() => useCollectionStore().listing!, { wrapper }).result.current;
    queried.length = 0;
    const read = renderHook(
      ({ id }: { id: string | null }) => [ext.useCopyTitleFacts!(id), ext.useHeldCopy!(id, "myslabs", "noPhoto")],
      { initialProps: { id: "card1" as string | null }, wrapper },
    );
    expect(read.result.current).toEqual([{ listingTitle: "T" }, "copy9"]);
    expect(queried.filter((q) => q.name.startsWith("cardListedOn:"))).toEqual([
      { name: "cardListedOn:titleFacts", args: { cardId: "card1" } },
      { name: "cardListedOn:sharedTitleCopy", args: { cardId: "card1", platform: "myslabs", reason: "noPhoto" } },
    ]);
    read.rerender({ id: null });
    expect(read.result.current).toEqual([undefined, undefined]);
  });
});

describe("every write's undo is the inverse write", () => {
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  /** The mutations a write sent, without the shelf's one-time ensureSystem on mount. */
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");

  it("Have, inserted: the undo removes that copy", async () => {
    calls.answers.set("collection:addHave", { copyId: "new1", merged: false });
    const a = actions();
    const result = await a.addHave(CARD);
    expect(writes()[0]).toEqual({ name: "collection:addHave", args: { cardId: "card1", acquiredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } });
    await act(result.undo);
    expect(writes()[1]).toEqual({ name: "collection:removeCopy", args: { copyId: "new1" } });
  });

  it("NEO-431: a plain add sends no keepsOwnLine; an add with photos coming does, and its undo removes the line", async () => {
    calls.answers.set("collection:addLineItem", { copyId: "new1", merged: false });
    const a = actions();
    await a.addLineItem(CARD, { quantity: 1, acquiredAt: "2026-11-01", notes: "" });
    expect(writes()[0].args).not.toHaveProperty("keepsOwnLine");
    const result = await a.addLineItem(CARD, { quantity: 1, acquiredAt: "2026-11-01", notes: "" }, { keepsOwnLine: true });
    expect(writes()[1].args).toMatchObject({ cardId: "card1", keepsOwnLine: true });
    // The answer's id, never a placeholder.
    expect(result.copyId).toBe("new1");
    await act(result.undo);
    expect(writes()[2]).toEqual({ name: "collection:removeCopy", args: { copyId: "new1" } });
  });

  it("Have, folded into a stack: the undo puts the stack back as it was", async () => {
    const previous = { quantity: 1, acquiredOn: "2026-10-23", homeId: "home1" };
    calls.answers.set("collection:addHave", { copyId: "stack1", merged: true, previous });
    const result = await actions().addHave(CARD);
    expect(result.merged).toBe(true);
    await act(result.undo);
    expect(writes()[1]).toEqual({ name: "collection:updateCopy", args: { copyId: "stack1", details: previous } });
  });

  it("an edit sends the whole copy (the server replaces details) and undoes to the server's previous", async () => {
    const previous = { quantity: 2, condition: "Mint", costCents: 125, acquiredOn: "2026-10-01", homeId: "home1" };
    calls.answers.set("collection:updateCopy", { previous });
    const result = await actions().updateCopy(COPY, { notes: "From the card show" });
    expect(writes()[0]).toEqual({
      name: "collection:updateCopy",
      args: {
        copyId: "copy1",
        details: { quantity: 2, condition: "Mint", costCents: 125, acquiredOn: "2026-10-01", notes: "From the card show", homeId: "home1" },
      },
    });
    await act(result.undo);
    // NEO-844: an undo carries the flag that skips the common-price rule.
    expect(writes()[1]).toEqual({ name: "collection:updateCopy", args: { copyId: "copy1", details: previous, undo: true } });
  });

  describe("a boxed card's own price (NEO-975)", () => {
    const priced: Copy = { ...COPY, homeKind: "box", minPrice: 1.5 };
    const row = {
      _id: "copy1",
      cardId: "card1",
      variantId: "base1",
      setId: "set1",
      homeId: "home1",
      quantity: 2,
      condition: "Mint",
      costCents: 125,
      minPriceCents: 150,
      acquiredOn: "2026-10-01",
      lastUpdated: 1,
    };
    const previous = { quantity: 2, condition: "Mint", costCents: 125, minPriceCents: 150, acquiredOn: "2026-10-01", homeId: "home1" };
    const drawn = () => (local.get("collection:copiesOf", { cardId: "card1" }) as (typeof row)[])[0];

    it("a blanked price is left out of the write and off the drawn row, and Undo brings it back", async () => {
      local.set("collection:copiesOf", { cardId: "card1" }, [row]);
      calls.answers.set("collection:updateCopy", { previous });
      const pending = actions().updateCopy(priced, { minPrice: undefined });
      expect(drawn()).not.toHaveProperty("minPriceCents");
      const result = await pending;
      expect((writes()[0].args as { details: object }).details).not.toHaveProperty("minPriceCents");
      await act(result.undo);
      expect(writes()[1]).toEqual({ name: "collection:updateCopy", args: { copyId: "copy1", details: previous, undo: true } });
      expect(drawn()).toMatchObject({ minPriceCents: 150 });
    });

    it("an edit of the quantity alone keeps it", async () => {
      calls.answers.set("collection:updateCopy", { previous });
      await actions().updateCopy(priced, { quantity: 1 });
      expect((writes()[0].args as { details: object }).details).toMatchObject({ quantity: 1, minPriceCents: 150 });
    });
  });

  it("a removal's undo restores what the server removed", async () => {
    const removed = { cardId: "card1", details: { quantity: 2, condition: "Mint", homeId: "home1" } };
    calls.answers.set("collection:removeCopy", { removed });
    const result = await actions().removeCopy(COPY);
    expect(result.removed).toBe(COPY);
    await act(result.undo);
    expect(writes()[1]).toEqual({ name: "collection:restoreCopy", args: removed });
  });

  it("a batch of haves: the undo removes the new copies and unstacks the folded ones", async () => {
    const other = { ...CARD, id: "card2" };
    const previous = { quantity: 1, homeId: "home1" };
    calls.answers.set("collection:addHaves", [
      { cardId: "card1", copyId: "n1", merged: false },
      { cardId: "card2", copyId: "s2", merged: true, previous },
    ]);
    const result = await actions().addMany([CARD, other]);
    expect(result.copyIds).toEqual(["n1", "s2"]);
    await act(result.undo);
    expect(writes().slice(1)).toEqual([
      { name: "collection:removeCopies", args: { copyIds: ["n1"] } },
      { name: "collection:updateCopy", args: { copyId: "s2", details: previous } },
    ]);
  });

  it("building: the undo flips it back only when it changed", async () => {
    calls.answers.set("collection:setBuilding", { changed: true });
    const result = await actions().setBuilding(CARD.set, true);
    await act(result.undo);
    expect(writes()).toEqual([
      { name: "collection:setBuilding", args: { setId: "set1", building: true } },
      { name: "collection:setBuilding", args: { setId: "set1", building: false } },
    ]);

    calls.list.length = 0;
    calls.answers.set("collection:setBuilding", { changed: false });
    const again = await actions().setBuilding(CARD.set, true);
    await act(again.undo);
    expect(writes()).toHaveLength(1);
  });
});

describe("listing extension: order sticker (NEO-810)", () => {
  it("orderSticker sends the sale id to orderSticker:forSale and returns its result", async () => {
    calls.answers.set("orderSticker:forSale", { token: "tok1", logoUrl: "https://x.test/logo.png" });
    const { result } = renderHook(() => useListing(), { wrapper });
    const out = await result.current!.orderSticker!("sale1");
    expect(out).toEqual({ token: "tok1", logoUrl: "https://x.test/logo.png" });
    expect(calls.list.filter((c) => c.name === "orderSticker:forSale")).toEqual([
      { name: "orderSticker:forSale", args: { saleId: "sale1" } },
    ]);
  });
});

describe("listing extension: in-person sales (NEO-831)", () => {
  it("confirmInPersonSale sends the sale id and the lastUpdated the seller saw to inPersonSales:confirm and returns its result", async () => {
    const answer = { result: "confirmed", lowered: 2, shortBy: 1, unmatched: 0 };
    calls.answers.set("inPersonSales:confirm", answer);
    const { result } = renderHook(() => useListing(), { wrapper });
    expect(await result.current!.confirmInPersonSale!("sale1", 1234)).toEqual(answer);
    expect(calls.list.filter((c) => c.name === "inPersonSales:confirm")).toEqual([
      { name: "inPersonSales:confirm", args: { saleId: "sale1", expectedLastUpdated: 1234 } },
    ]);
  });

  it("cancelInPersonSale sends the sale id to inPersonSales:cancel and returns its result", async () => {
    calls.answers.set("inPersonSales:cancel", { result: "cancelled" });
    const { result } = renderHook(() => useListing(), { wrapper });
    expect(await result.current!.cancelInPersonSale!("sale1")).toEqual({ result: "cancelled" });
    expect(calls.list.filter((c) => c.name === "inPersonSales:cancel")).toEqual([
      { name: "inPersonSales:cancel", args: { saleId: "sale1" } },
    ]);
  });
});

describe("a write on a line drawn ahead of the server waits for its real id", () => {
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const RAW = {
    _id: "copy1",
    cardId: "card1",
    variantId: "base1",
    setId: "set1",
    homeId: "home1",
    quantity: 2,
    condition: "Mint",
    costCents: 125,
    acquiredOn: "2026-10-01",
    lastUpdated: 1,
  };
  const IN_VARIANT = { variantId: "base1" };
  /** Splits one of the stack of two off to home2; the split's answer waits for `land`. */
  function splitOne() {
    local.set("collection:copiesInVariant", IN_VARIANT, [RAW]);
    let land!: (r: unknown) => void;
    let refuse!: (e: Error) => void;
    const answer = new Promise((resolve, reject) => {
      land = resolve;
      refuse = reject;
    });
    calls.answers.set("collection:moveCopy", (args: { copyId: string }) =>
      args.copyId === "copy1" ? answer : { copyId: "copy-home3", folded: false, split: false, from: { homeId: "home2", quantity: 1 } },
    );
    const a = actions();
    const first = a.moveCopy(COPY, "home2", { quantity: 1 });
    const rows = local.get("collection:copiesInVariant", IN_VARIANT) as (typeof RAW)[];
    const drawn = rows.find((r) => r._id !== "copy1")!;
    return { a, first, drawn, land, refuse };
  }

  it("draws the split under a placeholder, holds a Move on it until the split answers, then moves the real line", async () => {
    const { a, first, drawn, land } = splitOne();
    expect(isOptimisticId(drawn._id)).toBe(true);
    expect(drawn).toMatchObject({ homeId: "home2", quantity: 1 });

    const second = a.moveCopy({ ...COPY, id: drawn._id, homeId: "home2", quantity: 1 }, "home3");
    await act(async () => {});
    // Nothing went to the server with the placeholder.
    expect(writes().map((w) => (w.args as { copyId: string }).copyId)).toEqual(["copy1"]);

    land({ copyId: "copy-real", folded: false, split: true, from: { homeId: "home1", quantity: 1 } });
    await act(async () => {
      await first;
      await second;
    });
    expect(writes()[1]).toEqual({ name: "collection:moveCopy", args: { copyId: "copy-real", toHomeId: "home3" } });
    expect(writes().some((w) => isOptimisticId(String((w.args as { copyId?: string }).copyId ?? "")))).toBe(false);
  });

  it("every copy write resolves the placeholder the same way: edit, remove, trade, place", async () => {
    const { a, first, drawn, land } = splitOne();
    const line: Copy = { ...COPY, id: drawn._id, homeId: "home2", quantity: 1 };
    calls.answers.set("collection:updateCopy", { previous: { quantity: 1, homeId: "home2" } });
    calls.answers.set("collection:setTrade", { previous: false });
    calls.answers.set("collection:placeCopy", { copyId: "copy-real", folded: false, split: false, from: { homeId: "home2", quantity: 1 } });
    calls.answers.set("collection:removeCopy", { removed: { cardId: "card1", details: { quantity: 1, homeId: "home2" } } });
    const held = [a.updateCopy(line, { notes: "Show pickup" }), a.setTrade(line, true), a.placeCopy(line, 4), a.removeCopy(line)];
    await act(async () => {});
    expect(writes()).toHaveLength(1);
    land({ copyId: "copy-real", folded: false, split: true, from: { homeId: "home1", quantity: 1 } });
    await act(async () => {
      await first;
      await Promise.all(held);
    });
    expect(writes().slice(1).map((w) => [w.name, (w.args as { copyId: string }).copyId])).toEqual([
      ["collection:updateCopy", "copy-real"],
      ["collection:setTrade", "copy-real"],
      ["collection:placeCopy", "copy-real"],
      ["collection:removeCopy", "copy-real"],
    ]);
  });

  it("when the write that drew the line is refused, a write on it sends nothing and says so in plain words", async () => {
    const { a, first, drawn, refuse } = splitOne();
    const trade = a.setTrade({ ...COPY, id: drawn._id, homeId: "home2", quantity: 1 }, true);
    refuse(new Error("refused"));
    await expect(first).rejects.toThrow("refused");
    await expect(trade).rejects.toThrow(UNSAVED_LINE_MESSAGE);
    expect(writes().map((w) => w.name)).toEqual(["collection:moveCopy"]);
  });

  describe("a copy photo on a line drawn by an add (NEO-466)", () => {
    const STARTED = {
      photoId: "photo1",
      imageUploadUrl: "https://r2.example/image?sig=a",
      thumbUploadUrl: "https://r2.example/thumb?sig=b",
    };
    /** Presses addHave with its answer held, and reads the row it drew. */
    function addDrawn() {
      local.set("collection:copiesOf", { cardId: "card1" }, []);
      let land!: (r: unknown) => void;
      let refuse!: (e: Error) => void;
      const answer = new Promise((resolve, reject) => {
        land = resolve;
        refuse = reject;
      });
      calls.answers.set("collection:addHave", () => answer);
      const { result } = renderHook(() => ({ actions: useCollectionActions(), photos: useCopyPhotos()! }), { wrapper });
      const pressed = result.current.actions.addHave(CARD);
      const rows = local.get("collection:copiesOf", { cardId: "card1" }) as (typeof RAW)[];
      expect(rows).toHaveLength(1);
      expect(isOptimisticId(rows[0]._id)).toBe(true);
      const line: Copy = { ...COPY, id: rows[0]._id, quantity: 1 };
      return { photos: result.current.photos, pressed, line, land, refuse };
    }
    const file = () => new File(["x"], "card.jpg", { type: "image/jpeg" });
    const sent = (name: string) => calls.list.filter((c) => c.name === name);
    const startCalls = () => {
      const seen: unknown[] = [];
      actionAnswers.set("copyPhotos:startUpload", (a: unknown) => {
        seen.push(a);
        return STARTED;
      });
      actionAnswers.set("copyPhotos:finishUpload", () => null);
      return seen;
    };

    it("holds startUpload until the add answers, then sends the real id; no placeholder reaches an action", async () => {
      const seen = startCalls();
      const xhrs = installFakeXhr();
      const { photos, pressed, line, land } = addDrawn();
      const saving = photos.addPhoto(line, "front", file());
      await act(async () => {});
      expect(seen).toEqual([]);

      land({ copyId: "new1", merged: false });
      await act(async () => {
        await pressed;
      });
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      xhrs.all.forEach((x) => x.respond(200));
      await saving;
      expect(seen).toEqual([expect.objectContaining({ copyId: "new1", side: "front" })]);
      expect(seen.some((a) => isOptimisticId(String((a as { copyId: string }).copyId)))).toBe(false);
    });

    it("when the add is refused, the save fails with the unsaved-line message, sends nothing, and leaves no unhandled rejection", async () => {
      const seen = startCalls();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { photos, pressed, line, refuse } = addDrawn();
        const saving = photos.addPhoto(line, "front", file());
        const failed = saving.catch((e: unknown) => e);
        const refused = pressed.catch((e: unknown) => e);
        refuse(new Error("refused"));
        expect(await refused).toMatchObject({ message: "refused" });
        expect(await failed).toMatchObject({ message: UNSAVED_LINE_MESSAGE });
        await new Promise((r) => setTimeout(r, 20));
        expect(seen).toEqual([]);
        expect(unhandled).toEqual([]);
      } finally {
        process.off("unhandledRejection", onUnhandled);
        warn.mockRestore();
      }
    });

    it("starts the resize at once, beside the add's write, and the save reuses that one resize", async () => {
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      vi.mocked(resizeCopyPhoto).mockClear();
      const seen = startCalls();
      const xhrs = installFakeXhr();
      const { photos, pressed, line, land } = addDrawn();
      const held = file();
      photos.preparePhoto!(held);
      const saving = photos.addPhoto(line, "front", held);
      await act(async () => {});
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([]);

      land({ copyId: "new1", merged: false });
      await act(async () => {
        await pressed;
      });
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      xhrs.all.forEach((x) => x.respond(200));
      await saving;
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(1);
    });

    it("starts the resize before the add answers even when nothing prepared it", async () => {
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      vi.mocked(resizeCopyPhoto).mockClear();
      startCalls();
      const { photos, pressed, line, refuse } = addDrawn();
      const failed = photos.addPhoto(line, "front", file()).catch((e: unknown) => e);
      await act(async () => {});
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(1);
      refuse(new Error("refused"));
      await pressed.catch(() => {});
      await failed;
    });

    it("autoCropPhotos and undoPhotoEdit wait for the add, then send the real id (NEO-988)", async () => {
      const seen: Array<{ name: string; args: unknown }> = [];
      const edits = [{ side: "front", photoId: "edit1" }];
      actionAnswers.set("photoEdits:autoCropCopyPhotos", (args: unknown) => {
        seen.push({ name: "crop", args });
        return { edits };
      });
      actionAnswers.set("photoEdits:undoCopyPhotoEdit", (args: unknown) => {
        seen.push({ name: "undo", args });
        return null;
      });
      const { photos, pressed, line, land } = addDrawn();
      const cropping = photos.autoCropPhotos!(line);
      const undoing = photos.undoPhotoEdit!(line, "edit1");
      await act(async () => {});
      expect(seen).toEqual([]);

      land({ copyId: "new1", merged: false });
      let answered: unknown;
      await act(async () => {
        await pressed;
        answered = await cropping;
        await undoing;
      });
      expect(answered).toEqual(edits);
      expect(seen).toEqual(
        expect.arrayContaining([
          { name: "crop", args: { copyId: "new1" } },
          { name: "undo", args: { copyId: "new1", photoId: "edit1" } },
        ]),
      );
      expect(seen).toHaveLength(2);
    });

    it("removePhoto and swapPhotos wait for the add, then send the real id", async () => {
      const { photos, pressed, line, land } = addDrawn();
      const removing = photos.removePhoto!(line, "front");
      const swapping = photos.swapPhotos!(line);
      await act(async () => {});
      expect(sent("copyPhotos:remove")).toEqual([]);
      expect(sent("copyPhotos:swap")).toEqual([]);

      land({ copyId: "new1", merged: false });
      await act(async () => {
        await pressed;
        await removing;
        await swapping;
      });
      expect(sent("copyPhotos:remove")).toEqual([{ name: "copyPhotos:remove", args: { copyId: "new1", side: "front" } }]);
      expect(sent("copyPhotos:swap")).toEqual([{ name: "copyPhotos:swap", args: { copyId: "new1" } }]);
    });

    it("removePhoto and swapPhotos on an add that was refused send nothing and say so", async () => {
      const { photos, pressed, line, refuse } = addDrawn();
      const removing = photos.removePhoto!(line, "front").catch((e: unknown) => e);
      const swapping = photos.swapPhotos!(line).catch((e: unknown) => e);
      refuse(new Error("refused"));
      await pressed.catch(() => {});
      expect(await removing).toMatchObject({ message: UNSAVED_LINE_MESSAGE });
      expect(await swapping).toMatchObject({ message: UNSAVED_LINE_MESSAGE });
      expect(sent("copyPhotos:remove")).toEqual([]);
      expect(sent("copyPhotos:swap")).toEqual([]);
    });
  });

  it("gives a write's drawn line the same placeholder every time Convex replays its optimistic update", () => {
    const { optimisticIdFor } = __test;
    const args = { copyId: "copy1" };
    const id = optimisticIdFor(args);
    expect(optimisticIdFor(args)).toBe(id);
    expect(optimisticIdFor(args, 1)).not.toBe(id);
    expect(optimisticIdFor({ copyId: "copy1" })).not.toBe(id);
  });
});

describe("the shelf is made once per mount", () => {
  it("asks the server to ensure the system containers, one time, however often it re-renders", () => {
    const { rerender } = renderHook(() => useCollectionActions(), { wrapper });
    rerender();
    rerender();
    expect(calls.list.filter((c) => c.name === "collectionContainers:ensureSystem")).toEqual([
      { name: "collectionContainers:ensureSystem", args: {} },
    ]);
  });

  it("carries on when ensureSystem is refused: the first real write shows the words", async () => {
    local.failures.set("collectionContainers:ensureSystem", "no thanks");
    const { result } = renderHook(() => useCollectionActions(), { wrapper });
    calls.answers.set("collection:addHave", { copyId: "n", merged: false });
    await expect(result.current.addHave(CARD)).resolves.toMatchObject({ copyId: "n" });
  });
});

describe("the scope narrows reads and files adds", () => {
  const scoped = (scope: string) =>
    ({ children }: { children: ReactNode }) => (
      <ConvexCollectionProvider>
        <ScopeProvider value={scope}>{children}</ScopeProvider>
      </ConvexCollectionProvider>
    );

  it("asks for the picked home's copies and counts, and for everything under All", () => {
    renderHook(() => ({ a: useCopiesInVariant("v1"), b: useVariantCompletion("v1") }), { wrapper: scoped("box1") });
    expect(queried).toContainEqual({ name: "collection:copiesInVariant", args: { variantId: "v1", side: "collection", homeId: "box1" } });
    expect(queried).toContainEqual({ name: "collection:variantCompletion", args: { variantId: "v1", side: "collection", homeId: "box1" } });
    queried.length = 0;
    renderHook(() => ({ a: useCopiesInVariant("v1"), b: useVariantCompletion("v1") }), { wrapper: scoped("all") });
    expect(queried).toContainEqual({ name: "collection:copiesInVariant", args: { variantId: "v1", side: "collection" } });
    expect(queried).toContainEqual({ name: "collection:variantCompletion", args: { variantId: "v1", side: "collection" } });
  });

  it("leaves the drawer's copies of one card unscoped: it lists every home", () => {
    renderHook(() => useCopiesOf("card1"), { wrapper: scoped("box1") });
    expect(queried).toContainEqual({ name: "collection:copiesOf", args: { cardId: "card1" } });
  });

  it("a Have with a home scoped sends that home; an explicit home wins", async () => {
    calls.answers.set("collection:addHave", { copyId: "n", merged: false });
    const { result } = renderHook(() => useCollectionActions(), { wrapper: scoped("box1") });
    await result.current.addHave(CARD);
    await result.current.addHave(CARD, "binder9");
    const adds = calls.list.filter((c) => c.name === "collection:addHave").map((c) => (c.args as { homeId?: string }).homeId);
    expect(adds).toEqual(["box1", "binder9"]);
  });

  it("a Have under All names no home, so the server files it in Main", async () => {
    calls.answers.set("collection:addHave", { copyId: "n", merged: false });
    const { result } = renderHook(() => useCollectionActions(), { wrapper: scoped("all") });
    await result.current.addHave(CARD);
    expect(calls.list.find((c) => c.name === "collection:addHave")?.args).not.toHaveProperty("homeId");
  });

  it("a batch of haves with a home scoped sends it once for the batch", async () => {
    calls.answers.set("collection:addHaves", []);
    const { result } = renderHook(() => useCollectionActions(), { wrapper: scoped("box1") });
    await result.current.addMany([CARD]);
    expect(calls.list.find((c) => c.name === "collection:addHaves")?.args).toMatchObject({ homeId: "box1" });
  });
});

describe("the shelf, wants and the new paged reads", () => {
  it("hydrates the shelf, system containers first as the server lists them, with counts", () => {
    loaded.set("collectionContainers:list", [
      { _id: "m", kind: "binder", system: "main", name: "Main", count: { copies: 5, lines: 2 } },
      { _id: "b", kind: "box", name: "Show box", count: { copies: 1, lines: 1 } },
    ]);
    const { result } = renderHook(() => useContainers(), { wrapper });
    expect(result.current!.map((c) => [c.id, c.kind, c.count])).toEqual([
      ["m", "binder", { copies: 5, lines: 2 }],
      ["b", "box", { copies: 1, lines: 1 }],
    ]);
  });

  it("names a container's copies' home and kind from the shelf", () => {
    loaded.set("collectionContainers:list", [{ _id: "b", kind: "box", name: "Show box", count: { copies: 1, lines: 1 } }]);
    loaded.set("collection:copiesOf", [{ _id: "c", cardId: "card1", variantId: "v", setId: "s", homeId: "b", quantity: 1, lastUpdated: 1 }]);
    const { result } = renderHook(() => useCopiesOf("card1"), { wrapper });
    expect(result.current![0]).toMatchObject({ homeKind: "box", homeName: "Show box" });
  });

  it("reads the trade pile through tradeCopies, not copiesInContainer", () => {
    loaded.set("collectionContainers:list", [{ _id: "t", kind: "binder", system: "trade", name: "Up for Trade", count: { copies: 1, lines: 1 } }]);
    paged.pages.set("collection:tradeCopies", [[{ _id: "c", cardId: "card1", variantId: "v", setId: "s", homeId: "m", quantity: 1, upForTrade: true, lastUpdated: 1 }]]);
    const { result } = renderHook(() => useContainerCopies("t"), { wrapper });
    expect(result.current!.copies.map((c) => c.id)).toEqual(["c"]);
    expect(queried.some((q) => q.name === "collection:copiesInContainer" && q.args !== "skip")).toBe(false);
  });

  it("gives the Want List no copies", () => {
    loaded.set("collectionContainers:list", [{ _id: "w", kind: "binder", system: "want", name: "Want List", count: { copies: 2, lines: 2 } }]);
    const { result } = renderHook(() => useContainerCopies("w"), { wrapper });
    expect(result.current).toEqual({ copies: [], truncated: false });
  });

  it("lists a binder's copies by pocket, the unslotted last", () => {
    loaded.set("collectionContainers:list", [{ _id: "bin", kind: "binder", name: "Contenders", count: { copies: 3, lines: 3 } }]);
    const row = (id: string, slot?: number) => ({ _id: id, cardId: id, variantId: "v", setId: "s", homeId: "bin", quantity: 1, lastUpdated: 1, ...(slot === undefined ? {} : { slot }) });
    paged.pages.set("collection:copiesInContainer", [[row("c", undefined), row("a", 4), row("b", 1)]]);
    const { result } = renderHook(() => useContainerCopies("bin", { limit: 3 }), { wrapper });
    expect(result.current!.copies.map((c) => c.id)).toEqual(["b", "a", "c"]);
    expect(result.current!.truncated).toBe(false);
  });

  it("says there are more when the server holds more than the limit", () => {
    loaded.set("collectionContainers:list", [{ _id: "bin", kind: "binder", name: "Contenders", count: { copies: 3, lines: 3 } }]);
    const row = (id: string) => ({ _id: id, cardId: id, variantId: "v", setId: "s", homeId: "bin", quantity: 1, lastUpdated: 1 });
    paged.pages.set("collection:copiesInContainer", [[row("a"), row("b"), row("c")]]);
    const { result } = renderHook(() => useContainerCopies("bin", { limit: 2 }), { wrapper });
    expect(result.current!.copies).toHaveLength(2);
    expect(result.current!.truncated).toBe(true);
  });

  it("waits for the shelf before choosing a read", () => {
    const { result } = renderHook(() => useContainerCopies("bin"), { wrapper });
    expect(result.current).toBeUndefined();
  });

  it("hydrates wants", () => {
    loaded.set("collectionWants:list", [{ cardId: "k1" }, { cardId: "k2", binderId: "b" }]);
    const { result } = renderHook(() => useWants(), { wrapper });
    expect(result.current).toEqual([
      { cardId: "k1", binderId: null },
      { cardId: "k2", binderId: "b" },
    ]);
  });

  it("reads trade copies as a page", () => {
    loaded.set("collectionContainers:list", [{ _id: "m", kind: "binder", system: "main", name: "Main", count: { copies: 2, lines: 1 } }]);
    paged.pages.set("collection:tradeCopies", [[{ _id: "c", cardId: "k", variantId: "v", setId: "s", homeId: "m", quantity: 2, upForTrade: true, lastUpdated: 1 }]]);
    const { result } = renderHook(() => useTradeCopies(), { wrapper });
    expect(result.current).toMatchObject({ truncated: false, copies: [{ id: "c", upForTrade: true }] });
  });

  it("asks for many cards' copies in groups of 50 and keys the answer by card, empty for none held", () => {
    const ids = Array.from({ length: 120 }, (_, i) => `k${i}`);
    const asked: number[] = [];
    loaded.set("collection:copiesOfMany", ({ cardIds }: { cardIds: string[] }) => {
      asked.push(cardIds.length);
      return cardIds
        .filter((id) => id === "k0")
        .map((id) => ({ cardId: id, copies: [{ _id: "c", cardId: id, variantId: "v", setId: "s", homeId: "m", quantity: 1, lastUpdated: 1 }] }));
    });
    loaded.set("collectionContainers:list", [{ _id: "m", kind: "binder", system: "main", name: "Main", count: { copies: 1, lines: 1 } }]);
    const { result } = renderHook(() => useCopiesOfCards(ids), { wrapper });
    expect(asked).toEqual([50, 50, 20]);
    expect(result.current!.k0).toHaveLength(1);
    expect(result.current!.k1).toEqual([]);
  });

  it("pages a whole set's cards from cardsInSet", () => {
    queried.length = 0;
    renderHook(() => useSetCards("set1"), { wrapper });
    expect(queried).toContainEqual(expect.objectContaining({ name: "collection:cardsInSet", args: { setId: "set1" } }));
  });
});

describe("a card for sale never reaches a collection screen (NEO-359)", () => {
  const SHELF = [
    { _id: "m", kind: "binder", system: "main", name: "Main", count: { copies: 1, lines: 1 } },
    { _id: "t", kind: "binder", system: "trade", name: "Up for Trade", count: { copies: 2, lines: 2 } },
    { _id: "box", kind: "box", name: "Show box", count: { copies: 1, lines: 1 } },
  ];
  const row = (id: string, homeId: string, extra: Record<string, unknown> = {}) => ({
    _id: id,
    cardId: "card1",
    variantId: "v1",
    setId: "s",
    homeId,
    quantity: 1,
    lastUpdated: 1,
    ...extra,
  });

  it("drops a box's copies from the checklist's copies, and keeps them in the card's own drawer", () => {
    loaded.set("collectionContainers:list", SHELF);
    loaded.set("collection:copiesInVariant", [row("inMain", "m"), row("inBox", "box")]);
    loaded.set("collection:copiesOf", [row("inMain", "m"), row("inBox", "box")]);
    const { result } = renderHook(() => ({ checklist: useCopiesInVariant("v1"), drawer: useCopiesOf("card1") }), { wrapper });
    expect(result.current.checklist!.map((c) => c.id)).toEqual(["inMain"]);
    expect(result.current.drawer!.map((c) => [c.id, c.homeKind])).toEqual([
      ["inMain", "binder"],
      ["inBox", "box"],
    ]);
  });

  it("keeps a box's flagged copies on the Up for Trade pile, both ways it is read, and its spine counts them (trade spans both)", () => {
    loaded.set("collectionContainers:list", SHELF);
    paged.pages.set("collection:tradeCopies", [[row("inMain", "m", { upForTrade: true }), row("inBox", "box", { upForTrade: true })]]);
    const { result } = renderHook(
      () => ({ trade: useTradeCopies(), pile: useContainerCopies("t"), shelf: useContainers() }),
      { wrapper },
    );
    expect(result.current.trade!.copies.map((c) => [c.id, c.homeKind])).toEqual([
      ["inMain", "binder"],
      ["inBox", "box"],
    ]);
    expect(result.current.pile!.copies.map((c) => c.id)).toEqual(["inMain", "inBox"]);
    expect(result.current.shelf!.find((c) => c.id === "t")!.count).toEqual({ copies: 2, lines: 2 });
  });

  it("a box copy up for trade still stays off the checklist and every collection read of its card", () => {
    loaded.set("collectionContainers:list", SHELF);
    loaded.set("collection:copiesInVariant", [row("inBox", "box", { upForTrade: true })]);
    loaded.set("collection:copiesOf", [row("inBox", "box", { upForTrade: true })]);
    loaded.set("collection:copiesOfMany", [{ cardId: "card1", copies: [row("inBox", "box", { upForTrade: true })] }]);
    const { result } = renderHook(
      () => ({ checklist: useCopiesInVariant("v1"), drawer: useCopiesOf("card1"), many: useCopiesOfCards(["card1"]) }),
      { wrapper },
    );
    expect(result.current.checklist).toEqual([]);
    // A row, a found card or a landed want reads it through the collection's filter: gone.
    expect(collectionCopiesIn(result.current.drawer, "all")).toEqual([]);
    expect(collectionCopiesOfCards(result.current.many)!.card1).toEqual([]);
    // The drawer itself still lists it, for sale and up for trade.
    expect(result.current.drawer!.map((c) => [c.homeKind, c.upForTrade])).toEqual([["box", true]]);
  });

  it("lists a box's own copies (Inventory) and every home for many cards", () => {
    loaded.set("collectionContainers:list", SHELF);
    paged.pages.set("collection:boxLines", [[row("inBox", "box")]]);
    loaded.set("collection:copiesOfMany", [{ cardId: "card1", copies: [row("inMain", "m"), row("inBox", "box")] }]);
    const { result } = renderHook(() => ({ box: useContainerCopies("box"), many: useCopiesOfCards(["card1"]) }), { wrapper });
    expect(result.current.box!.copies.map((c) => c.id)).toEqual(["inBox"]);
    expect(result.current.many!.card1.map((c) => c.id)).toEqual(["inMain", "inBox"]);
  });

  it("waits for the shelf: until it is in, a copy's home could be a box, so nothing shows", () => {
    loaded.set("collection:copiesInVariant", [row("inBox", "box")]);
    loaded.set("collection:copiesOf", [row("inBox", "box")]);
    loaded.set("collection:copiesOfMany", [{ cardId: "card1", copies: [row("inBox", "box")] }]);
    paged.pages.set("collection:tradeCopies", [[row("inBox", "box", { upForTrade: true })]]);
    const { result } = renderHook(
      () => ({
        checklist: useCopiesInVariant("v1"),
        drawer: useCopiesOf("card1"),
        many: useCopiesOfCards(["card1"]),
        trade: useTradeCopies(),
      }),
      { wrapper },
    );
    expect(result.current).toEqual({ checklist: undefined, drawer: undefined, many: undefined, trade: undefined });
  });
});

describe("writes: moves, trade, wants and containers", () => {
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const MOVE_BACK = { copyId: "copy1", folded: false, split: false, from: { homeId: "home1", quantity: 2 } };

  it("moveCopy sends the destination, quantity and row, and its undo is the inverse move", async () => {
    calls.answers.set("collection:moveCopy", { ...MOVE_BACK, from: { homeId: "home1", slot: 4, quantity: 1 } });
    const result = await actions().moveCopy(COPY, "box1", { quantity: 1, slot: 2 });
    expect(writes()[0]).toEqual({ name: "collection:moveCopy", args: { copyId: "copy1", toHomeId: "box1", quantity: 1, slot: 2 } });
    await act(result.undo);
    expect(writes()[1]).toEqual({
      name: "collection:moveCopy",
      args: { copyId: "copy1", toHomeId: "home1", quantity: 1, slot: 4, undo: true },
    });
  });

  it("a move of the whole line names no quantity", async () => {
    calls.answers.set("collection:moveCopy", MOVE_BACK);
    await actions().moveCopy(COPY, "box1");
    expect(writes()[0].args).toEqual({ copyId: "copy1", toHomeId: "box1" });
  });

  it("reports the server's fold and split", async () => {
    calls.answers.set("collection:moveCopy", { ...MOVE_BACK, copyId: "twin", folded: true, split: true });
    const r = await actions().moveCopy(COPY, "box1", { quantity: 1 });
    expect(r).toMatchObject({ copyId: "twin", folded: true, split: true });
  });

  it("NEO-479: moveCopy sends the own price in whole cents, never dollars", async () => {
    calls.answers.set("collection:moveCopy", MOVE_BACK);
    await actions().moveCopy(COPY, "box1", { minPrice: 0.29 });
    expect(writes()[0].args).toEqual({ copyId: "copy1", toHomeId: "box1", minPriceCents: 29 });
    await actions().moveCopy(COPY, "box1", { minPrice: 1.1 });
    expect(writes()[1].args).toMatchObject({ minPriceCents: 110 });
  });

  it("NEO-479: a move with no price sends no price key", async () => {
    calls.answers.set("collection:moveCopy", MOVE_BACK);
    await actions().moveCopy(COPY, "box1", { quantity: 1 });
    expect(writes()[0].args).not.toHaveProperty("minPriceCents");
  });

  it.each([
    ["a number", 150],
    ["null (there was none)", null],
  ])("NEO-479: the undo sends back the price the server recorded: %s", async (_n, before) => {
    calls.answers.set("collection:moveCopy", { ...MOVE_BACK, from: { homeId: "home1", quantity: 2, minPriceCents: before } });
    const r = await actions().moveCopy(COPY, "box1", { minPrice: 0.4 });
    await act(r.undo);
    expect(writes()[1]).toEqual({
      name: "collection:moveCopy",
      args: { copyId: "copy1", toHomeId: "home1", quantity: 2, minPriceCents: before, undo: true },
    });
  });

  it("NEO-479: an undo of a move that changed no price sends no price key", async () => {
    calls.answers.set("collection:moveCopy", MOVE_BACK);
    const r = await actions().moveCopy(COPY, "box1");
    await act(r.undo);
    expect(writes()[1].args).not.toHaveProperty("minPriceCents");
  });

  it("placeCopy sends the row, null to take it out, and its undo goes back to the previous row", async () => {
    calls.answers.set("collection:placeCopy", { ...MOVE_BACK, from: { homeId: "home1", slot: 1, quantity: 2 } });
    const r = await actions().placeCopy(COPY, null);
    expect(writes()[0]).toEqual({ name: "collection:placeCopy", args: { copyId: "copy1", slot: null } });
    await act(r.undo);
    expect(writes()[1]).toEqual({ name: "collection:moveCopy", args: { copyId: "copy1", toHomeId: "home1", quantity: 2, slot: 1, undo: true } });
  });

  it("setTrade's undo sets the flag the server said it had", async () => {
    calls.answers.set("collection:setTrade", { previous: false });
    const r = await actions().setTrade(COPY, true);
    await act(r.undo);
    expect(writes()).toEqual([
      { name: "collection:setTrade", args: { copyId: "copy1", on: true } },
      { name: "collection:setTrade", args: { copyId: "copy1", on: false } },
    ]);
  });

  it("an edit that tries to change the home is refused before it is sent", async () => {
    await expect(actions().updateCopy(COPY, { homeId: "elsewhere" })).rejects.toThrow(/Move the card/);
    expect(writes()).toEqual([]);
  });

  it("setWant undoes to the want it replaced, or to none", async () => {
    loaded.set("collectionWants:list", [{ cardId: "card1", binderId: "b1" }]);
    calls.answers.set("collectionWants:set", { changed: true });
    const a = actions();
    const moved = await a.setWant("card1", "b2", true);
    await act(moved.undo);
    expect(writes()[1]).toEqual({ name: "collectionWants:set", args: { cardId: "card1", on: true, binderId: "b1" } });

    calls.list.length = 0;
    const fresh = await a.setWant("card9", null, true);
    await act(fresh.undo);
    expect(writes()[1]).toEqual({ name: "collectionWants:set", args: { cardId: "card9", on: false } });
  });

  it("setWant's undo does nothing when nothing changed", async () => {
    calls.answers.set("collectionWants:set", { changed: false });
    const r = await actions().setWant("card1", null, true);
    await act(r.undo);
    expect(writes()).toHaveLength(1);
  });

  it("refuses the demo's self-filling rule with words: a real rule is a smartRule (NEO-362)", async () => {
    await expect(
      actions().createContainer({ kind: "binder", name: "Rainbow", rule: { all: [] } as never }),
    ).rejects.toThrow(/Give the binder a rule from its settings instead/);
    expect(writes()).toEqual([]);
  });

  it("creates a box and the undo removes it again", async () => {
    calls.answers.set("collectionContainers:create", { containerId: "newbox" });
    const r = await actions().createContainer({ kind: "box", name: "Dime box" });
    expect(r.containerId).toBe("newbox");
    expect(writes()[0]).toEqual({ name: "collectionContainers:create", args: { kind: "box", name: "Dime box" } });
    await act(r.undo);
    expect(writes()[1]).toEqual({ name: "collectionContainers:remove", args: { containerId: "newbox" } });
  });

  it("an update's undo sends the old name, description and label back", async () => {
    const container = { id: "b1", kind: "binder" as const, name: "Old", description: "d", count: null };
    const r = await actions().updateContainer(container, { name: "New", label: null });
    await act(r.undo);
    expect(writes()[0].args).toEqual({ containerId: "b1", name: "New", label: null });
    expect(writes()[1].args).toEqual({ containerId: "b1", name: "Old", label: null });
  });

  it("delete empties the container in rounds until nothing remains, then removes it", async () => {
    const answers = [{ moved: 200, remaining: 30 }, { moved: 30, remaining: 0 }];
    let round = 0;
    calls.answers.set("collectionContainers:empty", () => answers[round++]);
    const { result } = renderHook(() => useCollectionActions(), { wrapper });
    const r = await result.current.deleteContainer({ id: "b1", kind: "binder", name: "Old", count: null });
    expect(r.moved).toBe(230);
    expect(writes().map((c) => c.name)).toEqual([
      "collectionContainers:empty",
      "collectionContainers:empty",
      "collectionContainers:remove",
    ]);
  });
});

describe("optimistic updates: an add with photos coming (NEO-431)", () => {
  const twin = {
    _id: "copy1",
    cardId: "card1",
    variantId: "base1",
    setId: "set1",
    homeId: "home1",
    quantity: 1,
    condition: "Excellent",
    acquiredOn: "2026-11-01",
    lastUpdated: 1,
  };
  const details = { quantity: 1, condition: "Excellent" as const, acquiredAt: "2026-11-01", notes: "", homeId: "home1" };

  it("draws its own row beside an identical one, where a plain add stacks", async () => {
    local.set("collection:copiesOf", { cardId: "card1" }, [twin]);
    calls.answers.set("collection:addLineItem", { copyId: "new1", merged: false });
    const a = renderHook(() => useCollectionActions(), { wrapper }).result.current;
    void a.addLineItem(CARD, details, { keepsOwnLine: true });
    const own = local.get("collection:copiesOf", { cardId: "card1" }) as (typeof twin)[];
    expect(own).toHaveLength(2);
    expect(own.find((r) => r._id === "copy1")?.quantity).toBe(1);
    expect(isOptimisticId(own.find((r) => r._id !== "copy1")!._id)).toBe(true);
    await act(async () => {});

    local.set("collection:copiesOf", { cardId: "card1" }, [twin]);
    calls.answers.set("collection:addLineItem", { copyId: "copy1", merged: true, previous: { quantity: 1 } });
    void a.addLineItem(CARD, details);
    const stacked = local.get("collection:copiesOf", { cardId: "card1" }) as (typeof twin)[];
    expect(stacked).toHaveLength(1);
    expect(stacked[0].quantity).toBe(2);
    await act(async () => {});
  });
});

describe("optimistic updates: a copy is never shown in two places", () => {
  const MAIN = "home1";
  const BOX = "box1";
  const base = (over: Record<string, unknown> = {}) => ({
    _id: "copy1",
    cardId: "card1",
    variantId: "base1",
    setId: "set1",
    homeId: MAIN,
    quantity: 3,
    acquiredOn: "2026-10-01",
    lastUpdated: 1,
    ...over,
  });
  const page = (rows: unknown[]) => ({ page: rows, isDone: true });
  const opts = { numItems: 100, cursor: null };

  /** Seeds every loaded list the move could reach: the card, the checklist at three scopes, both homes, the trade pile and the shelf. */
  function seed(rows: unknown[] = [base()], boxRows: unknown[] = []) {
    // The rows may name either kind of home; each read gets its own side's.
    const all = [...rows, ...boxRows] as { homeId: string }[];
    const inBox = all.filter((r) => r.homeId === BOX);
    const inBinders = all.filter((r) => r.homeId !== BOX);
    const inMain = all.filter((r) => r.homeId === MAIN);
    local.set("collection:copiesOf", { cardId: "card1" }, all);
    local.set("collection:copiesInVariant", { variantId: "base1", side: "collection" }, inBinders);
    local.set("collection:copiesInVariant", { variantId: "base1", side: "inventory" }, inBox);
    local.set("collection:copiesInVariant", { variantId: "base1", side: "collection", homeId: MAIN }, inMain);
    local.set("collection:copiesInVariant", { variantId: "base1", side: "inventory", homeId: BOX }, inBox);
    const done = (n: number) => ({ owned: n, total: 330, ownedAll: n, totalAll: 335 });
    local.set("collection:variantCompletion", { variantId: "base1", side: "collection" }, done(inBinders.length ? 1 : 0));
    local.set("collection:variantCompletion", { variantId: "base1", side: "inventory" }, done(inBox.length ? 1 : 0));
    local.set("collection:variantCompletion", { variantId: "base1", side: "collection", homeId: MAIN }, done(inMain.length ? 1 : 0));
    local.set("collection:variantCompletion", { variantId: "base1", side: "inventory", homeId: BOX }, done(inBox.length ? 1 : 0));
    local.set("collection:copiesInContainer", { containerId: MAIN, paginationOpts: opts }, page(inMain));
    local.set("collection:copiesInContainer", { containerId: BOX, paginationOpts: opts }, page(inBox));
    // NEO-815: an open box reads its lines through boxLines; the same write lands in both.
    local.set("collection:boxLines", { containerId: BOX, paginationOpts: opts }, page(inBox));
    local.set("collection:tradeCopies", { paginationOpts: opts }, page([]));
    local.set("collectionContainers:list", {}, [
      { _id: MAIN, kind: "binder", system: "main", name: "Main", count: { copies: 3, lines: 1 } },
      { _id: BOX, kind: "box", name: "Show box", count: { copies: inBox.length, lines: inBox.length } },
      { _id: "trade", kind: "binder", system: "trade", name: "Up for Trade", count: { copies: 0, lines: 0 } },
      { _id: "want", kind: "binder", system: "want", name: "Want List", count: { copies: 1, lines: 1 } },
    ]);
  }
  const rowsIn = (name: string, containerId: string) =>
    (local.get(name, { containerId, paginationOpts: opts }) as { page: { _id: string; quantity: number }[] }).page;
  const copiesOf = () => local.get("collection:copiesOf", { cardId: "card1" }) as { _id: string; homeId: string; quantity: number; slot?: number; upForTrade?: boolean }[];
  const count = (id: string) =>
    (local.get("collectionContainers:list", {}) as { _id: string; count: { copies: number; lines: number } }[]).find((c) => c._id === id)!.count;
  /** A checklist count on the side a home belongs to (a box reads on the inventory side); no home reads the collection's All, or the inventory's with `side`. */
  const completion = (homeId?: string, side: "collection" | "inventory" = homeId === BOX ? "inventory" : "collection") =>
    local.get("collection:variantCompletion", { variantId: "base1", side, ...(homeId ? { homeId } : {}) }) as { owned: number; ownedAll: number };
  const move = COPY_AT(MAIN);

  function COPY_AT(homeId: string): Copy {
    return { ...COPY, id: "copy1", homeId, quantity: 3, acquiredAt: "2026-10-01", notes: "", condition: undefined, costBasis: undefined };
  }
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const answer = (over: object = {}) =>
    calls.answers.set("collection:moveCopy", { copyId: "copy1", folded: false, split: false, from: { homeId: MAIN, quantity: 3 }, ...over });

  it("moves the whole line: it leaves Main's list and joins the box's in the same update", async () => {
    seed();
    answer();
    await actions().moveCopy(move, BOX);
    expect(rowsIn("collection:copiesInContainer", MAIN)).toEqual([]);
    expect(rowsIn("collection:copiesInContainer", BOX).map((r) => r._id)).toEqual(["copy1"]);
    expect(copiesOf().filter((r) => r._id === "copy1")).toHaveLength(1);
    expect(copiesOf()[0].homeId).toBe(BOX);
  });

  it("NEO-815: the open box's own page (boxLines) takes a moved line in, as copiesInContainer does", async () => {
    seed();
    answer();
    await actions().moveCopy(move, BOX);
    expect(rowsIn("collection:boxLines", BOX).map((r) => r._id)).toEqual(["copy1"]);
    expect(rowsIn("collection:boxLines", BOX)).toEqual(rowsIn("collection:copiesInContainer", BOX));
  });

  it("NEO-815: ...and lets a line go when it moves out of the box", async () => {
    seed([], [base({ homeId: BOX })]);
    expect(rowsIn("collection:boxLines", BOX).map((r) => r._id)).toEqual(["copy1"]);
    answer({ from: { homeId: BOX, quantity: 3 } });
    await actions().moveCopy({ ...COPY_AT(BOX), homeKind: "box" }, MAIN);
    expect(rowsIn("collection:boxLines", BOX)).toEqual([]);
    expect(rowsIn("collection:copiesInContainer", BOX)).toEqual([]);
  });

  it("moves the checklist's scoped lists and counts across the line: out of the collection, into the inventory", async () => {
    seed();
    answer();
    await actions().moveCopy(move, BOX);
    const list = (side: string, homeId?: string) =>
      local.get("collection:copiesInVariant", { variantId: "base1", side, ...(homeId ? { homeId } : {}) }) as unknown[];
    expect(list("collection", MAIN)).toHaveLength(0);
    expect(list("inventory", BOX)).toHaveLength(1);
    expect(list("collection")).toHaveLength(0);
    expect(list("inventory")).toHaveLength(1);
    expect(completion(MAIN).owned).toBe(0);
    expect(completion(BOX).owned).toBe(1);
    // The hard line: the card has left the collection's All and joined the inventory's.
    expect(completion()).toMatchObject({ owned: 0, ownedAll: 0 });
    expect(completion(undefined, "inventory")).toMatchObject({ owned: 1, ownedAll: 1 });
  });

  it("moves the shelf's counts: Main loses the copies and the line, the box gains them", async () => {
    seed();
    answer();
    await actions().moveCopy(move, BOX);
    expect(count(MAIN)).toEqual({ copies: 0, lines: 0 });
    expect(count(BOX)).toEqual({ copies: 3, lines: 1 });
    expect(count("want")).toEqual({ copies: 1, lines: 1 });
  });

  it("splits a quantity: the source keeps the rest in Main and a new line lands in the box", async () => {
    seed();
    answer({ copyId: "new", split: true, from: { homeId: MAIN, quantity: 2 } });
    await actions().moveCopy(move, BOX, { quantity: 2 });
    expect(rowsIn("collection:copiesInContainer", MAIN)).toEqual([expect.objectContaining({ _id: "copy1", quantity: 1 })]);
    const boxRows = rowsIn("collection:copiesInContainer", BOX);
    expect(boxRows).toHaveLength(1);
    expect(boxRows[0].quantity).toBe(2);
    expect(boxRows[0]._id).not.toBe("copy1");
    expect(count(MAIN)).toEqual({ copies: 1, lines: 1 });
    expect(count(BOX)).toEqual({ copies: 2, lines: 1 });
    // The card is still held in Main, so Main's checklist count does not drop.
    expect(completion(MAIN).owned).toBe(1);
  });

  it("folds into an identical line already in the box: one line, the quantities add", async () => {
    const twin = base({ _id: "twin", homeId: BOX, quantity: 1 });
    seed([base()], [twin]);
    answer({ copyId: "twin", folded: true });
    await actions().moveCopy(move, BOX);
    expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["twin", 4]]);
    expect(rowsIn("collection:copiesInContainer", MAIN)).toEqual([]);
    expect(rowsIn("collection:copiesInContainer", BOX)).toEqual([expect.objectContaining({ _id: "twin", quantity: 4 })]);
    expect(count(BOX)).toEqual({ copies: 4, lines: 1 });
  });

  it("does not fold into a box line that differs only by its row", async () => {
    const other = base({ _id: "other", homeId: BOX, quantity: 1, slot: 2 });
    seed([base()], [other]);
    answer();
    await actions().moveCopy(move, BOX);
    expect(copiesOf().map((r) => r._id).sort()).toEqual(["copy1", "other"]);
  });

  it("lands at the row asked for", async () => {
    seed();
    answer();
    await actions().moveCopy(move, BOX, { slot: 3 });
    expect(copiesOf()[0]).toMatchObject({ homeId: BOX, slot: 3 });
  });

  describe("the move's own price (NEO-479)", () => {
    const rawIn = (homeId: string) => rowsIn("collection:copiesInContainer", homeId) as { _id: string; quantity: number; minPriceCents?: number }[];

    it("lands the cards in the box at the price typed, in cents", async () => {
      seed();
      answer();
      await actions().moveCopy(move, BOX, { minPrice: 0.4 });
      expect(rawIn(BOX)[0]).toMatchObject({ _id: "copy1", minPriceCents: 40 });
    });

    it("a priced split prices only the part in the box; the remainder stays unpriced", async () => {
      seed();
      answer({ copyId: "new", split: true, from: { homeId: MAIN, quantity: 2 } });
      await actions().moveCopy(move, BOX, { quantity: 2, minPrice: 1.5 });
      expect(rawIn(BOX)[0]).toMatchObject({ quantity: 2, minPriceCents: 150 });
      expect(rawIn(MAIN)[0]).toMatchObject({ _id: "copy1", quantity: 1 });
      expect(rawIn(MAIN)[0]).not.toHaveProperty("minPriceCents");
    });

    it("folds only into a box twin at the same price", async () => {
      const same = base({ _id: "twin", homeId: BOX, quantity: 1, minPriceCents: 150 });
      seed([base()], [same]);
      answer({ copyId: "twin", folded: true });
      await actions().moveCopy(move, BOX, { minPrice: 1.5 });
      expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["twin", 4]]);
    });

    it("does not fold into a box twin at another price, or with none", async () => {
      for (const twinPrice of [{ minPriceCents: 99 }, {}]) {
        local.clear();
        seed([base()], [base({ _id: "twin", homeId: BOX, quantity: 1, ...twinPrice })]);
        answer();
        await actions().moveCopy(move, BOX, { minPrice: 1.5 });
        expect(copiesOf().map((r) => r._id).sort()).toEqual(["copy1", "twin"]);
      }
    });

    it("a card with its own price keeps it into a box when none is typed", async () => {
      seed([base({ minPriceCents: 200 })]);
      answer();
      await actions().moveCopy({ ...move, minPrice: 2 }, BOX);
      expect(rawIn(BOX)[0]).toMatchObject({ minPriceCents: 200 });
    });

    it("taking a priced box line off sale lands it in the binder with no price (Branch B)", async () => {
      seed([], [base({ homeId: BOX, minPriceCents: 150 })]);
      answer({ from: { homeId: BOX, quantity: 3, minPriceCents: 150 } });
      await actions().moveCopy({ ...COPY_AT(BOX), homeKind: "box", minPrice: 1.5 }, MAIN);
      expect(rawIn(MAIN)[0]).toMatchObject({ _id: "copy1" });
      expect(rawIn(MAIN)[0]).not.toHaveProperty("minPriceCents");
    });

    it("the undo of taking off sale puts the price back on the row it sends", async () => {
      seed([], [base({ homeId: BOX, minPriceCents: 150 })]);
      answer({ from: { homeId: BOX, quantity: 3, minPriceCents: 150 } });
      const r = await actions().moveCopy({ ...COPY_AT(BOX), homeKind: "box", minPrice: 1.5 }, MAIN);
      answer({ from: { homeId: MAIN, quantity: 3 } });
      await act(r.undo);
      expect(calls.list.at(-1)).toEqual({
        name: "collection:moveCopy",
        args: { copyId: "copy1", toHomeId: BOX, quantity: 3, minPriceCents: 150, undo: true },
      });
      expect(rawIn(BOX)[0]).toMatchObject({ _id: "copy1", minPriceCents: 150 });
    });

    it("an undo that restores 'no price' lands the row without one", async () => {
      seed();
      answer({ from: { homeId: MAIN, quantity: 3, minPriceCents: null } });
      const r = await actions().moveCopy(move, BOX, { minPrice: 0.4 });
      answer({ from: { homeId: BOX, quantity: 3 } });
      await act(r.undo);
      expect(calls.list.at(-1)?.args).toMatchObject({ toHomeId: MAIN, minPriceCents: null });
      expect(rawIn(MAIN)[0]).toMatchObject({ _id: "copy1" });
      expect(rawIn(MAIN)[0]).not.toHaveProperty("minPriceCents");
    });
  });

  it("placeCopy re-rows the line in its own home and clears the row with null", async () => {
    seed([base({ homeId: BOX, slot: 1 })]);
    calls.answers.set("collection:placeCopy", { copyId: "copy1", folded: false, split: false, from: { homeId: BOX, slot: 1, quantity: 3 } });
    await actions().placeCopy({ ...move, homeId: BOX, slot: 1 }, 4);
    expect(copiesOf()[0]).toMatchObject({ homeId: BOX, slot: 4 });
    await actions().placeCopy({ ...move, homeId: BOX, slot: 4 }, null);
    expect(copiesOf()[0]).not.toHaveProperty("slot");
  });

  it("rolls the whole move back when the server refuses it, restoring every list", async () => {
    seed();
    const before = local.snapshot();
    local.failures.set("collection:moveCopy", "That pocket already holds a card.");
    await expect(actions().moveCopy(move, BOX)).rejects.toThrow(/pocket already holds/);
    expect([...local.data.entries()]).toEqual([...before.entries()]);
    expect(rowsIn("collection:copiesInContainer", MAIN).map((r) => r._id)).toEqual(["copy1"]);
    expect(rowsIn("collection:copiesInContainer", BOX)).toEqual([]);
    expect(count(MAIN)).toEqual({ copies: 3, lines: 1 });
  });

  it("a move the listing gate refuses rolls every list back and rejects with the gate's own words", async () => {
    seed();
    const before = local.snapshot();
    local.failures.set("collection:moveCopy", GATE);
    const refused = await actions().moveCopy(move, BOX).then(
      () => null,
      (e: unknown) => e,
    );
    expect(writeErrorMessage(refused)).toBe(GATE.message);
    expect(refused).toMatchObject({ data: { code: "LISTING_NEEDS_DETAILS" } });
    expect([...local.data.entries()]).toEqual([...before.entries()]);
    expect(rowsIn("collection:copiesInContainer", MAIN).map((r) => r._id)).toEqual(["copy1"]);
    expect(rowsIn("collection:copiesInContainer", BOX)).toEqual([]);
    expect(count(BOX)).toEqual({ copies: 0, lines: 0 });
  });

  it("the undo of a removal into a listed box that the gate refuses rejects with the gate's words, and the restore is rolled back", async () => {
    seed([], [base({ homeId: BOX, quantity: 1 })]);
    const removed = { cardId: "card1", details: { quantity: 1, homeId: BOX } };
    calls.answers.set("collection:removeCopy", { removed });
    const r = await actions().removeCopy({ ...COPY_AT(BOX), quantity: 1, homeKind: "box" });
    local.failures.set("collection:restoreCopy", GATE);
    const before = local.snapshot();
    const refused = await r.undo().then(
      () => null,
      (e: unknown) => e,
    );
    expect(writeErrorMessage(refused)).toBe(GATE.message);
    expect([...local.data.entries()]).toEqual([...before.entries()]);
  });

  it("the restoreCopy action, refused by the gate, rejects with its words and draws nothing", async () => {
    seed([], []);
    const before = local.snapshot();
    local.failures.set("collection:restoreCopy", GATE);
    const refused = await actions().restoreCopy({ ...COPY_AT(BOX), quantity: 1, homeKind: "box" }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(writeErrorMessage(refused)).toBe(GATE.message);
    expect([...local.data.entries()]).toEqual([...before.entries()]);
    expect(rowsIn("collection:copiesInContainer", BOX)).toEqual([]);
  });

  it("setTrade flags the line without moving it: it joins the trade pile and stays in its home", async () => {
    seed();
    calls.answers.set("collection:setTrade", { previous: false });
    await actions().setTrade(move, true);
    expect(rowsIn("collection:copiesInContainer", MAIN).map((r) => r._id)).toEqual(["copy1"]);
    expect((local.get("collection:tradeCopies", { paginationOpts: opts }) as { page: { _id: string }[] }).page.map((r) => r._id)).toEqual(["copy1"]);
    expect(copiesOf()[0]).toMatchObject({ homeId: MAIN, upForTrade: true });
    expect(count("trade")).toEqual({ copies: 3, lines: 1 });
    expect(count(MAIN)).toEqual({ copies: 3, lines: 1 });
  });

  it("flagging a box's line puts it on the trade pile and its spine count, and it stays in the box (trade spans both)", async () => {
    seed([], [base({ homeId: BOX, quantity: 1 })]);
    calls.answers.set("collection:setTrade", { previous: false });
    await actions().setTrade({ ...COPY_AT(BOX), quantity: 1, homeKind: "box" }, true);
    expect((local.get("collection:tradeCopies", { paginationOpts: opts }) as { page: { _id: string }[] }).page.map((r) => r._id)).toEqual(["copy1"]);
    expect(rowsIn("collection:copiesInContainer", BOX).map((r) => r._id)).toEqual(["copy1"]);
    expect(count("trade")).toEqual({ copies: 1, lines: 1 });
    expect(count(BOX)).toEqual({ copies: 1, lines: 1 });
  });

  it("unflagging takes the line off the trade pile", async () => {
    seed([base({ upForTrade: true })]);
    local.set("collection:tradeCopies", { paginationOpts: opts }, page([base({ upForTrade: true })]));
    calls.answers.set("collection:setTrade", { previous: true });
    await actions().setTrade({ ...move, upForTrade: true }, false);
    expect((local.get("collection:tradeCopies", { paginationOpts: opts }) as { page: unknown[] }).page).toEqual([]);
    expect(copiesOf()[0]).not.toHaveProperty("upForTrade");
  });

  it("rolls a trade flag back when the write fails", async () => {
    seed();
    const before = local.snapshot();
    local.failures.set("collection:setTrade", "Not now.");
    await expect(actions().setTrade(move, true)).rejects.toThrow("Not now.");
    expect([...local.data.entries()]).toEqual([...before.entries()]);
  });

  it("a new Have lands in the scoped box's list and the checklist count; a failed one is rolled back", async () => {
    seed([], []);
    local.set("collection:copiesOf", { cardId: "card1" }, []);
    calls.answers.set("collection:addHave", { copyId: "n", merged: false });
    await actions().addHave(CARD, BOX);
    expect(rowsIn("collection:copiesInContainer", BOX)).toHaveLength(1);
    expect(completion(BOX).owned).toBe(1);
    expect(count(BOX)).toEqual({ copies: 1, lines: 1 });

    const after = local.snapshot();
    local.failures.set("collection:addHave", "Nope");
    await expect(actions().addHave({ ...CARD, id: "card1" }, BOX)).rejects.toThrow("Nope");
    expect([...local.data.entries()]).toEqual([...after.entries()]);
  });

  it("a removal drops the line from every list and the shelf count", async () => {
    seed();
    calls.answers.set("collection:removeCopy", { removed: { cardId: "card1", details: { quantity: 3, homeId: MAIN } } });
    await actions().removeCopy(move);
    expect(rowsIn("collection:copiesInContainer", MAIN)).toEqual([]);
    expect(count(MAIN)).toEqual({ copies: 0, lines: 0 });
    expect(completion().owned).toBe(0);
  });

  it("a want moves the Want List count, and a removed container leaves the shelf", async () => {
    local.set("collectionWants:list", {}, [{ cardId: "card1" }]);
    local.set("collectionContainers:list", {}, [
      { _id: "want", kind: "binder", system: "want", name: "Want List", count: { copies: 1, lines: 1 } },
      { _id: "b1", kind: "binder", name: "Old", count: { copies: 0, lines: 0 } },
    ]);
    calls.answers.set("collectionWants:set", { changed: true });
    await actions().setWant("card2", null, true);
    expect((local.get("collectionWants:list", {}) as unknown[]).length).toBe(2);
    expect(count("want")).toEqual({ copies: 2, lines: 2 });
    calls.answers.set("collectionContainers:empty", { moved: 0, remaining: 0 });
    await actions().deleteContainer({ id: "b1", kind: "binder", name: "Old", count: null });
    expect((local.get("collectionContainers:list", {}) as { _id: string }[]).map((c) => c._id)).toEqual(["want"]);
  });

  it("renames a container on the shelf at once", async () => {
    local.set("collectionContainers:list", {}, [{ _id: "b1", kind: "binder", name: "Old", count: { copies: 0, lines: 0 } }]);
    await actions().updateContainer({ id: "b1", kind: "binder", name: "Old", count: null }, { name: " New " });
    expect((local.get("collectionContainers:list", {}) as { name: string }[])[0].name).toBe("New");
  });
});

describe("reads carry the side they serve (NEO-364)", () => {
  const scoped = (scope: string) =>
    ({ children }: { children: ReactNode }) => (
      <ConvexCollectionProvider>
        <ScopeProvider value={scope}>{children}</ScopeProvider>
      </ConvexCollectionProvider>
    );

  it("asks the inventory side of a checklist when told to, scoped to a box", () => {
    renderHook(() => ({ a: useCopiesInVariant("v1", "inventory"), b: useVariantCompletion("v1", "inventory") }), { wrapper: scoped("box1") });
    expect(queried).toContainEqual({ name: "collection:copiesInVariant", args: { variantId: "v1", side: "inventory", homeId: "box1" } });
    expect(queried).toContainEqual({ name: "collection:variantCompletion", args: { variantId: "v1", side: "inventory", homeId: "box1" } });
  });

  it("asks a whole set's completion with its side", () => {
    renderHook(() => ({ a: useSetCompletion("set1", "inventory"), b: useSetCompletion("set1") }), { wrapper });
    const asked = queried.filter((q) => q.name === "collection:setCompletion").map((q) => q.args);
    expect(asked).toContainEqual({ setId: "set1", side: "inventory" });
    expect(asked).toContainEqual({ setId: "set1", side: "collection" });
  });

  it("keeps the other side's optimistic rows out of a read: a box row never lists under the collection", () => {
    loaded.set("collectionContainers:list", [
      { _id: "m", kind: "binder", system: "main", name: "Main", count: { copies: 1, lines: 1 } },
      { _id: "box", kind: "box", name: "Show box", count: { copies: 1, lines: 1 } },
    ]);
    const mixed = [
      { _id: "a", cardId: "card1", variantId: "v1", setId: "s", homeId: "m", quantity: 1, lastUpdated: 1 },
      { _id: "b", cardId: "card1", variantId: "v1", setId: "s", homeId: "box", quantity: 1, lastUpdated: 1 },
    ];
    loaded.set("collection:copiesInVariant", mixed);
    const { result } = renderHook(
      () => ({ col: useCopiesInVariant("v1", "collection"), inv: useCopiesInVariant("v1", "inventory") }),
      { wrapper },
    );
    expect(result.current.col!.map((c) => c.id)).toEqual(["a"]);
    expect(result.current.inv!.map((c) => c.id)).toEqual(["b"]);
  });
});

describe("the Inventory list and quick counts (NEO-364)", () => {
  const BOX = "box1";
  const UNSORTED = "unsorted";
  const SHELF = [
    { _id: "main", kind: "binder", system: "main", name: "Main", count: { copies: 0, lines: 0 } },
    { _id: UNSORTED, kind: "box", system: "unsorted", name: "Unsorted", count: { copies: 0, lines: 0 } },
    { _id: BOX, kind: "box", name: "Show box", count: { copies: 0, lines: 0 } },
    { _id: "trade", kind: "binder", system: "trade", name: "Up for Trade", count: { copies: 0, lines: 0 } },
  ];
  const SET = { _id: "set1", name: "Topps Chrome", season: "2024", sport: node("sp", "Baseball"), year: node("y", "2024"), manufacturer: node("b", "Topps") };
  const VARIANT = { _id: "base1", level: "variantType", name: "Base", kind: "base", variantType: node("base1", "Base"), insert: null, parallel: null, cardCount: 335, baseCardCount: 330 };
  const catalogCard = (id: string) => ({
    _id: id, cardNumber: id.slice(1), cardName: "", sortOrder: Number(id.slice(1)), variantId: "base1", features: [], players: [], teams: [], set: SET, variant: VARIANT,
  });
  const item = (cardId: string, over: object = {}) => ({
    cardId, quantity: 2, lines: 1, graded: false, gradedQuantity: 0, upForTrade: false, lastUpdated: 100, boxes: [{ boxId: UNSORTED, quantity: 2, gradedQuantity: 0 }], ...over,
  });
  const hydrate = () => {
    loaded.set("collectionCatalog:cards", ({ cardIds }: { cardIds: string[] }) => cardIds.map((id) => (id === "gone" ? null : catalogCard(id))));
    // NEO-361: what the catalog doesn't hold is asked of the collector's own cards; none here.
    loaded.set("collectionRequests:privateCards", ({ ids }: { ids: string[] }) => ids.map(() => null));
  };
  const row = (id: string, homeId: string, over: Record<string, unknown> = {}) => ({
    _id: id, cardId: "k1", variantId: "base1", setId: "set1", homeId, quantity: 1, acquiredOn: "2026-10-01", lastUpdated: 1, ...over,
  });

  describe("useInventoryCards", () => {
    it("reads every box at once and hydrates the cards, newest first, with the boxes each sits in", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", { items: [item("k2"), item("k1", { upForTrade: true, graded: true, gradedQuantity: 1, boxes: [{ boxId: UNSORTED, quantity: 2, gradedQuantity: 1 }] })], goneCardIds: [], truncated: false });
      hydrate();
      const { result } = renderHook(() => useInventoryCards(), { wrapper });
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k2", "k1"]);
      expect(result.current!.items[1]).toMatchObject({ quantity: 2, lines: 1, graded: true, gradedQuantity: 1, upForTrade: true, boxes: [{ boxId: UNSORTED, quantity: 2, gradedQuantity: 1 }] });
      expect(result.current).toMatchObject({ goneCardIds: [], truncated: false });
      expect(queried.filter((q) => q.name === "collectionInventory:inventoryCards").map((q) => q.args)).toContainEqual({});
    });

    it("passes on the server's truncation and a card that left the catalog", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", { items: [item("k1"), item("gone")], goneCardIds: [], truncated: true });
      hydrate();
      const { result } = renderHook(() => useInventoryCards(), { wrapper });
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k1"]);
      expect(result.current).toMatchObject({ goneCardIds: ["gone"], truncated: true });
    });

    it("stops at the limit and says there is more", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", { items: [item("k1"), item("k2"), item("k3")], goneCardIds: [], truncated: false });
      hydrate();
      const { result } = renderHook(() => useInventoryCards({ limit: 2 }), { wrapper });
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k1", "k2"]);
      expect(result.current!.truncated).toBe(true);
    });

    it("narrowed to one box, skips the all-boxes read and lists that box's lines, one item per card", () => {
      loaded.set("collectionContainers:list", SHELF);
      paged.pages.set("collection:copiesInContainer", [[row("a", BOX, { quantity: 2 }), row("b", BOX, { notes: "x", quantity: 1, lastUpdated: 5 }), row("c", BOX, { cardId: "k2" })]]);
      hydrate();
      const { result } = renderHook(() => useInventoryCards({ boxId: BOX }), { wrapper });
      expect(result.current!.items.map((i) => [i.card.id, i.quantity, i.lines])).toEqual([["k1", 3, 2], ["k2", 1, 1]]);
      expect(result.current!.items[0].boxes).toEqual([{ boxId: BOX, quantity: 3, gradedQuantity: 0 }]);
      expect(queried.filter((q) => q.name === "collectionInventory:inventoryCards").every((q) => q.args === "skip")).toBe(true);
    });

    it("NEO-794: `matching` asks the server for just those cards (newest touched first, cut at the limit), never the box walk", () => {
      loaded.set("collectionContainers:list", SHELF);
      const asked: unknown[] = [];
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[] }) => {
        asked.push(args);
        return { items: (args.cardIds ?? []).map((id) => item(id)), goneCardIds: [], truncated: false };
      });
      hydrate();
      const all = renderHook(() => useInventoryCards({ limit: 5, matching: new Set(["k3", "k1"]) }), { wrapper });
      expect(all.result.current!.items.map((i) => i.card.id)).toEqual(["k3", "k1"]);
      expect(all.result.current!.truncated).toBe(false);
      expect(asked).toEqual([{ cardIds: ["k3", "k1"] }]);
      // Only the first `limit` ids are asked for, and the list says there are more.
      asked.length = 0;
      const cut = renderHook(() => useInventoryCards({ limit: 1, matching: new Set(["k3", "k1"]) }), { wrapper });
      expect(cut.result.current!.items.map((i) => i.card.id)).toEqual(["k3"]);
      expect(cut.result.current!.truncated).toBe(true);
      expect(asked).toEqual([{ cardIds: ["k3"] }]);
      // The all-boxes walk is not read while a filter is on.
      expect(queried.filter((q) => q.name === "collectionInventory:inventoryCards").every((q) => q.args === "skip")).toBe(true);
    });

    it("NEO-794: `matching` over one box asks for those cards in that box, and reads no box page", () => {
      loaded.set("collectionContainers:list", SHELF);
      paged.pages.set("collection:copiesInContainer", [[row("a", BOX, { cardId: "k1" })]]);
      const asked: unknown[] = [];
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[] }) => {
        asked.push(args);
        return { items: (args.cardIds ?? []).map((id) => item(id)), goneCardIds: [], truncated: false };
      });
      hydrate();
      const { result } = renderHook(() => useInventoryCards({ boxId: BOX, limit: 1, matching: new Set(["k3"]) }), { wrapper });
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k3"]);
      expect(result.current!.truncated).toBe(false);
      expect(asked).toEqual([{ cardIds: ["k3"], boxId: BOX }]);
      expect(queried.filter((q) => q.name === "collection:copiesInContainer").every((q) => q.args === "skip")).toBe(true);
    });

    it("NEO-794: more matches than one call takes are asked in calls of 200 ids and listed together, newest first", () => {
      loaded.set("collectionContainers:list", SHELF);
      const asked: number[] = [];
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[] }) => {
        asked.push(args.cardIds?.length ?? 0);
        return { items: (args.cardIds ?? []).map((id) => item(id, { lastUpdated: Number(id.slice(1)) })), goneCardIds: [], truncated: false };
      });
      hydrate();
      const ids = Array.from({ length: 450 }, (_, i) => `k${i + 1}`);
      const { result } = renderHook(() => useInventoryCards({ limit: 450, matching: new Set(ids) }), { wrapper });
      expect(asked).toEqual([200, 200, 50]);
      expect(result.current!.items).toHaveLength(450);
      expect(result.current!.items[0].card.id).toBe("k450");
      expect(result.current!.truncated).toBe(false);
    });

    it("NEO-794: `matching` over one box asks for every match, so a box match past the first `limit` overall is listed", () => {
      loaded.set("collectionContainers:list", SHELF);
      const asked: number[] = [];
      // Only k250 (the 250th match overall) sits in the box.
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[]; boxId?: string }) => {
        asked.push(args.cardIds?.length ?? 0);
        return { items: (args.cardIds ?? []).filter((id) => id === "k250").map((id) => item(id)), goneCardIds: [], truncated: false };
      });
      hydrate();
      const ids = Array.from({ length: 300 }, (_, i) => `k${i + 1}`);
      const { result } = renderHook(() => useInventoryCards({ boxId: BOX, limit: 200, matching: new Set(ids) }), { wrapper });
      expect(asked).toEqual([200, 100]);
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k250"]);
      expect(result.current!.truncated).toBe(false);
    });

    it("NEO-794: a box's matches are cut at `limit` after the merge, and say there are more", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[] }) => ({
        items: (args.cardIds ?? []).filter((id) => id === "k250" || id === "k260").map((id) => item(id, { lastUpdated: Number(id.slice(1)) })),
        goneCardIds: [],
        truncated: false,
      }));
      hydrate();
      const ids = Array.from({ length: 300 }, (_, i) => `k${i + 1}`);
      const { result } = renderHook(() => useInventoryCards({ boxId: BOX, limit: 1, matching: new Set(ids) }), { wrapper });
      expect(result.current!.items.map((i) => i.card.id)).toEqual(["k260"]);
      expect(result.current!.truncated).toBe(true);
    });

    it("NEO-794: a server that stopped at its line budget makes the list truncated", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", (args: { cardIds?: string[] }) => ({
        items: (args.cardIds ?? []).map((id) => item(id)),
        goneCardIds: [],
        truncated: true,
      }));
      hydrate();
      const all = renderHook(() => useInventoryCards({ limit: 5, matching: new Set(["k1", "k2"]) }), { wrapper });
      expect(all.result.current!.truncated).toBe(true);
      const boxed = renderHook(() => useInventoryCards({ boxId: BOX, limit: 5, matching: new Set(["k1", "k2"]) }), { wrapper });
      expect(boxed.result.current!.truncated).toBe(true);
    });

    it("NEO-794: an empty `matching` lists nothing and asks for nothing", () => {
      loaded.set("collectionContainers:list", SHELF);
      loaded.set("collectionInventory:inventoryCards", () => {
        throw new Error("asked");
      });
      hydrate();
      const { result } = renderHook(() => useInventoryCards({ matching: new Set() }), { wrapper });
      expect(result.current).toMatchObject({ items: [], truncated: false });
    });

    it("lists nothing for a binder picked as the box, and waits for the shelf before deciding", () => {
      paged.pages.set("collection:copiesInContainer", [[row("a", "main")]]);
      hydrate();
      const waiting = renderHook(() => useInventoryCards({ boxId: "main" }), { wrapper });
      expect(waiting.result.current).toBeUndefined();
      loaded.set("collectionContainers:list", SHELF);
      const { result } = renderHook(() => useInventoryCards({ boxId: "main" }), { wrapper });
      expect(result.current).toEqual({ items: [], goneCardIds: [], truncated: false });
    });
  });

  describe("setBoxQuantity", () => {
    const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
    const writes = () => calls.list.filter((c) => c.name.startsWith("collectionInventory:"));
    const BOX_C = { id: BOX, kind: "box" as const, name: "Show box", count: null };
    const result = (steps: unknown[], before = 0, after = 2) => ({ before, after, inverse: { cardId: "card1", boxId: BOX, steps } });

    it("sends the card, the box, the count and today's date, and hands back before and after", async () => {
      calls.answers.set("collectionInventory:setBoxQuantity", result([{ op: "remove", copyId: "n", quantity: 2 }]));
      const r = await actions().setBoxQuantity(CARD, BOX_C, 2);
      expect(r).toMatchObject({ before: 0, after: 2 });
      expect(writes()).toEqual([
        { name: "collectionInventory:setBoxQuantity", args: { cardId: "card1", boxId: BOX, quantity: 2, acquiredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) } },
      ]);
    });

    it("undo sends the server's inverse, once", async () => {
      const steps = [{ op: "remove", copyId: "n", quantity: 2 }];
      calls.answers.set("collectionInventory:setBoxQuantity", result(steps));
      calls.answers.set("collectionInventory:undoBoxQuantity", result([{ op: "restore", quantity: 2 }], 2, 0));
      const r = await actions().setBoxQuantity(CARD, BOX_C, 2);
      await act(r.undo);
      expect(writes()[1]).toEqual({ name: "collectionInventory:undoBoxQuantity", args: { inverse: { cardId: "card1", boxId: BOX, steps } } });
    });

    it("a write that changed nothing has nothing to undo", async () => {
      calls.answers.set("collectionInventory:setBoxQuantity", result([], 2, 2));
      const r = await actions().setBoxQuantity(CARD, BOX_C, 2);
      await act(r.undo);
      expect(writes()).toHaveLength(1);
    });

    it("says photos went only when the inverse puts some back", async () => {
      calls.answers.set("collectionInventory:setBoxQuantity", result([{ op: "restore", quantity: 2, photoIds: ["ph1"] }], 2, 0));
      expect((await actions().setBoxQuantity(CARD, BOX_C, 0)).tookPhotos).toBe(true);
      calls.answers.set("collectionInventory:setBoxQuantity", result([{ op: "restore", quantity: 2 }], 2, 0));
      expect((await actions().setBoxQuantity(CARD, BOX_C, 0)).tookPhotos).toBe(false);
    });

    it("refuses a binder, a fraction, a negative and a count past the cap before anything is sent", async () => {
      const a = actions();
      await expect(a.setBoxQuantity(CARD, { ...BOX_C, kind: "binder" }, 1)).rejects.toThrow(/box/i);
      await expect(a.setBoxQuantity(CARD, BOX_C, 1.5)).rejects.toThrow(/whole number/);
      await expect(a.setBoxQuantity(CARD, BOX_C, -1)).rejects.toThrow(/whole number/);
      await expect(a.setBoxQuantity(CARD, BOX_C, 1000)).rejects.toThrow(/whole number/);
      expect(writes()).toEqual([]);
    });

    it("rolls the drawn count back when the server refuses it", async () => {
      loaded.set("collectionContainers:list", SHELF);
      local.set("collectionContainers:list", {}, SHELF);
      local.set("collection:copiesOf", { cardId: "card1" }, []);
      local.failures.set("collectionInventory:setBoxQuantity", "Nope");
      const before = local.snapshot();
      await expect(actions().setBoxQuantity(CARD, BOX_C, 2)).rejects.toThrow("Nope");
      expect([...local.data.entries()]).toEqual([...before.entries()]);
    });

    it("an undo the listing gate refuses reaches the caller with the gate's own words, and the drawn undo rolls back", async () => {
      loaded.set("collectionContainers:list", SHELF);
      local.set("collectionContainers:list", {}, SHELF);
      local.set("collection:copiesOf", { cardId: "card1" }, []);
      calls.answers.set("collectionInventory:setBoxQuantity", result([{ op: "restore", quantity: 2 }], 0, 2));
      const r = await actions().setBoxQuantity(CARD, BOX_C, 2);
      local.failures.set("collectionInventory:undoBoxQuantity", GATE);
      const before = local.snapshot();
      const refused = await r.undo().then(
        () => null,
        (e: unknown) => e,
      );
      expect(writeErrorMessage(refused)).toBe(GATE.message);
      expect(refused).toMatchObject({ data: { code: "LISTING_NEEDS_DETAILS" } });
      expect([...local.data.entries()]).toEqual([...before.entries()]);
    });
  });

  describe("drawing a quick count ahead of the server", () => {
    const PLACE = { variantId: "base1", setId: "set1", isVariation: false };
    const opts = { numItems: 100, cursor: null };
    let drawn = 0;
    /** The mock mutation's local store, as a bare object the helpers can be handed. */
    const store = async () => {
      const { getFunctionName } = await import("convex/server");
      return {
        getQuery: (q: never, a: unknown) => local.get(getFunctionName(q), a),
        getAllQueries: (q: never) => local.all(getFunctionName(q)).map(({ args, value }) => ({ args, value })),
        setQuery: (q: never, a: unknown, v: unknown) => local.set(getFunctionName(q), a, v),
      } as never;
    };
    const seed = (rows: unknown[], inventory: unknown[] = []) => {
      local.set("collectionContainers:list", {}, SHELF);
      local.set("collection:copiesOf", { cardId: "k1" }, rows);
      local.set("collection:copiesInContainer", { containerId: UNSORTED, paginationOpts: opts }, { page: rows.filter((r) => (r as { homeId: string }).homeId === UNSORTED), isDone: true });
      local.set("collection:copiesInVariant", { variantId: "base1", side: "inventory" }, rows.filter((r) => (r as { homeId: string }).homeId === UNSORTED));
      local.set("collection:copiesInVariant", { variantId: "base1", side: "collection" }, []);
      local.set("collectionInventory:inventoryCards", {}, { items: inventory, goneCardIds: [], truncated: false });
    };
    const copiesOf = () => local.get("collection:copiesOf", { cardId: "k1" }) as { _id: string; quantity: number; homeId: string; acquiredOn?: string }[];
    const inventory = () => (local.get("collectionInventory:inventoryCards", {}) as { items: { cardId: string; quantity: number; lines: number; boxes: unknown[] }[] }).items;
    const shelfCount = (id: string) => (local.get("collectionContainers:list", {}) as { _id: string; count: unknown }[]).find((c) => c._id === id)!.count;
    const draw = () => `drawn${(drawn += 1)}` as never;
    beforeEach(() => {
      drawn = 0;
      vi.spyOn(Date, "now").mockReturnValue(5000);
    });
    afterEach(() => vi.restoreAllMocks());

    it("a raise from nothing draws one line into the box: its list, the inventory side's checklist, the Inventory list and the spine", async () => {
      seed([]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
      expect(copiesOf()).toEqual([expect.objectContaining({ _id: "drawn1", homeId: UNSORTED, quantity: 3, acquiredOn: "2026-10-25" })]);
      expect((local.get("collection:copiesInContainer", { containerId: UNSORTED, paginationOpts: opts }) as { page: unknown[] }).page).toHaveLength(1);
      expect(local.get("collection:copiesInVariant", { variantId: "base1", side: "inventory" })).toHaveLength(1);
      expect(local.get("collection:copiesInVariant", { variantId: "base1", side: "collection" })).toHaveLength(0);
      expect(inventory()).toEqual([expect.objectContaining({ cardId: "k1", quantity: 3, lines: 1, gradedQuantity: 0, boxes: [{ boxId: UNSORTED, quantity: 3, gradedQuantity: 0 }] })]);
      expect(shelfCount(UNSORTED)).toEqual({ copies: 3, lines: 1 });
      expect(shelfCount("main")).toEqual({ copies: 0, lines: 0 });
    });

    it("a raise folds into today's plain line instead of drawing another", async () => {
      // NEO-380: a quick count writes the default condition, so today's line holds it.
      seed([row("a", UNSORTED, { quantity: 1, condition: "Excellent", acquiredOn: "2026-10-25" })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 4, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["a", 4]]);
      expect(drawn).toBe(0);
    });

    it("a raise draws in the collector's default condition; a line with none (before NEO-380) counts but is not folded into", async () => {
      local.set("userProfile:getDefaultCondition", {}, "Near Mint");
      seed([row("legacy", UNSORTED, { quantity: 1, acquiredOn: "2026-10-25" }), row("ex", UNSORTED, { quantity: 1, condition: "Excellent" })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.quantity, r.condition]).sort()).toEqual([
        ["drawn1", 2, "Near Mint"],
        ["ex", 1, "Excellent"],
        ["legacy", 1, undefined],
      ]);
    });

    it("a raise past an older line draws a new line for the difference", async () => {
      seed([row("a", UNSORTED, { quantity: 1, acquiredOn: "2026-10-01" })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 4, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.quantity]).sort()).toEqual([["a", 1], ["drawn1", 3]]);
    });

    it("a lowering takes from the newest line first and drops a line that reaches 0", async () => {
      seed([row("old", UNSORTED, { quantity: 2, lastUpdated: 1 }), row("new", UNSORTED, { quantity: 1, lastUpdated: 9 })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 2, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["old", 2]]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["old", 1]]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 0, "2026-10-25", PLACE, draw);
      expect(copiesOf()).toEqual([]);
      expect(shelfCount(UNSORTED)).toEqual({ copies: 0, lines: 0 });
    });

    it("counts and touches only plain lines: a graded line, a noted line and a line up for trade stay", async () => {
      const keep = [
        row("slab", UNSORTED, { quantity: 1, grading: { grader: "PSA", grade: "9" } }),
        row("noted", UNSORTED, { quantity: 1, notes: "ding" }),
        row("trade", UNSORTED, { quantity: 1, upForTrade: true }),
      ];
      seed([...keep, row("plain", UNSORTED, { quantity: 2 })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 0, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => r._id).sort()).toEqual(["noted", "slab", "trade"]);
    });

    describe("a line with photos (NEO-431)", () => {
      const photo = (id: string, over: object = {}) => row(id, UNSORTED, { quantity: 1, condition: "Excellent", hasPhotos: true, ...over });
      const lines = () => copiesOf().map((r) => [r._id, r.quantity]).sort();

      it("with only a photo line in the box, a raise stacks onto it and keeps its photos", async () => {
        seed([photo("p", { acquiredOn: "2026-10-01" })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(copiesOf()).toEqual([expect.objectContaining({ _id: "p", quantity: 3, hasPhotos: true, acquiredOn: "2026-10-01" })]);
        expect(drawn).toBe(0);
      });

      it("with two photo lines and nothing else, a raise stacks onto the newest", async () => {
        seed([photo("old", { lastUpdated: 1 }), photo("new", { lastUpdated: 9 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["new", 2], ["old", 1]]);
      });

      it("with a line without photos, a raise folds there and the photo line stays as it was", async () => {
        seed([photo("p"), row("bare", UNSORTED, { quantity: 1, condition: "Excellent", acquiredOn: "2026-10-25" })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 4, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["bare", 3], ["p", 1]]);
      });

      it("with an older line without photos, a raise draws today's line, never onto the photo line", async () => {
        seed([photo("p", { acquiredOn: "2026-10-25" }), row("bare", UNSORTED, { quantity: 1, acquiredOn: "2026-10-01" })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["bare", 1], ["drawn1", 1], ["p", 1]]);
      });

      it("a photo line beside a graded or noted line still takes the raise: only plain lines decide", async () => {
        seed([photo("p"), row("noted", UNSORTED, { quantity: 1, notes: "ding" })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 2, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["noted", 1], ["p", 2]]);
      });

      it("a lowering takes the lines without photos first, even when the photo line is newer", async () => {
        seed([row("bare", UNSORTED, { quantity: 2, lastUpdated: 1 }), photo("p", { quantity: 2, lastUpdated: 9 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["bare", 1], ["p", 2]]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 2, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["p", 2]]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
        expect(copiesOf()).toEqual([expect.objectContaining({ _id: "p", quantity: 1, hasPhotos: true })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 0, "2026-10-25", PLACE, draw);
        expect(copiesOf()).toEqual([]);
      });

      it("a lowering takes newest first within each group", async () => {
        seed([photo("p-old", { lastUpdated: 1 }), photo("p-new", { lastUpdated: 2 }), row("b-old", UNSORTED, { quantity: 1, lastUpdated: 3 }), row("b-new", UNSORTED, { quantity: 1, lastUpdated: 4 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["b-old", 1], ["p-new", 1], ["p-old", 1]]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["p-old", 1]]);
      });

      it("a photo line with another detail is never counted or touched", async () => {
        seed([photo("noted", { notes: "ding" })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 0, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["noted", 1]]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["drawn1", 1], ["noted", 1]]);
      });

      it("a restore with photos draws a line with photos, never folded into an identical bare line", async () => {
        seed([row("bare", UNSORTED, { quantity: 1, condition: "Excellent", acquiredOn: "2026-10-01" })]);
        applyBoxSteps(
          await store(),
          { cardId: "k1", boxId: UNSORTED, steps: [{ op: "restore", quantity: 2, acquiredOn: "2026-10-01", photoIds: ["ph1"] }] } as never,
          PLACE,
          (n) => `step${n}` as never,
        );
        expect(copiesOf().map((r) => [r._id, r.quantity, (r as { hasPhotos?: boolean }).hasPhotos]).sort()).toEqual([
          ["bare", 1, undefined],
          ["step0", 2, true],
        ]);
      });

      it("adversarial: the undo of a raise onto a photo line sets it back; the redo puts it on again, with no line drawn either way", async () => {
        seed([photo("p", { quantity: 2 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 5, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["p", 5]]);
        applyBoxSteps(await store(), { cardId: "k1", boxId: UNSORTED, steps: [{ op: "set", copyId: "p", from: 5, to: 2 }] } as never, PLACE, (n) => `step${n}` as never);
        expect(lines()).toEqual([["p", 2]]);
        applyBoxSteps(await store(), { cardId: "k1", boxId: UNSORTED, steps: [{ op: "set", copyId: "p", from: 2, to: 5 }] } as never, PLACE, (n) => `step${n}` as never);
        expect(lines()).toEqual([["p", 5]]);
        expect(drawn).toBe(0);
      });

      it("adversarial: one inverse restoring a bare line and two photo lines of the same date draws two photo lines and folds the bare one", async () => {
        seed([row("bare", UNSORTED, { quantity: 1, condition: "Excellent", acquiredOn: "2026-10-01" })]);
        applyBoxSteps(
          await store(),
          {
            cardId: "k1",
            boxId: UNSORTED,
            steps: [
              { op: "restore", quantity: 2, acquiredOn: "2026-10-01" },
              { op: "restore", quantity: 1, acquiredOn: "2026-10-01", photoIds: ["a"] },
              { op: "restore", quantity: 3, acquiredOn: "2026-10-01", photoIds: ["b"] },
            ],
          } as never,
          PLACE,
          (n) => `step${n}` as never,
        );
        expect(copiesOf().map((r) => [r._id, r.quantity, (r as { hasPhotos?: boolean }).hasPhotos === true]).sort()).toEqual([
          ["bare", 3, false],
          ["step1", 1, true],
          ["step2", 3, true],
        ]);
      });

      it("adversarial: a raise whose total would pass the cap cannot be drawn onto a photo line past it", async () => {
        seed([photo("p", { quantity: 999 - 1 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 999, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["p", 999]]);
      });

      it("adversarial: with a legacy photo line (no condition) alone, a raise stacks onto it as the server does", async () => {
        seed([row("legacy", UNSORTED, { quantity: 1, hasPhotos: true })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 2, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["legacy", 2]]);
        expect(drawn).toBe(0);
      });

      it("adversarial: equal lastUpdated, two photo lines: the later listed is the newest, for a raise and for a lowering", async () => {
        seed([photo("first", { lastUpdated: 5 }), photo("second", { lastUpdated: 5 })]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 3, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["first", 1], ["second", 2]]);
        applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
        expect(lines()).toEqual([["first", 1]]);
      });

      it("a restore without photos never folds into an identical photo line", async () => {
        seed([photo("p", { acquiredOn: "2026-10-01" })]);
        applyBoxSteps(
          await store(),
          { cardId: "k1", boxId: UNSORTED, steps: [{ op: "restore", quantity: 1, acquiredOn: "2026-10-01" }] } as never,
          PLACE,
          (n) => `step${n}` as never,
        );
        expect(lines()).toEqual([["p", 1], ["step0", 1]]);
      });
    });

    it("the same number draws nothing, and an unplaced card draws nothing", async () => {
      seed([row("a", UNSORTED, { quantity: 2 })]);
      const before = local.snapshot();
      applyBoxQuantity(await store(), "k1", UNSORTED, 2, "2026-10-25", PLACE, draw);
      applyBoxQuantity(await store(), "k1", UNSORTED, 5, "2026-10-25", undefined, draw);
      expect([...local.data.entries()]).toEqual([...before.entries()]);
    });

    it("never draws into a binder's lines: another home's plain lines do not count", async () => {
      seed([row("m", "main", { quantity: 5 })]);
      applyBoxQuantity(await store(), "k1", UNSORTED, 1, "2026-10-25", PLACE, draw);
      expect(copiesOf().map((r) => [r._id, r.homeId, r.quantity]).sort()).toEqual([["drawn1", UNSORTED, 1], ["m", "main", 5]]);
    });

    describe("the undo's steps", () => {
      const inverse = (steps: unknown[]) => ({ cardId: "k1", boxId: UNSORTED, steps }) as never;

      it("a remove step takes the named line out, a set step puts its quantity back", async () => {
        seed([row("a", UNSORTED, { quantity: 3 }), row("b", UNSORTED, { quantity: 1, acquiredOn: "2026-01-01" })]);
        applyBoxSteps(await store(), inverse([{ op: "set", copyId: "b", from: 1, to: 4 }, { op: "remove", copyId: "a", quantity: 3 }]), PLACE, (n) => `step${n}` as never);
        expect(copiesOf().map((r) => [r._id, r.quantity])).toEqual([["b", 4]]);
      });

      it("a restore step folds into an identical line, else draws the line at its step", async () => {
        seed([row("a", UNSORTED, { quantity: 1, condition: "Excellent", acquiredOn: "2026-10-01" })]);
        applyBoxSteps(
          await store(),
          inverse([{ op: "restore", quantity: 2, acquiredOn: "2026-10-01" }, { op: "restore", quantity: 1, acquiredOn: "2026-02-02" }]),
          PLACE,
          (n) => `step${n}` as never,
        );
        expect(copiesOf().map((r) => [r._id, r.quantity, r.acquiredOn])).toEqual([["a", 3, "2026-10-01"], ["step1", 1, "2026-02-02"]]);
      });

      it("skips a step whose line is no longer loaded, and does nothing for an unplaced card", async () => {
        seed([row("a", UNSORTED, { quantity: 1 })]);
        const before = local.snapshot();
        applyBoxSteps(await store(), inverse([{ op: "remove", copyId: "ghost", quantity: 1 }]), PLACE, draw as never);
        applyBoxSteps(await store(), inverse([{ op: "remove", copyId: "a", quantity: 1 }]), undefined, draw as never);
        expect([...local.data.entries()]).toEqual([...before.entries()]);
      });
    });

    describe("isPlainRow", () => {
      it("is raw with no detail recorded and not up for trade", () => {
        expect(isPlainRow(row("a", UNSORTED) as never)).toBe(true);
        // slot and acquiredOn are ignored.
        expect(isPlainRow(row("a", UNSORTED, { slot: 2, acquiredOn: "2020-01-01" }) as never)).toBe(true);
        for (const over of [
          { condition: "Mint" },
          { grading: { grader: "PSA", grade: "9" } },
          { serialNumber: "3/50" },
          { costCents: 100 },
          { location: "Shelf 2" },
          { notes: "x" },
          { upForTrade: true },
        ]) {
          expect(isPlainRow(row("a", UNSORTED, over) as never), JSON.stringify(over)).toBe(false);
        }
      });

      it("NEO-431: a photo alone leaves a line plain; a photo and any other detail does not", () => {
        expect(isPlainRow(row("a", UNSORTED, { hasPhotos: true }) as never)).toBe(true);
        expect(isPlainRow(row("a", UNSORTED, { hasPhotos: true, notes: "x" }) as never)).toBe(false);
        expect(isPlainRow(row("a", UNSORTED, { hasPhotos: true, condition: "Mint" }) as never)).toBe(false);
      });

      it("NEO-380: a line in the default condition is plain, another condition is not", () => {
        expect(isPlainRow(row("a", UNSORTED, { condition: "Excellent" }) as never)).toBe(true);
        expect(isPlainRow(row("a", UNSORTED, { condition: "Good" }) as never, "Good")).toBe(true);
        expect(isPlainRow(row("a", UNSORTED, { condition: "Excellent" }) as never, "Good")).toBe(false);
      });
    });

    describe("patchInventory", () => {
      const change = (before: unknown[], after: unknown[]) => ({ cardId: "k1", variantId: "base1", isVariation: false, before, after }) as never;
      const listed = (over: object = {}) => item("k1", { quantity: 3, lines: 2, boxes: [{ boxId: UNSORTED, quantity: 3, gradedQuantity: 0 }], ...over });
      /** The listed item holding one slab among its 3 copies in Unsorted. */
      const slabbed = (over: object = {}) =>
        listed({ graded: true, gradedQuantity: 1, boxes: [{ boxId: UNSORTED, quantity: 3, gradedQuantity: 1 }], ...over });

      it("adds a new box line to the card's item and moves it to the front, newest first", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [item("k2", { lastUpdated: 9000 }), listed({ lastUpdated: 10 })], goneCardIds: [], truncated: false });
        patchInventory(await store(), change([], [row("n", BOX, { quantity: 2, lastUpdated: 9999 })]), undefined);
        expect(inventory().map((i) => i.cardId)).toEqual(["k1", "k2"]);
        expect(inventory()[0]).toMatchObject({ quantity: 5, lines: 3, boxes: [{ boxId: UNSORTED, quantity: 3 }, { boxId: BOX, quantity: 2 }] });
      });

      it("takes the card out of the list when its last box line goes", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [item("k1", { quantity: 2, lines: 1 })], goneCardIds: [], truncated: false });
        patchInventory(await store(), change([row("a", UNSORTED, { quantity: 2 })], []), undefined);
        expect(inventory()).toEqual([]);
      });

      it("leaves the list alone for a change that touches no box", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [listed()], goneCardIds: [], truncated: false });
        const before = local.snapshot();
        patchInventory(await store(), change([], [row("m", "main")]), undefined);
        expect([...local.data.entries()]).toEqual([...before.entries()]);
      });

      it("counts the item afresh from the card's whole loaded rows, so its graded and trade marks clear with the line", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [slabbed({ upForTrade: true })], goneCardIds: [], truncated: false });
        const slab = row("slab", UNSORTED, { quantity: 1, grading: { grader: "PSA", grade: "9" }, upForTrade: true });
        const plain = row("p", UNSORTED, { quantity: 2 });
        patchInventory(await store(), change([slab], []), [plain] as never);
        expect((inventory()[0] as unknown as { graded: boolean; upForTrade: boolean })).toMatchObject({ quantity: 2, lines: 1, graded: false, upForTrade: false });
      });

      it("a graded line removed by a change with no whole rows loaded clears the item's graded mark", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [slabbed()], goneCardIds: [], truncated: false });
        const slab = row("slab", UNSORTED, { quantity: 1, grading: { grader: "PSA", grade: "9" } });
        patchInventory(await store(), change([slab], []), undefined);
        expect((inventory()[0] as unknown as { graded: boolean }).graded).toBe(false);
        expect(inventory()[0]).toMatchObject({ gradedQuantity: 0, boxes: [{ boxId: UNSORTED, quantity: 2, gradedQuantity: 0 }] });
      });

      it("counts slabs apart from raw copies: a PSA 9 added beside 2 raw makes 1 slab of 3, in that box and overall", async () => {
        local.set("collectionContainers:list", {}, SHELF);
        local.set("collectionInventory:inventoryCards", {}, { items: [item("k1", { lastUpdated: 10 })], goneCardIds: [], truncated: false });
        const slab = row("slab", UNSORTED, { quantity: 1, grading: { grader: "PSA", grade: "9" }, lastUpdated: 20 });
        patchInventory(await store(), change([], [slab]), undefined);
        expect(inventory()[0]).toMatchObject({ quantity: 3, graded: true, gradedQuantity: 1, boxes: [{ boxId: UNSORTED, quantity: 3, gradedQuantity: 1 }] });
      });
    });
  });
});

describe("addPhoto uploads both files side by side (NEO-466)", () => {
  const PRIMARY = { image: "https://r2.example/image?sig=a", thumb: "https://r2.example/thumb?sig=b" };
  const RETRY = { image: "https://bucket.r2.example/image?sig=c", thumb: "https://bucket.r2.example/thumb?sig=d" };

  const begin = (withRetry = true) => {
    actionAnswers.set("copyPhotos:startUpload", {
      photoId: "photo1",
      imageUploadUrl: PRIMARY.image,
      thumbUploadUrl: PRIMARY.thumb,
      ...(withRetry ? { imageRetryUploadUrl: RETRY.image, thumbRetryUploadUrl: RETRY.thumb } : {}),
    });
    const finishCalls: unknown[] = [];
    actionAnswers.set("copyPhotos:finishUpload", (args: unknown) => {
      finishCalls.push(args);
      return null;
    });
    const xhrs = installFakeXhr();
    const { result } = renderHook(() => useCopyPhotos(), { wrapper });
    const saving = result.current!.addPhoto(COPY, "front", new File(["x"], "card.jpg", { type: "image/jpeg" }));
    return { xhrs, saving, finishCalls };
  };
  const byUrl = (xhrs: ReturnType<typeof installFakeXhr>, part: string) => xhrs.all.find((x) => x.url?.includes(part))!;

  it("starts the image and the thumb before either has answered, then finishes once both have", async () => {
    const { xhrs, saving, finishCalls } = begin();
    await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
    expect(xhrs.all.map((x) => x.url).sort()).toEqual([PRIMARY.image, PRIMARY.thumb].sort());
    expect(finishCalls).toEqual([]);
    byUrl(xhrs, "/image").respond(200);
    await Promise.resolve();
    expect(finishCalls).toEqual([]);
    byUrl(xhrs, "/thumb").respond(200);
    await saving;
    expect(finishCalls).toEqual([{ photoId: "photo1" }]);
  });

  it("works without retry URLs when the server sent none", async () => {
    const { xhrs, saving } = begin(false);
    await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
    xhrs.all.forEach((x) => x.respond(200));
    await expect(saving).resolves.toBeUndefined();
  });

  it("when the image is refused, aborts the thumb, never finishes, and shows the image's error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { xhrs, saving, finishCalls } = begin();
      const failing = saving.catch((e: unknown) => e);
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      const thumb = byUrl(xhrs, "/thumb");
      byUrl(xhrs, "/image").respond(403);
      const error = await failing;
      expect(thumb.aborted).toBe(true);
      expect(finishCalls).toEqual([]);
      expect(error).toMatchObject({ name: "PhotoUploadError", status: 403 });
      // Only the file that gave up logs; the aborted one is not a failure.
      const lines = warn.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.includes("copy_photo_put_failed"))).toHaveLength(1);
      expect(lines.join("\n")).not.toContain("r2.example");
      const timing = lines.find((l) => l.includes("copy_photo_save_timing"))!;
      expect(JSON.parse(timing)).toMatchObject({ outcome: "failed", failedAt: "put", errorName: "PhotoUploadError", errorStatus: 403 });
      expect(JSON.parse(timing).puts).toHaveLength(2);
      expect(timing).not.toContain("r2.example");
    } finally {
      warn.mockRestore();
    }
  });

  describe("failures and timing", () => {
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      warn.mockRestore();
      vi.useRealTimers();
    });
    const timingLines = () =>
      warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("copy_photo_save_timing")).map((l) => JSON.parse(l));

    it("when the thumb is refused first, aborts the image and shows the thumb's error", async () => {
      const { xhrs, saving, finishCalls } = begin();
      const failing = saving.catch((e: unknown) => e);
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      const image = byUrl(xhrs, "/image");
      byUrl(xhrs, "/thumb").respond(403);
      const error = await failing;
      expect(image.aborted).toBe(true);
      expect(error).toMatchObject({ name: "PhotoUploadError", status: 403 });
      expect(finishCalls).toEqual([]);
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "failed", failedAt: "put", errorStatus: 403 })]);
    });

    it("when both files give up, the first one's error is the one shown", async () => {
      const { xhrs, saving } = begin();
      const failing = saving.catch((e: unknown) => e);
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      byUrl(xhrs, "/image").respond(403);
      byUrl(xhrs, "/thumb").respond(400);
      expect(await failing).toMatchObject({ name: "PhotoUploadError", status: 403 });
    });

    it("when finishUpload rejects, the save fails at finishUpload and logs one timing line", async () => {
      const { xhrs, saving } = begin();
      actionAnswers.set("copyPhotos:finishUpload", () => {
        throw new Error("finish refused");
      });
      const failing = saving.catch((e: unknown) => e);
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      xhrs.all.forEach((x) => x.respond(200));
      expect(await failing).toMatchObject({ message: "finish refused" });
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "failed", failedAt: "finishUpload", errorName: "Error" })]);
    });

    it("when startUpload rejects, nothing is uploaded and the save fails at startUpload", async () => {
      const { xhrs, saving } = begin();
      actionAnswers.set("copyPhotos:startUpload", () => {
        throw new Error("start refused");
      });
      await expect(saving).rejects.toThrow("start refused");
      expect(xhrs.all).toHaveLength(0);
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "failed", failedAt: "startUpload" })]);
    });

    it("when the resize fails, nothing is asked of the server and the save fails at resize", async () => {
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      vi.mocked(resizeCopyPhoto).mockRejectedValueOnce(new Error("bad image"));
      const startCalls: unknown[] = [];
      const { xhrs, saving } = begin();
      actionAnswers.set("copyPhotos:startUpload", (a: unknown) => startCalls.push(a));
      await expect(saving).rejects.toThrow("bad image");
      expect(startCalls).toEqual([]);
      expect(xhrs.all).toHaveLength(0);
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "failed", failedAt: "resize" })]);
    });

    it("reuses a resize preparePhoto started, once, and carries the add's write in the timing line", async () => {
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      vi.mocked(resizeCopyPhoto).mockClear();
      actionAnswers.set("copyPhotos:startUpload", {
        photoId: "photo1",
        imageUploadUrl: PRIMARY.image,
        thumbUploadUrl: PRIMARY.thumb,
      });
      actionAnswers.set("copyPhotos:finishUpload", () => null);
      const xhrs = installFakeXhr();
      const { result } = renderHook(() => useCopyPhotos(), { wrapper });
      const file = new File(["x"], "held.jpg", { type: "image/jpeg" });
      result.current!.preparePhoto!(file);
      result.current!.preparePhoto!(file);
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(1);
      const saving = result.current!.addPhoto(COPY, "front", file, { addLineItemMs: 5000 });
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
      xhrs.all.forEach((x) => x.respond(200));
      await saving;
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(1);
      // Slow only because of the add's write: still reported, with it named.
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "saved", addLineItemMs: 5000 })]);
      // Used once: a later save of the same file resizes afresh.
      const again = result.current!.addPhoto(COPY, "front", file);
      await vi.waitFor(() => expect(xhrs.all).toHaveLength(4));
      xhrs.all.slice(2).forEach((x) => x.respond(200));
      await again;
      expect(resizeCopyPhoto).toHaveBeenCalledTimes(2);
    });

    it("a photo replaced before its save: the save uses the replacement's resize, never the first one's", async () => {
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      const made = new Map<string, Blob>();
      vi.mocked(resizeCopyPhoto).mockClear();
      vi.mocked(resizeCopyPhoto).mockImplementation(async (file: File) => {
        const image = new Blob([`image of ${file.name}`], { type: "image/jpeg" });
        made.set(file.name, image);
        return { contentType: "image/jpeg", image, thumb: new Blob(["thumb"], { type: "image/jpeg" }) };
      });
      try {
        actionAnswers.set("copyPhotos:startUpload", {
          photoId: "photo1",
          imageUploadUrl: PRIMARY.image,
          thumbUploadUrl: PRIMARY.thumb,
        });
        actionAnswers.set("copyPhotos:finishUpload", () => null);
        const xhrs = installFakeXhr();
        const { result } = renderHook(() => useCopyPhotos(), { wrapper });
        const first = new File(["a"], "first.jpg", { type: "image/jpeg" });
        const second = new File(["b"], "second.jpg", { type: "image/jpeg" });
        result.current!.preparePhoto!(first);
        result.current!.preparePhoto!(second);
        const saving = result.current!.addPhoto(COPY, "front", second);
        await vi.waitFor(() => expect(xhrs.all).toHaveLength(2));
        expect(byUrl(xhrs, "/image").sentBody).toBe(made.get("second.jpg"));
        xhrs.all.forEach((x) => x.respond(200));
        await saving;
        // One resize each, at prepare time; the save made none of its own.
        expect(vi.mocked(resizeCopyPhoto).mock.calls.map(([f]) => f.name)).toEqual(["first.jpg", "second.jpg"]);
      } finally {
        vi.mocked(resizeCopyPhoto).mockReset();
        vi.mocked(resizeCopyPhoto).mockImplementation(async () => ({
          contentType: "image/jpeg",
          image: new Blob(["image"], { type: "image/jpeg" }),
          thumb: new Blob(["thumb"], { type: "image/jpeg" }),
        }));
      }
    });

    it("a prepared resize that fails surfaces at the save, with its own message, failing at resize", async () => {
      // No unhandled-rejection check here: vitest's spy observes every promise
      // a mock returns, so a mocked rejection is never unhandled either way.
      const { resizeCopyPhoto } = await import("@/lib/collection/copy-photo-resize");
      vi.mocked(resizeCopyPhoto).mockRejectedValueOnce(new Error("That file isn't a photo this browser can open."));
      const startCalls: unknown[] = [];
      actionAnswers.set("copyPhotos:startUpload", (a: unknown) => startCalls.push(a));
      const { result } = renderHook(() => useCopyPhotos(), { wrapper });
      const file = new File(["x"], "bad.heic", { type: "image/heic" });
      result.current!.preparePhoto!(file);
      // The rejection lands before anything awaits it.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await expect(result.current!.addPhoto(COPY, "front", file)).rejects.toThrow("That file isn't a photo this browser can open.");
      expect(startCalls).toEqual([]);
      expect(timingLines()).toEqual([expect.objectContaining({ outcome: "failed", failedAt: "resize" })]);
    });

    it("a save that needed a retry and then succeeded logs exactly one timing line, outcome saved", async () => {
      vi.useFakeTimers();
      const { xhrs, saving } = begin();
      await vi.advanceTimersByTimeAsync(0);
      expect(xhrs.all).toHaveLength(2);
      byUrl(xhrs, "/image").respond(503);
      byUrl(xhrs, "/thumb").respond(200);
      await vi.advanceTimersByTimeAsync(500);
      expect(xhrs.all).toHaveLength(3);
      xhrs.last.respond(200);
      await saving;
      const lines = timingLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ outcome: "saved" });
      expect(lines[0].puts.find((p: { file: string }) => p.file === "image").tries).toHaveLength(2);
      expect(JSON.stringify(lines)).not.toContain("r2.example");
    });
  });
});

describe("NEO-802 card pictures are read in chunks of 60", () => {
  const photo = (cardId: string) => ({ cardId, front: { image: `${cardId}-f`, thumb: `${cardId}-ft` }, source: "own" as const });
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `card${String(i).padStart(4, "0")}`);

  it("a box of 150 cards asks in three reads of at most 60 and every card gets its picture", () => {
    const asked: string[][] = [];
    loaded.set("copyPhotos:cardPhotos", (args: { cardIds: string[] }) => {
      asked.push(args.cardIds);
      return args.cardIds.map(photo);
    });
    const all = ids(150);
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages(all), { wrapper });
    expect(new Set(asked.map((a) => a.length))).toEqual(new Set([60, 30]));
    expect(asked.every((a) => a.length <= 60)).toBe(true);
    expect(asked.flat().sort()).toEqual(all);
    expect([...result.current!.keys()].sort()).toEqual(all);
    expect(result.current!.get("card0149")).toMatchObject({ front: { image: "card0149-f" }, source: "own" });
  });

  const answerAll = (asked: string[][]) =>
    loaded.set("copyPhotos:cardPhotos", (args: { cardIds: string[] }) => {
      asked.push(args.cardIds);
      return args.cardIds.map(photo);
    });

  it("no cards is an empty map without a read", () => {
    const asked: string[][] = [];
    answerAll(asked);
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages([]), { wrapper });
    expect(asked).toEqual([]);
    expect(result.current!.size).toBe(0);
  });

  it("optimistic ids are never asked about, and the real ids still split 60 + 1", () => {
    const asked: string[][] = [];
    answerAll(asked);
    const real = ids(61);
    const withOptimistic = [`${OPTIMISTIC_ID_PREFIX}a`, ...real, `${OPTIMISTIC_ID_PREFIX}b`];
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages(withOptimistic), { wrapper });
    expect(asked.flat().some((id) => id.startsWith(OPTIMISTIC_ID_PREFIX))).toBe(false);
    expect(asked.map((a) => a.length).sort((a, b) => a - b)).toEqual([1, 60]);
    expect([...result.current!.keys()].sort()).toEqual(real);
  });

  it("only optimistic ids is an empty map without a read", () => {
    const asked: string[][] = [];
    answerAll(asked);
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages([`${OPTIMISTIC_ID_PREFIX}a`]), { wrapper });
    expect(asked).toEqual([]);
    expect(result.current!.size).toBe(0);
  });

  it("exactly 60 cards is one read", () => {
    const asked: string[][] = [];
    answerAll(asked);
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages(ids(60)), { wrapper });
    expect(asked.map((a) => a.length)).toEqual([60]);
    expect(result.current!.size).toBe(60);
  });

  it("61 cards is a read of 60 and a read of 1", () => {
    const asked: string[][] = [];
    answerAll(asked);
    const { result } = renderHook(() => useCopyPhotos()!.useCardImages(ids(61)), { wrapper });
    expect(asked.map((a) => a.length).sort((a, b) => a - b)).toEqual([1, 60]);
    expect(result.current!.size).toBe(61);
  });

  it("a read that fails throws, so the screen's error boundary catches it", () => {
    loaded.set("copyPhotos:cardPhotos", () => new Error("photos read failed"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useCopyPhotos()!.useCardImages(ids(3)), { wrapper })).toThrow("photos read failed");
    } finally {
      quiet.mockRestore();
    }
  });

  it("one failed chunk throws even when the other chunk answered", () => {
    loaded.set("copyPhotos:cardPhotos", (args: { cardIds: string[] }) =>
      args.cardIds.length === 1 ? new Error("second chunk failed") : args.cardIds.map(photo),
    );
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useCopyPhotos()!.useCardImages(ids(61)), { wrapper })).toThrow("second chunk failed");
    } finally {
      quiet.mockRestore();
    }
  });

  it("a new card added while its chunk loads keeps every earlier picture on screen", () => {
    const asked: string[][] = [];
    loaded.set("copyPhotos:cardPhotos", (args: { cardIds: string[] }) => {
      asked.push(args.cardIds);
      // The changed second chunk (now two cards) has not answered yet.
      return args.cardIds.length === 2 ? undefined : args.cardIds.map(photo);
    });
    const { result, rerender } = renderHook(({ list }: { list: string[] }) => useCopyPhotos()!.useCardImages(list), {
      wrapper,
      initialProps: { list: ids(61) },
    });
    expect(result.current!.size).toBe(61);
    rerender({ list: ids(62) });
    // The first chunk (unchanged) answered; the 61st card kept its picture; the new 62nd has none yet.
    expect(result.current!.size).toBe(61);
    expect(result.current!.get("card0000")).toMatchObject({ front: { image: "card0000-f" } });
    expect(result.current!.get("card0060")).toMatchObject({ front: { image: "card0060-f" } });
    expect(result.current!.has("card0061")).toBe(false);
  });

  describe("mergeCardImages", () => {
    const { mergeCardImages } = __test;
    const shown = (id: string) => ({ front: { image: `${id}-old`, thumb: `${id}-old` }, source: "own" as const });

    it("keeps what was shown for a chunk still loading, and takes the new answer for one that arrived", () => {
      const previous = new Map([["a", shown("a")], ["b", shown("b")]]);
      const out = mergeCardImages([["a"], ["b"]], [undefined, [photo("b")]], previous)!;
      expect(out.get("a")).toEqual(shown("a"));
      expect(out.get("b")).toMatchObject({ front: { image: "b-f" } });
    });

    it("with every chunk loading the previous map stands, or nothing yet", () => {
      const previous = new Map([["a", shown("a")]]);
      expect(mergeCardImages([["a"]], [undefined], previous)).toBe(previous);
      expect(mergeCardImages([["a"]], [undefined], undefined)).toBeUndefined();
    });

    it("no ids is an empty map", () => {
      expect(mergeCardImages([], [], new Map([["a", shown("a")]]))!.size).toBe(0);
    });
  });
});

describe("ownStatusOf (NEO-720)", () => {
  it("a card whose request the collector closed reads closed, never waiting", () => {
    expect(ownStatusOf("closed")).toBe("closed");
    expect(ownStatusOf("declined")).toBe("declined");
    expect(ownStatusOf("waiting")).toBe("waiting");
    // An added request's card is no longer its own; anything else reads as waiting, as before.
    expect(ownStatusOf("added")).toBe("waiting");
  });
});

describe("NEO-765: setBoxSort", () => {
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const BOX_ROW = { _id: "box1", kind: "box", name: "Show box", count: { copies: 1, lines: 1 } };
  const BOX_C = { id: "box1", kind: "box" as const, name: "Show box", count: null };

  it("sends the box and the switch, and its undo sends the previous", async () => {
    calls.answers.set("collectionContainers:setBoxSort", { previous: false });
    const result = await actions().setBoxSort(BOX_C, true);
    expect(writes()[0]).toEqual({ name: "collectionContainers:setBoxSort", args: { containerId: "box1", on: true } });
    await act(result.undo);
    expect(writes()[1]).toEqual({ name: "collectionContainers:setBoxSort", args: { containerId: "box1", on: false } });
  });

  it("an undo of an off puts the sort back on", async () => {
    calls.answers.set("collectionContainers:setBoxSort", { previous: true });
    const result = await actions().setBoxSort(BOX_C, false);
    await act(result.undo);
    expect(writes()[1].args).toEqual({ containerId: "box1", on: true });
  });

  it("draws the setting at once: on adds true, off drops the field, other rows are left alone", async () => {
    const other = { _id: "box2", kind: "box", name: "Other" };
    local.set("collectionContainers:list", {}, [BOX_ROW, other]);
    calls.answers.set("collectionContainers:setBoxSort", { previous: false });
    await actions().setBoxSort(BOX_C, true);
    expect(local.get("collectionContainers:list", {})).toEqual([{ ...BOX_ROW, sortBySet: true }, other]);
    await actions().setBoxSort(BOX_C, false);
    expect(local.get("collectionContainers:list", {})).toEqual([BOX_ROW, other]);
  });

  it("a refused write puts the shelf back as it was", async () => {
    local.set("collectionContainers:list", {}, [BOX_ROW]);
    local.failures.set("collectionContainers:setBoxSort", "no");
    await expect(actions().setBoxSort(BOX_C, true)).rejects.toThrow("no");
    expect(local.get("collectionContainers:list", {})).toEqual([BOX_ROW]);
  });
});

describe("NEO-925: a smart binder's parallels and copies settings", () => {
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;
  const ROW = { _id: "b1", kind: "binder", name: "Wall", count: { copies: 1, lines: 1 }, settings: { sort: "player" } };
  const BINDER = { id: "b1", kind: "binder" as const, name: "Wall", count: null };

  it("sends each setting, and its undo puts every setting back as it was, the new two included", async () => {
    calls.answers.set("collectionContainers:setSettings", { previous: { sort: "player", extraCopies: true } });
    const result = await actions().setBinderSettings(BINDER, { allParallels: true });
    expect(writes()[0]).toEqual({ name: "collectionContainers:setSettings", args: { containerId: "b1", allParallels: true } });
    await act(result.undo);
    expect(writes()[1]).toEqual({
      name: "collectionContainers:setSettings",
      args: {
        containerId: "b1",
        show: null,
        sort: "player",
        emptySlots: null,
        publicEmptySlots: null,
        allParallels: null,
        extraCopies: true,
      },
    });
  });

  it("draws them at once: true sets the field, null drops it, the rest stay", async () => {
    local.set("collectionContainers:list", {}, [ROW]);
    calls.answers.set("collectionContainers:setSettings", { previous: {} });
    await actions().setBinderSettings(BINDER, { allParallels: true, extraCopies: true });
    expect(local.get("collectionContainers:list", {})).toEqual([
      { ...ROW, settings: { sort: "player", allParallels: true, extraCopies: true } },
    ]);
    await actions().setBinderSettings(BINDER, { allParallels: null, extraCopies: null });
    expect(local.get("collectionContainers:list", {})).toEqual([ROW]);
  });
});

describe("the owned search (NEO-794)", () => {
  const match = (cardId: string) => ({ cardId, lastUpdated: 1 });
  const NAME = "collectionOwnedSearch:ownedMatches";

  it("asks nothing for text too short to search, and answers none", () => {
    const { result } = renderHook(() => useOwnedSearch(" a ", { side: "collection" }), { wrapper });
    expect(result.current).toEqual({ cardIds: [], complete: true });
    expect(queried.filter((q) => q.name === NAME).every((q) => q.args === "skip")).toBe(true);
  });

  it("asks the server for the trimmed text on the side, a page of 200 lines at a time", () => {
    renderHook(() => useOwnedSearch(" chrome ", { side: "inventory" }), { wrapper });
    expect(queried).toContainEqual({ name: NAME, args: { q: "chrome", side: "inventory" } });
  });

  it("waits for every page, then lists each card once, in the server's order", () => {
    const first = renderHook(() => useOwnedSearch("chrome", { side: "any" }), { wrapper });
    expect(first.result.current).toBeUndefined();
    paged.pages.set(NAME, [[match("k3"), match("k1")], [match("k1"), match("k2")], [match("k4")]]);
    const { result } = renderHook(() => useOwnedSearch("chrome", { side: "any" }), { wrapper });
    expect(result.current).toEqual({ cardIds: ["k3", "k1", "k2", "k4"], complete: true });
    expect(paged.loadMore).toEqual([200, 200]);
  });

  it("stops at 5,000 lines and says the walk is not complete", () => {
    paged.pages.set(NAME, Array.from({ length: 40 }, (_, i) => [match(`k${i}`)]));
    const { result } = renderHook(() => useOwnedSearch("chrome", { side: "collection" }), { wrapper });
    // 200 lines first, then 24 more pages of 200: 25 pages = 5,000 lines.
    expect(paged.loadMore).toHaveLength(24);
    expect(result.current!.complete).toBe(false);
    expect(result.current!.cardIds).toHaveLength(25);
  });

  it("answers nothing, never a partial list, while a page is still loading", () => {
    paged.pages.set(NAME, [[match("k1")], [match("k2")]]);
    paged.status.set(NAME, "LoadingMore");
    const { result } = renderHook(() => useOwnedSearch("chrome", { side: "any" }), { wrapper });
    expect(result.current).toBeUndefined();
  });

  it("starts the line count over when the text or the side changes mid-walk", () => {
    paged.pages.set(NAME, Array.from({ length: 100 }, (_, i) => [match(`k${i}`)]));
    // Plenty of pages: each walk stops at its own 5,000-line ceiling, never for want of pages.
    const { result, rerender } = renderHook(
      ({ text, side }: { text: string; side: "collection" | "inventory" }) => useOwnedSearch(text, { side }),
      { wrapper, initialProps: { text: "chrome", side: "collection" as const } },
    );
    expect(result.current!.complete).toBe(false);
    expect(paged.loadMore).toHaveLength(24);
    // New text: its walk is counted from 200 lines again, so it asks for 24 more pages, not none.
    paged.loadMore.length = 0;
    rerender({ text: "topps", side: "collection" });
    expect(paged.loadMore).toHaveLength(24);
    // The same for a new side.
    paged.loadMore.length = 0;
    rerender({ text: "topps", side: "inventory" });
    expect(paged.loadMore).toHaveLength(24);
  });
});

describe("a box's lines and the cards behind them (NEO-815)", () => {
  const SHELF = [
    { _id: "box", kind: "box", name: "Show box", count: { copies: 5200, lines: 5200 } },
    { _id: "bin", kind: "binder", name: "Contenders", count: { copies: 400, lines: 400 } },
  ];
  const line = (i: number, homeId = "box") => ({
    _id: `l${i}`, cardId: `k${String(i).padStart(5, "0")}`, variantId: "v", setId: "s", homeId, quantity: 1, lastUpdated: 1,
  });
  /** The server's pages: `count` lines, `size` to a page, in order. */
  const pagesOf = (count: number, size: number, homeId = "box") => {
    const out: unknown[][] = [];
    for (let at = 0; at < count; at += size) out.push(Array.from({ length: Math.min(size, count - at) }, (_, k) => line(at + k, homeId)));
    return out;
  };
  const nonSkip = (name: string) => queried.some((q) => q.name === name && q.args !== "skip");

  beforeEach(() => loaded.set("collectionContainers:list", SHELF));

  it("a box reads boxLines, never copiesInContainer", () => {
    paged.pages.set("collection:boxLines", pagesOf(10, 200));
    const { result } = renderHook(() => useContainerCopies("box"), { wrapper });
    expect(result.current!.copies).toHaveLength(10);
    expect(nonSkip("collection:boxLines")).toBe(true);
    expect(nonSkip("collection:copiesInContainer")).toBe(false);
  });

  it("a binder keeps copiesInContainer, 100 lines a page, and never reads boxLines", () => {
    paged.pages.set("collection:copiesInContainer", pagesOf(300, 100, "bin"));
    renderHook(() => useContainerCopies("bin", { limit: 300 }), { wrapper });
    expect(nonSkip("collection:copiesInContainer")).toBe(true);
    expect(nonSkip("collection:boxLines")).toBe(false);
    expect(paged.loadMore).toEqual([100, 100]);
  });

  it("reads a box 200 lines a page up to one line past BIG_BOX_LINES, and saying there is more, which makes it a big box", () => {
    paged.pages.set("collection:boxLines", pagesOf(BIG_BOX_LINES + 200, 200));
    const { result } = renderHook(() => useContainerCopies("box", { limit: BIG_BOX_LINES + 1 }), { wrapper });
    expect(result.current!.copies).toHaveLength(BIG_BOX_LINES + 1);
    expect(result.current!.truncated).toBe(true);
    // Ten full pages, then the one line more that tells a big box from one of exactly BIG_BOX_LINES.
    expect(paged.loadMore).toHaveLength(10);
    expect(paged.loadMore.slice(0, 9).every((n) => n === BOX_LINES_PAGE)).toBe(true);
    expect(paged.loadMore.at(-1)).toBe(1);
  });

  it("a box of exactly BIG_BOX_LINES lines reads whole: the line past it never arrives", () => {
    paged.pages.set("collection:boxLines", pagesOf(BIG_BOX_LINES, 200));
    const { result } = renderHook(() => useContainerCopies("box", { limit: BIG_BOX_LINES + 1 }), { wrapper });
    expect(result.current!.copies).toHaveLength(BIG_BOX_LINES);
    expect(result.current!.truncated).toBe(false);
  });

  it("the big-box line is 2,000 and a page is the server's 200", () => {
    expect(BIG_BOX_LINES).toBe(2000);
    expect(BOX_LINES_PAGE).toBe(200);
  });

  describe("useCards: the ids stay in the chunks they were first given", () => {
    const SET = { _id: "set1", name: "Topps Chrome", season: "2024", sport: node("sp", "Baseball"), year: node("y", "2024"), manufacturer: node("b", "Topps") };
    const VARIANT = { _id: "base1", level: "variantType", name: "Base", kind: "base", variantType: node("base1", "Base"), insert: null, parallel: null, cardCount: 335, baseCardCount: 330 };
    const catalogCard = (id: string) => ({
      _id: id, cardNumber: "1", cardName: "", sortOrder: 1, variantId: "base1", features: [], players: [], teams: [], set: SET, variant: VARIANT,
    });
    const ids = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `c${String(from + i).padStart(5, "0")}`);

    it("a later page leaves every earlier chunk's arguments exactly as they were, even for ids that sort into the middle", () => {
      const asked: string[][] = [];
      /** What the server has answered: a chunk asked for the first time is still on its way. */
      const answered = new Set<string>();
      let landing = true;
      loaded.set("collectionCatalog:cards", ({ cardIds }: { cardIds: string[] }) => {
        asked.push(cardIds);
        const key = cardIds.join(",");
        if (landing) answered.add(key);
        return answered.has(key) ? cardIds.map(catalogCard) : undefined;
      });
      loaded.set("collectionRequests:privateCards", ({ ids }: { ids: string[] }) => ids.map(() => null));
      const first = ids(0, 450);
      const { result, rerender } = renderHook(({ list }: { list: string[] }) => useCards(list), { wrapper, initialProps: { list: first } });
      expect(result.current).toHaveLength(450);
      const firstCalls = asked.length;
      expect(firstCalls).toBe(3);
      expect(asked.map((c) => c.length)).toEqual([200, 200, 50]);
      // 250 more cards land, and (the list being sorted) most of them sort in between the ones already read.
      landing = false;
      const next = [...first, ...Array.from({ length: 250 }, (_, i) => `c${String(i * 2).padStart(5, "0")}x`)].sort();
      rerender({ list: next });
      const second = asked.slice(firstCalls);
      // The two full chunks are asked again with the very same ids; only the tail grows, and a new chunk starts.
      expect(second.slice(0, 2)).toEqual(asked.slice(0, 2));
      expect(second.map((c) => c.length)).toEqual([200, 200, 200, 100]);
      expect(new Set(asked.map((c) => c.join(","))).size).toBe(5);
      // Only the new chunks are on their way, and the answer waits for them, never half-answers.
      expect(result.current).toBeUndefined();
      landing = true;
      rerender({ list: next.slice() });
      expect(result.current).toHaveLength(700);
      expect(result.current!.map((c) => c?.id)).toEqual(next);
    });
  });
});

describe("Change version (NEO-946)", () => {
  const COPY = { id: "copy1", cardId: "card1", homeId: "box1", homeKind: "box", quantity: 1, upForTrade: false, acquiredAt: "", notes: "" } as Copy;
  const rawVariant = (id: string, level: string, name: string, over: object = {}) => ({
    _id: id,
    level,
    name,
    kind: level === "variantType" ? "base" : "parallel",
    variantType: { _id: "type1", name: "Parallels" },
    insert: null,
    ...over,
  });
  const rawCard = { _id: "card9", cardNumber: "12", players: [{ _id: "p1", name: "Elly De La Cruz" }], teams: [], features: [], sortOrder: 1 };
  const ext = () => renderHook(() => useChangeVersion()!, { wrapper }).result.current;

  it("hydrates the versions, with their print runs and the current one", () => {
    loaded.set("copyVersion:versions", {
      set: {},
      card: { ...rawCard, _id: "card1" },
      variants: [
        { ...rawVariant("base1", "variantType", "Base"), current: true },
        { ...rawVariant("gold1", "insert", "Gold"), printRun: 50, current: false },
      ],
      truncated: false,
    });
    const change = ext();
    const { result } = renderHook(() => change.useVersions("copy1"), { wrapper });
    expect(result.current).toMatchObject({
      currentCardId: "card1",
      versions: [
        { variant: { id: "base1", printRun: null, order: 0 }, current: true },
        { variant: { id: "gold1", printRun: 50, order: 1 }, current: false },
      ],
      truncated: false,
    });
  });

  it("hydrates the matching card on the picked checklist and passes a refused read on", () => {
    const offered = { ...rawCard, nameMismatch: { yours: "A", theirs: "B" } };
    loaded.set("copyVersion:targetCard", { match: offered, sameNumber: [offered], moreSameNumber: false });
    loaded.set("copyVersion:searchCards", new Error("nope"));
    const change = ext();
    const { result } = renderHook(
      () => ({
        target: change.useTargetCard("copy1", CARD.set, CARD.variant),
        search: change.useSearchCards("copy1", CARD.set, CARD.variant, "el"),
        idle: change.useSearchCards("copy1", CARD.set, null, ""),
      }),
      { wrapper },
    );
    expect(result.current.target).toMatchObject({
      match: { id: "card9", cardNumber: "12", set: { id: "set1" }, nameMismatch: { yours: "A", theirs: "B" } },
    });
    expect(result.current.search).toBeInstanceOf(Error);
    expect(result.current.idle).toBeUndefined();
  });

  it("asks the gate about a boxed copy only, and needs a price when it has none", () => {
    loaded.set("listingGate:forHome", { syncing: false, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true });
    const change = ext();
    const { result } = renderHook(
      () => ({ boxed: change.useCommonPriceGate("box1", "gold1"), binder: change.useCommonPriceGate(null, "gold1") }),
      { wrapper },
    );
    expect(result.current).toEqual({ boxed: { needed: true, price: null }, binder: { needed: false, price: null } });
  });

  it("sends the copy and the card, and hands back the line the cards are now", async () => {
    calls.answers.set("copyVersion:changeVersion", { copyId: "copy2", merged: true });
    const change = ext();
    await expect(change.change(COPY, { ...CARD, id: "card9" })).resolves.toEqual({ copyId: "copy2", merged: true });
    expect(calls.list).toContainEqual({ name: "copyVersion:changeVersion", args: { copyId: "copy1", cardId: "card9" } });
  });

  it("hydrates a searched checklist's cards, keeping the truncated flag and each name warning", () => {
    loaded.set("copyVersion:searchCards", { cards: [{ ...rawCard, nameMismatch: null }], truncated: true });
    const change = ext();
    const { result } = renderHook(() => change.useSearchCards("copy1", CARD.set, CARD.variant, ""), { wrapper });
    expect(result.current).toMatchObject({
      cards: [{ id: "card9", set: { id: "set1" }, variant: { id: "base1" }, nameMismatch: null }],
      truncated: true,
    });
  });

  it("tells loading (undefined) apart from no answer for this copy (null)", () => {
    const change = ext();
    const read = () =>
      renderHook(
        () => ({
          versions: change.useVersions("copy1"),
          target: change.useTargetCard("copy1", CARD.set, CARD.variant),
          search: change.useSearchCards("copy1", CARD.set, CARD.variant, ""),
        }),
        { wrapper },
      ).result.current;
    expect(read()).toEqual({ versions: undefined, target: undefined, search: undefined });
    for (const name of ["versions", "targetCard", "searchCards"]) loaded.set(`copyVersion:${name}`, null);
    expect(read()).toEqual({ versions: null, target: null, search: null });
  });

  it("names a parallel of an insert by both, with its place under the insert", () => {
    loaded.set("copyVersion:versions", {
      set: {},
      card: rawCard,
      variants: [
        {
          ...rawVariant("par1", "parallel", "Gold", {
            variantType: { _id: "type1", name: "Inserts" },
            insert: { _id: "ins1", name: "Future Stars" },
            parallel: { _id: "par1", name: "Gold" },
          }),
          current: false,
        },
      ],
      truncated: false,
    });
    const change = ext();
    const { result } = renderHook(() => change.useVersions("copy1"), { wrapper });
    const { variant } = (result.current as CopyVersions).versions[0];
    expect(variant).toMatchObject({
      kind: "parallel",
      name: "Gold",
      insertName: "Future Stars",
      path: { typeId: "type1", variantId: "ins1", subVariantId: "par1" },
    });
    expect(variantLabel(variant)).toBe("Future Stars Gold");
  });

  it("answers the gate: unknown while it loads, then the checklist's price in dollars", () => {
    const change = ext();
    const ask = () => renderHook(() => change.useCommonPriceGate("box1", "gold1"), { wrapper }).result.current;
    expect(ask()).toBeUndefined();
    loaded.set("listingGate:forHome", { syncing: false, applies: false, commonPriceRequired: true, commonPriceCents: 25, variantHasCards: true });
    expect(ask()).toEqual({ needed: false, price: 0.25 });
  });

  it("asks nothing about a line that only has its placeholder id", () => {
    for (const name of ["versions", "targetCard", "searchCards"]) loaded.set(`copyVersion:${name}`, null);
    const change = ext();
    const drawn = `${OPTIMISTIC_ID_PREFIX}1`;
    const { result } = renderHook(
      () => ({
        versions: change.useVersions(drawn),
        target: change.useTargetCard(drawn, CARD.set, CARD.variant),
        search: change.useSearchCards(drawn, CARD.set, CARD.variant, ""),
      }),
      { wrapper },
    );
    expect(result.current).toEqual({ versions: undefined, target: undefined, search: undefined });
  });

  /** An add still unanswered, so its line is on screen under a placeholder id. */
  function drawnLine() {
    local.set("collection:copiesOf", { cardId: "card1" }, []);
    let land!: (r: unknown) => void;
    let refuse!: (e: Error) => void;
    const answer = new Promise((resolve, reject) => {
      land = resolve;
      refuse = reject;
    });
    calls.answers.set("collection:addHave", () => answer);
    const { result } = renderHook(() => ({ actions: useCollectionActions(), change: useChangeVersion()! }), { wrapper });
    const pressed = result.current.actions.addHave(CARD);
    const [row] = local.get("collection:copiesOf", { cardId: "card1" }) as { _id: string }[];
    expect(isOptimisticId(row._id)).toBe(true);
    return { change: result.current.change, line: { ...COPY, id: row._id }, pressed, land, refuse };
  }
  const moves = () => calls.list.filter((c) => c.name === "copyVersion:changeVersion");

  it("waits for a drawn line to be saved, then moves the server's line", async () => {
    calls.answers.set("copyVersion:changeVersion", { copyId: "new1", merged: false });
    const { change, line, pressed, land } = drawnLine();
    const moving = change.change(line, { ...CARD, id: "card9" });
    await act(async () => {});
    expect(moves()).toEqual([]);
    land({ copyId: "new1", merged: false });
    await act(async () => {
      await pressed;
      await moving;
    });
    expect(moves()).toEqual([{ name: "copyVersion:changeVersion", args: { copyId: "new1", cardId: "card9" } }]);
  });

  it("sends no move for a drawn line whose save was refused, and says it wasn't saved", async () => {
    const { change, line, pressed, refuse } = drawnLine();
    const moving = change.change(line, { ...CARD, id: "card9" }).catch((e: unknown) => e);
    refuse(new Error("refused"));
    await pressed.catch(() => {});
    expect(await moving).toMatchObject({ message: UNSAVED_LINE_MESSAGE });
    expect(moves()).toEqual([]);
  });
});

describe("NEO-973 — a write that would take a listing down asks first", () => {
  const writes = () => calls.list.filter((c) => c.name !== "collectionContainers:ensureSystem");
  const actions = () => renderHook(() => useCollectionActions(), { wrapper }).result.current;

  const refusal = (...platforms: ("bsc" | "ebay" | "myslabs")[]) =>
    Object.assign(new Error("refused"), {
      data: {
        code: "LISTING_COMES_DOWN",
        platforms,
        reasons: platforms.map((platform) => ({ platform, reason: "noPhoto", count: 1 })),
        message: "That is the last photo. The listing comes down on the next sync.",
      },
    });
  /** The server: `name` is refused until every one of `platforms` is confirmed, then answers. */
  const gate = (name: string, platforms: ("bsc" | "ebay" | "myslabs")[], answer: unknown = null) =>
    calls.answers.set(name, (args: { takeDown?: string[] }) => {
      const left = platforms.filter((p) => !args.takeDown?.includes(p));
      if (left.length) throw refusal(...left);
      return typeof answer === "function" ? (answer as (a: unknown) => unknown)(args) : answer;
    });
  const press = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
  };
  const YES = "Yes, take it down";
  const REMOVED = { cardId: "card1", details: { quantity: 2, homeId: "home1" } };

  it("a removal: asks, then removes with takeDown; its Undo asks again when refused", async () => {
    gate("collection:removeCopy", ["ebay"], { removed: REMOVED });
    gate("collection:restoreCopy", ["myslabs"], { copyId: "back" });
    const a = actions();
    const pending = a.removeCopy(COPY);
    await act(async () => {});
    expect(screen.getByRole("dialog", { name: "Take this off eBay?" })).toBeTruthy();
    await press(YES);
    const result = await pending;
    expect(writes()).toEqual([
      { name: "collection:removeCopy", args: { copyId: "copy1" } },
      { name: "collection:removeCopy", args: { copyId: "copy1", takeDown: ["ebay"] } },
    ]);

    calls.list.length = 0;
    const undoing = result.undo();
    await act(async () => {});
    expect(screen.getByRole("dialog", { name: "Take this off MySlabs?" })).toBeTruthy();
    await press(YES);
    await undoing;
    // The removal's yes is not carried into its Undo.
    expect(writes().map((w) => w.args)).toEqual([REMOVED, { ...REMOVED, takeDown: ["myslabs"] }]);
  });

  it("a no sends nothing more and tells the caller nothing happened", async () => {
    gate("collection:updateCopy", ["ebay"]);
    const pending = actions().updateCopy(COPY, { notes: "x" });
    const failed = pending.catch((e: unknown) => e);
    await act(async () => {});
    await press("Cancel");
    expect(isTakeDownDeclined(await failed)).toBe(true);
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["setBoxQuantity", "collectionInventory:setBoxQuantity"],
    ["moveCopy", "collection:moveCopy"],
    ["placeCopy", "collection:placeCopy"],
  ])("%s asks too", async (write, name) => {
    gate(name, ["bsc"], {
      before: 2,
      after: 1,
      inverse: { cardId: "card1", boxId: "box1", steps: [] },
      copyId: "copy1",
      folded: false,
      split: false,
      from: { homeId: "home1", quantity: 2 },
    });
    const a = actions();
    const pending =
      write === "setBoxQuantity"
        ? a.setBoxQuantity(CARD, { id: "box1", kind: "box", name: "Show box", count: null }, 1)
        : write === "moveCopy"
          ? a.moveCopy(COPY, "home2")
          : a.placeCopy(COPY, 3);
    await act(async () => {});
    await press(YES);
    await pending;
    expect(writes()[1]).toMatchObject({ name, args: { takeDown: ["bsc"] } });
  });

  it("a split confirmed keeps its drawn line's placeholder, so a press on it reaches the server's line", async () => {
    const RAW = { _id: "copy1", cardId: "card1", variantId: "base1", setId: "set1", homeId: "home1", quantity: 2, lastUpdated: 1 };
    const IN_VARIANT = { variantId: "base1" };
    local.set("collection:copiesInVariant", IN_VARIANT, [RAW]);
    const rows = () => local.get("collection:copiesInVariant", IN_VARIANT) as (typeof RAW)[];
    let land!: (r: unknown) => void;
    const answer = new Promise((resolve) => (land = resolve));
    gate("collection:moveCopy", ["ebay"], (args: { copyId: string }) =>
      args.copyId === "copy1" ? answer : { copyId: "copy-home3", folded: false, split: false, from: { homeId: "home2", quantity: 1 } },
    );
    const a = actions();
    const first = a.moveCopy(COPY, "home2", { quantity: 1 });
    const firstDrawn = rows().find((r) => r._id !== "copy1")!._id;
    await act(async () => {});
    await press(YES);
    const drawn = rows().find((r) => r._id !== "copy1")!;
    expect(drawn._id).toBe(firstDrawn);

    const second = a.moveCopy({ ...COPY, id: drawn._id, homeId: "home2", quantity: 1 }, "home3");
    await act(async () => {});
    land({ copyId: "copy-real", folded: false, split: true, from: { homeId: "home1", quantity: 1 } });
    await act(async () => {
      await first;
    });
    // The second move would take it down too, and asks for itself.
    await act(async () => {});
    await press(YES);
    await act(async () => {
      await second;
    });
    expect(writes()[writes().length - 1]).toEqual({
      name: "collection:moveCopy",
      args: { copyId: "copy-real", toHomeId: "home3", takeDown: ["ebay"] },
    });
  });

  it("removing a photo asks, and so does a version change", async () => {
    gate("copyPhotos:remove", ["ebay"]);
    const photos = renderHook(() => useCopyPhotos()!, { wrapper }).result.current;
    const removing = photos.removePhoto(COPY, "front");
    await act(async () => {});
    await press(YES);
    await removing;
    expect(writes()[1]).toEqual({ name: "copyPhotos:remove", args: { copyId: "copy1", side: "front", takeDown: ["ebay"] } });

    cleanup();
    calls.list.length = 0;
    gate("copyVersion:changeVersion", ["myslabs"], { copyId: "copy1", merged: false });
    const change = renderHook(() => useChangeVersion()!, { wrapper }).result.current;
    const moving = change.change(COPY, { ...CARD, id: "card9" });
    await act(async () => {});
    await press(YES);
    await expect(moving).resolves.toEqual({ copyId: "copy1", merged: false });
    expect(writes()[1]).toEqual({ name: "copyVersion:changeVersion", args: { copyId: "copy1", cardId: "card9", takeDown: ["myslabs"] } });
  });

  describe("a batch's Undo, sent in parts", () => {
    const ids = Array.from({ length: 250 }, (_, i) => `n${i}`);
    const cards = ids.map((_, i) => ({ ...CARD, id: `card${i}` }));
    const PREVIOUS = { quantity: 1, homeId: "home1" };
    const added = () =>
      calls.answers.set("collection:addHaves", [
        ...ids.map((copyId, i) => ({ cardId: `card${i}`, copyId, merged: false })),
        { cardId: "cardS", copyId: "stacked", merged: true, previous: PREVIOUS },
      ]);
    const removedFor = (args: { copyIds: string[] }) => ({
      removed: args.copyIds.map((id) => ({ cardId: `of-${id}`, details: { quantity: 1, homeId: "home1" } })),
    });
    /** Refuses each part that holds one of `held` until eBay is confirmed. */
    const refusingPart = (...held: string[]) =>
      calls.answers.set("collection:removeCopies", (args: { copyIds: string[]; takeDown?: string[] }) => {
        if (held.some((id) => args.copyIds.includes(id)) && !args.takeDown) throw refusal("ebay");
        return removedFor(args);
      });
    const undoBatch = async () => {
      added();
      const result = await actions().addMany([...cards, { ...CARD, id: "cardS" }]);
      calls.list.length = 0;
      const undoing = result.undo();
      const settled = undoing.then(
        () => null,
        (e: unknown) => e,
      );
      await act(async () => {});
      return { settled };
    };
    const sent = () =>
      writes().map((w) => ({
        name: w.name,
        lines: (w.args as { copyIds?: string[] }).copyIds?.length,
        takeDown: (w.args as { takeDown?: string[] }).takeDown,
      }));

    it("goes 100 lines at a time, and each part asks for itself", async () => {
      refusingPart("n100", "n200");
      calls.answers.set("collection:updateCopy", (args: { takeDown?: string[] }) => {
        if (!args.takeDown) throw refusal("ebay");
        return { previous: { quantity: 2 } };
      });
      const { settled } = await undoBatch();
      await press(YES);
      // The second part's yes says nothing about the third, or the stacked line.
      await press(YES);
      await press(YES);
      expect(await settled).toBeNull();
      expect(sent()).toEqual([
        { name: "collection:removeCopies", lines: 100, takeDown: undefined },
        { name: "collection:removeCopies", lines: 100, takeDown: undefined },
        { name: "collection:removeCopies", lines: 100, takeDown: ["ebay"] },
        { name: "collection:removeCopies", lines: 50, takeDown: undefined },
        { name: "collection:removeCopies", lines: 50, takeDown: ["ebay"] },
        { name: "collection:updateCopy", lines: undefined, takeDown: undefined },
        { name: "collection:updateCopy", lines: undefined, takeDown: ["ebay"] },
      ]);
    });

    it("a no to a later part, after a yes to an earlier one, keeps the earlier parts", async () => {
      refusingPart("n100", "n200");
      const { settled } = await undoBatch();
      await press(YES);
      await press("Cancel");
      const error = (await settled) as TakeDownPartly;
      expect(error.words).toBe("Took back 200 of 251 cards. The rest are still in your collection.");
      expect(writes()).toHaveLength(4);
    });

    it("a no to the first part changes nothing", async () => {
      refusingPart("n0");
      const { settled } = await undoBatch();
      await press("Cancel");
      const error = await settled;
      expect(isTakeDownDeclined(error)).toBe(true);
      expect(error).not.toBeInstanceOf(TakeDownPartly);
      expect(writes()).toHaveLength(1);
    });

    it("a no partway stops, says how many came off, and its Undo puts those back", async () => {
      refusingPart("n200");
      calls.answers.set("collection:restoreCopy", { copyId: "back" });
      const { settled } = await undoBatch();
      await press("Cancel");
      const error = (await settled) as TakeDownPartly;
      expect(error).toBeInstanceOf(TakeDownPartly);
      expect(error.words).toBe("Took back 200 of 251 cards. The rest are still in your collection.");
      expect(writes()).toHaveLength(3);

      calls.list.length = 0;
      await act(async () => {
        await error.undo();
      });
      expect(writes()).toHaveLength(200);
      expect(writes()[0]).toEqual({
        name: "collection:restoreCopy",
        args: { cardId: "of-n0", details: { quantity: 1, homeId: "home1" } },
      });
    });

    it("a no partway through putting them back leaves only the rest for the next press", async () => {
      refusingPart("n100");
      calls.answers.set("collection:restoreCopy", (args: { cardId: string; takeDown?: string[] }) => {
        if (["of-n3", "of-n7"].includes(args.cardId) && !args.takeDown) throw refusal("bsc");
        return { copyId: "back" };
      });
      const { settled } = await undoBatch();
      await press("Cancel");
      const first = (await settled) as TakeDownPartly;

      calls.list.length = 0;
      const again = first.undo().then(
        () => null,
        (e: unknown) => e,
      );
      await act(async () => {});
      await press("Cancel");
      const second = (await again) as TakeDownPartly;
      expect(second.words).toBe("Put back 3 of 100 cards. The rest are still out of your collection.");

      calls.list.length = 0;
      const last = second.undo();
      await act(async () => {});
      await press(YES);
      // That yes was one card's own: the next refused one asks for itself.
      await press(YES);
      await act(async () => {
        await last;
      });
      expect((writes()[0].args as { cardId: string }).cardId).toBe("of-n3");
      expect(writes()[1].args).toMatchObject({ cardId: "of-n3", takeDown: ["bsc"] });
      expect(writes()[2].args).not.toHaveProperty("takeDown");
      expect((writes()[writes().length - 1].args as { cardId: string }).cardId).toBe("of-n99");
    });
  });
});
