/**
 * NEO-370 — the intake tab's leave-guard wiring. After "Done adding photos"
 * the tab arms `useLeaveGuard` until every column but Saved clears; the Done
 * memory (`doneRuns`) outlives a remount; a refused close disarms; a Back
 * answered "Stay" parks focus on Done, else the Reading & matching heading.
 *
 * The guard itself is the real hook (its own test pins the DOM mechanics);
 * the wrapper below only records the options the tab hands it.
 *
 * Also NEO-370's listing gate on the tab, as NEO-452 reshaped it: photos can be
 * dropped at any time and wait in the browser (`heldIntake`) until the run has
 * a home, a set and, for a box that lists, a condition. NEO-975: a missing
 * common price holds nothing; its note shows once a set is picked, until one is
 * set, and each card can carry its own price instead. And "See what's syncing"
 * after Done.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactNode, type Ref } from "react";
import { MemoryRouter, useLocation, useNavigate, useSearchParams } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageApiContext, type PageApi } from "../pageApi";
import { DRAWER_PARAM } from "../drawerParams";
import { printPriceStickers } from "@/lib/print/price-sticker-html";
import {
  LEAVE_INTAKE_LINE,
  PHOTO_NEWS_QUIET_MS,
  RUN_CLOSED_LINE,
  SAVED_SCANS_LINE,
} from "./realLanes";
import RealAddCardsTab, { STICKERS_NOT_RECORDED } from "./RealAddCardsTab";
import { STICKERS_NOT_PRINTED } from "../stickers/PrintPriceStickers";
import { SPEECH_AFTER_FOCUS_MS } from "./ScannerJoin";
import { intakeGateLine, SYNC_STATUS_LINK } from "../inventory/listing/ListingGate";
import { clearAllHeld, heldIntakeKey, holdFiles, readHeld } from "./heldIntake";
import type { ListingGateView } from "../data/types";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

const mocks = vi.hoisted(() => {
  const mutations = new Map<string, ReturnType<typeof vi.fn>>();
  type LocalStore = { getQuery: (ref: string, args: unknown) => unknown; setQuery: (ref: string, args: unknown, value: unknown) => void };
  type OptimisticUpdate = (local: LocalStore, args: unknown) => void;
  const optimistic = new Map<string, OptimisticUpdate>();
  return {
    mutations,
    optimistic,
    uploading: false,
    /** NEO-781 — the `enabled` argument of each `useDrillState` call, newest last. */
    drillEnabled: [] as (boolean | undefined)[],
    mutation(name: string) {
      let fn = mutations.get(name);
      if (!fn) {
        const made = vi.fn((..._args: unknown[]) => Promise.resolve(null));
        // NEO-1102 — the optimistic half a screen hands over is kept by name, for a test to run.
        fn = Object.assign(made, {
          withOptimisticUpdate: (update: OptimisticUpdate) => {
            optimistic.set(name, update);
            return made;
          },
        });
        mutations.set(name, fn);
      }
      return fn;
    },
    data: {
      run: null as unknown,
      /** Answer `run` whatever id is asked for: one test swaps the run under a fixed address. */
      runForAnyId: false,
      job: null as unknown,
      images: [] as unknown[],
      pairs: [] as unknown[],
      matches: [] as unknown[],
      /** NEO-939 — card ids `intakeMatchCards` has not answered yet (a wide run). */
      unread: new Set<string>(),
      /** NEO-939 — the card ids of each `intakeMatchCards` chunk last asked for, in order. */
      asked: [] as string[][],
      /** NEO-1102 — `listIntakeStickersToPrint`'s answer; undefined = loading. */
      toPrint: undefined as { anyPrinted: boolean; lines: { copyId: string; unprinted: number; saved: number }[] } | undefined,
      /** NEO-976 — whether the run should ask about sharing card photos (`askForRun`). */
      askSharing: false,
      /** NEO-939 — whether wide picks are on (`widePicksAvailable`). */
      widePicks: false,
      /** The listing gate the store answers (NEO-370); undefined = loading. */
      gate: undefined as ListingGateView | undefined,
      /** NEO-831 — what `useListing` answers: a store that lists (truthy) or the demo (undefined). */
      listing: undefined as object | undefined,
      side: "collection" as "collection" | "inventory",
      homes: [] as { id: string; name: string; kind: "binder" | "box" }[],
      /** NEO-931 — `homesOnSide` answers each side's own of `homes`, as the real one does (the Add Cards page). */
      sided: false,
      /** NEO-931 — the listing gate per home, over `gate`. */
      gateByHome: {} as Record<string, ListingGateView>,
      /** What `listMyIntakeRuns` answers. */
      recent: [] as unknown[],
      /** What `useContainers` answers; undefined = the shelf is still loading (NEO-416). */
      containers: [] as unknown[] | undefined,
      /** NEO-931 — every error `writeErrorMessage` has worded, in order. */
      worded: [] as string[],
      /** The signed-in user (`useAuth`); the held photos are keyed by it. */
      userId: "u1" as string | null,
      /** The caller's common prices in dollars by variant; undefined = loading. */
      common: {} as Record<string, number> | undefined,
      /** NEO-939 — the Common Prices stand-in isn't on the page. */
      pricesGone: false,
      // NEO-1098: what recent sales say, by `cardId|condition`, and each batch asked.
      sales: new Map<string, { lastSoldCents?: number; lowestListedCents?: number }>(),
      salesAsked: [] as { cardId: string; condition?: string; graded?: boolean }[][],
      suggestions: new Map<string, { suggestedCents: number; offer: "none" | "line" | "button" }>(),
      /** The store's cards by id, for the one a refused save names (NEO-844). */
      cards: {} as Record<string, unknown>,
      /** What the Cascade stand-in picks when "Pick it" is pressed. */
      pick: { variantId: "v1", title: "1988 Topps Base", name: "Base" },
      /** NEO-781 — whether the drill points at a checklist; "Back up" turns it off. */
      checklistOn: true,
      /** What "Drill to the next" moves the drill to. */
      nextPick: { variantId: "v2", title: "1989 Topps Base", name: "Base" },
      /** NEO-481 — the saved lines' own photos (`copyPhotos.photosOf`). */
      linePhotos: [] as unknown[] | undefined,
      /** NEO-481 — the store's copy-photo extension; undefined = none (the viewer opens view-only). */
      copyPhotos: undefined as unknown,
      /** The collector's usual condition (Profile → Settings); undefined = none set. */
      usualCondition: "Near Mint" as string | undefined,
    },
    upload: vi.fn(),
    setCommon: vi.fn(),
    undoCommon: vi.fn(),
    /** The undo of the last `run`, to press. */
    undo: { current: null as null | (() => Promise<void>) },
    /** Draw the real drop zone instead of the stand-in (NEO-452 tests drop on it). */
    realZone: { current: false },
    dropzone: [] as {
      disabled: boolean;
      describedBy?: string;
      hint?: string;
      tray?: ReactNode;
      inputRef?: Ref<HTMLInputElement>;
      onFiles: (files: File[]) => void;
    }[],
    guardOptions: [] as { onStay?: () => boolean }[],
    /** NEO-925 — the one-off lane's reads (`useOneOffQuery`): `(ref, args)`, ref the "module.fn" string. */
    oneOff: vi.fn(),
    /** NEO-925 — whether the one-off lane is ready (Clerk loaded, signed in). */
    oneOffReady: { current: true },
  };
});

/**
 * NEO-939 — a wide run reads its rows by card id and the cards apart. Both are
 * made here from `mocks.data.matches`, and answer the same object until what
 * they say changes, as the Convex client does.
 */
const wide = vi.hoisted(() => {
  type Card = { _id: string; cardNumber: string; cardName: string; variation?: string };
  type Row = Record<string, unknown> & {
    cardId?: string;
    card?: Card | null;
    candidates: Card[];
    variations: Card[];
    haveHere?: number;
    checklistId?: string;
    cardTitle?: string;
    compsLine?: string;
    soldSearchUrl?: string;
  };
  const rowsOf = new WeakMap<object, unknown[]>();
  const answers = new Map<string, unknown>();
  return {
    rows(matches: unknown[]) {
      let rows = rowsOf.get(matches);
      if (!rows) {
        rows = (matches as Row[]).map((match) => {
          const { card: _card, candidates, variations, haveHere: _have, hasPrintRun: _run, checklistId: _list, cardTitle: _title, compsLine: _comps, soldSearchUrl: _sold, ...row } = match;
          return { ...row, candidateIds: candidates.map((c) => c._id), variationIds: variations.map((c) => c._id) };
        });
        rowsOf.set(matches, rows);
      }
      return rows;
    },
    cards(matches: unknown[], cardIds: string[]) {
      const known = new Map<string, Record<string, unknown>>();
      for (const row of matches as Row[]) {
        for (const card of [...row.candidates, ...row.variations]) {
          if (!known.has(card._id)) known.set(card._id, { ...card, checklistId: "list1", title: undefined, haveHere: 0 });
        }
        if (row.card) {
          known.set(row.card._id, {
            ...row.card,
            checklistId: row.checklistId ?? "list1",
            title: row.cardTitle,
            compsLine: row.compsLine,
            soldSearchUrl: row.soldSearchUrl,
            hasPrintRun: row.hasPrintRun,
            haveHere: row.haveHere ?? 0,
          });
        }
      }
      const answer = cardIds.flatMap((id) => known.get(id) ?? []);
      const key = JSON.stringify([cardIds, answer]);
      if (!answers.has(key)) answers.set(key, answer);
      return answers.get(key);
    },
  };
});

/**
 * NEO-1073 — the server puts a `tile` on the lead row of each tile. A fixture row
 * that says nothing about one is a tile of its own; `tile: null` is a scan folded
 * into another row's tile. The same answer until the rows change, as the client's.
 */
const listed = vi.hoisted(() => {
  const answers = new WeakMap<object, unknown[]>();
  return (matches: unknown[]) => {
    let rows = answers.get(matches);
    if (!rows) {
      rows = (matches as Record<string, unknown>[]).map((row) => {
        if ("tile" in row) {
          if (row.tile) return row;
          const { tile: _tile, ...folded } = row;
          return folded;
        }
        if (!row.cardId || row.savedAt !== undefined || row.setAside) return row;
        return { ...row, tile: { pairIds: [row.pairId], copies: 1, canSplit: false, raises: false, bandPairId: row.pairId } };
      });
      answers.set(matches, rows);
    }
    return rows;
  };
});

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ userId: mocks.data.userId }) }));
// NEO-831 — the sticker printer: what a run's print hands it.
vi.mock("@/lib/print/price-sticker-html", () => ({ printPriceStickers: vi.fn(async () => {}) }));
// `api.<module>.<fn>` is the string "module.fn", so the mocks route by name.
vi.mock("@/convex/_generated/api", () => ({
  api: new Proxy({}, { get: (_t, mod: string) => new Proxy({}, { get: (_u, fn: string) => `${mod}.${fn}` }) }),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    switch (ref) {
      case "intakeRuns.getIntakeRun": {
        // Only for its own id, as the server does: any other run is still loading. null = gone.
        const run = mocks.data.run as { _id?: string } | null | undefined;
        return run && !mocks.data.runForAnyId && run._id !== (args as { runId: string }).runId ? undefined : run;
      }
      case "intakeRuns.listMyIntakeRuns":
        return mocks.data.recent;
      case "placeholderPipeline.getPlaceholderJob":
        return mocks.data.job;
      case "placeholderPipeline.listPlaceholderImages":
        return mocks.data.images;
      case "placeholderPipeline.listPlaceholderPairs":
        return mocks.data.pairs;
      case "intakeRuns.listIntakeMatches":
        return listed(mocks.data.matches);
      case "intakeChecklistPanel.checklistCommonPrice": {
        // NEO-1098: the set's line, with the price the store's stand-in holds.
        const { variantId } = args as { variantId: string };
        if (mocks.data.common === undefined) return undefined;
        const season = ({ v1: "1988", v2: "1989", v3: "1990" } as Record<string, string>)[variantId] ?? "1991";
        const dollars = mocks.data.common[variantId];
        return {
          variantId,
          set: { _id: `set-${season}`, name: "Topps", season, sport: { _id: "sp", name: "Baseball" }, manufacturer: { _id: "m", name: "Topps" } },
          variant: { _id: variantId, level: "variantType", name: "Base", kind: "base", variantType: { _id: variantId, name: "Base" }, insert: null, parallel: null },
          title: (mocks.data.run as { variantTitle?: string } | null)?.variantTitle ?? `${season} Topps Base`,
          priceCents: dollars === undefined ? null : Math.round(dollars * 100),
        };
      }
      case "intakeRuns.listIntakeStickersToPrint":
        return mocks.data.toPrint;
      case "intakeRuns.listIntakeMatchRows":
        return wide.rows(listed(mocks.data.matches));
      case "stockPhotoConsent.askForRun":
        return mocks.data.askSharing;
      case "intakeIdentify.widePicksAvailable":
        return mocks.data.widePicks;
      case "copyPhotos.photosOf":
        // Only the lines asked for, as the server answers.
        return (mocks.data.linePhotos as { copyId: string }[] | undefined)?.filter((p) =>
          (args as { copyIds: string[] }).copyIds.includes(p.copyId),
        );
      default:
        return undefined;
    }
  },
  useQueries: (requests: Record<string, { args: { cardIds: string[] } }>) => {
    mocks.data.asked = Object.values(requests).map(({ args }) => args.cardIds);
    return Object.fromEntries(
      Object.entries(requests).map(([key, { args }]) => [
        key,
        args.cardIds.some((id) => mocks.data.unread.has(id)) ? undefined : wide.cards(mocks.data.matches, args.cardIds),
      ]),
    );
  },
  useMutation: (ref: string) => mocks.mutation(ref),
  useAction: (ref: string) => mocks.mutation(ref),
}));
vi.mock("../data/store", async () => {
  const { createContext, createElement, useContext } = await import("react");
  const SideOver = createContext<string | null>(null);
  return {
  SideProvider: ({ value, children }: { value: string; children: ReactNode }) =>
    createElement(SideOver.Provider, { value }, children),
  useSide: () => useContext(SideOver) ?? mocks.data.side,
  useContainers: () => mocks.data.containers,
  homesOnSide: (_containers: unknown, side: string) =>
    mocks.data.sided ? mocks.data.homes.filter((h) => (h.kind === "box") === (side === "inventory")) : mocks.data.homes,
  useDefaultCondition: () => mocks.data.usualCondition,
  useListingGate: (homeId: string | null) => mocks.data.gateByHome[homeId ?? ""] ?? mocks.data.gate,
  useListing: () => mocks.data.listing,
  useCommonPrices: () => mocks.data.common,
  useSuggestedPrices: () => mocks.data.suggestions,
  cardPricesKey: (cardId: string, condition?: string, graded?: boolean) =>
    `${cardId}|${condition ?? ""}${graded ? "|graded" : ""}`,
  useCardPrices: (asks: { cardId: string; condition?: string; graded?: boolean }[]) => {
    mocks.data.salesAsked.push(asks);
    return mocks.data.sales;
  },
  useCopyPhotos: () => mocks.data.copyPhotos,
  useCollectionActions: () => ({ setCommonPrice: mocks.setCommon }),
  writeErrorMessage: (e: unknown) => {
    const words = e instanceof Error ? e.message : "Something went wrong.";
    mocks.data.worded.push(words);
    return words;
  },
  isCommonPriceRefusal: (e: unknown) => (e as { data?: { code?: string } } | null)?.data?.code === "COMMON_PRICE_NEEDED",
  commonPriceRefusalVariant: (e: unknown) => (e as { data?: { variantId?: string } } | null)?.data?.variantId,
  useCard: (id: string | null) => (id ? (mocks.data.cards[id] ?? null) : null),
  };
});
// The picked set's checklist is the Checklists tab's own component and has its
// own test (AddCardsChecklist.test.tsx); here it is a stand-in that shows what it was handed.
vi.mock("./AddCardsChecklist", () => ({
  default: ({ variantId, title, homeId }: { variantId: string; title: string | null; homeId: string | null }) => (
    <section aria-label="Checklist stand-in" data-variant={variantId} data-home={homeId ?? ""}>
      {title}
    </section>
  ),
}));
// NEO-939 — a wide pick's checklist and its common prices have their own tests.
vi.mock("./WidePickChecklist", async (original) => ({
  ...(await original<typeof import("./WidePickChecklist")>()),
  default: ({ title, homeKind, savedRows }: { title: string | null; homeKind: string; savedRows: unknown[] }) => (
    <section aria-label="Wide checklist stand-in" data-kind={homeKind} data-saved={JSON.stringify(savedRows)}>
      {title}
    </section>
  ),
}));
// NEO-1098 — Common Prices has its own tests. One checklist's line is the real
// one here; a wide run's list is a stand-in wearing the marks "Go to Common
// Prices" looks for (CommonPrices.test.tsx pins them on the real one).
vi.mock("./CommonPrices", async (original) => {
  const { default: Real } = await original<typeof import("./CommonPrices")>();
  return {
    default: (props: Parameters<typeof Real>[0]) => {
      if (props.runId === undefined) return <Real {...props} />;
      return mocks.data.pricesGone ? null : (
        <section aria-label="Common Prices stand-in" data-common-prices="">
          <h3 tabIndex={-1}>Prices</h3>
          <input aria-label="Stand-in typed price" data-price-field="list1" defaultValue="0.25" />
          <input aria-label="Stand-in empty price" data-price-field="list2" />
        </section>
      );
    },
  };
});
vi.mock("@/src/hooks/useWarmPreprocess", () => ({ useWarmPreprocess: () => undefined }));
// NEO-925 — the Fits suggestions are read on the one-off lane (plain HTTP); here a spy answers.
vi.mock("@/src/hooks/useOneOffQuery", () => ({
  useOneOffQuery: () => ({ query: mocks.oneOff, ready: mocks.oneOffReady.current }),
}));
vi.mock("@/src/hooks/usePlaceholderUpload", () => ({
  usePlaceholderUpload: () => ({ uploading: mocks.uploading, upload: mocks.upload }),
}));
vi.mock("@/src/hooks/useLeaveGuard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/hooks/useLeaveGuard")>();
  return {
    ...actual,
    useLeaveGuard: (active: boolean, message: string, options: { onStay?: () => boolean } = {}) => {
      mocks.guardOptions.push(options);
      actual.useLeaveGuard(active, message, options);
    },
  };
});
// The real zone has its own test (dropzone.test.tsx). Most tests here record what
// the tab hands it and drop through a stand-in; the NEO-452 tests draw the real
// one (`realZone`), so a drop travels the way a collector's does.
vi.mock("@/app/print/placeholders/dropzone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/print/placeholders/dropzone")>();
  return {
    Dropzone: (p: Parameters<typeof actual.Dropzone>[0]) => {
      mocks.dropzone.push(p);
      if (mocks.realZone.current) return <actual.Dropzone {...p} />;
      return (
        <div>
          <input
            ref={p.inputRef}
            type="file"
            aria-disabled={p.disabled || undefined}
            aria-describedby={p.describedBy}
            aria-label="Drag your card photos here, or browse your files"
          />
          <span>{p.hint}</span>
          {p.tray}
        </div>
      );
    },
  };
});
// ParamLink needs the page's mode provider (and the real store); a plain link
// with the same href stands in.
vi.mock("../mode", () => ({
  ParamLink: ({ search, children, className }: { search: Record<string, string>; children: ReactNode; className?: string }) => (
    <a href={`?${new URLSearchParams(search).toString()}`} className={className}>
      {children}
    </a>
  ),
}));
// The shared scan picture has its own test (scan-image.test.tsx). This stand-in
// keeps its contract: with `onOpen` it is a button named `openLabel`, and it
// shows which edit it was handed (`pending`) and the version it reads.
vi.mock("@/app/print/placeholders/scan-image", () => ({
  ScanImage: ({
    onOpen,
    openLabel,
    pending,
    version,
    className,
  }: {
    onOpen?: (from: HTMLElement) => void;
    openLabel?: string;
    pending?: { status: string };
    version?: number;
    className?: string;
  }) =>
    onOpen ? (
      <button
        type="button"
        aria-label={openLabel}
        data-pending={pending?.status}
        data-version={version}
        onClick={(e) => onOpen(e.currentTarget)}
      >
        scan
        <img alt="" className={className} />
      </button>
    ) : (
      <span>scan</span>
    ),
}));
// The set pick: the real cascade has its own tests. This one reaches a checklist
// whenever "Pick it" is pressed, the way the real one does on its last click. The
// other buttons are the drill's other moves (NEO-781: the panel follows the drill live):
// Enter on an empty box, backing up to no checklist, and drilling to another variant.
vi.mock("../catalog/Cascade", () => ({
  default: ({
    onReachedChecklist,
    onStop,
    onDrill,
  }: {
    onReachedChecklist: () => boolean;
    onStop: () => void;
    onDrill: (next: object) => void;
  }) => (
    <>
      <button type="button" onClick={() => onReachedChecklist()}>
        Pick it
      </button>
      {mocks.data.widePicks && (
        <button type="button" onClick={() => onDrill({ sport: "any-sport" })}>
          Pick any sport
        </button>
      )}
      <button type="button" onClick={() => onStop()}>
        Enter on empty
      </button>
      <button
        type="button"
        onClick={() => {
          mocks.data.checklistOn = false;
          onDrill({});
        }}
      >
        Back up
      </button>
      <button
        type="button"
        onClick={() => {
          mocks.data.pick = mocks.data.nextPick;
          mocks.data.checklistOn = true;
          onDrill({});
        }}
      >
        Drill to the next
      </button>
    </>
  ),
}));
vi.mock("../catalog/useDrillState", () => ({
  useDrillState: (_url: unknown, enabled?: boolean) => {
    mocks.drillEnabled.push(enabled);
    return {
    checklist: mocks.data.checklistOn ? { variantId: mocks.data.pick.variantId, name: mocks.data.pick.name } : null,
    checklistTitle: mocks.data.checklistOn ? mocks.data.pick.title : null,
    // NEO-939: what a wide-pick drill also reads.
    drill: { sport: null, year: null, brand: null, set: null, variant: null, sub: null },
    columns: [],
    };
  },
}));
// A dialog in place, without the portal and focus trap (the Overlay's own tests): the
// tab's keys tell the card drawer's dialog from any other (the photo viewer's) by it.
vi.mock("../../prototypes/p1/Overlay", () => ({
  default: ({ children, labelledBy }: { children: ReactNode; labelledBy?: string }) => (
    <div role="dialog" aria-labelledby={labelledBy}>
      {children}
    </div>
  ),
}));

let confirm: ReturnType<typeof vi.fn>;
const notify = vi.fn();
const openCard = vi.fn();
const pageApi = {
  notify,
  openCard,
  inform: vi.fn(),
  // The real one shows the message and a toast with Undo; here the undo is kept for the test to press.
  run: async (write: () => Promise<{ undo: () => Promise<void> }>) => {
    try {
      const result = await write();
      mocks.undo.current = result.undo;
      return result;
    } catch (error) {
      notify(error instanceof Error ? error.message : "Something went wrong.");
      return null;
    }
  },
} as unknown as PageApi;

let seq = 0;
/** A fresh run per test: `doneRuns` is module state and would leak between them. */
const freshRunId = () => `intakerun${String(++seq).padStart(8, "0")}`;

const photo = (entryIndex: number) => ({ entryIndex, originalName: `scan-${entryIndex}.jpg`, status: "done" });

function setRun(
  runId: string,
  {
    open = true,
    images = [photo(0)],
    homeKind = "binder",
    variantId = "v1",
    closedBy,
  }: {
    open?: boolean;
    images?: unknown[];
    homeKind?: "binder" | "box";
    variantId?: string | null;
    closedBy?: "user" | "idle";
  } = {},
) {
  mocks.data.run = {
    _id: runId,
    jobId: `job-${runId}`,
    homeId: "home1",
    homeName: homeKind === "box" ? "For sale" : "Binder",
    homeKind,
    // A run from before NEO-452 may have no set (`variantId: null` here).
    ...(variantId ? { variantId, variantName: "1988 Topps Base" } : {}),
    lastActivityAt: 0,
  };
  mocks.data.job = { status: open ? "collecting" : "closed", streamClosedBy: closedBy };
  // One read photo that is in no pair sits in the Reading & matching column: not clear.
  mocks.data.images = images;
  mocks.data.pairs = [];
  mocks.data.matches = [];
  mocks.data.toPrint = undefined;
  mocks.data.unread.clear();
}

function Tab({ runId }: { runId: string }) {
  return (
    <MemoryRouter initialEntries={[`/collection/final/intake?run=${runId}`]}>
      <PageApiContext.Provider value={pageApi}>
        <a href="/inventory" onClick={preventNav}>
          Inventory
        </a>
        <RealAddCardsTab selectedCardId={null} />
      </PageApiContext.Provider>
    </MemoryRouter>
  );
}

const pressDone = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Done adding photos" }));
  await act(async () => {});
};
const clickLink = () => fireEvent.click(screen.getByText("Inventory"));
const closeStream = () => mocks.mutation("placeholderStream.closePlaceholderStream");

beforeEach(() => {
  clearAllHeld();
  confirm = vi.fn(() => false);
  // happy-dom has no window.confirm: put one in place for each test.
  Object.defineProperty(window, "confirm", { value: confirm, configurable: true, writable: true });
  landed = vi.fn();
  mocks.drillEnabled.length = 0;
  mocks.mutations.clear();
  mocks.guardOptions.length = 0;
  mocks.dropzone.length = 0;
  mocks.data.gate = undefined;
  mocks.data.listing = undefined;
  mocks.data.side = "collection";
  mocks.data.homes = [];
  mocks.data.sided = false;
  mocks.data.runForAnyId = false;
  mocks.data.gateByHome = {};
  mocks.data.recent = [];
  mocks.data.containers = [];
  mocks.data.worded = [];
  mocks.data.userId = "u1";
  mocks.data.usualCondition = "Near Mint";
  mocks.data.common = {};
  mocks.data.pricesGone = false;
  mocks.data.sales = new Map();
  mocks.data.salesAsked = [];
  mocks.data.asked = [];
  mocks.data.widePicks = false;
  mocks.data.cards = {};
  mocks.data.linePhotos = [];
  mocks.data.copyPhotos = undefined;
  mocks.data.pick = { variantId: "v1", title: "1988 Topps Base", name: "Base" };
  mocks.data.checklistOn = true;
  mocks.data.nextPick = { variantId: "v2", title: "1989 Topps Base", name: "Base" };
  mocks.realZone.current = false;
  mocks.undo.current = null;
  mocks.upload.mockReset();
  mocks.setCommon.mockReset().mockResolvedValue({ undo: mocks.undoCommon });
  mocks.undoCommon.mockReset().mockResolvedValue(undefined);
  notify.mockClear();
  // NEO-939: a wide run's Review reads the card's versions; none unless a test says.
  mocks.oneOff.mockReset().mockImplementation(async (ref: string) =>
    ref === "intakeRuns.intakeVersionChoices" ? { versions: [], tiedSets: [], truncated: false } : [],
  );
  mocks.oneOffReady.current = true;
});
afterEach(() => {
  cleanup();
});
let landed: ReturnType<typeof vi.fn>;
/** On the link itself (after the document-level guard): records whether the guard cancelled the click, then stops the navigation. */
const preventNav = (e: { defaultPrevented: boolean; preventDefault: () => void }) => {
  landed(e.defaultPrevented);
  e.preventDefault();
};

describe("RealAddCardsTab leave guard", () => {
  it("does not ask before Done adding photos is pressed", async () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks with the leave-intake line when an in-app link is clicked after Done, and Stay keeps the user", async () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    await pressDone();
    expect(closeStream()).toHaveBeenCalledWith({ jobId: `job-${runId}` });
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
    // The guard's capture-phase listener ran first and cancelled the click.
    expect(landed).not.toHaveBeenCalledWith(false);
  });

  it("lets the link through when the user answers Leave anyway", async () => {
    const runId = freshRunId();
    setRun(runId);
    confirm.mockReturnValue(true);
    render(<Tab runId={runId} />);
    await pressDone();
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(landed).toHaveBeenCalledWith(false);
  });

  it("disarms the guard when closing the stream is refused", async () => {
    const runId = freshRunId();
    setRun(runId);
    closeStream().mockRejectedValue(new Error("The run could not be closed."));
    render(<Tab runId={runId} />);
    await pressDone();
    await waitFor(() => expect(notify).toHaveBeenCalledWith("The run could not be closed."));
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("disarms the guard once every column but Saved is clear", async () => {
    const runId = freshRunId();
    setRun(runId);
    const { rerender } = render(<Tab runId={runId} />);
    await pressDone();
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);

    setRun(runId, { images: [] }); // the photo was paired and saved: nothing left in the columns
    rerender(<Tab runId={runId} />);
    await act(async () => {});
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("still asks after a remount, because the Done memory outlives the component", async () => {
    const runId = freshRunId();
    setRun(runId);
    const first = render(<Tab runId={runId} />);
    await pressDone();
    first.unmount();

    render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    clickLink();
    expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
  });

  it("forgets a Done once the columns clear, so a remount does not ask", async () => {
    const runId = freshRunId();
    setRun(runId);
    const first = render(<Tab runId={runId} />);
    await pressDone();
    setRun(runId, { images: [] });
    first.rerender(<Tab runId={runId} />);
    await act(async () => {});
    first.unmount();

    setRun(runId); // a late photo lands in the same run
    render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not leak one run's Done into another run", async () => {
    const first = freshRunId();
    setRun(first);
    const one = render(<Tab runId={first} />);
    await pressDone();
    one.unmount();

    const second = freshRunId();
    setRun(second);
    render(<Tab runId={second} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* NEO-459 — closed from anywhere is Done                              */
/* ------------------------------------------------------------------ */

describe("RealAddCardsTab, a run the collector closed from elsewhere (NEO-459)", () => {
  const syncLink = () => screen.queryByRole("link", { name: SYNC_STATUS_LINK });
  const SYNCS: ListingGateView = { syncing: true, applies: true, commonPriceRequired: true, commonPriceCents: 25, variantHasCards: true };
  const closedLine = () => screen.queryByText(RUN_CLOSED_LINE);

  /** Open and on screen, then the close lands by query, as it does from the scanner app. */
  const closedWhileWatching = async (closedBy: "user" | "idle", options: { homeKind?: "binder" | "box" } = {}) => {
    const runId = freshRunId();
    setRun(runId, options);
    const view = render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    const land = async () => {
      setRun(runId, { ...options, open: false, closedBy });
      view.rerender(<Tab runId={runId} />);
      await act(async () => {});
    };
    return { runId, land, ...view };
  };

  it("asks before leaving while the columns work, with Done never pressed here", async () => {
    const { land } = await closedWhileWatching("user");
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    await land();
    expect(closeStream()).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Done adding photos" })).toBeNull();
    screen.getByText("This run's photos are all in. To add more, start a new run.");
    clickLink();
    expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
  });

  it("an idle sweep's close stays as it was: no guard, no link, no line", async () => {
    mocks.data.gate = SYNCS;
    const { land } = await closedWhileWatching("idle", { homeKind: "box" });
    await land();
    screen.getByText("This run's photos are all in. To add more, start a new run.");
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(syncLink()).toBeNull();
    expect(closedLine()).toBeNull();
  });

  it("links to Sync status on a box that syncs, in its live region", async () => {
    mocks.data.gate = SYNCS;
    const { land } = await closedWhileWatching("user", { homeKind: "box" });
    expect(syncLink()).toBeNull();
    await land();
    expect(syncLink()?.closest('[role="status"]')).not.toBeNull();
  });

  it("disarms once the columns clear, and keeps the link for the sync that just went", async () => {
    mocks.data.gate = SYNCS;
    const { land, rerender, runId } = await closedWhileWatching("user", { homeKind: "box" });
    await land();
    setRun(runId, { open: false, closedBy: "user", homeKind: "box", images: [] });
    rerender(<Tab runId={runId} />);
    await act(async () => {});
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(syncLink()).not.toBeNull();
  });

  it("mounting on a run already closed by the collector arms nothing and shows no link: a reload stays as it was", async () => {
    // A first mount with nothing in `doneRuns` is what a reload looks like, and
    // the job reads the same whether the button or the scanner app closed it.
    mocks.data.gate = SYNCS;
    const runId = freshRunId();
    setRun(runId, { open: false, closedBy: "user", homeKind: "box" });
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    await act(async () => {});
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(syncLink()).toBeNull();
  });

  it("a later visit to a closed and settled run asks nothing and shows no link", async () => {
    mocks.data.gate = SYNCS;
    const runId = freshRunId();
    setRun(runId, { open: false, closedBy: "user", homeKind: "box", images: [] });
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    await act(async () => {});
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(syncLink()).toBeNull();
  });

  it("a close first seen while the job loads is not a landing", async () => {
    mocks.data.gate = SYNCS;
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.job = undefined;
    const view = render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    setRun(runId, { open: false, closedBy: "user", homeKind: "box" });
    view.rerender(<Tab runId={runId} />);
    await act(async () => {});
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(syncLink()).toBeNull();
    expect(closedLine()).toBeNull();
  });

  it("open, then loading, then closed is not a landing either", async () => {
    const { rerender, runId } = await closedWhileWatching("user");
    mocks.data.job = undefined;
    rerender(<Tab runId={runId} />);
    await act(async () => {});
    setRun(runId, { open: false, closedBy: "user" });
    rerender(<Tab runId={runId} />);
    await act(async () => {});
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
    expect(closedLine()).toBeNull();
  });

  it("still asks after a remount, because a live close goes into the Done memory", async () => {
    const { land, unmount, runId } = await closedWhileWatching("user");
    await land();
    unmount();
    setRun(runId, { open: false, closedBy: "user" });
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    clickLink();
    expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
  });

  it("forgets a live close once the columns clear, so a remount does not ask", async () => {
    const { land, rerender, unmount, runId } = await closedWhileWatching("user");
    await land();
    setRun(runId, { open: false, closedBy: "user", images: [] });
    rerender(<Tab runId={runId} />);
    await act(async () => {});
    unmount();

    setRun(runId, { open: false, closedBy: "user" }); // a card brought back from Set aside
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("a live close on columns already clear keeps the link here, and a remount forgets it", async () => {
    mocks.data.gate = SYNCS;
    const runId = freshRunId();
    setRun(runId, { homeKind: "box", images: [] });
    const view = render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    setRun(runId, { open: false, closedBy: "user", homeKind: "box", images: [] });
    view.rerender(<Tab runId={runId} />);
    await act(async () => {});
    expect(syncLink()).not.toBeNull();
    view.unmount();

    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    await act(async () => {});
    expect(syncLink()).toBeNull();
  });

  it("a press on clear columns isn't put back in the Done memory when its own close lands", async () => {
    mocks.data.gate = SYNCS;
    const runId = freshRunId();
    setRun(runId, { homeKind: "box", images: [] });
    const view = render(<Tab runId={runId} />);
    await pressDone(); // the columns are clear, so `doneRuns` has already let go
    setRun(runId, { open: false, closedBy: "user", homeKind: "box", images: [] });
    view.rerender(<Tab runId={runId} />);
    await act(async () => {});
    expect(syncLink()).not.toBeNull();
    view.unmount();

    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    await act(async () => {});
    expect(syncLink()).toBeNull();
  });

  it("a press still behaves as today, and the close it causes doesn't stack a second ask", async () => {
    const runId = freshRunId();
    setRun(runId);
    const view = render(<Tab runId={runId} />);
    await pressDone();
    expect(closeStream()).toHaveBeenCalledTimes(1);
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);
    setRun(runId, { open: false, closedBy: "user" });
    view.rerender(<Tab runId={runId} />);
    await act(async () => {});
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  describe("the close said out loud", () => {
    it("says it once when the close lands on screen", async () => {
      const { land } = await closedWhileWatching("user");
      expect(closedLine()).toBeNull();
      await land();
      expect(closedLine()?.getAttribute("role")).toBe("status");
    });

    it("says it for a press too, when the close that press caused lands", async () => {
      const runId = freshRunId();
      setRun(runId);
      const view = render(<Tab runId={runId} />);
      await pressDone();
      expect(closedLine()).toBeNull();
      setRun(runId, { open: false, closedBy: "user" });
      view.rerender(<Tab runId={runId} />);
      await act(async () => {});
      expect(closedLine()).not.toBeNull();
    });

    it("says nothing on opening a run that was already closed", async () => {
      const runId = freshRunId();
      setRun(runId, { open: false, closedBy: "user" });
      render(<Tab runId={runId} />);
      await screen.findByRole("heading", { name: "Reading & matching" });
      await act(async () => {});
      expect(closedLine()).toBeNull();
    });
  });

  describe("focus when the close takes the control that held it", () => {
    it("from Done adding photos, lands on the Reading & matching heading", async () => {
      const { land } = await closedWhileWatching("user");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      await land();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
    });

    it("from inside the Scanner code panel, lands on the Reading & matching heading", async () => {
      mocks.mutation("intakeScanner.scannerCodeForIntakeRun").mockResolvedValue("AB3X7K");
      const { land } = await closedWhileWatching("user");
      fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
      const icon = await screen.findByRole("button", { name: "Copy scanner code" });
      act(() => icon.focus());
      await land();
      expect(screen.queryByRole("group", { name: "Scanner code" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
    });

    it("leaves focus alone when the collector is working elsewhere on the screen", async () => {
      const { land } = await closedWhileWatching("user");
      const defaults = screen.getByRole("button", { name: /^Defaults:/ });
      act(() => defaults.focus());
      await land();
      expect(document.activeElement).toBe(defaults);
    });

    it("doesn't grab focus for someone who had none in the screen's controls", async () => {
      const { land } = await closedWhileWatching("user");
      expect(document.activeElement).toBe(document.body);
      await land();
      expect(document.activeElement).toBe(document.body);
    });

    it("an idle sweep's close parks focus the same, because it takes the same controls", async () => {
      const { land } = await closedWhileWatching("idle");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      await land();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
    });

    it("an idle sweep's close parks focus from the drop zone too, and still arms nothing and says nothing", async () => {
      mocks.data.gate = SYNCS;
      const { land } = await closedWhileWatching("idle", { homeKind: "box" });
      act(() => screen.getByLabelText(ZONE_NAME).focus());
      await land();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
      expect(closedLine()).toBeNull();
      expect(syncLink()).toBeNull();
      clickLink();
      expect(confirm).not.toHaveBeenCalled();
    });

    it("an idle sweep's close leaves focus alone when it is elsewhere on the screen", async () => {
      const { land } = await closedWhileWatching("idle");
      const defaults = screen.getByRole("button", { name: /^Defaults:/ });
      act(() => defaults.focus());
      await land();
      expect(document.activeElement).toBe(defaults);
    });

    it("parks when a run turns out closed as its job loads, with focus in the drop zone", async () => {
      const runId = freshRunId();
      setRun(runId);
      mocks.data.job = undefined;
      const view = render(<Tab runId={runId} />);
      act(() => screen.getByLabelText(ZONE_NAME).focus());
      setRun(runId, { open: false });
      view.rerender(<Tab runId={runId} />);
      await act(async () => {});
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
    });

    it("Done leaving without a close (its job reloading) doesn't leave a later close grabbing focus", async () => {
      const { land, rerender, runId } = await closedWhileWatching("user");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      mocks.data.job = undefined;
      rerender(<Tab runId={runId} />);
      await act(async () => {});
      expect(document.activeElement).toBe(document.body);
      setRun(runId);
      rerender(<Tab runId={runId} />);
      await act(async () => {});
      await land();
      expect(document.activeElement).toBe(document.body);
    });
  });

  describe("the close line and the focus move", () => {
    const NOW = { toFake: ["setTimeout", "clearTimeout"] as ("setTimeout" | "clearTimeout")[] };
    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits after focus parks, so the heading is read first", async () => {
      const { land } = await closedWhileWatching("user");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      vi.useFakeTimers(NOW);
      await land();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Reading & matching" }));
      expect(closedLine()).toBeNull();
      act(() => {
        vi.advanceTimersByTime(SPEECH_AFTER_FOCUS_MS - 1);
      });
      expect(closedLine()).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(closedLine()?.getAttribute("role")).toBe("status");
    });

    it("the Done memory doesn't wait with it", async () => {
      const { land } = await closedWhileWatching("user");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      vi.useFakeTimers(NOW);
      await land();
      clickLink();
      expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
    });

    it("says it right away when focus didn't move", async () => {
      const { land } = await closedWhileWatching("user");
      const defaults = screen.getByRole("button", { name: /^Defaults:/ });
      act(() => defaults.focus());
      vi.useFakeTimers(NOW);
      await land();
      expect(document.activeElement).toBe(defaults);
      expect(closedLine()).not.toBeNull();
    });

    it("drops the wait when the screen goes away during it", async () => {
      const { land, unmount } = await closedWhileWatching("user");
      act(() => screen.getByRole("button", { name: "Done adding photos" }).focus());
      vi.useFakeTimers(NOW);
      await land();
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("what the close says, in all", () => {
    const heard = (container: HTMLElement) =>
      [...container.querySelectorAll('[role="status"]')].map((el) => el.textContent ?? "").filter(Boolean);

    it("a landing adds the run's line and the close line: the summary's words stay as they were", async () => {
      const { land, container } = await closedWhileWatching("user");
      const before = heard(container);
      expect(before).toEqual(["0 saved."]);
      await land();
      // The first is the closed run's own line (NEO-446 `runNotice`), which any close shows.
      expect(heard(container)).toEqual([
        "This run's photos are all in. To add more, start a new run.",
        "0 saved.",
        RUN_CLOSED_LINE,
      ]);
    });

    it("a press changes none of them until the close lands", async () => {
      const runId = freshRunId();
      setRun(runId);
      const { container } = render(<Tab runId={runId} />);
      const before = heard(container);
      await pressDone();
      expect(heard(container)).toEqual(before);
    });
  });

  describe("moving between runs on Back and Forward", () => {
    const history = { go: (_delta: number) => {} };
    function Moves() {
      const navigate = useNavigate();
      useEffect(() => {
        history.go = (delta) => void navigate(delta);
      }, [navigate]);
      return null;
    }
    /** Run A on screen with run B one Back away. */
    const onA = async (a: string, b: string, options: { homeKind?: "binder" | "box" } = {}) => {
      setRun(a, options);
      const screenNow = () => (
        <MemoryRouter initialEntries={[`/collection/final/intake?run=${b}`, `/collection/final/intake?run=${a}`]} initialIndex={1}>
          <PageApiContext.Provider value={pageApi}>
            <Moves />
            <a href="/inventory" onClick={preventNav}>
              Inventory
            </a>
            <RealAddCardsTab selectedCardId={null} />
          </PageApiContext.Provider>
        </MemoryRouter>
      );
      const view = render(screenNow());
      await screen.findByRole("button", { name: "Done adding photos" });
      const to = async (run: string, delta: number, runOptions: Parameters<typeof setRun>[1] = options) => {
        setRun(run, runOptions);
        await act(async () => history.go(delta));
      };
      const refresh = async () => {
        view.rerender(screenNow());
        await act(async () => {});
      };
      return { to, refresh };
    };

    it("a Done on one run doesn't arm the next, and comes back with its own run", async () => {
      mocks.data.gate = SYNCS;
      const [a, b] = [freshRunId(), freshRunId()];
      const { to } = await onA(a, b, { homeKind: "box" });
      await pressDone();
      expect(syncLink()).not.toBeNull();

      confirm.mockReturnValue(true);
      await to(b, -1);
      expect(syncLink()).toBeNull();
      confirm.mockClear();
      clickLink();
      expect(confirm).not.toHaveBeenCalled();

      await to(a, 1);
      expect(syncLink()).not.toBeNull();
      clickLink();
      expect(confirm).toHaveBeenCalledWith(LEAVE_INTAKE_LINE);
    });

    it("one run's close line doesn't stand on the next", async () => {
      const [a, b] = [freshRunId(), freshRunId()];
      const { refresh, to } = await onA(a, b);
      setRun(a, { open: false, closedBy: "user" });
      await refresh();
      expect(closedLine()).not.toBeNull();
      await to(b, -1);
      expect(closedLine()).toBeNull();
    });

    it("an open run followed by one already closed isn't a close landing", async () => {
      mocks.data.gate = SYNCS;
      const [a, b] = [freshRunId(), freshRunId()];
      const { to } = await onA(a, b, { homeKind: "box" });
      await to(b, -1, { open: false, closedBy: "user", homeKind: "box" });
      await act(async () => {});
      expect(closedLine()).toBeNull();
      expect(syncLink()).toBeNull();
      clickLink();
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  it("passes axe in light and dark, closed from elsewhere with the link showing", async () => {
    mocks.data.gate = SYNCS;
    const { land, container, rerender, runId } = await closedWhileWatching("user", { homeKind: "box" });
    await land();
    await expectAccessibleInBothModes(container, {
      label: "Intake, closed from elsewhere",
      rerender: () => rerender(<Tab runId={runId} />),
    });
  });
});

describe("RealAddCardsTab parkFocus", () => {
  const onStay = () => mocks.guardOptions.at(-1)?.onStay;

  it("hands the guard a Stay handler that focuses Done adding photos when it is drawn", async () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    const done = await screen.findByRole("button", { name: "Done adding photos" });
    expect(done.getAttribute("data-intake-done")).not.toBeNull();

    let parked: boolean | undefined;
    act(() => {
      parked = onStay()?.();
    });
    expect(parked).toBe(true);
    expect(document.activeElement).toBe(done);
  });

  it("falls back to the Reading & matching column heading when Done is no longer drawn", async () => {
    const runId = freshRunId();
    setRun(runId, { open: false });
    render(<Tab runId={runId} />);
    const heading = await screen.findByRole("heading", { name: "Reading & matching" });
    expect(screen.queryByRole("button", { name: "Done adding photos" })).toBeNull();

    let parked: boolean | undefined;
    act(() => {
      parked = onStay()?.();
    });
    expect(parked).toBe(true);
    expect(document.activeElement).toBe(heading);
  });
});

/* ------------------------------------------------------------------ */
/* NEO-370, NEO-452 — the listing gate, and photos held until ready    */
/* ------------------------------------------------------------------ */

/** A collector set up for syncing, picking a box that lists, with no common price for the set. */
const HELD: ListingGateView = { syncing: true, applies: true, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true };
const PRICED: ListingGateView = { ...HELD, commonPriceCents: 25, variantHasCards: true };
/** A box that does not list: no condition is asked, but the price still is (NEO-844). */
const NO_LISTING: ListingGateView = { syncing: true, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true };
/** A binder: nothing is held. */
const BINDER: ListingGateView = { syncing: true, applies: false, commonPriceRequired: false, commonPriceCents: null, variantHasCards: true };
const ZONE_NAME = "Drag your card photos here, or browse your files";
const RUN_ID = "intakerun0000000000001";
const TITLE = "1988 Topps Base";

/** The page's search, shown so a test can see whether `?run=` moved. */
function Address() {
  return <output aria-label="Page address">{useLocation().search}</output>;
}

function NewRun() {
  return (
    <MemoryRouter initialEntries={["/inventory?tab=add"]}>
      <PageApiContext.Provider value={pageApi}>
        <RealAddCardsTab selectedCardId={null} />
        <Address />
      </PageApiContext.Provider>
    </MemoryRouter>
  );
}

function newRunIntoBox(gate: ListingGateView | undefined) {
  mocks.data.run = null;
  mocks.data.job = null;
  mocks.data.side = "inventory";
  mocks.data.homes = [{ id: "box1", name: "For sale", kind: "box" }];
  mocks.data.gate = gate;
  return render(<NewRun />);
}

/** The writes a send makes, answering as the server would. */
function armSend() {
  mocks.mutation("placeholderStream.startPlaceholderStream").mockResolvedValue({ started: true, jobId: "j1" });
  mocks.mutation("intakeRuns.createIntakeRun").mockResolvedValue(RUN_ID);
  mocks.upload.mockImplementation((files: File[], opts: { jobId?: string }) =>
    Promise.resolve({ ok: true, jobId: opts.jobId ?? "jz", uploaded: files.length, failed: 0, total: files.length }),
  );
}
const startStream = () => mocks.mutation("placeholderStream.startPlaceholderStream");
const createRun = () => mocks.mutation("intakeRuns.createIntakeRun");
const heldKey = heldIntakeKey("u1", "inventory");
const photoOf = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const zipOf = (name = "pile.zip") => new File(["x"], name, { type: "application/zip" });

const zone = () => screen.getByLabelText(ZONE_NAME) as HTMLInputElement;
const frames = () =>
  act(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
  });
const dropOnZone = async (files: File[]) => {
  await act(async () => {
    fireEvent.drop(zone().closest("label")!, { dataTransfer: { files } });
  });
};
/** Open the Set panel and press the cascade's last click; leaves the frames for the caller. */
const pickNow = async () => {
  fireEvent.click(screen.getByRole("button", { name: /^Set: / }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
  });
};
const pickSet = async () => {
  await pickNow();
  await frames();
};
const defaultsButton = () => screen.getByRole("button", { name: /^Defaults:/ });
const minPrice = () => screen.getByRole("textbox", { name: "Default Price for Run" }) as HTMLInputElement;
const noMinPrice = () => screen.queryByRole("textbox", { name: "Default Price for Run" });
const statusTexts = () => screen.getAllByRole("status").map((el) => el.textContent ?? "");
const gateLine = intakeGateLine("For sale", TITLE, { needsPrice: true, needsCondition: false });
/** The line when the box lists, syncs and no usual condition is set, too. */
const bothLine = intakeGateLine("For sale", TITLE, { needsPrice: true, needsCondition: true });
/** The run bar's price note; the status line can hold the same words for a screen reader. */
const priceNote = () => screen.getByRole("group", { name: "Price tag first" });
const noPriceNote = () => screen.queryByRole("group", { name: "Price tag first" });
const choice = (cents: string, title = TITLE) => screen.getByRole("button", { name: `Set the common price for ${title} to ${cents}` });
const inStatusLine = (line: string) => (screen.getByRole("status", { name: "Add cards status" }).textContent ?? "").includes(line);
const describedByIds = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
/** NEO-975: the note's other fix, where focus goes when a condition is what holds the photos. */
const conditionFix = () => screen.getByRole("button", { name: "Pick a condition" });
/** NEO-1098: the set's box in Common Prices, under the run's settings. */
const commonBox = (title = TITLE) => screen.getByRole("textbox", { name: `Common price for ${title}` }) as HTMLInputElement;
const addressNow = () => screen.getByRole("status", { name: "Page address" }).textContent;

describe("RealAddCardsTab listing gate (NEO-370, NEO-452, NEO-844)", () => {
  beforeEach(() => {
    mocks.realZone.current = true;
    armSend();
  });

  it("with no set picked there is no price warning, even into a box with no price", async () => {
    newRunIntoBox(HELD);
    await frames();
    expect(screen.queryByText(/Price tag first/)).toBeNull();
    expect(noMinPrice()).toBeNull();
    // Defaults still opens by hand; with no set known there is no common price to set.
    fireEvent.click(defaultsButton());
    expect(minPrice()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /common price/ })).toBeNull();
  });

  it("the drop zone is never held, whatever the gate says", () => {
    for (const gate of [HELD, PRICED, NO_LISTING, undefined]) {
      newRunIntoBox(gate);
      expect(zone().disabled).toBe(false);
      expect(zone().getAttribute("aria-disabled")).toBeNull();
      expect(screen.getByText("Drag your card photos here")).toBeTruthy();
      cleanup();
    }
  });

  it("NEO-975, NEO-1098: picking a set with no common price shows the note in the set's name, with the choices in Common Prices under it, and takes no focus", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    expect(gateLine).toBe("Price tag first! 1988 Topps Base has no common price yet. Set one, or price each card as you go.");
    const note = within(priceNote()).getByText(gateLine).closest("p")!;
    expect(note.id).toBeTruthy();
    // The fix is right below: the set's line in Common Prices, once. The note itself holds no control.
    expect(within(priceNote()).queryByRole("button")).toBeNull();
    const list = screen.getByRole("region", { name: "Common Prices" });
    for (const label of ["18¢", "25¢", "99¢", "$2 ($1.99)", "$5 ($4.99)", "$10 ($9.99)"]) {
      expect(within(list).getByRole("button", { name: `Set the common price for ${TITLE} to ${label}` })).toBeTruthy();
    }
    expect(screen.getAllByRole("group", { name: `Quick common prices for ${TITLE}` })).toHaveLength(1);
    expect(describedByIds(commonBox())).toContain(note.id);
    // Nothing waits on it: no focus move, the status line says it, and the drop zone isn't described by it.
    expect(document.activeElement).not.toBe(choice("18¢"));
    expect(statusTexts()).toContain(gateLine);
    expect(inStatusLine(gateLine)).toBe(false);
    expect(describedByIds(zone())).not.toContain(note.id);
    expect(noMinPrice()).toBeNull();
    expect(screen.queryByRole("button", { name: "Set a Default Price for Run" })).toBeNull();
  });

  it("NEO-975: the photos go up with no common price; the note stays through the run and goes once one is set", async () => {
    const view = newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ homeId: "box1", variantId: "v1" });
    expect(createRun().mock.calls[0][0].defaults).not.toHaveProperty("minPriceCents");
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/waiting/)).toBeNull();
    // The run is on screen and the note is still there.
    setRun(RUN_ID, { homeKind: "box" });
    view.rerender(<NewRun />);
    await frames();
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
    await act(async () => {
      fireEvent.click(choice("25¢"));
    });
    expect(mocks.setCommon).toHaveBeenCalledWith("v1", 0.25);
    mocks.data.gate = PRICED;
    mocks.data.common = { v1: 0.25 };
    view.rerender(<NewRun />);
    await act(async () => {});
    expect(noPriceNote()).toBeNull();
  });

  it("typed Defaults survive the common price being set: the form and the pick stay", async () => {
    mocks.data.usualCondition = undefined;
    const view = newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "0.75" } });
    fireEvent.blur(minPrice());
    fireEvent.change(screen.getByRole("textbox", { name: "Location" }), { target: { value: "Row 2" } });
    fireEvent.blur(screen.getByRole("textbox", { name: "Location" }));
    await act(async () => {
      fireEvent.click(choice("18¢"));
    });
    expect(minPrice().value).toBe("0.75");
    expect((screen.getByRole("textbox", { name: "Location" }) as HTMLInputElement).value).toBe("Row 2");
    expect(readHeld(heldKey).files).toHaveLength(1);
    mocks.data.gate = PRICED;
    mocks.data.common = { v1: 0.18 };
    view.rerender(<NewRun />);
    fireEvent.change(screen.getByRole("combobox", { name: "Condition" }), { target: { value: "Excellent" } });
    await act(async () => {});
    expect(createRun().mock.calls[0][0]).toMatchObject({ defaults: { minPriceCents: 75, location: "Row 2" } });
  });

  it("NEO-975: a Default Price for Run of its own rides on the run and writes no common price; the note stays", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "0.50" } });
    fireEvent.blur(minPrice());
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
    expect(defaultsButton().textContent).toBe("Defaults: Near Mint, $0.50");
    expect(createRun().mock.calls[0][0]).toMatchObject({ defaults: { minPriceCents: 50 } });
    expect(mocks.setCommon).not.toHaveBeenCalled();
  });

  it("NEO-975: the note's news has a region of its own, there before and after it, so the status line never says it again", async () => {
    const view = newRunIntoBox(HELD);
    const before = screen.getAllByRole("status");
    await pickSet();
    const news = screen.getAllByRole("status").find((el) => el.textContent === gateLine)!;
    expect(before).toContain(news);
    expect(news.getAttribute("aria-live")).toBe("polite");
    expect(news.classList.contains("sr-only")).toBe(true);
    expect(news).not.toBe(screen.getByRole("status", { name: "Add cards status" }));
    // A later line of the status line's carries none of it.
    await dropOnZone([new File(["x"], "notes.txt", { type: "text/plain" })]);
    await frames();
    expect(inStatusLine(gateLine)).toBe(false);
    mocks.data.gate = PRICED;
    mocks.data.common = { v1: 0.25 };
    view.rerender(<NewRun />);
    await frames();
    expect(news.isConnected).toBe(true);
    expect(news.textContent).toBe("");
  });

  it("NEO-975: the news goes once the note says something else, and isn't read again when that line comes back", async () => {
    const view = newRunIntoBox(HELD);
    await pickSet();
    const news = screen.getAllByRole("status").find((el) => el.textContent === gateLine)!;
    const usual = mocks.data.usualCondition;
    mocks.data.usualCondition = undefined;
    view.rerender(<NewRun />);
    await frames();
    expect(within(screen.getByRole("group", { name: "Price and condition first" })).getByText(bothLine)).toBeTruthy();
    expect(news.textContent).toBe("");
    mocks.data.usualCondition = usual;
    view.rerender(<NewRun />);
    await frames();
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
    expect(news.textContent).toBe("");
  });

  it("NEO-1098: Default Price for Run has no placeholder, and the same help with or without a common price", async () => {
    for (const gate of [HELD, PRICED]) {
      newRunIntoBox(gate);
      await pickSet();
      fireEvent.click(defaultsButton());
      expect(minPrice().getAttribute("placeholder")).toBeNull();
      expect(document.getElementById(describedByIds(minPrice())[0])?.textContent).toBe("Leave it blank to use the common price.");
      cleanup();
    }
  });

  it("Defaults is never opened by a pick; by hand, its Default Price for Run is only an optional price of its own", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    expect(noMinPrice()).toBeNull();
    fireEvent.click(defaultsButton());
    await frames();
    const help = document.getElementById(describedByIds(minPrice())[0])?.textContent;
    expect(help).toBe("Leave it blank to use the common price.");
    expect(screen.queryByRole("button", { name: /Save as common price|Replace .* common price/ })).toBeNull();
    // A new pick shows the note again and leaves the panel as the collector left it.
    fireEvent.click(defaultsButton());
    mocks.data.pick = { variantId: "v2", title: "1989 Topps Base", name: "Base" };
    await pickSet();
    expect(noMinPrice()).toBeNull();
    expect(within(priceNote()).getByText(intakeGateLine("For sale", "1989 Topps Base", { needsPrice: true, needsCondition: false }))).toBeTruthy();
  });

  it("on an open run the answer comes from the server; focus goes to the choices only if the collector hasn't moved on", async () => {
    setRun(RUN_ID, { homeKind: "box", variantId: null });
    mocks.data.side = "inventory";
    mocks.data.gate = HELD;
    const view = render(<Tab runId={RUN_ID} />);
    const elsewhere = document.createElement("button");
    elsewhere.textContent = "Elsewhere";
    document.body.append(elsewhere);
    await pickSet();
    // Nothing yet: the run hasn't got the set.
    expect(screen.queryByRole("button", { name: /Set the common price for/ })).toBeNull();
    elsewhere.focus();
    Object.assign(mocks.data.run as object, { variantId: "v1", variantName: TITLE });
    mocks.data.run = { ...(mocks.data.run as object) };
    view.rerender(<Tab runId={RUN_ID} />);
    await frames();
    expect(screen.getByRole("button", { name: "Set the common price for 1988 Topps Base to 18¢" })).toBeTruthy();
    expect(document.activeElement).toBe(elsewhere);
    expect(statusTexts().some((text) => text.includes(gateLine))).toBe(true);
    elsewhere.remove();
  });

  it("with a condition missing too, focus does go to Pick a condition when it is still on the Set button", async () => {
    mocks.data.usualCondition = undefined;
    newRunIntoBox(HELD);
    await pickSet();
    const note = within(screen.getByRole("group", { name: "Price and condition first" })).getByText(bothLine);
    expect(document.activeElement).toBe(conditionFix());
    expect(describedByIds(conditionFix())).toContain(note.closest("p")!.id);
    // The warning is read by the note, not a second time by the status line.
    expect(statusTexts().some((text) => text.includes(bothLine))).toBe(false);
  });

  it("a home change on a set with no price never moves focus; the status line says it", async () => {
    mocks.data.homes = [];
    newRunIntoBox(HELD);
    cleanup();
    mocks.data.run = null;
    mocks.data.side = "inventory";
    mocks.data.homes = [
      { id: "box1", name: "For sale", kind: "box" },
      { id: "box2", name: "Show box", kind: "box" },
    ];
    mocks.data.gate = HELD;
    render(<NewRun />);
    await pickSet();
    const home = screen.getByRole("combobox", { name: "Put them in this box" });
    home.focus();
    fireEvent.change(home, { target: { value: "box2" } });
    await frames();
    expect(document.activeElement).toBe(home);
    expect(statusTexts().some((text) => text.includes("Price tag first! 1988 Topps Base has no common price yet."))).toBe(true);
  });

  it("NEO-1098: once the price is set the note goes and the keyboard stays on the price just pressed", async () => {
    const view = newRunIntoBox(HELD);
    await pickSet();
    const first = choice("18¢");
    first.focus();
    mocks.data.gate = PRICED;
    mocks.data.common = { v1: 0.18 };
    view.rerender(<NewRun />);
    await frames();
    expect(noPriceNote()).toBeNull();
    expect(first.isConnected).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(commonBox().value).toBe("0.18");
  });

  it("Default Price for Run reads $ and commas, commits on Enter, and shows the cents back; the note stays", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    fireEvent.click(defaultsButton());
    const field = minPrice();
    expect(field.getAttribute("type")).toBe("text");
    expect(field.getAttribute("inputmode")).toBe("decimal");
    fireEvent.change(field, { target: { value: "$1,250.5" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("1250.50");
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
  });

  it("a Default Price for Run that is not a price marks the field and says how, tied to it", async () => {
    const { container, rerender } = newRunIntoBox(HELD);
    await pickSet();
    fireEvent.click(defaultsButton());
    const field = minPrice();
    fireEvent.change(field, { target: { value: "a buck" } });
    fireEvent.blur(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Type a price like 1.50");
    expect(describedByIds(field)).toContain(alert.id);
    // The typed text stays to fix; nothing was stored.
    expect(field.value).toBe("a buck");
    await expectAccessibleInBothModes(container, { label: "Intake, a Default Price for Run that is not a price", rerender: () => rerender(<NewRun />) });
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field.value).toBe("2.00");
  });

  it("a common price for the set: no note, no choices, no auto-open", async () => {
    mocks.data.common = { v1: 0.25 };
    for (const gate of [PRICED, { ...NO_LISTING, commonPriceCents: 25 }, { ...HELD, syncing: false, applies: false, commonPriceCents: 25 }]) {
      newRunIntoBox(gate);
      await pickSet();
      expect(screen.queryByText(/Price tag first/)).toBeNull();
      // NEO-1098: the price stays on the screen once set, in its box.
      expect(commonBox().value).toBe("0.25");
      expect(noMinPrice()).toBeNull();
      cleanup();
    }
  });

  it("a box that does not list, or a collector who does not sync, shows the note all the same, with no marketplace in it", async () => {
    for (const gate of [NO_LISTING, { ...NO_LISTING, syncing: false }]) {
      newRunIntoBox(gate);
      await pickSet();
      expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/marketplace/i);
      expect(choice("25¢")).toBeTruthy();
      cleanup();
    }
  });

  it("a graded run shows the note too: a slab sets no common price", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(screen.getByRole("combobox", { name: "Graded by" }), { target: { value: "PSA" } });
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
  });

  it("a binder run shows no Default Price for Run field", () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: /^Defaults:/ }));
    expect(screen.queryByRole("textbox", { name: "Default Price for Run" })).toBeNull();
  });

  it("a binder shelf warns about nothing, opens nothing and offers no common price", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.side = "collection";
    mocks.data.homes = [{ id: "bin1", name: "Rookies", kind: "binder" }];
    mocks.data.gate = BINDER;
    render(<NewRun />);
    await pickSet();
    expect(screen.queryByText(/Price tag first/)).toBeNull();
    expect(noMinPrice()).toBeNull();
    fireEvent.click(defaultsButton());
    expect(screen.queryByRole("button", { name: /common price/ })).toBeNull();
  });

  it("passes axe in light and dark: nothing picked, the note with its choices, and a pile waiting", async () => {
    const { container, rerender } = newRunIntoBox(HELD);
    await expectAccessibleInBothModes(container, { label: "Intake, nothing picked", rerender: () => rerender(<NewRun />) });
    mocks.data.usualCondition = undefined;
    await pickSet();
    await expectAccessibleInBothModes(container, { label: "Intake, the common price note", rerender: () => rerender(<NewRun />) });
    await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
    expect(screen.getByText("2 photos waiting on a condition.")).toBeTruthy();
    await expectAccessibleInBothModes(container, { label: "Intake, photos waiting with the price note up", rerender: () => rerender(<NewRun />) });
  });
});

describe("RealAddCardsTab holds dropped photos until the run is ready (NEO-452)", () => {
  beforeEach(() => {
    mocks.realZone.current = true;
    armSend();
  });
  const sent = () => mocks.upload.mock.calls;
  const beforeUnload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("a pick that leaves them waiting on a condition, with no price either, mutes the tray while focus goes to the note, then unmutes it", async () => {
    mocks.data.usualCondition = undefined;
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    const region = screen.getByRole("status", { name: "Waiting photos" });
    expect(region.getAttribute("aria-live")).toBe("polite");
    // What the region was set to each time its words changed.
    const heard: string[] = [];
    const watch = new MutationObserver(() => heard.push(`${region.getAttribute("aria-live")}: ${region.textContent}`));
    watch.observe(region, { childList: true, subtree: true, characterData: true });
    await pickNow();
    await frames();
    watch.disconnect();
    expect(heard.length).toBeGreaterThan(0);
    expect(heard.every((h) => h.startsWith("off: "))).toBe(true);
    expect(document.activeElement).toBe(conditionFix());
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("1 photo waiting on a condition.");
  });

  it("with no set, photos wait in the tray: the words, the hint, the description, the unload prompt, nothing sent", async () => {
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
    const line = screen.getByText("2 photos waiting. Pick a set and they're off.");
    expect(screen.getByText(/^JPEG, PNG, WebP or one zip\. Drop them whenever\. They wait here until the run is set up/)).toBeTruthy();
    expect(describedByIds(zone())).toContain(line.id);
    // The description reads the node's own name first: the region's label must stay off it.
    expect(line.getAttribute("aria-label")).toBeNull();
    expect(screen.getByRole("status", { name: "Waiting photos" }).textContent).toBe(line.textContent);
    expect(screen.getByRole("button", { name: "Remove photos" })).toBeTruthy();
    expect(startStream()).not.toHaveBeenCalled();
    expect(createRun()).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    expect(readHeld(heldKey).files).toHaveLength(2);
    expect(beforeUnload()).toBe(true);
  });

  const pickAnySport = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Set: / }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pick any sport" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use Any sport" }));
    });
    await frames();
  };

  it("NEO-939: photos held before a wide pick start the run with its scope and no variant", async () => {
    mocks.data.widePicks = true;
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    expect(createRun()).not.toHaveBeenCalled();
    await pickAnySport();
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ jobId: "j1", homeId: "box1", scope: { kind: "any" } });
    expect(createRun().mock.calls[0][0]).not.toHaveProperty("variantId");
  });

  it("NEO-939: the scanner starts a wide pick's run with its scope and no variant", async () => {
    mocks.data.widePicks = true;
    newRunIntoBox(PRICED);
    await pickAnySport();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
    });
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ jobId: "j1", homeId: "box1", scope: { kind: "any" } });
    expect(createRun().mock.calls[0][0]).not.toHaveProperty("variantId");
  });

  it("picking a set with the price known sends the pile on its own: stream, then run, then upload into that job", async () => {
    newRunIntoBox(PRICED);
    const files = [photoOf("a.jpg"), photoOf("b.jpg")];
    await dropOnZone(files);
    await pickSet();
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun()).toHaveBeenCalledWith({
      jobId: "j1",
      homeId: "box1",
      variantId: "v1",
      defaults: { acquiredOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
    });
    expect(sent()).toEqual([[files, { source: "web", jobId: "j1" }]]);
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];
    expect(order(startStream())).toBeLessThan(order(createRun()));
    expect(order(createRun())).toBeLessThan(order(mocks.upload));
    expect(addressNow()).toBe(`?tab=add&run=${RUN_ID}`);
    expect(readHeld(heldKey).files).toEqual([]);
    expect(beforeUnload()).toBe(false);
    expect(statusTexts().join(" ")).toContain("Sent 2 photos.");
  });

  it("photos dropped after the set is picked and ready go straight up", async () => {
    newRunIntoBox(PRICED);
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(sent()).toHaveLength(1);
  });

  it("a set pick never releases the pile while the gate loads; a missing price then holds nothing", async () => {
    const view = newRunIntoBox(undefined);
    await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(screen.getByText("2 photos waiting.")).toBeTruthy();
    expect(startStream()).not.toHaveBeenCalled();
    expect(createRun()).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
    // The gate answers: no price. It goes, and the note says the price is missing.
    mocks.data.gate = HELD;
    view.rerender(<NewRun />);
    await frames();
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(sent()).toHaveLength(1);
    expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
    expect(document.activeElement).not.toBe(choice("18¢"));
  });

  it("a Default Price for Run typed in Defaults rides on the run", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ defaults: { minPriceCents: 150 } });
    expect(sent()).toHaveLength(1);
  });

  it("a missing condition holds the pile, in words about the condition, until one is picked", async () => {
    mocks.data.usualCondition = undefined;
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(screen.getByText("1 photo waiting on a condition.")).toBeTruthy();
    expect(screen.getByText(/^Condition first! For sale sells on your marketplaces\. Pick one in Defaults and your photos go up\.$/)).toBeTruthy();
    expect(createRun()).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Defaults:/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Condition" }), { target: { value: "Excellent" } });
    await act(async () => {});
    expect(createRun().mock.calls[0][0]).toMatchObject({ defaults: { condition: "Excellent" } });
    expect(sent()).toHaveLength(1);
  });

  it("a zip uploads first, because it starts its own job, and then starts the run over it", async () => {
    newRunIntoBox(PRICED);
    const zip = zipOf();
    await dropOnZone([zip]);
    await pickSet();
    await act(async () => {});
    expect(startStream()).not.toHaveBeenCalled();
    expect(sent()).toEqual([[[zip], { source: "web" }]]);
    expect(createRun()).toHaveBeenCalledWith(expect.objectContaining({ jobId: "jz", variantId: "v1" }));
    expect(mocks.upload.mock.invocationCallOrder[0]).toBeLessThan(createRun().mock.invocationCallOrder[0]);
    expect(addressNow()).toBe(`?tab=add&run=${RUN_ID}`);
    expect(readHeld(heldKey).files).toEqual([]);
  });

  it("a refused run for a zip cancels the batch it started (there is no stream to close), and the zip waits with the words", async () => {
    createRun().mockRejectedValue(new Error("Pick a set first: cards are matched in it."));
    newRunIntoBox(PRICED);
    await dropOnZone([zipOf()]);
    await pickSet();
    await act(async () => {});
    expect(mocks.mutation("placeholderStream.closePlaceholderStream")).not.toHaveBeenCalled();
    expect(mocks.mutation("placeholderPipeline.cancelPlaceholderBatch")).toHaveBeenCalledWith({ jobId: "jz" });
    expect(screen.getByText("1 zip waiting.")).toBeTruthy();
    expect(statusTexts().join(" ")).toContain("Pick a set first: cards are matched in it.");
  });

  it("a refused run closes the stream it opened, keeps the photos with Try again, and does not loop", async () => {
    createRun().mockRejectedValue(new Error("Nope"));
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(mocks.mutation("placeholderStream.closePlaceholderStream")).toHaveBeenCalledWith({ jobId: "j1" });
    expect(sent()).toEqual([]);
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(statusTexts().join(" ")).toContain("Nope");
    expect(screen.getByText("1 photo waiting.")).toBeTruthy();
    // Time and renders don't retry it.
    await frames();
    await frames();
    expect(createRun()).toHaveBeenCalledTimes(1);
    createRun().mockResolvedValue(RUN_ID);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again: send the waiting photos" }));
    });
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(2);
    expect(sent()).toHaveLength(1);
    expect(readHeld(heldKey).files).toEqual([]);
  });

  it("a changed setup tries a failed send again by itself; an unchanged one does not", async () => {
    createRun().mockRejectedValueOnce(new Error("Nope"));
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    fireEvent.click(defaultsButton());
    fireEvent.change(screen.getByRole("combobox", { name: "Condition" }), { target: { value: "Excellent" } });
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(2);
    expect(createRun().mock.calls[1][0]).toMatchObject({ defaults: { condition: "Excellent" } });
    expect(sent()).toHaveLength(1);
  });

  it("a zip batch is not cancelled when its run starts", async () => {
    newRunIntoBox(PRICED);
    await dropOnZone([zipOf()]);
    await pickSet();
    await act(async () => {});
    expect(mocks.mutation("placeholderPipeline.cancelPlaceholderBatch")).not.toHaveBeenCalled();
  });

  it("editing Cost, Location, Notes or Acquired never fires a failed send again; a condition or a price does", async () => {
    createRun().mockRejectedValue(new Error("Nope"));
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    fireEvent.click(defaultsButton());
    const edit = async (label: RegExp | string, value: string) => {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(field, { target: { value } });
      await act(async () => {
        fireEvent.blur(field);
      });
      await act(async () => {});
    };
    await edit("Cost each", "1.25");
    await edit("Location", "Row 2");
    await edit("Notes", "from a lot");
    await edit("Acquired", "2026-01-02");
    expect(createRun()).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole("combobox", { name: "Condition" }), { target: { value: "Excellent" } });
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(2);
    createRun().mockRejectedValue(new Error("Nope again"));
    await edit("Default Price for Run", "2");
    expect(createRun()).toHaveBeenCalledTimes(3);
    // And the edits made meanwhile ride along on the attempt.
    expect(createRun().mock.calls[2][0].defaults).toMatchObject({ costCents: 125, location: "Row 2", notes: "from a lot" });
  });

  it("Try again says it is trying rather than repeating the old failure", async () => {
    createRun().mockRejectedValueOnce(new Error("Nope"));
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(statusTexts().join(" ")).toContain("Nope");
    let finish: (id: string) => void = () => {};
    createRun().mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again: send the waiting photos" }));
    });
    expect(statusTexts().join(" ")).not.toContain("Nope");
    expect(statusTexts().join(" ")).toContain("Sending your photos…");
    await act(async () => {
      finish(RUN_ID);
    });
  });

  it("Remove photos says so", async () => {
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: "Remove photos" }));
    expect(statusTexts().join(" ")).toContain("Photos removed.");
  });

  it("a drop that is ready to go up shows no waiting tray", async () => {
    let finish: (value: unknown) => void = () => {};
    startStream().mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    newRunIntoBox(PRICED);
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    expect(screen.queryByText(/waiting/)).toBeNull();
    await act(async () => {
      finish({ started: true, jobId: "j1" });
    });
  });

  it("files that arrive while photos are going up are not taken, and the collector is told", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    await dropOnZone([photoOf("b.jpg")]);
    expect(statusTexts().join(" ")).toContain("Still sending. Drop the rest in a moment.");
    expect(readHeld(heldKey).files.map((f) => f.name)).toEqual(["a.jpg"]);
    await act(async () => {
      finish({ ok: true, jobId: "j1", uploaded: 1, failed: 0, total: 1 });
    });
  });

  it("a set with no cards holds the pile, says to pick another, offers no price warning, and sends nothing", async () => {
    newRunIntoBox({ ...PRICED, variantHasCards: false });
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    const words = "That set has no cards to match against yet. Pick another one.";
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText(/Price tag first/)).toBeNull();
    expect(noMinPrice()).toBeNull();
    expect(startStream()).not.toHaveBeenCalled();
    expect(readHeld(heldKey).files).toHaveLength(1);
    expect(screen.getByText(`${words.slice(0, -1)}, then get a code.`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use a scanner" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("picking another set after an empty one lets the pile go", async () => {
    const view = newRunIntoBox({ ...PRICED, variantHasCards: false });
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    mocks.data.gate = PRICED;
    view.rerender(<NewRun />);
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
  });

  it("a failed upload keeps the photos waiting too", async () => {
    mocks.upload.mockResolvedValueOnce({ ok: false, reason: "network down" });
    newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(statusTexts().join(" ")).toContain("Couldn't send these photos: network down.");
    expect(screen.getByText("1 photo waiting.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again: send the waiting photos" })).toBeTruthy();
  });

  describe("NEO-529: the run is finished while the photos go up", () => {
    const SOME = "1 of 2 got in. 1 is waiting.";
    const NONE = "None of your photos got in. They're waiting.";
    // `closedAt` is where the refused file sat, so it equals how many went in.
    const closedOutcome = (jobId: string, uploaded: number, total = 2) => ({
      ok: true,
      jobId,
      kind: "images",
      uploaded,
      failed: total - uploaded,
      total,
      batchClosed: true,
      closedAt: uploaded,
    });
    /** Past the mocked upload's delay, and the renders that follow it. */
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
    const heldNames = () => readHeld(heldKey).files.map((f) => f.name);
    const trayAction = () => screen.queryByRole("button", { name: /Try again/ });

    /**
     * A fresh session that closes under the upload. The run row appears when the
     * run is created, carrying the session's job (j1) and still collecting, the
     * way the live query shows it before the job catches up.
     */
    const closeFreshSession = (uploaded: number, total = 2) => {
      createRun().mockImplementationOnce(async () => {
        setRun(RUN_ID, { homeKind: "box" });
        (mocks.data.run as { jobId: string }).jobId = "j1";
        return RUN_ID;
      });
      // A real upload takes seconds: long enough for the run's address to land
      // and the run to load, which is what the page sees when the refusal comes.
      mocks.upload.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return closedOutcome("j1", uploaded, total);
      });
    };

    describe("fresh session", () => {
      it("some got in: the ones that never did stay held, and the note counts them", async () => {
        closeFreshSession(1);
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await pickSet();
        await settle();
        expect(statusTexts().join(" ")).toContain(SOME);
        expect(heldNames()).toEqual(["b.jpg"]);
        expect(readHeld(heldKey).failedConfig).toBeNull();
        // The run row still says collecting, yet the zone is gone and the kept
        // photo was not sent into the session that just refused it.
        expect(screen.queryByLabelText(ZONE_NAME)).toBeNull();
        expect(sent()).toHaveLength(1);
        expect(trayAction()).toBeNull();
      });

      it("none got in: all stay held, with no failed setup to retry", async () => {
        closeFreshSession(0);
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await pickSet();
        await settle();
        expect(statusTexts().join(" ")).toContain(NONE);
        expect(heldNames()).toEqual(["a.jpg", "b.jpg"]);
        expect(readHeld(heldKey).failedConfig).toBeNull();
        expect(trayAction()).toBeNull();
      });

      it("a single photo that did not get in says so in the singular", async () => {
        closeFreshSession(0, 1);
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg")]);
        await pickSet();
        await settle();
        expect(statusTexts().join(" ")).toContain("Your photo didn't get in. It's waiting.");
        expect(heldNames()).toEqual(["a.jpg"]);
      });

      it("several left over say 'are waiting'", async () => {
        closeFreshSession(1, 3);
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg"), photoOf("c.jpg")]);
        await pickSet();
        await settle();
        expect(statusTexts().join(" ")).toContain("1 of 3 got in. 2 are waiting.");
        expect(heldNames()).toEqual(["b.jpg", "c.jpg"]);
      });

      it("an instant refusal, before the run's address lands, keeps the photos for New run and starts no second session", async () => {
        // The upload answers at once, so the refusal arrives while `?run=` is
        // still on its way: the page has no run yet, and the kept photo must not
        // read that as "no run, start one".
        createRun().mockImplementationOnce(async () => {
          setRun(RUN_ID, { homeKind: "box" });
          (mocks.data.run as { jobId: string }).jobId = "j1";
          return RUN_ID;
        });
        mocks.upload.mockResolvedValueOnce(closedOutcome("j1", 1));
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await pickSet();
        await settle();
        expect(startStream()).toHaveBeenCalledTimes(1);
        expect(createRun()).toHaveBeenCalledTimes(1);
        expect(sent()).toHaveLength(1);
        expect(heldNames()).toEqual(["b.jpg"]);
        expect(statusTexts().join(" ")).toContain(SOME);

        // Nothing more goes up while the closed run is on screen...
        await settle();
        expect(sent()).toHaveLength(1);
        expect(startStream()).toHaveBeenCalledTimes(1);

        // ...and New run lets it go, into a session of its own (the set carries over).
        fireEvent.click(screen.getByRole("button", { name: "New run" }));
        await settle();
        expect(startStream()).toHaveBeenCalledTimes(2);
        expect(createRun()).toHaveBeenCalledTimes(2);
        expect(sent()).toHaveLength(2);
        expect(sent()[1][0].map((f: File) => f.name)).toEqual(["b.jpg"]);
      });

      it("after a remount with no run open, kept photos from a closed session still wait for New run", async () => {
        closeFreshSession(1);
        const first = newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await pickSet();
        await settle();
        expect(heldNames()).toEqual(["b.jpg"]);
        expect(readHeld(heldKey).waitForNewRun).toBe(true);

        // A trip elsewhere in the app and back: a new screen, no `?run=`, no memory
        // of the closed session but what the store kept.
        first.unmount();
        newRunIntoBox(PRICED);
        await settle();
        expect(startStream()).toHaveBeenCalledTimes(1);
        expect(sent()).toHaveLength(1);
        expect(screen.getByText("1 photo waiting. Press New run to send it.")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "New run" }));
        await settle();
        expect(startStream()).toHaveBeenCalledTimes(2);
        expect(sent()).toHaveLength(2);
        expect(sent()[1][0].map((f: File) => f.name)).toEqual(["b.jpg"]);
        expect(readHeld(heldKey).waitForNewRun).toBeUndefined();
      });

      it("a plain failure count with no closed flag is still reported as a send, not a closed run", async () => {
        mocks.upload.mockResolvedValueOnce({ ok: true, jobId: "j1", kind: "images", uploaded: 1, failed: 1, total: 2 });
        newRunIntoBox(PRICED);
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await pickSet();
        await act(async () => {});
        expect(statusTexts().join(" ")).not.toMatch(/waiting\.$|got in\. \d/);
        expect(heldNames()).toEqual([]);
      });
    });

    describe("open run", () => {
      const openRun = () => {
        setRun(RUN_ID, { homeKind: "box", variantId: "v1" });
        mocks.data.side = "inventory";
        mocks.data.gate = PRICED;
        return render(<Tab runId={RUN_ID} />);
      };
      const JOB = `job-${RUN_ID}`;

      it("some got in: the rest stay held and the note counts them", async () => {
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 1));
        openRun();
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        expect(sent()[0][1]).toEqual({ source: "web", jobId: JOB });
        expect(statusTexts().join(" ")).toContain(SOME);
        expect(heldNames()).toEqual(["b.jpg"]);
        expect(readHeld(heldKey).failedConfig).toBeNull();
      });

      it("none got in: the pile stays held", async () => {
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 0));
        openRun();
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        expect(statusTexts().join(" ")).toContain(NONE);
        expect(heldNames()).toEqual(["a.jpg", "b.jpg"]);
        expect(readHeld(heldKey).failedConfig).toBeNull();
      });

      it("the drop zone leaves at once, while the job row still says collecting", async () => {
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 1));
        openRun();
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        // Nothing updated the job: it is still collecting as far as the query knows.
        expect((mocks.data.job as { status: string }).status).toBe("collecting");
        expect(screen.queryByLabelText(ZONE_NAME)).toBeNull();
      });

      it("offers no Try again and sends nothing more into the closed job", async () => {
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 1));
        openRun();
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        await act(async () => {});
        expect(trayAction()).toBeNull();
        expect(sent()).toHaveLength(1);
      });

      it("backstop: a held pile that meets a run already known closed is kept and not sent", async () => {
        // A closes (1 of 2 in, b kept). B opens and closes on the kept photo.
        // Back to A, whose job row has not caught up: the effect sees a ready run
        // and sends, and only the closed-job memory stands between b.jpg and A.
        mocks.data.runForAnyId = true;
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 1));
        const view = openRun();
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        expect(heldNames()).toEqual(["b.jpg"]);

        mocks.upload.mockResolvedValueOnce(closedOutcome("job-B", 0, 1));
        setRun("runB0000000001", { homeKind: "box", variantId: "v1" });
        view.rerender(<Tab runId={RUN_ID} />);
        await act(async () => {});
        await act(async () => {});
        expect(sent()).toHaveLength(2);
        expect(sent()[1][1]).toEqual({ source: "web", jobId: "job-runB0000000001" });
        expect(heldNames()).toEqual(["b.jpg"]);

        setRun(RUN_ID, { homeKind: "box", variantId: "v1" });
        view.rerender(<Tab runId={RUN_ID} />);
        await act(async () => {});
        await act(async () => {});
        expect(sent()).toHaveLength(2);
        expect(statusTexts().join(" ")).toContain("1 photo waiting.");
        expect(heldNames()).toEqual(["b.jpg"]);
      });

      it("after New run, the kept photos go up into a fresh session", async () => {
        mocks.upload.mockResolvedValueOnce(closedOutcome(JOB, 1));
        const view = openRun();
        await act(async () => {});
        await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
        await act(async () => {});
        expect(heldNames()).toEqual(["b.jpg"]);
        expect(sent()).toHaveLength(1);

        mocks.data.homes = [{ id: "box1", name: "For sale", kind: "box" }];
        fireEvent.click(screen.getByRole("button", { name: "New run" }));
        mocks.data.run = null;
        mocks.data.job = null;
        view.rerender(<Tab runId={RUN_ID} />);
        await act(async () => {});
        // Nothing goes up until a set is picked for the new run, then the kept pile does.
        expect(sent()).toHaveLength(1);
        await pickSet();
        await settle();
        expect(startStream()).toHaveBeenCalled();
        expect(sent()).toHaveLength(2);
        expect(sent()[1][0].map((f: File) => f.name)).toEqual(["b.jpg"]);
        expect(sent()[1][1]).toEqual({ source: "web", jobId: "j1" });
        expect(heldNames()).toEqual([]);
      });
    });
  });

  it("a second drop adds to the pile", async () => {
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await dropOnZone([photoOf("b.jpg")]);
    expect(screen.getByText("2 photos waiting. Pick a set and they're off.")).toBeTruthy();
    expect(readHeld(heldKey).files.map((f) => f.name)).toEqual(["a.jpg", "b.jpg"]);
  });

  it("a drop that makes the pile invalid is refused in words, and the first pile stays", async () => {
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
    await dropOnZone([zipOf()]);
    expect(screen.getByRole("alert").textContent).toMatch(/not both/);
    expect(readHeld(heldKey).files.map((f) => f.name)).toEqual(["a.jpg", "b.jpg"]);
    expect(screen.getByText("2 photos waiting. Pick a set and they're off.")).toBeTruthy();
    // Removing the pile takes the explanation with it.
    fireEvent.click(screen.getByRole("button", { name: "Remove photos" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Remove photos empties the pile, drops the unload prompt and puts focus back on the zone's input", async () => {
    newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: "Remove photos" }));
    expect(readHeld(heldKey).files).toEqual([]);
    expect(document.activeElement).toBe(zone());
    expect(screen.queryByText(/waiting/)).toBeNull();
    expect(beforeUnload()).toBe(false);
  });

  it("the same files can be chosen again after Remove (the input forgot them)", async () => {
    newRunIntoBox(HELD);
    const same = photoOf("same.jpg");
    await dropOnZone([same]);
    fireEvent.click(screen.getByRole("button", { name: "Remove photos" }));
    await act(async () => {
      fireEvent.change(zone(), { target: { files: [same] } });
    });
    expect(screen.getByText("1 photo waiting. Pick a set and they're off.")).toBeTruthy();
  });

  it("the pile survives the screen going away and coming back, with the setup it waited on", async () => {
    mocks.data.usualCondition = undefined;
    const first = newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    first.unmount();
    expect(beforeUnload()).toBe(true);

    render(<NewRun />);
    await frames();
    expect(screen.getByText("1 photo waiting on a condition.")).toBeTruthy();
    expect(screen.getByRole("button", { name: `Set: ${TITLE}` })).toBeTruthy();
    expect(startStream()).not.toHaveBeenCalled();
  });

  it("another signed-in user never sees it", async () => {
    const first = newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    first.unmount();
    mocks.data.userId = "u2";
    render(<NewRun />);
    await frames();
    expect(screen.queryByText(/waiting/)).toBeNull();
    expect(readHeld(heldIntakeKey("u2", "inventory")).files).toEqual([]);
    // And it is still there for the first one.
    expect(readHeld(heldKey).files).toHaveLength(1);
  });

  it("a collection pile and an inventory pile are different piles", async () => {
    const first = newRunIntoBox(HELD);
    await dropOnZone([photoOf("a.jpg")]);
    first.unmount();
    mocks.data.side = "collection";
    mocks.data.homes = [{ id: "bin1", name: "Rookies", kind: "binder" }];
    render(<NewRun />);
    await frames();
    expect(screen.queryByText(/waiting/)).toBeNull();
  });

  it("a screen remounting mid-send doesn't send the same files twice, and the finish still clears the pile", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const first = newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    expect(sent()).toHaveLength(1);
    expect(readHeld(heldKey).sending).toBe(true);
    first.unmount();

    render(<NewRun />);
    await frames();
    await act(async () => {});
    expect(startStream()).toHaveBeenCalledTimes(1);
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(sent()).toHaveLength(1);
    // The new screen is told not to take more while it runs.
    expect(zone().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      finish({ ok: true, jobId: "j1", uploaded: 1, failed: 0, total: 1 });
    });
    expect(readHeld(heldKey)).toMatchObject({ files: [], sending: false });
    expect(sent()).toHaveLength(1);
  });

  it("while photos go up, the zone is busy and Done adding photos won't close the stream", async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const view = newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    setRun(RUN_ID, { homeKind: "box" });
    (mocks.data.run as { jobId: string; variantId: string }).jobId = "j1";
    (mocks.data.run as { variantId: string }).variantId = "v1";
    view.rerender(<NewRun />);
    await act(async () => {});
    expect(screen.getByText("Sending your photos…", { selector: "span" })).toBeTruthy();
    const done = screen.getByRole("button", { name: "Done adding photos" });
    expect(done.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(done);
    expect(mocks.mutation("placeholderStream.closePlaceholderStream")).not.toHaveBeenCalled();
    await act(async () => {
      finish({ ok: true, jobId: "j1", uploaded: 1, failed: 0, total: 1 });
    });
    expect(screen.getByRole("button", { name: "Done adding photos" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("an open run whose job has closed says to start a new run, with the photos still removable", async () => {
    setRun(RUN_ID, { open: false, homeKind: "box" });
    mocks.data.gate = PRICED;
    mocks.data.side = "inventory";
    holdFiles(heldKey, [photoOf("a.jpg")], { homeId: "home1", variant: { variantId: "v1" as never, title: TITLE }, defaults: {} });
    render(<Tab runId={RUN_ID} />);
    await act(async () => {});
    expect(screen.getByText("1 photo waiting. This run's all in, so start a new run.")).toBeTruthy();
    expect(sent()).toEqual([]);
    expect(screen.getByRole("button", { name: "Remove photos" })).toBeTruthy();
  });

  describe("an old run that has no set", () => {
    const openOldRun = () => {
      setRun(RUN_ID, { homeKind: "box", variantId: null });
      mocks.data.side = "inventory";
      mocks.data.gate = PRICED;
      return render(<Tab runId={RUN_ID} />);
    };

    it("a new drop waits for a set, then goes into the run's job once the run has it", async () => {
      const view = openOldRun();
      await dropOnZone([photoOf("a.jpg")]);
      expect(screen.getByText("1 photo waiting. Pick a set and they're off.")).toBeTruthy();
      expect(sent()).toEqual([]);
      await pickSet();
      const setVariant = mocks.mutation("intakeRuns.setIntakeRunVariant");
      expect(setVariant).toHaveBeenCalledWith({ runId: RUN_ID, variantId: "v1" });
      // The run hasn't got the set yet: still held.
      await act(async () => {});
      expect(sent()).toEqual([]);
      (mocks.data.run as { variantId?: string }).variantId = "v1";
      mocks.data.run = { ...(mocks.data.run as object) };
      view.rerender(<Tab runId={RUN_ID} />);
      await act(async () => {});
      expect(sent()).toEqual([[[expect.any(File)], { source: "web", jobId: `job-${RUN_ID}` }]]);
      expect(createRun()).not.toHaveBeenCalled();
    });

    it("a refused set pick clears the wait: no warning appears later, and the collector is told", async () => {
      mocks.mutation("intakeRuns.setIntakeRunVariant").mockRejectedValue(new Error("That set has no cards to match against yet. Pick another one."));
      mocks.data.gate = HELD;
      setRun(RUN_ID, { homeKind: "box", variantId: null });
      mocks.data.side = "inventory";
      render(<Tab runId={RUN_ID} />);
      await pickSet();
      await act(async () => {});
      expect(notify).toHaveBeenCalledWith("That set has no cards to match against yet. Pick another one.");
      expect(screen.queryByText(/Price tag first/)).toBeNull();
      expect(noMinPrice()).toBeNull();
    });

    it("can still mint its scanner code: an open run needs no set for that", () => {
      openOldRun();
      expect(screen.getByRole("button", { name: "Use a scanner" }).getAttribute("aria-disabled")).not.toBe("true");
      expect(screen.queryByText("Pick a set first, then get a code.")).toBeNull();
    });

    it("an open run that already has its Default Price for Run still shows the common price note on a pick", async () => {
      mocks.data.gate = HELD;
      setRun(RUN_ID, { homeKind: "box", variantId: null });
      (mocks.data.run as { defaults: unknown }).defaults = { minPriceCents: 100 };
      mocks.data.side = "inventory";
      const view = render(<Tab runId={RUN_ID} />);
      await pickSet();
      (mocks.data.run as { variantId?: string }).variantId = "v1";
      mocks.data.run = { ...(mocks.data.run as object) };
      view.rerender(<Tab runId={RUN_ID} />);
      await frames();
      expect(within(priceNote()).getByText(gateLine)).toBeTruthy();
      expect(noMinPrice()).toBeNull();
    });
  });

  it("the scanner waits on the set as the photos do, and says so", async () => {
    newRunIntoBox(PRICED);
    const button = screen.getByRole("button", { name: "Use a scanner" });
    const reason = screen.getByText("Pick a set first, then get a code.");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(describedByIds(button)).toContain(reason.id);
    await pickSet();
    expect(screen.getByRole("button", { name: "Use a scanner" }).getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.queryByText("Pick a set first, then get a code.")).toBeNull();
  });

  it("NEO-975: the scanner does not wait on the common price: its code starts a run with none", async () => {
    newRunIntoBox(HELD);
    await pickSet();
    expect(screen.queryByText("Set a common price first, then get a code.")).toBeNull();
    const button = screen.getByRole("button", { name: "Use a scanner" });
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ homeId: "box1", variantId: "v1" });
  });
});

describe("leaving a run (NEO-452)", () => {
  beforeEach(() => {
    mocks.realZone.current = true;
    armSend();
  });
  const SECOND = "intakerun0000000000002";
  const nav: { go: (to: string) => void } = { go: () => {} };
  function Go() {
    const navigate = useNavigate();
    useEffect(() => {
      nav.go = (to) => navigate(to);
    }, [navigate]);
    return null;
  }
  function At({ initial }: { initial: string }) {
    return (
      <MemoryRouter initialEntries={[initial]}>
        <PageApiContext.Provider value={pageApi}>
          <Go />
          <RealAddCardsTab selectedCardId={null} />
          <Address />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
  }
  const runDoc = (id: string, defaults: object) => {
    setRun(id, { homeKind: "box" });
    Object.assign(mocks.data.run as object, { variantId: "v1", variantName: TITLE, defaults });
  };

  it("New run leaves the last run's Default Price for Run behind: Defaults reads blank and the next run starts without it", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.side = "inventory";
    mocks.data.homes = [{ id: "box1", name: "For sale", kind: "box" }];
    mocks.data.gate = HELD;
    const view = render(<At initial="/inventory?tab=add" />);
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(createRun().mock.calls[0][0]).toMatchObject({ defaults: { minPriceCents: 150 } });
    // The run loads, carrying the Min it started with.
    runDoc(RUN_ID, { acquiredOn: "x", minPriceCents: 150 });
    mocks.data.job = { status: "collecting" };
    view.rerender(<At initial="/inventory?tab=add" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "New run" }));
    mocks.data.run = null;
    mocks.data.job = null;
    view.rerender(<At initial="/inventory?tab=add" />);
    await act(async () => {});
    expect(addressNow()).toBe("?tab=add");
    expect(defaultsButton().textContent).toBe("Defaults: Near Mint");
    await dropOnZone([photoOf("b.jpg")]);
    await act(async () => {});
    // The next run starts without the last one's Default Price for Run.
    expect(createRun()).toHaveBeenCalledTimes(2);
    expect(createRun().mock.calls[1][0].defaults.minPriceCents).toBeUndefined();
  });

  it("a handover left over from a run the collector walked away from is not written onto it if it is reopened", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.side = "inventory";
    mocks.data.homes = [{ id: "box1", name: "For sale", kind: "box" }];
    mocks.data.gate = HELD;
    const view = render(<At initial="/inventory?tab=add" />);
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    mocks.data.gate = PRICED;
    view.rerender(<At initial="/inventory?tab=add" />);
    await act(async () => {});
    expect(addressNow()).toBe(`?tab=add&run=${RUN_ID}`);
    // The run hasn't loaded; the collector clears the Min in the setup, then leaves and comes back.
    mocks.data.run = undefined;
    view.rerender(<At initial="/inventory?tab=add" />);
    fireEvent.change(minPrice(), { target: { value: "" } });
    fireEvent.blur(minPrice());
    await act(async () => {
      nav.go("/inventory?tab=add");
    });
    expect(addressNow()).toBe("?tab=add");
    await act(async () => {
      nav.go(`/inventory?tab=add&run=${RUN_ID}`);
    });
    runDoc(RUN_ID, { minPriceCents: 150 });
    mocks.data.job = { status: "collecting" };
    view.rerender(<At initial="/inventory?tab=add" />);
    await act(async () => {});
    expect(mocks.mutation("intakeRuns.setIntakeRunDefaults")).not.toHaveBeenCalled();
  });

  it("Done adding photos says why it is held while photos go up", async () => {
    runDoc(RUN_ID, {});
    mocks.data.side = "inventory";
    mocks.data.gate = PRICED;
    mocks.data.job = { status: "collecting" };
    holdFiles(heldKey, [photoOf("a.jpg")], { homeId: "home1", variant: { variantId: "v1" as never, title: TITLE }, defaults: {} });
    mocks.upload.mockImplementation(() => new Promise(() => {}));
    render(<At initial={`/inventory?tab=add&run=${RUN_ID}`} />);
    await act(async () => {});
    const done = screen.getByRole("button", { name: "Done adding photos" });
    expect(done.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(done.getAttribute("aria-describedby")!)?.textContent).toBe("Photos are still going up.");
  });
});

describe("RealAddCardsTab asks until answered about stock photos (NEO-976)", () => {
  afterEach(() => {
    mocks.data.askSharing = false;
  });

  it("asks on the open run when the server says to, and saves the answer with the run", async () => {
    const runId = freshRunId();
    setRun(runId);
    mocks.data.askSharing = true;
    render(<Tab runId={runId} />);
    fireEvent.click(await screen.findByRole("button", { name: "Yes, share them" }));
    expect(mocks.mutation("stockPhotoConsent.set")).toHaveBeenCalledWith({ allowed: true, runId });
    expect(screen.queryByRole("button", { name: "Yes, share them" })).toBeNull();
  });
});

describe("RealAddCardsTab \"See what's syncing\" after Done (NEO-370)", () => {
  const link = () => screen.queryByRole("link", { name: SYNC_STATUS_LINK });

  it("appears after Done on a run into a box that syncs, in a live region, to Sync status", async () => {
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.gate = { syncing: true, applies: true, commonPriceRequired: true, commonPriceCents: 25, variantHasCards: true };
    render(<Tab runId={runId} />);
    expect(link()).toBeNull();
    await pressDone();
    const a = link();
    expect(a).not.toBeNull();
    expect(a!.closest('[role="status"]')).not.toBeNull();
    expect(a!.getAttribute("href")).toBe("?tab=sync");
  });

  it("is not there after Done when the box does not sync (or for a binder run)", async () => {
    for (const [homeKind, gate] of [
      ["box", { syncing: false, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true }],
      ["box", { syncing: true, applies: false, commonPriceRequired: true, commonPriceCents: null, variantHasCards: true }],
      ["binder", undefined],
    ] as const) {
      const runId = freshRunId();
      setRun(runId, { homeKind });
      mocks.data.gate = gate;
      render(<Tab runId={runId} />);
      await pressDone();
      expect(link()).toBeNull();
      cleanup();
    }
  });

  it("offers Print all stickers after Done, on a box run that saved a card, and nowhere else (NEO-831)", async () => {
    const print = () => screen.queryByRole("button", { name: "Print all stickers" });
    const card = { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" };
    const savedRow = { _id: "m1", pairId: "p1", frontIndex: 0, backIndex: 1, cardId: "card1", card, candidates: [], variations: [], band: "matched", reason: "numberAndPlayer", confidence: 97, haveHere: 1, savedCopyId: "copy1", savedQuantity: 1, savedAt: 5 };
    for (const [homeKind, listing, shown] of [
      ["box", {}, true],
      ["binder", {}, false],
      ["box", undefined, false],
    ] as const) {
      const runId = freshRunId();
      setRun(runId, { homeKind });
      mocks.data.listing = listing;
      mocks.data.matches = [savedRow];
      render(<Tab runId={runId} />);
      expect(print()).toBeNull();
      await pressDone();
      expect(print() !== null, `${homeKind} run, listing ${listing ? "on" : "off"}`).toBe(shown);
      cleanup();
    }
    mocks.data.listing = undefined;
    mocks.data.matches = [];
  });

  it("asks for stickers for both lines of a split save (NEO-974)", async () => {
    const card = { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" };
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.listing = {};
    mocks.data.matches = [
      { _id: "m1", pairId: "p1", frontIndex: 0, backIndex: 1, cardId: "card1", card, candidates: [], variations: [], band: "matched", reason: "numberAndPlayer", confidence: 97, haveHere: 3, savedCopyId: "copy1", savedQuantity: 1, savedRestCopyId: "rest1", savedRestQuantity: 2, savedAt: 5 },
    ];
    render(<Tab runId={runId} />);
    await pressDone();
    fireEvent.click(screen.getByRole("button", { name: "Print all stickers" }));
    await waitFor(() =>
      expect(mocks.mutation("saleStickers.mint")).toHaveBeenCalledWith(expect.objectContaining({ copyIds: ["copy1", "rest1"] })),
    );
    mocks.data.listing = undefined;
    mocks.data.matches = [];
  });

  describe("Print stickers for a run that ended without Done here (NEO-1089)", () => {
    const print = () => screen.queryByRole("button", { name: "Print all stickers" });
    const card = { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" };
    const savedRow = { _id: "m1", pairId: "p1", frontIndex: 0, backIndex: 1, cardId: "card1", card, candidates: [], variations: [], band: "matched", reason: "numberAndPlayer", confidence: 97, haveHere: 1, savedCopyId: "copy1", savedQuantity: 1, savedAt: 5 };
    /** A run with one saved card, in a store that lists. */
    const savedRun = (runId: string, options: Parameters<typeof setRun>[1], job: Record<string, unknown> = {}) => {
      setRun(runId, options);
      mocks.data.job = { ...(mocks.data.job as object), mode: "stream", ...job };
      mocks.data.listing = {};
      mocks.data.matches = [savedRow];
    };
    /** Open and on screen, then the idle sweep's close lands by query. */
    const sweptWhileWatching = async (homeKind: "binder" | "box") => {
      const runId = freshRunId();
      savedRun(runId, { homeKind });
      const view = render(<Tab runId={runId} />);
      await screen.findByRole("button", { name: "Done adding photos" });
      expect(print()).toBeNull();
      savedRun(runId, { homeKind, open: false, closedBy: "idle" });
      view.rerender(<Tab runId={runId} />);
      await act(async () => {});
      expect(screen.queryByRole("button", { name: "Done adding photos" })).toBeNull();
    };

    it("offers it when the idle sweep closes a box run on screen", async () => {
      await sweptWhileWatching("box");
      expect(print()).not.toBeNull();
    });

    it("offers it on opening a box run the idle sweep already closed", async () => {
      const runId = freshRunId();
      savedRun(runId, { homeKind: "box", open: false, closedBy: "idle" });
      render(<Tab runId={runId} />);
      await screen.findByRole("heading", { name: "Reading & matching" });
      expect(print()).not.toBeNull();
    });

    it("offers nothing while the run's job loads, until the row says it ended", async () => {
      const runId = freshRunId();
      savedRun(runId, { homeKind: "box", open: false, closedBy: "idle" });
      const row = mocks.data.job;
      mocks.data.job = undefined;
      const view = render(<Tab runId={runId} />);
      await screen.findByRole("heading", { name: "Reading & matching" });
      expect(print()).toBeNull();
      mocks.data.job = row;
      view.rerender(<Tab runId={runId} />);
      await act(async () => {});
      expect(print()).not.toBeNull();
    });

    // NEO-1106 — a job with no mode is a zip job too.
    describe.each([
      ["a zip", "zip"],
      ["a no-mode", undefined],
    ])("on %s run", (_name, mode) => {
      const openZip = async (status: string, homeKind: "binder" | "box" = "box") => {
        const runId = freshRunId();
        savedRun(runId, { homeKind, open: false }, { mode, status, totalImages: 2, failedImages: 0, rejectedEntries: 0 });
        render(<Tab runId={runId} />);
        await screen.findByRole("heading", { name: "Reading & matching" });
      };

      it.each(["pending", "uploaded", "extracting", "processing", "pairing"])("offers nothing while it is %s", async (status) => {
        await openZip(status);
        expect(print()).toBeNull();
      });

      it.each(["succeeded", "failed"])("offers it on a box run that %s", async (status) => {
        await openZip(status);
        expect(print()).not.toBeNull();
      });

      it("offers nothing on a binder run that succeeded", async () => {
        await openZip("succeeded", "binder");
        expect(print()).toBeNull();
      });
    });

    it("offers nothing on an idle-closed binder run", async () => {
      await sweptWhileWatching("binder");
      expect(print()).toBeNull();
    });
  });

  it("prints a run's stickers in card number order, not the order the cards were scanned (NEO-1074)", async () => {
    const saved = (n: number, cardNumber: string) => ({
      _id: `m${n}`, pairId: `p${n}`, frontIndex: n * 2, backIndex: n * 2 + 1, cardId: `card${n}`, card: { _id: `card${n}`, cardNumber, cardName: "Le'Veon Bell" }, candidates: [], variations: [], band: "matched", reason: "numberAndPlayer", confidence: 97, haveHere: 1, savedCopyId: `copy${n}`, savedQuantity: 1, savedAt: 5 + n,
    });
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.listing = {};
    mocks.data.matches = [saved(1, "100"), saved(2, "13b"), saved(3, "2"), saved(4, "13")];
    mocks.mutation("saleStickers.mint").mockResolvedValue({
      username: "slugger",
      stickers: [1, 2, 3, 4].map((n) => ({ copyId: `copy${n}`, token: `tok-${n}`, dollars: 5, caption: `sticker ${n}`, quantity: 1, label: "raw" })),
    });
    render(<Tab runId={runId} />);
    await pressDone();
    fireEvent.click(screen.getByRole("button", { name: "Print all stickers" }));
    const dialog = await screen.findByRole("dialog", { name: "Print all stickers" });
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe("4 stickers to print"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    await waitFor(() => expect(printPriceStickers).toHaveBeenCalledTimes(1));
    expect(vi.mocked(printPriceStickers).mock.calls[0][0].map((p) => p.caption)).toEqual(["sticker 3", "sticker 4", "sticker 2", "sticker 1"]);
    mocks.data.listing = undefined;
    mocks.data.matches = [];
  });

  it("passes axe in light and dark with the link showing", async () => {
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.gate = { syncing: true, applies: true, commonPriceRequired: true, commonPriceCents: 25, variantHasCards: true };
    const { container, rerender } = render(<Tab runId={runId} />);
    await pressDone();
    expect(link()).not.toBeNull();
    await expectAccessibleInBothModes(container, { label: "Intake, after Done", rerender: () => rerender(<Tab runId={runId} />) });
  });
});

describe("NEO-1102: Print new stickers, mid-run", () => {
  const NEW = "Print new stickers";
  const ALL = "Print all stickers";
  const newButton = () => screen.queryByRole("button", { name: NEW });
  const allButton = () => screen.queryByRole("button", { name: ALL });
  const held = () => newButton()?.getAttribute("aria-disabled") === "true";
  const card = (n: number) => ({ _id: `card${n}`, cardNumber: `${n}`, cardName: "Le'Veon Bell" });
  /** A saved line of card `n`: `copy<n>`, with what the run put on it and what has printed. */
  const saved = (n: number, over: Record<string, unknown> = {}) => ({
    _id: `m${n}`, pairId: `p${n}`, frontIndex: n * 2, backIndex: n * 2 + 1, cardId: `card${n}`, card: card(n), candidates: [], variations: [], band: "matched", reason: "numberAndPlayer", confidence: 97, haveHere: 1, savedCopyId: `copy${n}`, savedQuantity: 1, savedAt: 5 + n, ...over,
  });
  const record = () => mocks.mutation("intakeRuns.recordIntakeStickerPrint");
  const sticker = (copyId: string) => ({ copyId, token: `tok-${copyId}`, dollars: 5, caption: copyId, quantity: 1, label: "raw" });
  /** `mint` answers each copy asked for; those named in `refused` get that refusal. */
  const answerMint = (refused: Record<string, string> = {}) =>
    mocks.mutation("saleStickers.mint").mockImplementation(async ({ copyIds }: { copyIds: string[] }) => ({
      username: "slugger",
      stickers: copyIds.map((id) => (refused[id] ? { copyId: id, refusal: refused[id] } : sticker(id))),
    }));
  const printed = () => vi.mocked(printPriceStickers).mock.calls.at(-1)![0].map((p) => p.caption);

  type ToPrint = NonNullable<typeof mocks.data.toPrint>;
  /**
   * What the server answers for `rows` when nothing holds a line back: saved
   * less printed. Its own rules (the minimum, a binder line) are tested in
   * `convex/intakeRuns.test.ts`.
   */
  function stillToPrint(rows: unknown[]): ToPrint {
    const answer: ToPrint = { anyPrinted: false, lines: [] };
    for (const row of rows as Record<string, never>[]) {
      for (const [id, count, done] of [
        ["savedCopyId", "savedQuantity", "savedPrintedQuantity"],
        ["savedRestCopyId", "savedRestQuantity", "savedRestPrintedQuantity"],
      ]) {
        if (!row[id]) continue;
        const total: number = row[count] ?? 1;
        const printed: number = row[done] ?? 0;
        answer.anyPrinted ||= printed > 0;
        if (total > printed) answer.lines.push({ copyId: row[id], unprinted: total - printed, saved: total });
      }
    }
    return answer;
  }
  /** A box run in a store that lists, open unless said, holding `rows`. */
  function show(rows: unknown[], options: Parameters<typeof setRun>[1] = {}, toPrint?: ToPrint, job: Record<string, unknown> = {}) {
    const runId = freshRunId();
    const put = (next: unknown[], opts: Parameters<typeof setRun>[1] = {}, left = stillToPrint(next)) => {
      setRun(runId, { homeKind: "box", ...options, ...opts });
      mocks.data.job = { ...(mocks.data.job as object), mode: "stream", ...job };
      mocks.data.matches = next;
      mocks.data.toPrint = left;
    };
    mocks.data.listing = {};
    put(rows, {}, toPrint);
    const view = render(<Tab runId={runId} />);
    return {
      runId,
      /** The server answered again. */
      answer: async (next: unknown[], opts: Parameters<typeof setRun>[1] = {}, left?: ToPrint) => {
        put(next, opts, left);
        view.rerender(<Tab runId={runId} />);
        await act(async () => {});
      },
    };
  }
  async function openDialog(name: string, status: string) {
    fireEvent.click(screen.getByRole("button", { name }));
    const dialog = await screen.findByRole("dialog", { name });
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe(status));
    return dialog;
  }
  const press = async (dialog: HTMLElement, name: "Print" | "Cancel") => {
    fireEvent.click(within(dialog).getByRole("button", { name }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {});
  };

  beforeEach(() => {
    vi.mocked(printPriceStickers).mockReset().mockResolvedValue(undefined);
    answerMint();
  });

  it("stands beside Done adding photos on an open box run, held while nothing is new", async () => {
    const { answer } = show([]);
    const done = await screen.findByRole("button", { name: "Done adding photos" });
    expect(held()).toBe(true);
    expect(done.parentElement!.contains(newButton())).toBe(true);
    fireEvent.click(newButton()!);
    expect(screen.queryByRole("dialog")).toBeNull();
    await answer([saved(1)]);
    expect(held()).toBe(false);
    await answer([saved(1, { savedPrintedQuantity: 1 })]);
    expect(held()).toBe(true);
    // Never a second button while the run is open.
    expect(allButton()).toBeNull();
  });

  it("is never on a binder run, nor in a store that lists nowhere", async () => {
    show([saved(1)], { homeKind: "binder" });
    await screen.findByRole("button", { name: "Done adding photos" });
    expect(newButton()).toBeNull();
    cleanup();
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.matches = [saved(1)];
    mocks.data.listing = undefined;
    render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    expect(newButton()).toBeNull();
  });

  it("prints only the copies not yet printed, records the line's count, and leaves the run open", async () => {
    const { runId } = show([saved(1, { savedQuantity: 3, savedPrintedQuantity: 1 }), saved(2, { savedPrintedQuantity: 1 }), saved(3)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    const dialog = await openDialog(NEW, "3 stickers to print");
    expect(mocks.mutation("saleStickers.mint")).toHaveBeenCalledWith({ copyIds: ["copy3", "copy1"], applyMinimum: true });
    expect(within(dialog).getByRole("checkbox", { name: "Print the price" })).toBeTruthy();
    await press(dialog, "Print");
    // Card number order, one a copy still to print.
    expect(printed()).toEqual(["copy1", "copy1", "copy3"]);
    expect(record()).toHaveBeenCalledTimes(1);
    expect(record()).toHaveBeenCalledWith({
      runId,
      lines: [
        { copyId: "copy1", printed: 3 },
        { copyId: "copy3", printed: 1 },
      ],
    });
    expect(closeStream()).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Done adding photos" })).toBeTruthy();
    expect(document.activeElement).toBe(newButton());
  });

  it("keeps each line of a split save by its own count", async () => {
    const { runId } = show([saved(1, { savedQuantity: 1, savedPrintedQuantity: 1, savedRestCopyId: "rest1", savedRestQuantity: 3, savedRestPrintedQuantity: 1 })]);
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "2 stickers to print"), "Print");
    expect(printed()).toEqual(["rest1", "rest1"]);
    expect(record()).toHaveBeenCalledWith({ runId, lines: [{ copyId: "rest1", printed: 3 }] });
  });

  it("records what the dialog held, so a copy saved while it is open stays new", async () => {
    const { runId, answer } = show([saved(1)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    const dialog = await openDialog(NEW, "1 sticker to print");
    await answer([saved(1, { savedQuantity: 2 }), saved(2)]);
    await press(dialog, "Print");
    expect(printed()).toEqual(["copy1"]);
    expect(record()).toHaveBeenCalledWith({ runId, lines: [{ copyId: "copy1", printed: 1 }] });
  });

  it("does not record a copy the server refused, so it is offered again", async () => {
    answerMint({ copy2: "no_price" });
    const { runId } = show([saved(1), saved(2)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "1 sticker to print"), "Print");
    expect(record()).toHaveBeenCalledWith({ runId, lines: [{ copyId: "copy1", printed: 1 }] });
  });

  it("records nothing for a Cancel or a print that failed", async () => {
    show([saved(1)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "1 sticker to print"), "Cancel");
    vi.mocked(printPriceStickers).mockRejectedValueOnce(new Error("no printer"));
    const dialog = await openDialog(NEW, "1 sticker to print");
    fireEvent.click(within(dialog).getByRole("button", { name: "Print" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(STICKERS_NOT_PRINTED);
    await press(dialog, "Cancel");
    expect(record()).not.toHaveBeenCalled();
    expect(held()).toBe(false);
  });

  it("says some stickers may show as new again when they printed but could not be recorded", async () => {
    record().mockRejectedValue(new Error("offline"));
    show([saved(1)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "1 sticker to print"), "Print");
    await waitFor(() => expect(notify).toHaveBeenCalledWith(STICKERS_NOT_RECORDED));
    expect(screen.queryByText(STICKERS_NOT_PRINTED)).toBeNull();
    expect(held()).toBe(false);
  });

  /** Runs the screen's optimistic update over the still-to-print answer, as the client would. */
  const optimisticOver = (before: ToPrint | undefined, args: unknown) => {
    let written: ToPrint | undefined;
    const reads: [string, unknown][] = [];
    mocks.optimistic.get("intakeRuns.recordIntakeStickerPrint")!(
      {
        getQuery: (ref, queryArgs) => (reads.push([ref, queryArgs]), before),
        setQuery: (ref, queryArgs, value) => {
          reads.push([ref, queryArgs]);
          written = value as ToPrint;
        },
      },
      args,
    );
    // The write lands only on the exact query the button reads.
    for (const read of reads) expect(read).toEqual(["intakeRuns.listIntakeStickersToPrint", { runId: (args as { runId: string }).runId }]);
    return written;
  };

  it("holds the button before the record answers, so a second press can't reprint the batch", async () => {
    const rows = [saved(1, { savedQuantity: 3, savedPrintedQuantity: 1 }), saved(2)];
    const { runId, answer } = show(rows);
    await screen.findByRole("button", { name: "Done adding photos" });
    let shown: ToPrint | undefined;
    record().mockImplementation((args: unknown) => {
      shown = optimisticOver(stillToPrint(rows), args);
      return new Promise(() => {});
    });
    await press(await openDialog(NEW, "3 stickers to print"), "Print");
    expect(record()).toHaveBeenCalledWith(expect.objectContaining({ runId }));
    expect(shown).toEqual({ anyPrinted: true, lines: [] });
    await answer(rows, {}, shown);
    expect(held()).toBe(true);
    fireEvent.click(newButton()!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(printPriceStickers).toHaveBeenCalledTimes(1);
  });

  it("shows the printed counts with the server's maths, leaving other lines as they were", async () => {
    show([saved(1)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    const before: ToPrint = {
      anyPrinted: false,
      lines: [
        { copyId: "copy1", unprinted: 2, saved: 3 },
        { copyId: "copy2", unprinted: 2, saved: 2 },
        { copyId: "copy3", unprinted: 1, saved: 1 },
      ],
    };
    const args = {
      runId: "r",
      lines: [
        { copyId: "copy1", printed: 1 },
        { copyId: "copy2", printed: 9 },
        { copyId: "gone", printed: 1 },
      ],
    };
    // Never lower than it was (copy1), never past the copies on the line (copy2).
    expect(optimisticOver(before, args)).toEqual({
      anyPrinted: true,
      lines: [
        { copyId: "copy1", unprinted: 2, saved: 3 },
        { copyId: "copy3", unprinted: 1, saved: 1 },
      ],
    });
    expect(optimisticOver(undefined, args)).toBeUndefined();
  });

  it("is held on an open run, and absent on a finished one, while the list loads", async () => {
    for (const open of [true, false]) {
      const runId = freshRunId();
      setRun(runId, { homeKind: "box", open });
      mocks.data.job = { ...(mocks.data.job as object), mode: "stream" };
      mocks.data.listing = {};
      mocks.data.matches = [saved(1, { savedPrintedQuantity: 1 }), saved(2)];
      render(<Tab runId={runId} />);
      if (open) {
        await screen.findByRole("button", { name: "Done adding photos" });
        expect(held()).toBe(true);
      } else {
        await screen.findByRole("button", { name: ALL });
        expect(newButton()).toBeNull();
      }
      cleanup();
    }
  });

  it("prints only the lines the server lists", async () => {
    const { runId } = show([saved(1), saved(2), saved(3)], {}, { anyPrinted: false, lines: [{ copyId: "copy2", unprinted: 1, saved: 1 }] });
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "1 sticker to print"), "Print");
    expect(mocks.mutation("saleStickers.mint")).toHaveBeenCalledWith({ copyIds: ["copy2"], applyMinimum: true });
    expect(record()).toHaveBeenCalledWith({ runId, lines: [{ copyId: "copy2", printed: 1 }] });
  });

  it("on a finished run with nothing left to print, shows Print all stickers alone", async () => {
    // Lines still unprinted, none of them the server's to print (all under the minimum).
    show([saved(1, { savedPrintedQuantity: 1 }), saved(2)], { open: false }, { anyPrinted: true, lines: [] });
    await screen.findByRole("button", { name: ALL });
    expect(newButton()).toBeNull();
  });

  it("records more lines than one call takes as 200 and then the rest, both sent at once", async () => {
    const { runId } = show(Array.from({ length: 201 }, (_, i) => saved(i + 1)));
    await screen.findByRole("button", { name: "Done adding photos" });
    record().mockImplementation(() => new Promise(() => {}));
    await press(await openDialog(NEW, "201 stickers to print"), "Print");
    const calls = record().mock.calls.map(([args]) => args as { runId: string; lines: unknown[] });
    expect(calls.map((c) => [c.runId, c.lines.length])).toEqual([
      [runId, 200],
      [runId, 1],
    ]);
  }, 30_000);

  it("does not record a card under the minimum, which never prints", async () => {
    answerMint({ copy2: "under_minimum" });
    const { runId } = show([saved(1), saved(2)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    await press(await openDialog(NEW, "1 sticker to print"), "Print");
    expect(record()).toHaveBeenCalledWith({ runId, lines: [{ copyId: "copy1", printed: 1 }] });
  });

  it("moves focus to the header's counts when the button goes and no other sticker button is there", async () => {
    const { answer } = show([saved(1, { savedPrintedQuantity: 1 }), saved(2)], { open: false });
    await screen.findByRole("button", { name: ALL });
    newButton()!.focus();
    await answer([]);
    expect(newButton()).toBeNull();
    expect(allButton()).toBeNull();
    const counts = screen.getByRole("group", { name: "Run counts" });
    expect(within(counts).getByText("Needs you", { selector: "dt" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(counts));
  });

  it("on a finished run, is beside Print all stickers only while the two differ", async () => {
    // Nothing printed yet: they would be the same print.
    const { answer } = show([saved(1), saved(2)], { open: false });
    await screen.findByRole("button", { name: ALL });
    expect(newButton()).toBeNull();
    await answer([saved(1, { savedPrintedQuantity: 1 }), saved(2)]);
    expect(newButton()).not.toBeNull();
    expect(held()).toBe(false);
    expect(allButton()).not.toBeNull();
    await answer([saved(1, { savedPrintedQuantity: 1 }), saved(2, { savedPrintedQuantity: 1 })]);
    expect(newButton()).toBeNull();
    expect(allButton()).not.toBeNull();
  });

  // NEO-1106 — a zip run (a job with no mode is one too) counts as finished once it succeeded or failed.
  describe.each([
    ["a zip", "zip"],
    ["a no-mode", undefined],
  ])("on %s run", (_name, mode) => {
    const openZip = async (rows: unknown[], status: string) => {
      show(rows, { open: false }, undefined, { mode, status, totalImages: 4, failedImages: 0, rejectedEntries: 0 });
      await screen.findByRole("heading", { name: "Reading & matching" });
    };

    it.each(["succeeded", "failed"])("is offered once it %s, only with something printed and something new", async (status) => {
      await openZip([saved(1, { savedPrintedQuantity: 1 }), saved(2)], status);
      expect(newButton()).not.toBeNull();
      expect(held()).toBe(false);
      expect(allButton()).not.toBeNull();
      cleanup();
      await openZip([saved(1), saved(2)], status);
      expect(newButton()).toBeNull();
      expect(allButton()).not.toBeNull();
    });

    it("is not offered while it is processing", async () => {
      await openZip([saved(1, { savedPrintedQuantity: 1 }), saved(2)], "processing");
      expect(newButton()).toBeNull();
      expect(allButton()).toBeNull();
    });
  });

  it("goes at Done when nothing has printed, and stays at Done when some have and some have not", async () => {
    for (const [rows, stays] of [
      [[saved(1)], false],
      [[saved(1, { savedPrintedQuantity: 1 }), saved(2)], true],
    ] as const) {
      show([...rows]);
      await pressDone();
      expect(newButton() !== null).toBe(stays);
      expect(allButton()).not.toBeNull();
      cleanup();
    }
  });

  it("Print all stickers prints every saved card, printed or not, and records it", async () => {
    const { runId } = show([saved(1, { savedQuantity: 2, savedPrintedQuantity: 2 }), saved(2)], { open: false });
    await screen.findByRole("button", { name: ALL });
    await press(await openDialog(ALL, "3 stickers to print"), "Print");
    expect(printed()).toEqual(["copy1", "copy1", "copy2"]);
    expect(record()).toHaveBeenCalledWith({
      runId,
      lines: [
        { copyId: "copy1", printed: 2 },
        { copyId: "copy2", printed: 1 },
      ],
    });
  });

  it("moves focus to Print all stickers when a print leaves nothing new on a finished run", async () => {
    const { answer } = show([saved(1, { savedPrintedQuantity: 1 }), saved(2)], { open: false });
    await screen.findByRole("button", { name: ALL });
    await press(await openDialog(NEW, "1 sticker to print"), "Print");
    expect(document.activeElement).toBe(newButton());
    await answer([saved(1, { savedPrintedQuantity: 1 }), saved(2, { savedPrintedQuantity: 1 })]);
    await waitFor(() => expect(document.activeElement).toBe(allButton()));
  });

  // The frames a browser can give after Print: before React has committed the close, or right after it.
  it.each(["before the closing commit", "right after the closing commit"])("hands focus on only once the page behind the dialog is live again, on a frame %s", async (when) => {
    show([saved(1, { savedPrintedQuantity: 1 }), saved(2)], { open: false });
    await screen.findByRole("button", { name: ALL });
    // The button goes in the same commit as the dialog, as the optimistic count makes it.
    record().mockImplementation(async () => {
      mocks.data.toPrint = { anyPrinted: true, lines: [] };
      return null;
    });
    const dialog = await openDialog(NEW, "1 sticker to print");
    const target = allButton()!;
    expect(target.closest("[inert]")).not.toBeNull();
    // happy-dom lets an inert element take focus, a browser doesn't: check the page at the moment of the call.
    const inertAtFocus: boolean[] = [];
    const focus = target.focus.bind(target);
    target.focus = (options) => {
      inertAtFocus.push(target.closest("[inert]") !== null);
      focus(options);
    };
    const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
      const go = () => run(performance.now());
      if (when === "before the closing commit" || !dialog.isConnected) queueMicrotask(go);
      else {
        new MutationObserver((_, observer) => {
          if (dialog.isConnected) return;
          observer.disconnect();
          go();
        }).observe(document.body, { childList: true, subtree: true });
      }
      return 0;
    });
    try {
      await press(dialog, "Print");
      await waitFor(() => expect(document.activeElement).toBe(target));
      expect(inertAtFocus).toEqual([false]);
    } finally {
      frames.mockRestore();
    }
  });

  it("keeps the open dialog when the run ends under it with nothing yet printed", async () => {
    const { answer } = show([saved(1)]);
    await screen.findByRole("button", { name: "Done adding photos" });
    const dialog = await openDialog(NEW, "1 sticker to print");
    await answer([saved(1)], { open: false });
    expect(screen.getByRole("dialog", { name: NEW })).toBe(dialog);
    await press(dialog, "Cancel");
    expect(newButton()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(allButton()));
  });

  it("passes axe in light and dark with the button held", async () => {
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    mocks.data.listing = {};
    const { container, rerender } = render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    expect(held()).toBe(true);
    await expectAccessibleInBothModes(container, { label: "Intake, open box run", rerender: () => rerender(<Tab runId={runId} />) });
  });
});

describe("NEO-427: a Saved tile says where its photos are", () => {
  const CARD = "#47 Le'Veon Bell";
  const CAN_RETRY = { photos: "failed", photoFailure: "error", photoCanRetry: true };
  const saved = (extra: Record<string, unknown>) => ({
    _id: "match1",
    pairId: "pair1",
    frontIndex: 0,
    backIndex: 1,
    cardId: "card1",
    card: { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" },
    candidates: [],
    variations: [],
    band: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 1,
    savedCopyId: "copy1",
    savedQuantity: 1,
    savedAt: 5,
    ...extra,
  });
  const show = (extra: Record<string, unknown>) => {
    const runId = freshRunId();
    setRun(runId, { images: [] });
    mocks.data.matches = [saved(extra)];
    return { runId, ...render(<Tab runId={runId} />) };
  };
  const retryPhotos = () => mocks.mutation("intakePhotos.retryIntakePhotos");
  beforeEach(() => {
    openCard.mockClear();
    retryPhotos().mockClear();
  });

  it("says nothing extra for a pair saved before photos came along", async () => {
    show({});
    await screen.findByText("Saved +1");
    expect(screen.queryByText("Photos are in!")).toBeNull();
    expect(screen.queryByRole("button", { name: /photos for|Add a photo/ })).toBeNull();
  });

  it("while they're on their way, then once they're in, with no control to press", async () => {
    show({ photos: "pending" });
    await screen.findByText("Slipping in the photos…");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    cleanup();
    show({ photos: "attached" });
    await screen.findByText("Photos are in!");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
  });

  it("didn't stick: Try again sends the row back, once, and focus stays on the tile", async () => {
    const { rerender, runId } = show(CAN_RETRY);
    await screen.findByText("Photos didn't stick.");
    const again = screen.getByRole("button", { name: `Try again: photos for ${CARD}` });
    again.focus();
    fireEvent.click(again);
    fireEvent.click(again);
    expect(retryPhotos()).toHaveBeenCalledTimes(1);
    expect(retryPhotos()).toHaveBeenCalledWith({ matchId: "match1" });
    mocks.data.matches = [saved({ photos: "pending" })];
    rerender(<Tab runId={runId} />);
    const line = await screen.findByText("Slipping in the photos…");
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("didn't stick: a refused Try again says why, and can be pressed again", async () => {
    retryPhotos().mockImplementationOnce(() => Promise.reject(new Error("That card left your collection.")));
    show(CAN_RETRY);
    const again = await screen.findByRole("button", { name: `Try again: photos for ${CARD}` });
    fireEvent.click(again);
    await waitFor(() => expect(notify).toHaveBeenCalledWith("That card left your collection."));
    fireEvent.click(again);
    expect(retryPhotos()).toHaveBeenCalledTimes(2);
  });

  it("a split save's Add a photo opens the line still short of one (NEO-974)", async () => {
    show({ photos: "failed", photoFailure: "scanGone", savedRestCopyId: "rest1", savedRestQuantity: 2, photoAskCopyId: "rest1" });
    fireEvent.click(await screen.findByRole("button", { name: `Add a photo to ${CARD}` }));
    expect(openCard).toHaveBeenCalledWith("card1", { copyId: "rest1", edit: true });
  });

  it("the scans aged out: no Try again, Add a photo opens that copy's form on the card", async () => {
    show({ photos: "failed", photoFailure: "scanGone" });
    await screen.findByText("The scans aged out.");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: `Add a photo to ${CARD}` }));
    expect(openCard).toHaveBeenCalledWith("card1", { copyId: "copy1", edit: true });
  });

  it("unusable scans, or none of the tries left: no Try again, a photo instead", async () => {
    const { rerender, runId } = show({ photos: "failed", photoFailure: "unusable" });
    await screen.findByText("These scans won't cut it.");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    screen.getByRole("button", { name: `Add a photo to ${CARD}` });
    mocks.data.matches = [saved({ photos: "failed", photoFailure: "error", photoCanRetry: false })];
    rerender(<Tab runId={runId} />);
    await screen.findByText("Photos didn't stick.");
    expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
    screen.getByRole("button", { name: `Add a photo to ${CARD}` });
  });

  it("Try again reads as busy while it's in flight, without leaving the tab order", async () => {
    let answer = () => {};
    retryPhotos().mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    show(CAN_RETRY);
    const again = await screen.findByRole("button", { name: `Try again: photos for ${CARD}` });
    expect(again.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(again);
    expect(again.getAttribute("aria-disabled")).toBe("true");
    expect((again as HTMLButtonElement).disabled).toBe(false);
    answer();
    await waitFor(() => expect(again.getAttribute("aria-disabled")).toBeNull());
  });

  it("Try again leaves focus alone once the collector has moved on", async () => {
    const { rerender, runId } = show(CAN_RETRY);
    const again = await screen.findByRole("button", { name: `Try again: photos for ${CARD}` });
    fireEvent.click(again);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    elsewhere.focus();
    mocks.data.matches = [saved({ photos: "pending" })];
    rerender(<Tab runId={runId} />);
    await screen.findByText("Slipping in the photos…");
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("Add a photo: when the drawer's photo took the button away, closing lands on the line", async () => {
    // A stand-in for the drawer: the URL carries it, as it does in the app.
    function Drawer() {
      const [, setParams] = useSearchParams();
      const set = (open: boolean) =>
        setParams((prev) => {
          const next = new URLSearchParams(prev);
          if (open) next.set(DRAWER_PARAM, "card1");
          else next.delete(DRAWER_PARAM);
          return next;
        });
      return (
        <>
          <button type="button" onClick={() => set(true)}>
            Open the drawer
          </button>
          <button type="button" onClick={() => set(false)}>
            Close the drawer
          </button>
        </>
      );
    }
    const runId = freshRunId();
    setRun(runId, { images: [] });
    mocks.data.matches = [saved({ photos: "failed", photoFailure: "scanGone" })];
    const tree = () => (
      <MemoryRouter initialEntries={[`/collection/final/intake?run=${runId}`]}>
        <PageApiContext.Provider value={pageApi}>
          <Drawer />
          <RealAddCardsTab selectedCardId={null} />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
    const { rerender } = render(tree());
    const add = await screen.findByRole("button", { name: `Add a photo to ${CARD}` });
    add.focus();
    fireEvent.click(add);
    fireEvent.click(screen.getByRole("button", { name: "Open the drawer" }));
    mocks.data.matches = [saved({ photos: "attached" })];
    rerender(tree());
    await screen.findByText("Photos are in!");
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Close the drawer" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Photos are in!")));
  });

  describe("what the run's live line says", () => {
    const row = (i: number, extra: Record<string, unknown>) =>
      saved({
        _id: `match${i}`,
        pairId: `pair${i}`,
        card: { _id: `card${i}`, cardNumber: String(i), cardName: "Le'Veon Bell" },
        ...extra,
      });
    const news = (container: HTMLElement) =>
      Array.from(container.querySelectorAll('[role="status"]'))
        .map((n) => n.textContent ?? "")
        .filter((text) => /Photos|scans/.test(text));
    afterEach(() => vi.useRealTimers());
    const flush = async () => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    };
    const opened = async (rows: unknown[]) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const shown = show({});
      mocks.data.matches = rows;
      shown.rerender(<Tab runId={shown.runId} />);
      await flush();
      const heard: string[] = [];
      return {
        ...shown,
        heard,
        to: async (next: unknown[], waitMs = 0) => {
          mocks.data.matches = next;
          shown.rerender(<Tab runId={shown.runId} />);
          await flush();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(waitMs);
          });
          const said = news(shown.container)[0];
          if (said !== undefined && said !== heard[heard.length - 1]) heard.push(said);
        },
      };
    };

    it("ten cards landing one by one come out as one line", async () => {
      const rows = Array.from({ length: 10 }, (_, i) => row(i, { photos: "pending" }));
      const run = await opened(rows);
      for (let i = 0; i < 10; i++) {
        rows[i] = row(i, { photos: "attached" });
        await run.to([...rows], 100);
      }
      expect(run.heard.map((line) => line.trim())).toEqual(["Photos are in for 10 cards."]);
    });

    it("stragglers past a quiet spell get a second line, never one each", async () => {
      const rows = Array.from({ length: 10 }, (_, i) => row(i, { photos: "pending" }));
      const run = await opened(rows);
      for (let i = 0; i < 10; i++) {
        rows[i] = row(i, { photos: "attached" });
        await run.to([...rows], i === 4 ? PHOTO_NEWS_QUIET_MS : 100);
      }
      expect(run.heard.map((line) => line.trim())).toEqual(["Photos are in for 5 cards.", "Photos are in for 5 cards."]);
    });

    it("a steady stream of good news can't hold back a failure", async () => {
      const rows = Array.from({ length: 30 }, (_, i) => row(i, { photos: "pending" }));
      const run = await opened(rows);
      rows[0] = row(0, CAN_RETRY);
      await run.to([...rows], 100);
      for (let i = 1; i <= 20 && run.heard.length === 0; i++) {
        rows[i] = row(i, { photos: "attached" });
        await run.to([...rows], 100);
      }
      expect(run.heard).toHaveLength(1);
      expect(run.heard[0]).toContain("Photos didn't stick on #0 Le'Veon Bell.");
    });

    it("fail, Try again, fail again is said both times", async () => {
      const run = await opened([row(0, CAN_RETRY)]);
      expect(run.heard).toEqual([]);
      await run.to([row(0, { photos: "pending" })]);
      await run.to([row(0, CAN_RETRY)]);
      await run.to([row(0, { photos: "pending" })]);
      await run.to([row(0, CAN_RETRY)]);
      const line = "Photos didn't stick on #0 Le'Veon Bell. Try again from its tile in Saved.";
      expect(run.heard).toHaveLength(2);
      expect(run.heard.map((said) => said.trim())).toEqual([line, line]);
      expect(run.heard[0]).not.toBe(run.heard[1]);
    });

    it("two identical batches are each said", async () => {
      const pending = [row(0, { photos: "pending" }), row(1, { photos: "pending" })];
      const run = await opened(pending);
      const landed = [row(0, { photos: "attached" }), row(1, { photos: "attached" })];
      await run.to(landed);
      await run.to(pending);
      await run.to(landed);
      expect(run.heard.map((said) => said.trim())).toEqual(["Photos are in for 2 cards.", "Photos are in for 2 cards."]);
    });
  });

  it("speaks a change once, and not what was already so when the run opened", async () => {
    const { rerender, runId, container } = show({ photos: "attached" });
    await screen.findByText("Photos are in!");
    const said = () => Array.from(container.querySelectorAll('[role="status"]')).map((n) => n.textContent);
    expect(said().join(" ")).not.toContain("Photos are in for");
    mocks.data.matches = [saved(CAN_RETRY)];
    rerender(<Tab runId={runId} />);
    await waitFor(() =>
      expect(said()).toContain(`Photos didn't stick on ${CARD}. Try again from its tile in Saved.`),
    );
  });

  it("every state passes axe, light and dark", async () => {
    const states: Array<{ photos: string; photoFailure?: string; photoCanRetry?: boolean }> = [
      { photos: "pending" },
      { photos: "attached" },
      CAN_RETRY,
      { photos: "failed", photoFailure: "error", photoCanRetry: false },
      { photos: "failed", photoFailure: "scanGone" },
      { photos: "failed", photoFailure: "unusable" },
    ];
    for (const state of states) {
      const { container, rerender, runId } = show(state);
      await screen.findByText("Saved +1");
      await expectAccessibleInBothModes(container, {
        label: `Saved tile, ${state.photos} ${state.photoFailure ?? ""} ${state.photoCanRetry ?? ""}`,
        rerender: () => rerender(<Tab runId={runId} />),
      });
      cleanup();
    }
  });
});

/* ------------------------------------------------------------------ */
/* NEO-416 — loading is not "nothing there"                            */
/* ------------------------------------------------------------------ */

describe("NEO-943: pairing and matching share one column", () => {
  const shared = () => screen.getByRole("region", { name: /^Reading & matching, / });
  /** What a sighted collector reads in `el`: its text less the screen-reader-only words. */
  const shownText = (el: Element) => {
    const copy = el.cloneNode(true) as Element;
    copy.querySelectorAll(".sr-only").forEach((hidden) => hidden.remove());
    return copy.textContent;
  };

  it("shows loose photos, their pair button, then the pairs being matched, with the summed count", async () => {
    const runId = freshRunId();
    // Photos 0 and 1 are a pair the matcher hasn't answered; 2 and 3 are loose.
    setRun(runId, { images: [photo(0), photo(1), photo(2), photo(3)] });
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });

    const lane = shared();
    expect(lane.getAttribute("aria-label")).toBe("Reading & matching, 3");
    const tiles = within(lane).getAllByRole("listitem");
    expect(tiles).toHaveLength(4);
    expect(tiles[0].textContent).toContain("scan-2.jpg");
    expect(tiles[1].textContent).toContain("scan-3.jpg");
    expect(within(tiles[2]).getByRole("button", { name: "Select 2 to Pair" })).toBeTruthy();
    expect(tiles[3].textContent).toContain("Matching…");

    expect(screen.queryByRole("region", { name: /^Pairing, / })).toBeNull();
    expect(screen.queryByRole("region", { name: /^Matching, / })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Pairing" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Matching" })).toBeNull();
    // The count strip has the one entry too.
    expect(screen.getByText("Reading & matching", { selector: "dt" }).parentElement?.querySelector("dd")?.textContent).toBe("3");
    expect(screen.queryByText("Pairing", { selector: "dt" })).toBeNull();
    expect(screen.queryByText("Matching", { selector: "dt" })).toBeNull();
  });

  it("NEO-1098: takes the photos still being read too, after the loose pile and the pairs, and counts all of them once", async () => {
    const runId = freshRunId();
    // 0 and 1 are a pair being matched, 2 is loose, 3 is still being read.
    setRun(runId, { images: [photo(0), photo(1), photo(2), { ...photo(3), status: "processing" }] });
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });

    expect(shared().getAttribute("aria-label")).toBe("Reading & matching, 3");
    const tiles = within(shared()).getAllByRole("listitem");
    expect(tiles.at(-1)!.textContent).toContain("scan-3.jpg");
    expect(tiles.at(-1)!.textContent).toContain("Cropping & reading");
    expect(tiles.at(-2)!.textContent).toContain("Matching…");
    // Three columns, and a count for each.
    expect(screen.getAllByRole("region", { name: /^(Reading & matching|Needs you|Saved), / })).toHaveLength(3);
    const counts = screen.getByRole("group", { name: "Run counts" });
    expect([...counts.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual(["Reading & matching", "Needs you", "Saved"]);
    expect(counts.querySelector("dd")?.textContent).toBe("3");
    expect(screen.queryByRole("heading", { name: "Cropping & reading" })).toBeNull();
  });

  it("says each pair is being matched; a screen reader also hears the player and number, else the photo's name", async () => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(0), photo(1), photo(2), photo(3), photo(4), photo(5)] });
    mocks.data.pairs = [
      { frontIndex: 0, backIndex: 1, player: "Le'Veon Bell", cardNumber: "47" },
      { frontIndex: 2, backIndex: 3, player: "Ryan Shazier" },
      { frontIndex: 4, backIndex: 5 },
    ];
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });

    const tiles = within(shared()).getAllByRole("listitem");
    // The words beside each thumbnail.
    const words = tiles.map((tile) => tile.querySelector(".sr-only")!.parentElement!);
    expect(words.map(shownText)).toEqual(["Matching…", "Matching…", "Matching…"]);
    expect(words.map((el) => el.querySelector(".sr-only")?.textContent)).toEqual([
      "Le'Veon Bell, #47",
      "Ryan Shazier",
      "scan-4.jpg",
    ]);
  });

  it("a read loose photo stacks only what was read, one part a line; its pick button still names the file", async () => {
    const runId = freshRunId();
    setRun(runId, {
      images: [
        { ...photo(0), side: "front", players: ["Darren McFadden"], cardNumber: "160" },
        photo(1),
        // Two players and no side: one line for both, none for what's missing.
        { ...photo(2), players: ["Le'Veon Bell", "Ryan Shazier"], cardNumber: "47" },
      ],
    });
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });

    const lane = shared();
    const lines = (button: Element) => Array.from(button.children, (line) => line.textContent);
    const read = within(lane).getByRole("button", { name: "front, Darren McFadden, #160, scan-0.jpg" });
    expect(lines(read)).toEqual(["front", "Darren McFadden", "#160"]);
    const two = within(lane).getByRole("button", { name: "Le'Veon Bell, Ryan Shazier, #47, scan-2.jpg" });
    expect(lines(two)).toEqual(["Le'Veon Bell, Ryan Shazier", "#47"]);
    // The file name is in neither's shown words.
    expect(read.textContent).not.toContain("scan-0.jpg");
    expect(two.textContent).not.toContain("scan-2.jpg");
    const unread = within(lane).getByRole("button", { name: /^Waiting for its other side ?, scan-1\.jpg$/ });
    expect(shownText(unread)).toBe("Waiting for its other side");
  });

  it("holds an upright card's box until each picture loads, then lets it take its own shape", async () => {
    const runId = freshRunId();
    // Photos 0 and 1 are a pair the matcher hasn't answered; 2 is loose.
    setRun(runId, { images: [photo(0), photo(1), photo(2)] });
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });

    const pictures = () => Array.from(shared().querySelectorAll("img"));
    expect(pictures()).toHaveLength(2);
    for (const img of pictures()) {
      expect(img.className).toContain("aspect-[5/7]");
      fireEvent.load(img);
      expect(img.className).not.toContain("aspect-[5/7]");
      expect(img.className).toContain("[&:is(img)]:h-auto");
      // A file that fails after loading (an expired address) holds the box again.
      fireEvent.error(img);
      expect(img.className).toContain("aspect-[5/7]");
    }
  });

  it("scrolls past six tiles counting loose and paired together, without remounting one", async () => {
    const runId = freshRunId();
    // Photos 4 to 9 are three pairs the matcher hasn't answered; the rest are loose.
    const pairs = [4, 6, 8].map((frontIndex) => ({ frontIndex, backIndex: frontIndex + 1 }));
    const show = (loose: number[]) => {
      setRun(runId, { images: [...loose, 4, 5, 6, 7, 8, 9].map(photo) });
      mocks.data.pairs = pairs;
    };
    const list = () => screen.queryByRole("group", { name: "Reading & matching list" });

    show([1, 2, 3]);
    const view = render(<Tab runId={runId} />);
    await screen.findByRole("heading", { name: "Reading & matching" });
    expect(shared().getAttribute("aria-label")).toBe("Reading & matching, 6");
    expect(list()).toBeNull();
    const tile = within(shared()).getByRole("button", { name: /scan-1\.jpg$/, pressed: false });

    show([0, 1, 2, 3]);
    view.rerender(<Tab runId={runId} />);
    expect(screen.getByRole("region", { name: "Reading & matching, 7" })).toBeTruthy();
    expect(list()!.getAttribute("tabindex")).toBe("0");
    expect(within(list()!).getByRole("button", { name: "Select 2 to Pair" })).toBeTruthy();
    expect(within(list()!).getAllByText("Matching…")).toHaveLength(3);
    expect(within(shared()).getByRole("button", { name: /scan-1\.jpg$/, pressed: false })).toBe(tile);

    await expectAccessibleInBothModes(view.container, {
      label: "Intake, a scrolling Reading & matching lane",
      rerender: () => view.rerender(<Tab runId={runId} />),
    });
  });
});

describe("a lane that scrolls takes the keyboard (NEO-452)", () => {
  const reading = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ ...photo(i), status: "processing" }));
  const list = () => screen.queryByRole("group", { name: "Reading & matching list" });

  it("has no Tab stop until it can scroll, then a named one around the same list", () => {
    const runId = freshRunId();
    setRun(runId, { images: reading(6) });
    const view = render(<Tab runId={runId} />);
    expect(list()).toBeNull();
    // No scroll container at all below the threshold: axe would ask for a Tab stop on one.
    const lane = screen.getByRole("region", { name: "Reading & matching, 6" });
    expect(lane.querySelector('[class*="overflow-"]')).toBeNull();
    const tile = screen.getByText("scan-0.jpg");

    setRun(runId, { images: reading(7) });
    view.rerender(<Tab runId={runId} />);
    expect(list()!.getAttribute("tabindex")).toBe("0");
    expect(list()!.querySelector("ul")).toBeTruthy();
    // Crossing the threshold doesn't remount what is in the lane.
    expect(screen.getByText("scan-0.jpg")).toBe(tile);
  });

  it("focus moving between things inside the lane doesn't count as leaving it", () => {
    const runId = freshRunId();
    setRun(runId, { images: reading(7) });
    const view = render(<Tab runId={runId} />);
    act(() => list()!.focus());
    const inside = list()!.querySelector("li")!;
    fireEvent.blur(list()!, { relatedTarget: inside });
    setRun(runId, { images: reading(2) });
    view.rerender(<Tab runId={runId} />);
    expect(list()).toBeTruthy();
  });

  it("keeps the Tab stop under whoever is on it while the lane drains, and lets go after", () => {
    const runId = freshRunId();
    setRun(runId, { images: reading(7) });
    const view = render(<Tab runId={runId} />);
    act(() => list()!.focus());

    setRun(runId, { images: reading(2) });
    view.rerender(<Tab runId={runId} />);
    expect(document.activeElement).toBe(list());

    act(() => list()!.blur());
    expect(list()).toBeNull();
  });
});

describe("RealAddCardsTab while the shelf or the open run loads (NEO-416)", () => {
  /** The page's search, shown so a test can see whether `?run=` moved. */
  function Url() {
    return <output aria-label="Page address">{useLocation().search}</output>;
  }
  function Loading({ initial }: { initial: string }) {
    return (
      <MemoryRouter initialEntries={[initial]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
          <Url />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
  }
  const scanner = () => screen.getByRole("button", { name: "Use a scanner" });
  const photoFile = (name = "front.jpg") => new File(["x"], name, { type: "image/jpeg" });
  const drop = async (files = [photoFile()]) => {
    await act(async () => mocks.dropzone.at(-1)!.onFiles(files));
  };
  /** The collector picks a set; with no shelf yet, the pick waits with the pile. */
  const pickSetNow = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Set: / }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
    });
  };
  const start = () => mocks.mutation("placeholderStream.startPlaceholderStream");
  const create = () => mocks.mutation("intakeRuns.createIntakeRun");
  const MAKE_ONE = "Make a binder first: the cards need somewhere to go.";

  beforeEach(() => {
    // Loaded, and nothing to hold (a binder shelf): the loading under test is the shelf's and the run's.
    mocks.data.gate = BINDER;
    // The writes a second run would make, answering as the server would.
    start().mockResolvedValue({ started: true, jobId: "job-second" });
    create().mockResolvedValue("intakerunsecond00001");
    mocks.upload.mockImplementation((files: File[], { jobId }: { jobId?: string }) =>
      Promise.resolve({ ok: true, jobId: jobId ?? "job-fresh", uploaded: files.length, failed: 0, total: files.length }),
    );
    mocks.data.homes = [{ id: "home1", name: "Binder", kind: "binder" }];
  });

  it("on ?run= with the run still loading, Use a scanner starts no second run and keeps the URL", async () => {
    const runId = freshRunId();
    mocks.data.run = undefined;
    mocks.data.job = undefined;
    const initial = `/collection/final/intake?run=${runId}`;
    const { container, rerender } = render(<Loading initial={initial} />);
    await expectAccessibleInBothModes(container, {
      label: "Intake, while the open run loads",
      rerender: () => rerender(<Loading initial={initial} />),
    });
    fireEvent.click(scanner());
    await act(async () => {});
    expect(start()).not.toHaveBeenCalled();
    expect(create()).not.toHaveBeenCalled();
    expect(screen.getByRole("status", { name: "Page address" }).textContent).toBe(`?run=${runId}`);
    expect(scanner().getAttribute("aria-disabled")).toBe("true");
  });

  it("on ?run= with the run still loading, a photo drop waits, then goes into the open run's job", async () => {
    const runId = freshRunId();
    mocks.data.run = undefined;
    mocks.data.job = undefined;
    const initial = `/collection/final/intake?run=${runId}`;
    const { rerender } = render(<Loading initial={initial} />);
    const files = [photoFile()];
    await drop(files);
    expect(mocks.upload).not.toHaveBeenCalled();
    // The run arrives.
    setRun(runId);
    rerender(<Loading initial={initial} />);
    await act(async () => {});
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: `job-${runId}` });
    expect(create()).not.toHaveBeenCalled();
    expect(screen.getByRole("status", { name: "Page address" }).textContent).toBe(`?run=${runId}`);
  });

  it("while the shelf loads, Use a scanner does nothing and says nothing", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.containers = undefined;
    mocks.data.homes = [];
    render(<Loading initial="/collection/final/intake" />);
    fireEvent.click(scanner());
    await act(async () => {});
    expect(screen.queryAllByText(MAKE_ONE)).toEqual([]);
    expect(start()).not.toHaveBeenCalled();
  });

  it("drops while the shelf loads pile up, and go together into the binder the shelf answers", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.containers = undefined;
    mocks.data.homes = [];
    const { rerender } = render(<Loading initial="/collection/final/intake" />);
    const first = [photoFile("first.jpg")];
    // Names that sort the way they were dropped: loose photos go up in natural name order (NEO-446).
    const second = [photoFile("second-1.jpg"), photoFile("second-2.jpg")];
    await drop(first);
    await drop(second);
    await pickSetNow();
    await act(async () => {});
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(screen.queryAllByText(MAKE_ONE)).toEqual([]);
    // The shelf arrives, with a binder on it.
    mocks.data.containers = [];
    mocks.data.homes = [{ id: "home1", name: "Binder", kind: "binder" }];
    rerender(<Loading initial="/collection/final/intake" />);
    await act(async () => {});
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.upload).toHaveBeenCalledWith([...first, ...second], { source: "web", jobId: "job-second" });
    expect(create()).toHaveBeenCalledWith(expect.objectContaining({ jobId: "job-second", homeId: "home1", variantId: "v1" }));
    expect(screen.queryAllByText(MAKE_ONE)).toEqual([]);
  });

  it("a drop while the shelf loads, onto a shelf that loads empty, then says to make a binder", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.containers = undefined;
    mocks.data.homes = [];
    const { rerender } = render(<Loading initial="/collection/final/intake" />);
    await drop();
    expect(screen.queryAllByText(MAKE_ONE)).toEqual([]);
    mocks.data.containers = [];
    rerender(<Loading initial="/collection/final/intake" />);
    await act(async () => {});
    expect(screen.getByText(MAKE_ONE, { selector: '[role="status"]' })).toBeTruthy();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("once the shelf is loaded and empty, both still say to make a binder", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.homes = [];
    render(<Loading initial="/collection/final/intake" />);
    expect(scanner().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(scanner());
    expect((await screen.findByRole("alert")).textContent).toBe(MAKE_ONE);
    await drop();
    expect(screen.getByText(MAKE_ONE, { selector: '[role="status"]' })).toBeTruthy();
    expect(start()).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});

describe("NEO-441: the Reading & matching column's button says what it needs next", () => {
  const SELECT_TWO = "Select 2 to Pair";
  const SELECT_PARTNER = "Select Partner";
  const PAIR = "Pair Images";

  const pairUp = () => mocks.mutation("placeholderPairing.manuallyPairPlaceholderImages");
  const pile = (count: number, runId = freshRunId()) => {
    setRun(runId, { images: Array.from({ length: count }, (_, i) => photo(i)) });
    return { runId, ...render(<Tab runId={runId} />) };
  };
  // The tile, not its Set aside (NEO-446), Try again, or photo and Crop by hand (NEO-481)
  // buttons, which name the photo too.
  const tile = (entryIndex: number) =>
    screen.getByRole("button", {
      name: new RegExp(`^(?!Set aside |Try again: |Open photo |Crop by hand: ).*scan-${entryIndex}\\.jpg`),
    });
  const pick = (entryIndex: number) => fireEvent.click(tile(entryIndex));
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const anyPairButton = () => screen.queryByRole("button", { name: new RegExp(`^(${SELECT_TWO}|${SELECT_PARTNER}|${PAIR})$`) });
  /** The label reads as asked, and only a pair can press it. */
  const expectStep = (name: string) => {
    expect(button(name).getAttribute("aria-disabled")).toBe(name === PAIR ? null : "true");
    expect(anyPairButton()).toBe(button(name));
  };

  it("stays reachable by keyboard before two are picked, and pressing it then pairs nothing", async () => {
    pairUp().mockClear();
    pile(3);
    const ask = await screen.findByRole<HTMLButtonElement>("button", { name: SELECT_TWO });
    expect(ask.disabled).toBe(false);
    ask.focus();
    expect(document.activeElement).toBe(ask);
    fireEvent.click(ask);
    pick(0);
    fireEvent.click(button(SELECT_PARTNER));
    expect(pairUp()).not.toHaveBeenCalled();
  });

  it("walks 0, 1, 2 picks: two asks, disabled, then an action", async () => {
    pile(3);
    await screen.findByRole("button", { name: SELECT_TWO });
    expectStep(SELECT_TWO);
    pick(0);
    expectStep(SELECT_PARTNER);
    pick(1);
    expectStep(PAIR);
  });

  it("stays an outline at every step", async () => {
    pile(2);
    const fill = (name: string) => button(name).style.getPropertyValue("--nb-fill");
    await screen.findByRole("button", { name: SELECT_TWO });
    expect(fill(SELECT_TWO)).toBe("transparent");
    pick(0);
    expect(fill(SELECT_PARTNER)).toBe("transparent");
    pick(1);
    expect(fill(PAIR)).toBe("transparent");
  });

  it("steps back down as photos are deselected", async () => {
    pile(2);
    await screen.findByRole("button", { name: SELECT_TWO });
    pick(0);
    pick(1);
    expectStep(PAIR);
    pick(1);
    expectStep(SELECT_PARTNER);
    pick(0);
    expectStep(SELECT_TWO);
  });

  it("a third pick stays at Pair Images, the oldest pick letting go", async () => {
    pile(3);
    await screen.findByRole("button", { name: SELECT_TWO });
    pick(0);
    pick(1);
    pick(2);
    expectStep(PAIR);
    expect(tile(0).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button(PAIR));
    expect(pairUp()).toHaveBeenCalledWith({ jobId: expect.any(String), frontIndex: 1, backIndex: 2 });
  });

  it("Pair Images pairs with the first picked as the front, then the label starts over", async () => {
    const { runId } = pile(3);
    await screen.findByRole("button", { name: SELECT_TWO });
    pick(2);
    pick(0);
    fireEvent.click(button(PAIR));
    expect(pairUp()).toHaveBeenCalledTimes(1);
    expect(pairUp()).toHaveBeenCalledWith({ jobId: `job-${runId}`, frontIndex: 2, backIndex: 0 });
    expectStep(SELECT_TWO);
    expect(tile(2).getAttribute("aria-pressed")).toBe("false");
  });

  it("a picked photo that leaves the pile takes its step with it", async () => {
    const { runId, rerender } = pile(3);
    await screen.findByRole("button", { name: SELECT_TWO });
    pick(0);
    pick(1);
    expectStep(PAIR);
    mocks.data.images = [photo(1), photo(2)];
    rerender(<Tab runId={runId} />);
    expectStep(SELECT_PARTNER);
  });

  it("does not show with one photo in the pile", async () => {
    pile(1);
    await screen.findByRole("button", { name: /^(?!Set aside |Try again: |Open photo |Crop by hand: ).*scan-0\.jpg/ });
    expect(anyPairButton()).toBeNull();
  });

  it("passes axe in light and dark at every step", async () => {
    const { container, rerender, runId } = pile(2);
    const again = () => rerender(<Tab runId={runId} />);
    await screen.findByRole("button", { name: SELECT_TWO });
    await expectAccessibleInBothModes(container, { label: "Pairing, none picked", rerender: again });
    pick(0);
    await expectAccessibleInBothModes(container, { label: "Pairing, one picked", rerender: again });
    pick(1);
    await expectAccessibleInBothModes(container, { label: "Pairing, two picked", rerender: again });
  });
});

describe("NEO-446: setting a loose photo aside", () => {
  const asideMutation = () => mocks.mutation("intakeRuns.setIntakePhotoAside");
  const tooBig = (entryIndex: number) => ({
    entryIndex,
    originalName: `scan-${entryIndex}.jpg`,
    status: "failed",
    errorCode: "ENTRY_TOO_MANY_PIXELS",
    retries: 0,
  });
  const stat = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement?.querySelector("dd")?.textContent;
  const openWith = (images: unknown[]) => {
    const runId = freshRunId();
    setRun(runId, { images });
    const view = render(<Tab runId={runId} />);
    return { runId, ...view };
  };

  beforeEach(() => {
    asideMutation().mockClear();
    (pageApi.inform as ReturnType<typeof vi.fn>).mockClear();
  });

  it("every loose tile has its own Set aside, failed and too-big ones too, and it sends that photo", async () => {
    const { runId } = openWith([photo(0), tooBig(1)]);
    expect(screen.getByRole("button", { name: "Set aside scan-0.jpg" }).textContent).toBe("Set aside");
    const failed = screen.getByRole("button", { name: "Set aside scan-1.jpg" });
    fireEvent.click(failed);
    await waitFor(() =>
      expect(asideMutation()).toHaveBeenCalledWith({ runId, entryIndex: 1, setAside: true }),
    );
    await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Set aside scan-1.jpg."));
  });

  it("is a real button, so the keyboard reaches and presses it", () => {
    openWith([photo(0)]);
    const control = screen.getByRole("button", { name: "Set aside scan-0.jpg" });
    expect(control.tagName).toBe("BUTTON");
    control.focus();
    expect(document.activeElement).toBe(control);
  });

  it("photos of one file name get controls that read differently", () => {
    openWith([
      { entryIndex: 0, originalName: "image.jpg", status: "done" },
      { entryIndex: 1, originalName: "image.jpg", status: "done" },
    ]);
    expect(screen.getByRole("button", { name: "Set aside image.jpg, photo 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set aside image.jpg, photo 2" })).toBeTruthy();
  });

  it("a photo set aside shows its whole name, wrapping, above its own Bring back", () => {
    openWith([{ ...photo(0), originalName: "01-bowe-front.jpg", setAside: true }]);
    const name = screen.getByText("01-bowe-front.jpg");
    expect(name.className).toContain("wrap-anywhere");
    expect(name.className).not.toContain("truncate");
    const back = screen.getByRole("button", { name: "Bring back 01-bowe-front.jpg" });
    expect(name.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(back.parentElement?.className).toContain("flex-col");
  });

  it("a photo set aside leaves Reading & matching, can't be picked to pair, and is listed with Bring back", async () => {
    const { runId } = openWith([photo(0), { ...tooBig(1), setAside: true }]);
    expect(stat("Reading & matching")).toBe("1");
    expect(screen.queryByRole("button", { name: "Set aside scan-1.jpg" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again: scan-1.jpg" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^scan-1\.jpg/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Set aside" })).toBeTruthy();
    const back = screen.getByRole("button", { name: "Bring back scan-1.jpg" });
    expect(back.textContent).toBe("Bring back");
    fireEvent.click(back);
    await waitFor(() =>
      expect(asideMutation()).toHaveBeenCalledWith({ runId, entryIndex: 1, setAside: false }),
    );
    await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Brought back scan-1.jpg."));
  });

  it("a failed photo set aside isn't counted as one that couldn't be read", () => {
    openWith([{ ...tooBig(0), setAside: true }, tooBig(1)]);
    expect(screen.getByText(/1 photo couldn't be read/, { selector: "p[aria-hidden]" })).toBeTruthy();
  });

  it("after Done, the leave guard stops warning once the last loose photo is set aside", async () => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(0)] });
    const { rerender } = render(<Tab runId={runId} />);
    await pressDone();
    clickLink();
    expect(confirm).toHaveBeenCalledTimes(1);
    confirm.mockClear();

    setRun(runId, { images: [{ ...photo(0), setAside: true }] });
    rerender(<Tab runId={runId} />);
    await waitFor(() => expect(stat("Reading & matching")).toBe("0"));
    clickLink();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("Set aside on a failed tile reads the failure reason; on a read photo there's none to read", () => {
    openWith([photo(0), tooBig(1)]);
    const failed = screen.getByRole("button", { name: "Set aside scan-1.jpg" });
    expect(failed.getAttribute("aria-describedby")).toBe("loose-why-1");
    expect(document.getElementById("loose-why-1")?.textContent).toMatch(/Too big/);
    expect(screen.getByRole("button", { name: "Set aside scan-0.jpg" }).getAttribute("aria-describedby")).toBeNull();
  });

  describe("Try again's name", () => {
    const unread = (entryIndex: number, originalName: string) => ({
      entryIndex,
      originalName,
      status: "failed",
      errorCode: "PHOTO_TIMED_OUT",
      retries: 0,
    });
    const retryMutation = () => mocks.mutation("placeholderStream.retryPlaceholderImage");

    it("keeps the plain file name when only one photo has it", async () => {
      retryMutation().mockResolvedValueOnce({ retried: true });
      openWith([unread(0, "a.jpg"), unread(1, "b.jpg")]);
      fireEvent.click(screen.getByRole("button", { name: "Try again: b.jpg" }));
      await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Trying b.jpg again."));
    });

    it("a press from a stale tab on a photo set aside since says so", async () => {
      retryMutation().mockResolvedValueOnce({ retried: false, reason: "set aside" });
      openWith([unread(0, "a.jpg")]);
      fireEvent.click(screen.getByRole("button", { name: "Try again: a.jpg" }));
      await waitFor(() => expect(notify).toHaveBeenCalledWith("That photo was set aside. Bring it back to pair it."));
    });

    it("NEO-484: a press from a stale tab on a photo found not to be an image says so", async () => {
      retryMutation().mockResolvedValueOnce({ retried: false, reason: "not an image" });
      openWith([unread(0, "a.jpg")]);
      fireEvent.click(screen.getByRole("button", { name: "Try again: a.jpg" }));
      await waitFor(() => expect(notify).toHaveBeenCalledWith("Can't open this file. Save it again as a JPEG or PNG and send that."));
    });

    it("NEO-484: a photo that is not an image offers no Try again and says why", () => {
      openWith([{ ...unread(0, "a.jpg"), errorCode: "ENTRY_UNDECODABLE" }]);
      expect(screen.queryByRole("button", { name: "Try again: a.jpg" })).toBeNull();
      expect(document.getElementById("loose-why-0")?.textContent).toBe(
        "Can't open this file. Save it again as a JPEG or PNG and send that.",
      );
    });

    it("tells photos of one file name apart, on the button and in the line", async () => {
      retryMutation().mockResolvedValueOnce({ retried: true });
      openWith([unread(0, "image.jpg"), unread(1, "image.jpg")]);
      expect(screen.getByRole("button", { name: "Try again: image.jpg, photo 1" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again: image.jpg, photo 2" }));
      await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Trying image.jpg, photo 2 again."));
    });
  });

  describe("a failed photo cropped by hand (NEO-481)", () => {
    const unread = (extra: Record<string, unknown> = {}) => ({
      entryIndex: 0,
      originalName: "a.jpg",
      status: "failed",
      errorCode: "PHOTO_UNREADABLE",
      retries: 0,
      ...extra,
    });
    const rendering = { pendingEdit: { status: "rendering", turns: 0, crop: { x: 0, y: 0, w: 1, h: 1 } } };

    it("while the crop renders, says Touching it up… and offers no Try again", () => {
      openWith([unread(rendering)]);
      expect(screen.getByText("Touching it up…")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try again: a.jpg" })).toBeNull();
      // Crop by hand stays, so the viewer (which shows the pending state) can be reopened.
      expect(screen.getByRole("button", { name: "Crop by hand: a.jpg" })).toBeTruthy();
      expect(document.getElementById("loose-why-0")?.textContent).toBe("Couldn't read it");
    });

    it("with no edit in flight, the tile is unchanged: Couldn't read it, Crop by hand and Try again", () => {
      openWith([unread()]);
      expect(screen.queryByText("Touching it up…")).toBeNull();
      expect(document.getElementById("loose-why-0")?.textContent).toBe("Couldn't read it");
      expect(screen.getByRole("button", { name: "Crop by hand: a.jpg" })).toBeTruthy();
      const retry = screen.getByRole("button", { name: "Try again: a.jpg" });
      expect(retry.getAttribute("aria-describedby")).toBe("loose-why-0");
    });

    it("when the crop fails to render, Try again comes back beside the failure and Keep the old photo", () => {
      openWith([unread({ pendingEdit: { ...rendering.pendingEdit, status: "failed" } })]);
      expect(screen.queryByText("Touching it up…")).toBeNull();
      expect(screen.getByText("That edit didn't take. Your old photo is still here.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again: a.jpg" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again: touch up a.jpg" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Keep the old photo: a.jpg" })).toBeTruthy();
    });
  });

  describe("focus after Bring back", () => {
    const heading = () => document.getElementById("intake-pairing");
    const tile = (n: number) => document.querySelector(`[data-loose-photo="${n}"]`);
    /** A run with photo 1 set aside and its Bring back pressed, the write not repainted yet. */
    const pressBack = async () => {
      const runId = freshRunId();
      setRun(runId, { images: [photo(0), { ...photo(1), setAside: true }] });
      const view = render(<Tab runId={runId} />);
      const back = screen.getByRole("button", { name: "Bring back scan-1.jpg" });
      back.focus();
      fireEvent.click(back);
      await act(async () => {});
      const repaint = (images: unknown[], pairs?: unknown[]) => {
        setRun(runId, { images });
        if (pairs) mocks.data.pairs = pairs;
        view.rerender(<Tab runId={runId} />);
      };
      return { back, repaint };
    };

    it("stays on the button until the photo repaints, then lands on its tile", async () => {
      const { back, repaint } = await pressBack();
      expect(document.activeElement).toBe(back);
      repaint([photo(0), photo(1)]);
      await waitFor(() => expect(document.activeElement).toBe(tile(1)));
    });

    it("keeps waiting through a repaint that hasn't brought the photo back yet", async () => {
      const { back, repaint } = await pressBack();
      back.blur();
      repaint([photo(0), { ...photo(1), setAside: true }, photo(2)]);
      await act(async () => {});
      expect(document.activeElement).not.toBe(heading());
      repaint([photo(0), photo(1), photo(2)]);
      await waitFor(() => expect(document.activeElement).toBe(tile(1)));
    });

    it("falls to the Reading & matching heading when the photo comes back in a pair", async () => {
      const { repaint } = await pressBack();
      repaint([photo(0), photo(1)], [{ frontIndex: 0, backIndex: 1 }]);
      await waitFor(() => expect(document.activeElement).toBe(heading()));
    });

    it("falls to the heading when a re-pair takes the tile away after focus landed", async () => {
      const { repaint } = await pressBack();
      repaint([photo(0), photo(1)]);
      await waitFor(() => expect(document.activeElement).toBe(tile(1)));
      repaint([photo(0), photo(1)], [{ frontIndex: 0, backIndex: 1 }]);
      await waitFor(() => expect(document.activeElement).toBe(heading()));
    });

    it("leaves focus alone once the collector has moved on", async () => {
      const { repaint } = await pressBack();
      const elsewhere = screen.getByRole("button", { name: "Set aside scan-0.jpg" });
      elsewhere.focus();
      repaint([photo(0), photo(1)]);
      await act(async () => {});
      expect(document.activeElement).toBe(elsewhere);
    });

    it("takes nothing after a refused press, and says why", async () => {
      asideMutation().mockRejectedValueOnce(new Error("nope"));
      const { back, repaint } = await pressBack();
      await waitFor(() => expect(notify).toHaveBeenCalled());
      back.blur();
      repaint([photo(0), photo(1)]);
      await act(async () => {});
      expect(document.activeElement).not.toBe(tile(1));
    });
  });

  it("a refused press says why", async () => {
    openWith([photo(0)]);
    asideMutation().mockRejectedValueOnce(new Error("That photo is in a pair. Unpair it first."));
    fireEvent.click(screen.getByRole("button", { name: "Set aside scan-0.jpg" }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(pageApi.inform).not.toHaveBeenCalled();
  });
});

describe("NEO-446: the run's line, the zip wording and Start a new run", () => {
  function Url() {
    const navigate = useNavigate();
    return (
      <>
        <output aria-label="Page address">{useLocation().search}</output>
        <button type="button" onClick={() => navigate(-1)}>Browser back</button>
        <button type="button" onClick={() => navigate(1)}>Browser forward</button>
      </>
    );
  }
  function Screen({ initial }: { initial: string }) {
    return (
      <MemoryRouter initialEntries={[initial]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
          <Url />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
  }
  const file = (name: string, type = "image/jpeg") => new File(["x"], name, { type });
  const zip = () => file("cards.zip", "application/zip");
  const drop = async (files: File[]) => {
    await act(async () => mocks.dropzone.at(-1)!.onFiles(files));
  };
  const MOST_UNREAD =
    "Most of these photos couldn't be read. Anything below is still yours to save. Re-shoot the rest, sharp and well lit, in a new run, with their other sides.";
  const MOST_UNOPENED =
    "Most of these files wouldn't open. Anything below is still yours to save. Save the rest again as JPEG or PNG and send them, with their other sides, in a new run.";
  /** Every live-region line on screen, without the page-address readout. */
  const lines = () =>
    screen
      .getAllByRole("status")
      .filter((el) => el.getAttribute("aria-label") !== "Page address")
      // The workspace's own tally ("0 saved.") is not the run's line.
      .filter((el) => !/^\d+ saved\.$/.test(el.textContent ?? ""))
      .map((el) => el.textContent ?? "");
  const url = () => screen.getByRole("status", { name: "Page address" }).textContent;

  /** A run whose job is in `job`; the images stay as setRun leaves them. */
  function runWithJob(job: Record<string, unknown>) {
    const runId = freshRunId();
    setRun(runId);
    mocks.data.job = {
      status: "succeeded",
      mode: "zip",
      totalImages: 0,
      failedImages: 0,
      rejectedEntries: 0,
      ...job,
    };
    return runId;
  }
  const open = (runId: string) => render(<Screen initial={`/collection/final/intake?run=${runId}`} />);

  /** The drop zone's file input (the stand-in carries the real zone's name). */
  const zoneInput = () => screen.getByLabelText<HTMLInputElement>(ZONE_NAME);

  beforeEach(() => {
    mocks.data.homes = [{ id: "home1", name: "Binder", kind: "binder" }];
    // Loaded and nothing to hold (a binder): a drop on an open run goes straight up (NEO-452).
    mocks.data.gate = BINDER;
    mocks.upload.mockImplementation((files: File[], { jobId }: { jobId?: string }) =>
      Promise.resolve({ ok: true, jobId: jobId ?? "job-fresh", kind: "images", uploaded: files.length, failed: 0, total: files.length }),
    );
  });

  describe("sending", () => {
    it("a zip says 'Sending your zip…' while it goes up, then no 'Sent' line at all", async () => {
      const runId = freshRunId();
      setRun(runId);
      let finish: (v: unknown) => void = () => {};
      mocks.upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
      open(runId);
      const sent = [zip()];
      let pending: Promise<void> = Promise.resolve();
      await act(async () => {
        pending = Promise.resolve(mocks.dropzone.at(-1)!.onFiles(sent));
      });
      expect(lines()).toContain("Sending your zip…");
      expect(lines().some((l) => l.includes("Sending your photos"))).toBe(false);
      await act(async () => {
        finish({ ok: true, jobId: `job-${runId}`, kind: "zip", uploaded: 1, failed: 0, total: 1 });
        await pending;
      });
      expect(lines().some((l) => /^Sent /.test(l))).toBe(false);
      expect(lines().some((l) => l.includes("Sending your"))).toBe(false);
      // A zip goes up as handed: it is one file.
      expect(mocks.upload).toHaveBeenCalledWith(sent, { source: "web", jobId: `job-${runId}` });
    });

    it("loose photos say 'Sending your photos…' then count what landed", async () => {
      const runId = freshRunId();
      setRun(runId);
      open(runId);
      await drop([file("a.jpg"), file("b.jpg")]);
      expect(lines()).toContain("Sent 2 photos.");
      mocks.upload.mockResolvedValueOnce({ ok: true, jobId: `job-${runId}`, kind: "images", uploaded: 1, failed: 0, total: 1 });
      await drop([file("c.jpg")]);
      expect(lines()).toContain("Sent 1 photo.");
    });

    it("loose photos with failures count both numbers", async () => {
      const runId = freshRunId();
      setRun(runId);
      mocks.upload.mockResolvedValueOnce({ ok: true, jobId: `job-${runId}`, kind: "images", uploaded: 2, failed: 1, total: 3 });
      open(runId);
      await drop([file("a.jpg"), file("b.jpg"), file("c.jpg")]);
      expect(lines()).toContain("Sent 2 of 3 photos. 1 failed.");
    });

    it("loose photos are handed to upload in natural filename order, and the picker's array is left alone", async () => {
      const runId = freshRunId();
      setRun(runId);
      open(runId);
      const picked = [file("IMG_10.jpg"), file("IMG_2.jpg"), file("img_1.jpg"), file("IMG_02b.jpg")];
      await drop(picked);
      const sent = mocks.upload.mock.calls[0][0] as File[];
      expect(sent.map((f) => f.name)).toEqual(["img_1.jpg", "IMG_2.jpg", "IMG_02b.jpg", "IMG_10.jpg"]);
      expect(picked.map((f) => f.name)).toEqual(["IMG_10.jpg", "IMG_2.jpg", "img_1.jpg", "IMG_02b.jpg"]);
    });

    it("a refused zip says 'that zip', refused photos say 'these photos'", async () => {
      const runId = freshRunId();
      setRun(runId);
      open(runId);
      mocks.upload.mockResolvedValueOnce({ ok: false, reason: "you are over the limit" });
      await drop([zip()]);
      expect(lines()).toContain("Couldn't send that zip: you are over the limit.");
      // A refused pile stays held (NEO-452), and a zip can't share a pile with photos,
      // so the photos are a fresh screen.
      cleanup();
      clearAllHeld();
      const photosRun = freshRunId();
      setRun(photosRun);
      open(photosRun);
      mocks.upload.mockResolvedValueOnce({ ok: false, reason: "you are over the limit" });
      await drop([file("a.jpg")]);
      expect(lines()).toContain("Couldn't send these photos: you are over the limit.");
    });

    it("a zip over the upload limit says how to split it", async () => {
      const runId = freshRunId();
      setRun(runId);
      open(runId);
      mocks.upload.mockResolvedValueOnce({ ok: false, reason: "that zip is larger than the 500MB limit", overLimitMb: 500 });
      await drop([zip()]);
      expect(lines()).toContain(
        "Couldn't send that zip: it's over 500 MB. Split it into smaller zips, each card's front and back together, one per run.",
      );
    });

    it("an invalid selection (two zips) sends nothing and says nothing new", async () => {
      const runId = freshRunId();
      setRun(runId);
      open(runId);
      await drop([zip(), file("two.zip", "application/zip")]);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(lines().filter(Boolean)).toEqual([]);
    });
  });

  describe("the run's line", () => {
    it("says nothing while the run is collecting", () => {
      const runId = runWithJob({ status: "collecting", mode: "stream" });
      open(runId);
      expect(lines().filter(Boolean)).toEqual([]);
      expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
      expect(zoneInput()).toBeTruthy();
    });

    it("a zip that was all rejected explains why, offers Start a new run, and hides the lanes", () => {
      const runId = runWithJob({
        status: "failed",
        errorCode: "TOO_MANY_IMAGE_FAILURES",
        totalImages: 0,
        rejectedEntries: 2,
        rejected: { tooBig: 2, wrongFormat: 0, unreadable: 0, examples: [{ name: "a.jpg", kind: "tooBig" }] },
      });
      open(runId);
      expect(lines()).toContain(
        "Whoa, those photos are too big! All 2 are over 64 megapixels or 32 MB. Use your camera's normal setting or shrink them, zip them up again, and start a new run.",
      );
      expect(lines().some((l) => l.includes("all in"))).toBe(false);
      expect(screen.getByRole("button", { name: "Start a new run" })).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Reading & matching" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Done adding photos" })).toBeNull();
      expect(screen.queryByLabelText(ZONE_NAME)).toBeNull();
    });

    it("a partial failure keeps the lanes, with the line and the button", async () => {
      const runId = runWithJob({
        status: "failed",
        errorCode: "TOO_MANY_IMAGE_FAILURES",
        totalImages: 5,
        failedImages: 3,
      });
      open(runId);
      expect(lines()).toContain(MOST_UNREAD);
      expect(screen.getByRole("button", { name: "Start a new run" })).toBeTruthy();
      expect(await screen.findByRole("heading", { name: "Reading & matching" })).toBeTruthy();
    });

    describe("NEO-484: a partial failure where most failed photos wouldn't open", () => {
      const failedPhoto = (entryIndex: number, errorCode: string) => ({
        entryIndex,
        originalName: `scan-${entryIndex}.jpg`,
        status: "failed",
        errorCode,
        retries: 0,
      });
      const failedRun = (errorCodes: string[]) => {
        const runId = runWithJob({
          status: "failed",
          errorCode: "TOO_MANY_IMAGE_FAILURES",
          totalImages: errorCodes.length + 1,
          failedImages: errorCodes.length,
        });
        mocks.data.images = [photo(errorCodes.length), ...errorCodes.map((code, i) => failedPhoto(i, code))];
        return runId;
      };

      it("says the files wouldn't open and to save them again, with the button and the lanes", async () => {
        open(failedRun(["ENTRY_UNDECODABLE", "ENTRY_UNDECODABLE", "PHOTO_TIMED_OUT"]));
        expect(lines()).toContain(MOST_UNOPENED);
        expect(lines()).not.toContain(MOST_UNREAD);
        expect(screen.getByRole("button", { name: "Start a new run" })).toBeTruthy();
        expect(await screen.findByRole("heading", { name: "Reading & matching" })).toBeTruthy();
      });

      it("a mix with no majority that wouldn't open keeps the plain line", () => {
        open(failedRun(["ENTRY_UNDECODABLE", "PHOTO_TIMED_OUT"]));
        expect(lines()).toContain(MOST_UNREAD);
        expect(lines()).not.toContain(MOST_UNOPENED);
      });

      it("other failures keep the plain line", () => {
        open(failedRun(["PHOTO_TIMED_OUT", "ENTRY_TOO_MANY_PIXELS", "PROCESS_ENTRY_FAILED"]));
        expect(lines()).toContain(MOST_UNREAD);
        expect(lines()).not.toContain(MOST_UNOPENED);
      });

      it("holds the line until the photos load, rather than saying one thing then the other", () => {
        const runId = failedRun(["ENTRY_UNDECODABLE", "ENTRY_UNDECODABLE"]);
        mocks.data.images = undefined as unknown as unknown[];
        open(runId);
        expect(lines().filter(Boolean)).toEqual([]);
        expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
      });
    });

    it("a healthy finished run says all in, with no Start a new run and the lanes shown", async () => {
      const runId = runWithJob({ status: "succeeded", totalImages: 4 });
      open(runId);
      expect(lines()).toContain("This run's photos are all in. To add more, start a new run.");
      expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
      expect(await screen.findByRole("heading", { name: "Reading & matching" })).toBeTruthy();
    });

    it("a zip still unpacking says so, calmly", () => {
      const runId = runWithJob({ status: "extracting" });
      open(runId);
      expect(lines()).toContain("Unpacking your zip…");
      expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
    });

    it("some of a zip rejected, rest in: the line names the files and offers the button", () => {
      const runId = runWithJob({
        status: "succeeded",
        totalImages: 3,
        rejectedEntries: 1,
        rejected: { tooBig: 0, wrongFormat: 1, unreadable: 0, examples: [{ name: "IMG.heic", kind: "wrongFormat" }] },
      });
      open(runId);
      expect(lines()).toContain(
        "3 photos made it in. 1 didn't: \"IMG.heic\" isn't a JPEG or PNG. Convert it to JPEG and drop it in a new run, with its other side.",
      );
      expect(screen.getByRole("button", { name: "Start a new run" })).toBeTruthy();
    });

    it("each file name is isolated, so a right-to-left name can't reorder the line", () => {
      const runId = runWithJob({
        status: "succeeded",
        totalImages: 3,
        rejectedEntries: 2,
        rejected: {
          tooBig: 2,
          wrongFormat: 0,
          unreadable: 0,
          examples: [
            { name: "תמונה.jpg", kind: "tooBig" },
            { name: "b.jpg", kind: "tooBig" },
          ],
        },
      });
      const { container } = open(runId);
      expect(Array.from(container.querySelectorAll("bdi")).map((el) => el.textContent)).toEqual(['"תמונה.jpg"', '"b.jpg"']);
      expect(lines()).toContain(
        '3 photos made it in. 2 didn\'t: "תמונה.jpg", "b.jpg" are too big (over 64 megapixels or 32 MB). Shrink them and drop them in a new run, with their other sides.',
      );
    });

    it("Start a new run is filled with nothing below it, outlined when the run has photos", () => {
      const fill = () => screen.getByRole("button", { name: "Start a new run" }).style.getPropertyValue("--nb-fill");
      const empty = open(runWithJob({ status: "failed", errorCode: "CANCELED", totalImages: 0 }));
      expect(fill()).not.toBe("transparent");
      empty.unmount();
      open(runWithJob({ status: "failed", errorCode: "EXTRACT_UNAVAILABLE", totalImages: 4 }));
      expect(fill()).toBe("transparent");
    });

    it("a file name from a zip renders as text, never as markup", () => {
      const name = "<img src=x onerror=alert(1)>.heic";
      const runId = runWithJob({
        status: "succeeded",
        totalImages: 3,
        rejectedEntries: 1,
        rejected: { tooBig: 0, wrongFormat: 1, unreadable: 0, examples: [{ name, kind: "wrongFormat" }] },
      });
      const { container } = open(runId);
      expect(container.querySelector("img[src='x']")).toBeNull();
      expect(lines().some((l) => l.includes(name))).toBe(true);
    });

    it("a gone job row (null) says the reader hit a snag and still offers the way forward", () => {
      const runId = freshRunId();
      setRun(runId);
      mocks.data.job = null;
      open(runId);
      expect(lines()).toContain("Our photo reader hit a snag. That's on us. Start a new run and send them again.");
      expect(screen.getByRole("button", { name: "Start a new run" })).toBeTruthy();
      // The lanes stay: they may hold saved cards.
      expect(screen.queryByRole("heading", { name: "Reading & matching" })).not.toBeNull();
    });

    it("the line passes axe in both modes, with and without the button", async () => {
      const runId = runWithJob({ status: "failed", errorCode: "CANCELED", totalImages: 0 });
      const { container, rerender } = open(runId);
      await expectAccessibleInBothModes(container, {
        label: "Intake, a stopped run",
        rerender: () => rerender(<Screen initial={`/collection/final/intake?run=${runId}`} />),
      });
    });
  });

  describe("starting a new run", () => {
    it("Start a new run leaves the run, clears the status and moves focus to the drop zone's input", async () => {
      const runId = runWithJob({ status: "collecting", mode: "stream" });
      const { rerender } = open(runId);
      await drop([file("a.jpg")]);
      expect(lines()).toContain("Sent 1 photo.");
      // The run closes under the collector with a problem.
      mocks.data.job = { status: "failed", mode: "zip", errorCode: "CANCELED", totalImages: 0, failedImages: 0, rejectedEntries: 0 };
      rerender(<Screen initial={`/collection/final/intake?run=${runId}`} />);
      fireEvent.click(await screen.findByRole("button", { name: "Start a new run" }));
      await act(async () => {});
      expect(url()).toBe("");
      expect(screen.queryByRole("button", { name: "Start a new run" })).toBeNull();
      expect(lines().filter(Boolean)).toEqual([]);
      await waitFor(() => expect(document.activeElement).toBe(zoneInput()));
    });

    it("New run on an open run also clears the status and focuses the input", async () => {
      const runId = runWithJob({ status: "collecting", mode: "stream" });
      open(runId);
      await drop([file("a.jpg")]);
      expect(lines()).toContain("Sent 1 photo.");
      fireEvent.click(screen.getByRole("button", { name: "New run" }));
      await act(async () => {});
      expect(url()).toBe("");
      expect(lines()).not.toContain("Sent 1 photo.");
      await waitFor(() => expect(document.activeElement).toBe(zoneInput()));
    });

    it("with a send still going the input still takes focus: it is held, never disabled (NEO-452)", async () => {
      const runId = runWithJob({ status: "collecting", mode: "stream" });
      let finish: (v: unknown) => void = () => {};
      mocks.upload.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
      open(runId);
      await drop([file("a.jpg")]);
      expect(lines()).toContain("Sending your photos…");
      fireEvent.click(screen.getByRole("button", { name: "New run" }));
      await act(async () => {});
      expect(url()).toBe("");
      const input = zoneInput();
      expect(input.disabled).toBe(false);
      expect(input.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(input);
      await act(async () => {
        finish({ ok: true, jobId: `job-${runId}`, kind: "images", uploaded: 1, failed: 0, total: 1 });
      });
    });

    it("Back to the closed run and Forward again doesn't take focus a second time", async () => {
      const runId = runWithJob({ status: "failed", errorCode: "CANCELED", totalImages: 0 });
      open(runId);
      fireEvent.click(screen.getByRole("button", { name: "Start a new run" }));
      await waitFor(() => expect(document.activeElement).toBe(zoneInput()));
      fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
      await waitFor(() => expect(url()).toBe(`?run=${runId}`));
      const forward = screen.getByRole("button", { name: "Browser forward" });
      forward.focus();
      fireEvent.click(forward);
      await waitFor(() => expect(url()).toBe(""));
      await act(async () => {});
      expect(document.activeElement).toBe(forward);
    });

    it("focus is only taken when the user asked to leave a run, not on a plain visit", () => {
      mocks.data.run = null;
      mocks.data.job = null;
      render(<Screen initial="/collection/final/intake" />);
      expect(document.activeElement).not.toBe(zoneInput());
    });
  });
});

describe("NEO-481: every photo opens the card photo viewer", () => {
  const CARD = "#47 Le'Veon Bell";
  const reviewRow = (extra: Record<string, unknown> = {}) => ({
    _id: "match1",
    pairId: "pair1",
    frontIndex: 0,
    backIndex: 1,
    cardId: "card1",
    card: { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" },
    candidates: [],
    variations: [],
    band: "matched",
    bulkGroup: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: true,
    ...extra,
  });
  /** One pair waiting in Needs you (or Saved, with `savedAt`), on a binder or box run. */
  const showPair = (
    extra: Record<string, unknown> = {},
    { homeKind = "binder", images = [photo(0), photo(1)] }: { homeKind?: "binder" | "box"; images?: unknown[] } = {},
  ) => {
    const runId = freshRunId();
    setRun(runId, { images, homeKind });
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    mocks.data.matches = [reviewRow(extra)];
    return { runId, ...render(<Tab runId={runId} />) };
  };
  const viewerHeading = (name: string) => screen.queryByRole("heading", { name, level: 2 });
  /** The open card photo viewer (row D's), found by its heading. */
  const viewerOf = (heading: string) =>
    viewerHeading(heading)?.closest<HTMLElement>("[data-card-photo-viewer]") ?? null;
  const closeViewer = () => {
    const heading = viewerHeading(`Front of ${CARD}`) ?? screen.getByRole("heading", { name: /^(Front|Back) of / });
    const panel = heading.closest("[data-card-photo-viewer]") as HTMLElement;
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
  };
  beforeEach(() => {
    // The viewer mints the scan's address and asks where an edit starts when a side opens.
    // The api stand-in names only `module.fn`, so the nested adapters path reaches `useAction` as undefined.
    mocks.mutation(undefined as unknown as string).mockResolvedValue({
      url: "https://scans.example/scan.jpg",
    });
    mocks.mutation("photoEdits.photoEditSource").mockResolvedValue({ mode: "viewOnly", reason: "Just looking." });
  });

  it("a waiting card's front and back each open the viewer on that side, and Close closes it", async () => {
    showPair();
    expect(viewerHeading(`Front of ${CARD}`)).toBeNull();
    const front = screen.getByRole("button", { name: `Open front of ${CARD}` });
    fireEvent.click(front);
    const viewer = viewerOf(`Front of ${CARD}`);
    expect(viewer).toBeTruthy();
    // Both of the pair's scans are in it: it switches sides itself.
    expect(within(viewer!).getByRole("radiogroup", { name: "Which side" })).toBeTruthy();
    closeViewer();
    expect(viewerHeading(`Front of ${CARD}`)).toBeNull();
    // Focus goes back to the photo that opened it.
    await waitFor(() => expect(document.activeElement).toBe(front));
    fireEvent.click(screen.getByRole("button", { name: `Open back of ${CARD}` }));
    expect(viewerHeading(`Back of ${CARD}`)).toBeTruthy();
  });

  describe("focus comes back when the tile moved lanes while the viewer was open", () => {
    const saved = { savedCopyId: "copy1", savedQuantity: 1, savedAt: 5 };

    it("to the same photo in its new lane", async () => {
      const { runId, rerender } = showPair();
      fireEvent.click(screen.getByRole("button", { name: `Open front of ${CARD}` }));
      mocks.data.matches = [reviewRow(saved)];
      rerender(<Tab runId={runId} />);
      closeViewer();
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("button", { name: `Open saved photo of ${CARD}` })),
      );
    });

    it("to the card's front when the new lane shows only that", async () => {
      const { runId, rerender } = showPair();
      fireEvent.click(screen.getByRole("button", { name: `Open back of ${CARD}` }));
      mocks.data.matches = [reviewRow(saved)];
      rerender(<Tab runId={runId} />);
      fireEvent.click(within(screen.getByRole("heading", { name: `Back of ${CARD}` }).closest<HTMLElement>("[data-card-photo-viewer]")!).getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("button", { name: `Open saved photo of ${CARD}` })),
      );
    });

    it("to the lane's heading when no tile shows it any more", async () => {
      const { runId, rerender } = showPair();
      fireEvent.click(screen.getByRole("button", { name: `Open front of ${CARD}` }));
      mocks.data.matches = [reviewRow({ setAside: true })];
      rerender(<Tab runId={runId} />);
      closeViewer();
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Needs you" })));
    });
  });

  it("e on the selected card opens its front, and the tab's keys stop while the viewer is open", () => {
    showPair();
    const yes = screen.getByRole("button", { name: `Save ${CARD}` });
    yes.focus();
    fireEvent.keyDown(yes, { key: "e" });
    expect(viewerHeading(`Front of ${CARD}`)).toBeTruthy();
    fireEvent.keyDown(yes, { key: "s" });
    expect(mocks.mutation("placeholderPairing.swapPairSides")).not.toHaveBeenCalled();
    // Nor a key pressed inside the viewer itself.
    const close = within(viewerOf(`Front of ${CARD}`)!).getByRole("button", { name: "Close" });
    fireEvent.keyDown(close, { key: "o" });
    expect(screen.queryByRole("heading", { name: CARD, level: 2 })).toBeNull();
  });

  it("with the card drawer open, a key from another dialog never reaches the drawer's card", () => {
    showPair();
    const yes = screen.getByRole("button", { name: `Save ${CARD}` });
    yes.focus();
    fireEvent.keyDown(yes, { key: "o" });
    const drawer = document.getElementById("intake-drawer-title")?.closest<HTMLElement>('[role="dialog"]');
    expect(drawer).toBeTruthy();
    // A dialog the tab didn't open (another screen's viewer, say), over the drawer.
    const other = document.createElement("div");
    other.setAttribute("role", "dialog");
    other.setAttribute("aria-labelledby", "someone-else");
    const inside = document.createElement("button");
    other.append(inside);
    document.body.append(other);
    try {
      fireEvent.keyDown(inside, { key: "s" });
      expect(mocks.mutation("placeholderPairing.swapPairSides")).not.toHaveBeenCalled();
      // The drawer's own keys still work.
      fireEvent.keyDown(within(drawer!).getAllByRole("button")[0], { key: "s" });
      expect(mocks.mutation("placeholderPairing.swapPairSides")).toHaveBeenCalled();
    } finally {
      other.remove();
    }
  });

  it("a loose photo opens on its own name; a failed one says Crop by hand, but never one over the pixel ceiling", () => {
    const runId = freshRunId();
    setRun(runId, {
      images: [
        photo(0),
        { entryIndex: 1, originalName: "scan-1.jpg", status: "failed", errorCode: "PHOTO_TIMED_OUT", retries: 0 },
        { entryIndex: 2, originalName: "scan-2.jpg", status: "failed", errorCode: "ENTRY_TOO_MANY_PIXELS", retries: 0 },
      ],
    });
    render(<Tab runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: "Open photo scan-0.jpg" }));
    const viewer = viewerOf("Front of scan-0.jpg");
    expect(viewer).toBeTruthy();
    // A loose photo has no other side yet.
    expect(within(viewer!).queryByRole("radiogroup", { name: "Which side" })).toBeNull();
    cleanup();
    render(<Tab runId={runId} />);
    const crop = screen.getByRole("button", { name: "Crop by hand: scan-1.jpg" });
    expect(crop.textContent).toBe("Crop by hand");
    fireEvent.click(crop);
    expect(viewerHeading("Front of scan-1.jpg")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Crop by hand: scan-2.jpg" })).toBeNull();
  });

  it("a Saved tile opens the line's photos even before they are answered; while they are on their way, the viewer says so", async () => {
    // The line's photos (`photosOf`) haven't answered: the tile shows the front scan, but opens the line's photos.
    mocks.data.linePhotos = undefined;
    showPair({ savedCopyId: "copy1", savedQuantity: 1, savedAt: 5, photos: "attached" });
    fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
    const viewer = viewerOf(`Front of ${CARD}`)!;
    expect(within(viewer).getByText("Loading the photo…")).toBeTruthy();
    // Never the scans' view-only answer (the server refuses a saved pair's scans).
    expect(mocks.mutation("photoEdits.photoEditSource")).not.toHaveBeenCalled();
    expect(screen.queryByText("Just looking.")).toBeNull();
    expect(screen.queryByText(SAVED_SCANS_LINE)).toBeNull();
    cleanup();
    mocks.data.linePhotos = [];
    showPair({ savedCopyId: "copy1", savedQuantity: 1, savedAt: 5, photos: "pending" });
    fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
    expect(screen.getByText("Photos are on their way.")).toBeTruthy();
  });

  it("a Saved tile whose line has no photo of its own opens the scans to look at, and says where its photos change", async () => {
    // Answered, and the line isn't in it: its photos were taken off in its drawer.
    mocks.data.linePhotos = [];
    showPair({ savedCopyId: "copy1", savedQuantity: 1, savedAt: 5, photos: "attached" });
    fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
    const viewer = viewerOf(`Front of ${CARD}`)!;
    expect(within(viewer).getByText(SAVED_SCANS_LINE)).toBeTruthy();
    expect(within(viewer).queryByRole("toolbar", { name: "Photo tools" })).toBeNull();
    // Decided here: the server is never asked (its answer sends the collector back to this same tile).
    await Promise.resolve();
    expect(mocks.mutation("photoEdits.photoEditSource")).not.toHaveBeenCalled();
  });

  it("a Saved tile pressed before the line's photos answer gets the tools once they do", async () => {
    const urls = { imageUrl: "https://photos.example/image.jpg", thumbUrl: "https://photos.example/thumb.jpg" };
    const start = {
      mode: "original" as const,
      sourceUrl: "https://photos.example/source.jpg",
      srcW: 1000,
      srcH: 1400,
      opening: { turns: 0 as const, crop: null },
      reset: { turns: 0 as const, crop: null },
    };
    const load = vi.fn(async () => start);
    const usePhotoSource = vi.fn((_copy: { id: string }, label: string, photos: { front?: typeof urls } | undefined) => ({
      label,
      ...(photos?.front ? { front: { imageUrl: photos.front.imageUrl, previewKey: "copy:copy1:front", load } } : {}),
    }));
    mocks.data.copyPhotos = { usePhotoSource };
    mocks.data.linePhotos = undefined;
    const { runId, rerender } = showPair({ savedCopyId: "copy1", savedQuantity: 1, savedAt: 5, photos: "attached" });
    fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
    const viewer = viewerOf(`Front of ${CARD}`)!;
    expect(within(viewer).getByText("Loading the photo…")).toBeTruthy();
    expect(within(viewer).queryByRole("button", { name: "Turn left" })).toBeNull();
    expect(load).not.toHaveBeenCalled();
    // The answer arrives with the viewer still open.
    mocks.data.linePhotos = [{ copyId: "copy1", front: urls, back: urls }];
    rerender(<Tab runId={runId} />);
    expect(await within(viewer).findByRole("button", { name: "Turn left" })).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
    expect(viewerOf(`Front of ${CARD}`)).toBe(viewer);
  });

  describe("a Saved tile with the line's own photos", () => {
    const urls = { imageUrl: "https://photos.example/image.jpg", thumbUrl: "https://photos.example/thumb.jpg" };
    const crop = { cx: 5, cy: 7, w: 4, h: 6, angle: 0, srcW: 10, srcH: 14 };
    const saved = { savedCopyId: "copy1", savedQuantity: 1, savedAt: 5, photos: "attached" };

    it("shows the line's photo and opens the line's photos, through the store's copy-photo source", () => {
      mocks.data.linePhotos = [{ copyId: "copy1", front: urls, back: urls }];
      const usePhotoSource = vi.fn((_copy: { id: string }, label: string) => ({
        label,
        front: { imageUrl: urls.imageUrl, previewKey: "copy:copy1:front", viewOnly: "Store says hi." },
      }));
      mocks.data.copyPhotos = { usePhotoSource };
      showPair(saved);
      const open = screen.getByRole("button", { name: `Open saved photo of ${CARD}` });
      expect(within(open).getByRole("img", { name: `Front of ${CARD}` }).getAttribute("src")).toBe(urls.thumbUrl);
      fireEvent.click(open);
      expect(viewerHeading(`Front of ${CARD}`)).toBeTruthy();
      expect(usePhotoSource).toHaveBeenCalledWith({ id: "copy1" }, CARD, { front: urls, back: urls });
      expect(screen.getByText("Store says hi.")).toBeTruthy();
    });

    it("NEO-974: a split save shows, opens and reads the edits of the one line the server names", () => {
      const rest = { imageUrl: "https://photos.example/rest.jpg", thumbUrl: "https://photos.example/rest-thumb.jpg" };
      const split = { ...saved, savedRestCopyId: "rest1", savedRestQuantity: 2, savedPhotoCopyId: "rest1" };
      // Not answered yet: the tile has asked for that line, so it opens that line's photos.
      mocks.data.linePhotos = undefined;
      showPair(split);
      fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
      expect(within(viewerOf(`Front of ${CARD}`)!).getByText("Loading the photo…")).toBeTruthy();
      cleanup();
      mocks.data.linePhotos = [
        { copyId: "copy1", front: urls },
        { copyId: "rest1", front: rest, edits: [{ side: "front", status: "rendering", turns: 1, crop, requestedAt: 1 }] },
      ];
      const usePhotoSource = vi.fn((_copy: { id: string }, label: string) => ({
        label,
        front: { imageUrl: rest.imageUrl, previewKey: "copy:rest1:front", viewOnly: "Store says hi." },
      }));
      mocks.data.copyPhotos = { usePhotoSource };
      showPair(split);
      expect(screen.getByText("Touching it up…")).toBeTruthy();
      const open = screen.getByRole("button", { name: `Open saved photo of ${CARD}` });
      expect(within(open).getByRole("img", { name: `Front of ${CARD}` }).getAttribute("src")).toBe(rest.thumbUrl);
      fireEvent.click(open);
      expect(usePhotoSource).toHaveBeenCalledWith({ id: "rest1" }, CARD, expect.anything());
      expect(usePhotoSource).not.toHaveBeenCalledWith({ id: "copy1" }, CARD, expect.anything());
    });

    it("a store with no viewer source opens them to look at only", () => {
      mocks.data.linePhotos = [{ copyId: "copy1", front: urls }];
      showPair(saved);
      fireEvent.click(screen.getByRole("button", { name: `Open saved photo of ${CARD}` }));
      expect(screen.getByText("These photos can't be turned or cropped here.")).toBeTruthy();
    });

    it("says on the tile when the line's photo is touching up, and when its edit failed, to open it to try again", () => {
      mocks.data.linePhotos = [
        { copyId: "copy1", front: urls, edits: [{ side: "front", status: "rendering", turns: 1, crop, requestedAt: 1 }] },
      ];
      showPair(saved);
      expect(screen.getByText("Touching it up…")).toBeTruthy();
      cleanup();
      mocks.data.linePhotos = [
        {
          copyId: "copy1",
          front: urls,
          edits: [{ side: "front", status: "failed", error: "RENDER_FAILED", turns: 1, crop, requestedAt: 1 }],
        },
      ];
      showPair(saved);
      expect(
        screen.getByText("That edit didn't take. Your old photo is still here. Open the front photo to try again."),
      ).toBeTruthy();
    });
  });

  describe("an edit rendering in the background", () => {
    const pending = (extra: Record<string, unknown>) => ({
      turns: 1,
      crop: null,
      version: 2,
      requestedAt: 1,
      ...extra,
    });

    it("hands the thumbnail the edit (its chip says Touching it up…), with nothing to press", () => {
      showPair({}, { images: [{ ...photo(0), editVersion: 2, pendingEdit: pending({ status: "rendering" }) }, photo(1)] });
      const front = screen.getByRole("button", { name: `Open front of ${CARD}` });
      expect(front.dataset.pending).toBe("rendering");
      expect(front.dataset.version).toBe("2");
      expect(screen.getByRole("button", { name: `Open back of ${CARD}` }).dataset.pending).toBeUndefined();
      expect(screen.queryByRole("button", { name: /Try again: touch up/ })).toBeNull();
    });

    it("a failed render says why, Try again saves the same edit again, and Keep the old photo drops it", async () => {
      const save = mocks.mutation("photoEdits.saveScanEdit");
      const dismiss = mocks.mutation("photoEdits.dismissPhotoEditFailure");
      const { runId, container, rerender } = showPair(
        {},
        {
          images: [
            { ...photo(0), editVersion: 1, pendingEdit: pending({ status: "failed", error: "ENTRY_NOT_FOUND" }) },
            photo(1),
          ],
        },
      );
      expect(screen.getByText(/The original scan just aged out/)).toBeTruthy();
      expect(screen.queryByText("ENTRY_NOT_FOUND")).toBeNull();
      expect(screen.getByRole("button", { name: `Keep the old photo: the front of ${CARD}` })).toBeTruthy();
      await expectAccessibleInBothModes(container, {
        label: "Intake, a tile whose touch-up failed",
        rerender: () => rerender(<Tab runId={runId} />),
      });
      fireEvent.click(screen.getByRole("button", { name: `Try again: touch up the front of ${CARD}` }));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith({
          jobId: `job-${runId}`,
          entryIndex: 0,
          edit: { turns: 1, crop: null },
          expectVersion: 1,
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: `Keep the old photo: the front of ${CARD}` }));
      await waitFor(() =>
        expect(dismiss).toHaveBeenCalledWith({ ref: { kind: "scan", jobId: `job-${runId}`, entryIndex: 0 } }),
      );
    });
  });

  describe("the per-card price (box runs only)", () => {
    const priceField = () => screen.queryByRole<HTMLInputElement>("textbox", { name: `Price, ${CARD}` });
    const setPrice = () => mocks.mutation("intakeRuns.setIntakeMatchPrice");
    const save = () => mocks.mutation("intakeRuns.saveIntakeMatch");
    const boxWithMin = (minPriceCents?: number, extra: Record<string, unknown> = {}) => {
      const view = showPair(extra, { homeKind: "box" });
      mocks.data.run = { ...(mocks.data.run as object), defaults: minPriceCents === undefined ? undefined : { minPriceCents } };
      view.rerender(<Tab runId={view.runId} />);
      return view;
    };

    it("a binder's cards never show a price; the count is still there", () => {
      showPair();
      expect(screen.getByRole("textbox", { name: "Count" })).toBeTruthy();
      expect(priceField()).toBeNull();
    });

    it("a box's cards start at the run's Default Price for Run, else the common price", () => {
      boxWithMin(150);
      expect(priceField()?.value).toBe("1.50");
      cleanup();
      mocks.data.common = { v1: 0.4 };
      boxWithMin(undefined);
      expect(priceField()?.value).toBe("0.40");
    });

    it("shows the card's own kept price over the default", () => {
      boxWithMin(150, { minPriceCents: 325 });
      expect(priceField()?.value).toBe("3.25");
    });

    it("p jumps to the selected card's price", () => {
      boxWithMin(150);
      const yes = screen.getByRole("button", { name: `Save ${CARD}` });
      yes.focus();
      fireEvent.keyDown(yes, { key: "p" });
      expect(document.activeElement).toBe(priceField());
    });

    describe("quick prices (NEO-760)", () => {
      type Scope = Pick<typeof screen, "queryByRole">;
      const LABEL: Record<string, string> = { "0.99": "$1", "1.99": "$2", "4.99": "$5", "9.99": "$10" };
      // Exact names: "$1" is a prefix of "$10".
      const quick = (price: string, scope: Scope = screen) =>
        scope.queryByRole("button", { name: `${LABEL[price]} quick price, fills ${price}, for ${CARD}`, exact: true });
      const shown = (scope: Scope = screen) => ["0.99", "1.99", "4.99", "9.99"].filter((p) => quick(p, scope));

      it("offers every shortcut when the run has no price", () => {
        boxWithMin(undefined);
        expect(shown()).toEqual(["0.99", "1.99", "4.99", "9.99"]);
        expect(quick("0.99")?.textContent).toBe("$1");
        expect(quick("9.99")?.textContent).toBe("$10");
      });

      it("skips each one the run's price reaches, by the whole dollar", () => {
        const at: [number, string[]][] = [
          [50, ["0.99", "1.99", "4.99", "9.99"]],
          [99, ["0.99", "1.99", "4.99", "9.99"]],
          [100, ["1.99", "4.99", "9.99"]],
          [250, ["4.99", "9.99"]],
          [500, ["9.99"]],
          [1000, []],
        ];
        for (const [cents, expected] of at) {
          boxWithMin(cents);
          expect(shown()).toEqual(expected);
          cleanup();
        }
      });

      it("reads the common price when the run has no Default Price for Run", () => {
        mocks.data.common = { v1: 2 };
        boxWithMin(undefined);
        expect(shown()).toEqual(["4.99", "9.99"]);
      });

      it("a binder's cards have none", () => {
        showPair();
        expect(screen.queryByRole("button", { name: /^Price \$/ })).toBeNull();
      });

      it.each([
        ["0.99", 99],
        ["1.99", 199],
        ["4.99", 499],
        ["9.99", 999],
      ])("%s fills the field, keeps the price on the card, and does not save it", async (text, cents) => {
        const { runId } = boxWithMin(undefined);
        fireEvent.click(quick(text)!);
        expect(priceField()?.value).toBe(text);
        await waitFor(() => expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: cents }));
        expect(save()).not.toHaveBeenCalled();
        expect(mocks.setCommon).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(priceField());
      });

      it("Enter afterwards saves the card at that price", async () => {
        const { runId } = boxWithMin(undefined);
        fireEvent.click(quick("1.99")!);
        fireEvent.keyDown(priceField()!, { key: "Enter" });
        await waitFor(() =>
          expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 199 } }),
        );
      });

      it("the drawer has them too", async () => {
        const { runId } = boxWithMin(undefined);
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        const dialog = screen.getByRole("dialog");
        expect(shown(within(dialog))).toEqual(["0.99", "1.99", "4.99", "9.99"]);
        fireEvent.click(quick("4.99", within(dialog))!);
        await waitFor(() => expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: 499 }));
        expect(within(dialog).getByRole("textbox", { name: `Price, ${CARD}` })).toBe(document.activeElement);
        expect(save()).not.toHaveBeenCalled();
      });

      it("with no card to price they are disabled and write nothing, on the tile and in the drawer", () => {
        boxWithMin(undefined, { cardId: undefined });
        const tile = quick("0.99")!;
        expect((tile as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(tile);
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        const dialog = screen.getByRole("dialog");
        const inDrawer = quick("1.99", within(dialog))!;
        expect((inDrawer as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(inDrawer);
        expect(setPrice()).not.toHaveBeenCalled();
      });

      it("a press clears the alert and invalid mark of a mistyped price, and fills it", async () => {
        const { runId } = boxWithMin(undefined);
        const field = priceField()!;
        fireEvent.change(field, { target: { value: "4.2.5" } });
        fireEvent.keyDown(field, { key: "Enter" });
        expect(screen.getByRole("alert")).toBeTruthy();
        expect(field.getAttribute("aria-invalid")).toBe("true");
        fireEvent.click(quick("4.99")!);
        expect(screen.queryByRole("alert")).toBeNull();
        expect(field.getAttribute("aria-invalid")).toBeNull();
        expect(field.value).toBe("4.99");
        await waitFor(() => expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: 499 }));
      });

      it("a press replaces a half-typed price", async () => {
        const { runId } = boxWithMin(undefined);
        const field = priceField()!;
        field.focus();
        fireEvent.change(field, { target: { value: "7." } });
        fireEvent.click(quick("1.99")!);
        expect(field.value).toBe("1.99");
        await waitFor(() => expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: 199 }));
      });

      it("a press selects the filled text, so typing replaces it", () => {
        boxWithMin(undefined);
        fireEvent.click(quick("0.99")!);
        const field = priceField()!;
        expect(document.activeElement).toBe(field);
        expect(field.value).toBe("0.99");
        expect(field.selectionStart).toBe(0);
        expect(field.selectionEnd).toBe(field.value.length);
      });
    });

    it("Enter keeps a new price on the card and saves it at that price, never a common price", async () => {
      const { runId } = boxWithMin(150);
      const field = priceField()!;
      fireEvent.change(field, { target: { value: "2.50" } });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() =>
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 250 } }),
      );
      expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: 250 });
      expect(mocks.setCommon).not.toHaveBeenCalled();
    });

    it("Enter on the price it started at, or a blank, writes nothing and saves at the default", async () => {
      const { runId } = boxWithMin(150);
      fireEvent.keyDown(priceField()!, { key: "Enter" });
      await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1 }));
      expect(setPrice()).not.toHaveBeenCalled();
      cleanup();
      save().mockClear();
      const second = boxWithMin(150);
      fireEvent.change(priceField()!, { target: { value: "" } });
      fireEvent.keyDown(priceField()!, { key: "Enter" });
      await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId: second.runId, pairId: "pair1", quantity: 1 }));
      expect(setPrice()).not.toHaveBeenCalled();
    });

    it("going back to the default clears a kept price rather than writing the default down", async () => {
      const { runId } = boxWithMin(150, { minPriceCents: 325 });
      const field = priceField()!;
      fireEvent.focus(field);
      fireEvent.change(field, { target: { value: "1.50" } });
      fireEvent.blur(field);
      await waitFor(() => expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: null }));
      expect(save()).not.toHaveBeenCalled();
    });

    it("Escape puts back what it showed; a price that doesn't parse says so under the field and saves nothing", async () => {
      const { container, rerender, runId } = boxWithMin(150);
      const field = priceField()!;
      fireEvent.change(field, { target: { value: "9" } });
      fireEvent.keyDown(field, { key: "Escape" });
      expect(field.value).toBe("1.50");
      fireEvent.change(field, { target: { value: "1.2.3" } });
      fireEvent.keyDown(field, { key: "Enter" });
      const why = screen.getByText("That price doesn't look right. Try something like 1.50.");
      expect(why.getAttribute("role")).toBe("alert");
      // The field keeps what was typed, marked and described by the line under it.
      expect(field.value).toBe("1.2.3");
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(why.id);
      expect(notify).not.toHaveBeenCalled();
      expect(save()).not.toHaveBeenCalled();
      expect(setPrice()).not.toHaveBeenCalled();
      // Leaving the field keeps nothing either.
      fireEvent.blur(field);
      expect(setPrice()).not.toHaveBeenCalled();
      await expectAccessibleInBothModes(container, {
        label: "Intake, a card price that doesn't parse",
        rerender: () => rerender(<Tab runId={runId} />),
      });
    });

    it("typing a price clears the line under the field", () => {
      boxWithMin(150);
      const field = priceField()!;
      fireEvent.change(field, { target: { value: "1.2.3" } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(field.getAttribute("aria-invalid")).toBe("true");
      fireEvent.change(field, { target: { value: "1.25" } });
      expect(screen.queryByText("That price doesn't look right. Try something like 1.50.")).toBeNull();
      expect(field.getAttribute("aria-invalid")).toBeNull();
    });

    it("y in the price is Enter there: a bad price is refused under the field, a good one saves", async () => {
      const { runId } = boxWithMin(150);
      const field = priceField()!;
      fireEvent.change(field, { target: { value: "1.2.3" } });
      fireEvent.keyDown(field, { key: "y" });
      expect(screen.getByText("That price doesn't look right. Try something like 1.50.")).toBeTruthy();
      expect(save()).not.toHaveBeenCalled();
      fireEvent.change(field, { target: { value: "2.75" } });
      fireEvent.keyDown(field, { key: "y" });
      await waitFor(() =>
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 275 } }),
      );
    });

    describe("a box card saves at its own price, or its set's common price (NEO-844, NEO-975)", () => {
      const yes = () => screen.getByRole("button", { name: `Save ${CARD}` });
      const COMMON_LINE = "Set a common price for this checklist first.";
      const refusal = () => Object.assign(new Error(COMMON_LINE), { data: { code: "COMMON_PRICE_NEEDED", message: COMMON_LINE } });
      /** The card the refusal names, in another checklist than the run's (a set change kept its matches). */
      const OTHER = {
        _id: "card1",
        set: { season: "1989", name: "Topps" },
        variant: { id: "v9", kind: "base", name: "Base" },
      };

      it("with no Default Price for Run and no common price Save is not held and says nothing about waiting", () => {
        boxWithMin(undefined);
        expect(yes().getAttribute("aria-disabled")).toBe("false");
        expect(document.body.textContent).not.toMatch(/waits? for a price|waiting on a price/i);
      });

      it("Save, y and Enter in the count save, whatever the price field holds", async () => {
        const { runId } = boxWithMin(undefined);
        fireEvent.click(yes());
        await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1 }));
      });

      it("Enter on a blank price saves at the default; a typed price saves at it", async () => {
        const { runId } = boxWithMin(undefined);
        const field = priceField()!;
        field.focus();
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1 }));
        save().mockClear();
        fireEvent.change(field, { target: { value: "0.75" } });
        fireEvent.keyDown(field, { key: "Enter" });
        await waitFor(() =>
          expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 75 } }),
        );
      });

      it("a binder card saves as ever", async () => {
        const { runId } = showPair();
        fireEvent.click(yes());
        await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1 }));
      });

      it("the drawer's Save this card is not held either", async () => {
        const { runId } = boxWithMin(undefined);
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        const dialog = screen.getByRole("dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "Save this card" }));
        await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1 }));
      });

      it("a refusal for want of a common price offers the choices for THAT card's checklist, right on the tile", async () => {
        mocks.data.cards = { card1: OTHER };
        mocks.data.common = {};
        const { runId, container, rerender } = boxWithMin(150);
        // The refusal comes back from the server after the click's landing
        // frame (focus to the lane heading), as it does for a collector; an
        // instant one would race that frame.
        save().mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(refusal()), 50)));
        fireEvent.click(yes());
        await waitFor(() => expect(notify).toHaveBeenCalledWith(COMMON_LINE));
        const line = "Price tag first! #47 Le'Veon Bell is in 1989 Topps Base, which has no common price yet. Set one, or price this card, then save it again.";
        expect(await screen.findByText(line)).toBeTruthy();
        // NEO-975: named for its card, so it is never confused with the run's own note.
        expect(screen.getByRole("group", { name: "Price tag first, #47 Le'Veon Bell" }).textContent).toContain(line);
        const choice = screen.getByRole("button", { name: "Set the common price for 1989 Topps Base to 25¢" });
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set the common price for 1989 Topps Base to 18¢" })));
        await expectAccessibleInBothModes(container, { label: "Intake, a refused save offers the card's common price", rerender: () => rerender(<Tab runId={runId} />) });
        // Setting it clears the ask; the collector saves again by hand.
        await act(async () => {
          fireEvent.click(choice);
        });
        expect(mocks.setCommon).toHaveBeenCalledWith("v9", 0.25);
        mocks.data.common = { v9: 0.25 };
        rerender(<Tab runId={runId} />);
        await act(async () => {});
        expect(screen.queryByText(line)).toBeNull();
        expect(save()).toHaveBeenCalledTimes(1);
        fireEvent.click(yes());
        await waitFor(() => expect(save()).toHaveBeenCalledTimes(2));
      });

      it("a refusal never touches what was typed: the card's own price stays in its field", async () => {
        mocks.data.cards = { card1: OTHER };
        boxWithMin(150, { minPriceCents: 325 });
        save().mockRejectedValueOnce(refusal());
        fireEvent.click(yes());
        await screen.findByText(/Price tag first! #47 Le'Veon Bell is in 1989 Topps Base/);
        expect(priceField()?.value).toBe("3.25");
      });

      it("any other refusal offers no price choices", async () => {
        mocks.data.cards = { card1: OTHER };
        boxWithMin(150);
        save().mockRejectedValueOnce(new Error("Nope."));
        fireEvent.click(yes());
        await waitFor(() => expect(notify).toHaveBeenCalledWith("Nope."));
        expect(screen.queryByText(/Price tag first/)).toBeNull();
      });

      it("Save N matched saves them all, with no count of cards waiting", async () => {
        const runId = freshRunId();
        setRun(runId, { images: [photo(0), photo(1), photo(2), photo(3)], homeKind: "box" });
        mocks.data.pairs = [
          { frontIndex: 0, backIndex: 1 },
          { frontIndex: 2, backIndex: 3 },
        ];
        const other = { _id: "card2", cardNumber: "48", cardName: "Antonio Brown" };
        mocks.data.matches = [
          reviewRow({ minPriceCents: 200 }),
          reviewRow({ _id: "match2", pairId: "pair2", frontIndex: 2, backIndex: 3, cardId: "card2", card: other }),
        ];
        render(<Tab runId={runId} />);
        fireEvent.click(screen.getByRole("button", { name: "Save 2 matched" }));
        await waitFor(() => expect(save()).toHaveBeenCalledTimes(2));
        expect(notify).not.toHaveBeenCalled();
      });
    });

    describe("a price of the card's own instead of the common price (NEO-975)", () => {
      const yes = () => screen.getByRole("button", { name: `Save ${CARD}` });
      const INTAKE_LINE = "Set a common price for this checklist, or price this card, first.";
      /** The run's own set refused: the line names its card, since focus may have moved on. */
      const NAMED_LINE = `${CARD}: ${INTAKE_LINE}`;
      /** The server's refusal of an intake save, naming the checklist that has no price. */
      const refusal = () =>
        Object.assign(new Error(INTAKE_LINE), { data: { code: "COMMON_PRICE_NEEDED", message: INTAKE_LINE, variantId: "v1" } });
      const bar = () => screen.getByRole("group", { name: "Price tag first" });
      const barBox = () => commonBox();
      const barLine = intakeGateLine("For sale", TITLE, { needsPrice: true, needsCondition: false });
      /** As a collector's click: leaving the price field blurs it, then the button is pressed. */
      const typeThen = async (price: string, button: () => HTMLElement) => {
        const field = priceField()!;
        act(() => field.focus());
        fireEvent.change(field, { target: { value: price } });
        fireEvent.blur(field);
        await act(async () => {
          fireEvent.click(button());
        });
      };
      beforeEach(() => {
        mocks.data.gate = HELD;
        mocks.data.common = {};
      });

      it.each([
        ["3", 300],
        ["0", 0],
      ])("a price of %s typed and Save clicked at once rides in the save, before the server has kept it", async (typed, cents) => {
        const { runId } = boxWithMin(undefined);
        setPrice().mockImplementationOnce(() => new Promise(() => {}));
        await typeThen(typed, yes);
        expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: cents });
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: cents } });
        expect(mocks.setCommon).not.toHaveBeenCalled();
      });

      it("the same for the drawer's Save this card", async () => {
        const { runId } = boxWithMin(undefined);
        setPrice().mockImplementationOnce(() => new Promise(() => {}));
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        const dialog = screen.getByRole("dialog");
        const field = within(dialog).getByRole("textbox", { name: `Price, ${CARD}` });
        fireEvent.change(field, { target: { value: "3" } });
        fireEvent.blur(field);
        await act(async () => {
          fireEvent.click(within(dialog).getByRole("button", { name: "Save this card" }));
        });
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 300 } });
      });

      it("the bar stays up over the run while there is no common price, and goes when one is set", async () => {
        const { runId, rerender } = boxWithMin(150);
        expect(within(bar()).getByText(barLine)).toBeTruthy();
        mocks.data.gate = PRICED;
        mocks.data.common = { v1: 0.25 };
        rerender(<Tab runId={runId} />);
        await act(async () => {});
        expect(screen.queryByRole("group", { name: "Price tag first" })).toBeNull();
      });

      it("a refused save sends focus to the bar's choices and shows no second copy; pricing goes back to the card", async () => {
        const { runId, rerender } = boxWithMin(undefined);
        save().mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(refusal()), 50)));
        fireEvent.click(yes());
        await waitFor(() => expect(notify).toHaveBeenCalledWith(NAMED_LINE));
        await waitFor(() => expect(document.activeElement).toBe(barBox()));
        expect(notify).toHaveBeenCalledTimes(1);
        // One set of choices: the bar's.
        expect(screen.getAllByRole("button", { name: `Set the common price for ${TITLE} to 18¢` })).toHaveLength(1);
        expect(screen.queryByText(/then save it again/)).toBeNull();
        mocks.data.gate = PRICED;
        mocks.data.common = { v1: 0.18 };
        rerender(<Tab runId={runId} />);
        await frames();
        expect(document.activeElement?.closest("[data-pair-id], article, li")?.textContent).toContain("Le'Veon Bell");
      });

      it.each([
        ["a newer price half typed in it keeps the keyboard, unsaved", "1"],
        ["nothing typed since goes back to the card", null],
      ])("NEO-1098: a refused save's price landing with the box in hand: %s", async (_name, newer) => {
        const { runId, rerender } = boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(yes());
        await frames();
        await refuse();
        const box = barBox() as HTMLInputElement;
        expect(document.activeElement).toBe(box);
        let land!: () => void;
        mocks.setCommon.mockImplementationOnce(
          () => new Promise((resolve) => (land = () => resolve({ undo: async () => {} }))),
        );
        fireEvent.change(box, { target: { value: "0.25" } });
        await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
        if (newer) fireEvent.change(box, { target: { value: newer } });
        mocks.data.gate = PRICED;
        mocks.data.common = { v1: 0.25 };
        await act(async () => land());
        rerender(<Tab runId={runId} />);
        await frames();
        if (newer) {
          expect(document.activeElement).toBe(box);
          expect(box.value).toBe(newer);
        } else expect(document.activeElement).not.toBe(box);
        expect(mocks.setCommon).toHaveBeenCalledTimes(1);
      });

      it("Save N matched: the priced card saves, the rest are said once and focus goes to the bar", async () => {
        const runId = freshRunId();
        setRun(runId, { images: [0, 1, 2, 3, 4, 5].map(photo), homeKind: "box" });
        mocks.data.pairs = [0, 2, 4].map((i) => ({ frontIndex: i, backIndex: i + 1 }));
        mocks.data.matches = [
          reviewRow({ minPriceCents: 200 }),
          reviewRow({ _id: "match2", pairId: "pair2", frontIndex: 2, backIndex: 3, cardId: "card2", card: { _id: "card2", cardNumber: "48", cardName: "Antonio Brown" } }),
          reviewRow({ _id: "match3", pairId: "pair3", frontIndex: 4, backIndex: 5, cardId: "card3", card: { _id: "card3", cardNumber: "49", cardName: "Ben Roethlisberger" } }),
        ];
        save().mockImplementation(({ pairId }: { pairId: string }) =>
          pairId === "pair1" ? Promise.resolve(null) : Promise.reject(refusal()),
        );
        render(<Tab runId={runId} />);
        fireEvent.click(screen.getByRole("button", { name: "Save 3 matched" }));
        await waitFor(() => expect(notify).toHaveBeenCalled());
        await waitFor(() => expect(document.activeElement).toBe(barBox()));
        expect(save()).toHaveBeenCalledTimes(3);
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 200 } });
        expect(notify.mock.calls).toEqual([["2 cards need a price first. Set a common price, or price each one."]]);
        expect(mocks.setCommon).not.toHaveBeenCalled();
      });

      describe("a Fits tap, whose other copies go in the box as a Save would (NEO-974)", () => {
        const fitsName = `Fits: Rookies, file ${CARD} here`;
        const fits = () => screen.getByRole("button", { name: fitsName });
        beforeEach(() => {
          mocks.data.containers = [
            { id: "rookies", kind: "binder", name: "Rookies", smartRule: { combine: "all", terms: [] }, count: null },
            { id: "home1", kind: "box", name: "For sale", count: null },
          ];
          mocks.oneOff.mockImplementation(async (_ref: string, args: { cardIds: string[] }) =>
            args.cardIds.map((cardId) => ({ cardId, binders: [{ id: "rookies", name: "Rookies" }] })),
          );
        });

        it("carries a price just typed, before the server has kept it", async () => {
          const { runId } = boxWithMin(undefined);
          await screen.findByRole("button", { name: fitsName });
          setPrice().mockImplementationOnce(() => new Promise(() => {}));
          await typeThen("3", fits);
          expect(save()).toHaveBeenCalledWith({
            runId,
            pairId: "pair1",
            quantity: 1,
            homeId: "rookies",
            details: { minPriceCents: 300 },
          });
          expect(mocks.setCommon).not.toHaveBeenCalled();
        });

        it("refused for the run's own set, names the card and sends focus to the bar, with no second choices", async () => {
          boxWithMin(undefined);
          await screen.findByRole("button", { name: fitsName });
          save().mockImplementationOnce(() => new Promise((_resolve, reject) => setTimeout(() => reject(refusal()), 50)));
          fireEvent.click(fits());
          await waitFor(() => expect(notify).toHaveBeenCalledWith(NAMED_LINE));
          await waitFor(() => expect(document.activeElement).toBe(barBox()));
          expect(notify).toHaveBeenCalledTimes(1);
          expect(screen.getAllByRole("button", { name: `Set the common price for ${TITLE} to 18¢` })).toHaveLength(1);
          expect(screen.queryByText(/then save it again/)).toBeNull();
        });
      });

      /** A save whose answer the test gives when it likes. */
      const heldSave = () => {
        let refuse!: () => void;
        save().mockImplementationOnce(() => new Promise((_resolve, reject) => (refuse = () => reject(refusal()))));
        return async () => {
          await act(async () => refuse());
          await frames();
        };
      };

      it("a refusal of the drawer's Save this card names the card and goes to the bar", async () => {
        boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        await act(async () => {
          fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save this card" }));
        });
        await frames();
        expect(screen.queryByRole("dialog")).toBeNull();
        await refuse();
        expect(notify.mock.calls).toEqual([[NAMED_LINE]]);
        expect(document.activeElement).toBe(barBox());
      });

      it("an open dialog keeps the keyboard when a save is refused", async () => {
        boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(yes());
        await frames();
        fireEvent.click(screen.getByRole("button", { name: `Review ${CARD}` }));
        const inDialog = within(screen.getByRole("dialog")).getByRole("button", { name: "Save this card" });
        act(() => inDialog.focus());
        await refuse();
        expect(notify).toHaveBeenCalledWith(NAMED_LINE);
        expect(document.activeElement).toBe(inDialog);
      });

      it("the refused card's tile gone before the price is set: the keyboard stays where the price was set", async () => {
        const { runId, rerender } = boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(yes());
        await frames();
        await refuse();
        expect(document.activeElement).toBe(barBox());
        mocks.data.matches = [];
        rerender(<Tab runId={runId} />);
        await frames();
        expect(screen.queryByRole("button", { name: `Save ${CARD}` })).toBeNull();
        mocks.data.gate = PRICED;
        mocks.data.common = { v1: 0.18 };
        rerender(<Tab runId={runId} />);
        await frames();
        expect(document.activeElement).toBe(barBox());
      });

      it("with a condition missing too: the price set after a refusal goes back to the card first", async () => {
        mocks.data.usualCondition = undefined;
        const { runId, rerender } = boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(yes());
        await frames();
        await refuse();
        const note = screen.getByRole("group", { name: "Price and condition first" });
        expect(note).toBeTruthy();
        expect(document.activeElement).toBe(barBox());
        mocks.data.gate = PRICED;
        mocks.data.common = { v1: 0.18 };
        rerender(<Tab runId={runId} />);
        await frames();
        expect(screen.getByRole("group", { name: "Condition first" })).toBeTruthy();
        expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Count" }));
      });

      /** Two cards of the run's set waiting in Needs you. */
      const twoWaiting = () => {
        const runId = freshRunId();
        setRun(runId, { images: [photo(0), photo(1), photo(2), photo(3)], homeKind: "box" });
        mocks.data.pairs = [
          { frontIndex: 0, backIndex: 1 },
          { frontIndex: 2, backIndex: 3 },
        ];
        const card = { _id: "card2", cardNumber: "48", cardName: "Antonio Brown" };
        mocks.data.matches = [reviewRow(), reviewRow({ _id: "match2", pairId: "pair2", frontIndex: 2, backIndex: 3, cardId: "card2", card })];
        render(<Tab runId={runId} />);
        return screen.getByRole<HTMLInputElement>("textbox", { name: "Price, #48 Antonio Brown" });
      };

      it.each([
        ["typed in since the save went keeps the keyboard", "after"],
        ["only focused gives it up", "never"],
        ["typed in before the save went gives it up", "before"],
      ])("a late refusal: another card's price field %s", async (_name, typed) => {
        const other = twoWaiting();
        const refuse = heldSave();
        if (typed === "before") fireEvent.input(other, { target: { value: "2" } });
        fireEvent.click(yes());
        await frames();
        act(() => other.focus());
        if (typed === "after") fireEvent.input(other, { target: { value: "1" } });
        await refuse();
        expect(notify).toHaveBeenCalledWith(NAMED_LINE);
        expect(document.activeElement).toBe(typed === "after" ? other : barBox());
        if (typed === "after") {
          // Never left, so the half-typed price was not kept.
          expect(other.value).toBe("1");
          expect(setPrice()).not.toHaveBeenCalled();
        }
      });

      it("a late refusal: a field off the tiles (Defaults' Default Price for Run), typed in since the save went, keeps the keyboard", async () => {
        boxWithMin(undefined);
        const refuse = heldSave();
        fireEvent.click(yes());
        await frames();
        fireEvent.click(defaultsButton());
        const field = minPrice();
        act(() => field.focus());
        fireEvent.input(field, { target: { value: "1" } });
        await refuse();
        expect(barBox()).toBeTruthy();
        expect(document.activeElement).toBe(field);
        expect(field.value).toBe("1");
      });

      it("a bulk save's late refusal leaves a price being typed alone too", async () => {
        const other = twoWaiting();
        const answers: (() => void)[] = [];
        save().mockImplementation(() => new Promise((_resolve, reject) => answers.push(() => reject(refusal()))));
        fireEvent.click(screen.getByRole("button", { name: "Save 2 matched" }));
        await frames();
        act(() => other.focus());
        fireEvent.input(other, { target: { value: "1" } });
        await act(async () => answers.forEach((answer) => answer()));
        await frames();
        expect(notify.mock.calls).toEqual([["2 cards need a price first. Set a common price, or price each one."]]);
        expect(document.activeElement).toBe(other);
      });

      it("a kept price gives way to the row once the write lands", async () => {
        const { runId, rerender } = boxWithMin(undefined);
        await typeThen("3", () => document.body);
        expect(setPrice()).toHaveBeenCalledWith({ runId, pairId: "pair1", priceCents: 300 });
        mocks.data.matches = [reviewRow({ minPriceCents: 500 })];
        rerender(<Tab runId={runId} />);
        expect(priceField()?.value).toBe("5.00");
        await act(async () => {
          fireEvent.click(yes());
        });
        expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 500 } });
      });

      it("a price whose write was refused still rides on the save", async () => {
        const { runId } = boxWithMin(undefined);
        setPrice().mockRejectedValueOnce(new Error("Nope."));
        await typeThen("3", yes);
        expect(notify).toHaveBeenCalledWith("Nope.");
        await act(async () => {
          fireEvent.click(yes());
        });
        expect(save()).toHaveBeenLastCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 300 } });
      });

      it("a card of another checklist, refused then priced on its tile and saved, clears its note", async () => {
        mocks.data.cards = { card1: { _id: "card1", set: { season: "1989", name: "Topps" }, variant: { id: "v9", kind: "base", name: "Base" } } };
        const { runId } = boxWithMin(undefined);
        save().mockRejectedValueOnce(
          Object.assign(new Error(INTAKE_LINE), { data: { code: "COMMON_PRICE_NEEDED", message: INTAKE_LINE, variantId: "v9" } }),
        );
        await act(async () => {
          fireEvent.click(yes());
        });
        const ask = { name: `Price tag first, ${CARD}` };
        expect(screen.getByRole("group", ask)).toBeTruthy();
        // Another checklist's refusal names no card in the line: the note does.
        expect(notify.mock.calls).toEqual([[INTAKE_LINE]]);
        await typeThen("3", yes);
        expect(save()).toHaveBeenLastCalledWith({ runId, pairId: "pair1", quantity: 1, details: { minPriceCents: 300 } });
        expect(screen.queryByRole("group", ask)).toBeNull();
      });
    });
  });
});

describe("RealAddCardsTab shows the picked set's checklist (NEO-750)", () => {
  it("mounts the checklist for the run's set below the lanes, titled with the set", async () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    const checklist = await screen.findByRole("region", { name: "Checklist stand-in" });
    expect(checklist.getAttribute("data-variant")).toBe("v1");
    expect(checklist.textContent).toBe("1988 Topps Base");
    // After the drop zone and after the lanes (the Reading & matching lane is on the board), at the bottom of the tab.
    const zone = screen.getByLabelText("Drag your card photos here, or browse your files");
    expect(zone.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const pairing = await screen.findByRole("heading", { name: "Reading & matching" });
    expect(pairing.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("follows the run's home, the box or binder it files into", async () => {
    const runId = freshRunId();
    setRun(runId);
    render(<Tab runId={runId} />);
    expect((await screen.findByRole("region", { name: "Checklist stand-in" })).getAttribute("data-home")).toBe("home1");
  });

  it("follows no home when the run's is not of this side's kind (a box run under Collection)", async () => {
    const runId = freshRunId();
    setRun(runId, { homeKind: "box" });
    render(<Tab runId={runId} />);
    expect((await screen.findByRole("region", { name: "Checklist stand-in" })).getAttribute("data-home")).toBe("");
  });

  it("with no run yet, shows once a set is chosen, after the setup bar, following the picked home", async () => {
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.side = "inventory";
    mocks.data.homes = [{ id: "box1", name: "For sale", kind: "box" }];
    render(<NewRun />);
    expect(screen.queryByRole("region", { name: "Checklist stand-in" })).toBeNull();
    await pickSet();
    const checklist = await screen.findByRole("region", { name: "Checklist stand-in" });
    expect(checklist.getAttribute("data-home")).toBe("box1");
    const setButton = screen.getByRole("button", { name: /^Set: / });
    expect(setButton.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows nothing while no set is picked", async () => {
    const runId = freshRunId();
    setRun(runId, { variantId: null });
    render(<Tab runId={runId} />);
    await screen.findByRole("button", { name: "Done adding photos" });
    expect(screen.queryByRole("region", { name: "Checklist stand-in" })).toBeNull();
  });
});

describe("NEO-975: an opened run names its set by the full title, with no set picked on the page", () => {
  const FULL = "2024 Topps Chrome Base";
  const CARD = "#47 Le'Veon Bell";
  /** A box run as the server summarizes it: the checklist's own name, and its full title. */
  const openBox = (names: Record<string, string> = { variantName: "Base", variantTitle: FULL }) => {
    const runId = freshRunId();
    setRun(runId, { homeKind: "box", images: [photo(0), photo(1)] });
    mocks.data.run = { ...(mocks.data.run as object), variantName: undefined, ...names };
    mocks.data.side = "inventory";
    mocks.data.gate = HELD;
    mocks.data.common = {};
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    mocks.data.matches = [
      {
        _id: "match1",
        pairId: "pair1",
        frontIndex: 0,
        backIndex: 1,
        cardId: "card1",
        card: { _id: "card1", cardNumber: "47", cardName: "Le'Veon Bell" },
        candidates: [],
        variations: [],
        band: "matched",
        setAside: false,
        byUser: false,
      },
    ];
    return render(<Tab runId={runId} />);
  };

  it("on the Set button, the price note and the checklist", async () => {
    openBox();
    await frames();
    expect(screen.getByRole("button", { name: /^Set: / }).textContent).toContain(`Set: ${FULL}`);
    expect(
      within(priceNote()).getByText(`Price tag first! ${FULL} has no common price yet. Set one, or price each card as you go.`),
    ).toBeTruthy();
    expect(choice("25¢", FULL)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Checklist stand-in" }).textContent).toBe(FULL);
  });

  it("on the card search", async () => {
    openBox();
    fireEvent.click(await screen.findByRole("button", { name: `Review ${CARD}` }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Wrong card? Find it" }));
    expect(screen.getByRole("combobox", { name: `Find the card in ${FULL}` })).toBeTruthy();
  });

  it("falls back to the checklist's own name when there is no full title", async () => {
    openBox({ variantName: "Base" });
    await frames();
    expect(screen.getByRole("button", { name: /^Set: / }).textContent).toContain("Set: Base");
    expect(screen.getByRole("region", { name: "Checklist stand-in" }).textContent).toBe("Base");
  });

  it("in Recent runs, a wide pick keeping its own title", () => {
    const recent = (n: number, names: Record<string, string>) => ({
      _id: `intakerun000000000097${n}0`,
      homeKind: "binder",
      homeName: "Binder",
      lastActivityAt: 0,
      ...names,
    });
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.recent = [recent(1, { variantName: "Base", variantTitle: FULL }), recent(2, { pickTitle: "2024 Baseball" })];
    render(<NewRun />);
    const when = new Date(0).toLocaleString();
    expect(
      within(screen.getByRole("region", { name: "Recent runs" })).getAllByRole("button").map((b) => b.textContent),
    ).toEqual([`Into Binder, ${FULL}, ${when}`, `Into Binder, 2024 Baseball, ${when}`]);
  });
});

describe("NEO-760: focus lands on the first card's Count", () => {
  const heading = () => screen.getByRole("heading", { name: "Needs you" });
  const rowOf = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: `match${n}`,
    pairId: `pair${n}`,
    frontIndex: n * 2,
    backIndex: n * 2 + 1,
    cardId: `card${n}`,
    card: { _id: `card${n}`, cardNumber: String(n), cardName: `Player ${n}` },
    candidates: [],
    variations: [],
    band: "matched",
    bulkGroup: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: true,
    ...extra,
  });
  const pairsOf = (ns: number[]) => ns.map((n) => ({ frontIndex: n * 2, backIndex: n * 2 + 1 }));
  const imagesOf = (ns: number[]) => ns.flatMap((n) => [photo(n * 2), photo(n * 2 + 1)]);
  /** The Count field of card `n`; the tile has no other field with this attribute. */
  const count = (n: number) => document.querySelector<HTMLInputElement>(`[data-intake-qty="pair${n}"]`);
  const show = (ns: number[]) => {
    const runId = freshRunId();
    setRun(runId, { images: imagesOf(ns) });
    mocks.data.pairs = pairsOf(ns);
    mocks.data.matches = ns.map((n) => rowOf(n));
    const view = render(<Tab runId={runId} />);
    /** The server takes cards off the lane (or brings them in): the same tab, repainted. */
    const lane = (to: number[]) => {
      mocks.data.images = imagesOf(to);
      mocks.data.pairs = pairsOf(to);
      mocks.data.matches = to.map((n) => rowOf(n));
      view.rerender(<Tab runId={runId} />);
    };
    return { runId, lane };
  };
  const onCount = (n: number) => waitFor(() => expect(document.activeElement).toBe(count(n)));

  describe("a first card with no card picked has no Count yet", () => {
    /** Card `n` with nothing picked: its Count is disabled until a card is. */
    const noCard = (n: number) => rowOf(n, { cardId: undefined, card: undefined, band: "none", bulkGroup: undefined, reason: "noMatch", confidence: 0 });
    const review = (n: number) => document.querySelector<HTMLElement>(`[data-intake-tile="pair${n}"] button[aria-label^="Review "]`);
    const onReview = (n: number) => waitFor(() => expect(document.activeElement).toBe(review(n)));
    /** A lane whose rows come from `rowFor`, repainted on demand. */
    const showRows = (ns: number[], rowFor: (n: number) => Record<string, unknown>) => {
      const runId = freshRunId();
      setRun(runId, { images: imagesOf(ns) });
      mocks.data.pairs = pairsOf(ns);
      mocks.data.matches = ns.map(rowFor);
      const view = render(<Tab runId={runId} />);
      const repaint = (to: number[], next: (n: number) => Record<string, unknown>) => {
        mocks.data.images = imagesOf(to);
        mocks.data.pairs = pairsOf(to);
        mocks.data.matches = to.map(next);
        view.rerender(<Tab runId={runId} />);
      };
      return { runId, repaint };
    };
    /** Cards arrive on an empty lane: the first has nothing picked. */
    const arrive = async (rowFor: (n: number) => Record<string, unknown>) => {
      const shown = showRows([1], rowOf as never);
      shown.repaint([], rowOf as never);
      await act(async () => {});
      shown.repaint([1, 2], rowFor);
      return shown;
    };

    it("the cards arriving land on its Review button, not its photo, then on the Count once a card is picked", async () => {
      const { repaint } = await arrive((n) => (n === 1 ? noCard(1) : rowOf(n)));
      await onReview(1);
      expect(count(1)!.disabled).toBe(true);
      repaint([1, 2], rowOf as never);
      await onCount(1);
    });

    it("a card picked after the collector put focus in a text field leaves focus there", async () => {
      const { repaint } = await arrive((n) => (n === 1 ? noCard(1) : rowOf(n)));
      await onReview(1);
      const notes = document.createElement("input");
      notes.type = "text";
      notes.setAttribute("aria-label", "Notes");
      document.body.append(notes);
      try {
        act(() => notes.focus());
        repaint([1, 2], rowOf as never);
        await pastFrames();
        expect(document.activeElement).toBe(notes);
        expect(count(1)!.disabled).toBe(false);
      } finally {
        notes.remove();
      }
    });

    it("a card picked while focus has fallen to the page lands on the Count", async () => {
      const { repaint } = await arrive((n) => (n === 1 ? noCard(1) : rowOf(n)));
      await onReview(1);
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      repaint([1, 2], rowOf as never);
      await onCount(1);
    });

    it("a card picked long after is not chased by a later change", async () => {
      const { repaint } = await arrive((n) => (n === 1 ? noCard(1) : rowOf(n)));
      await onReview(1);
      repaint([1, 2], rowOf as never);
      await onCount(1);
      const other = screen.getByRole("button", { name: "Save #2 Player 2" });
      act(() => other.focus());
      repaint([1, 2], (n) => rowOf(n, { haveHere: 1 }));
      await pastFrames();
      expect(document.activeElement).toBe(other);
    });

    it("d on the second card lands on the first card's Review button", async () => {
      showRows([1, 2], (n) => (n === 1 ? noCard(1) : rowOf(n)));
      const second = screen.getByRole("button", { name: "Save #2 Player 2" });
      second.focus();
      fireEvent.keyDown(second, { key: "d" });
      await onReview(1);
    });

    it("Save N matched lands on the first card left's Review button", async () => {
      showRows([1, 2], (n) => (n === 1 ? noCard(1) : rowOf(n)));
      fireEvent.click(screen.getByRole("button", { name: "Save 1 matched" }));
      await onReview(1);
    });
  });

  it("opening a lane that is already full takes no focus", async () => {
    show([1, 2]);
    await act(async () => {});
    expect(document.activeElement).toBe(document.body);
  });

  it("d on the second card lands on the first card's Count", async () => {
    show([1, 2, 3]);
    const second = screen.getByRole("button", { name: "Save #2 Player 2" });
    second.focus();
    fireEvent.keyDown(second, { key: "d" });
    await onCount(1);
  });

  it("d on the first card lands on the new first card's Count, before and after the row leaves", async () => {
    const { lane } = show([1, 2, 3]);
    const first = screen.getByRole("button", { name: "Save #1 Player 1" });
    first.focus();
    fireEvent.keyDown(first, { key: "d" });
    await onCount(2);
    lane([2, 3]);
    await act(async () => {});
    expect(document.activeElement).toBe(count(2));
  });

  it("u lands on the first card left too", async () => {
    show([1, 2]);
    const second = screen.getByRole("button", { name: "Save #2 Player 2" });
    second.focus();
    fireEvent.keyDown(second, { key: "u" });
    await onCount(1);
  });

  it("y on a card's Save lands on the first card left, not the next one", async () => {
    show([1, 2, 3]);
    const second = screen.getByRole("button", { name: "Save #2 Player 2" });
    second.focus();
    fireEvent.keyDown(second, { key: "y" });
    await onCount(1);
    expect(mocks.mutation("intakeRuns.saveIntakeMatch")).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair2" }));
  });

  it("Enter in a Count saves and lands on the first card left", async () => {
    show([1, 2, 3]);
    const field = count(3)!;
    field.focus();
    fireEvent.keyDown(field, { key: "Enter" });
    await onCount(1);
  });

  it("Save N matched lands on the first card left", async () => {
    // Card 1 stays (not matched), card 2 saves.
    const runId = freshRunId();
    setRun(runId, { images: imagesOf([1, 2]) });
    mocks.data.pairs = pairsOf([1, 2]);
    mocks.data.matches = [rowOf(1, { band: "check", bulkGroup: undefined, confidence: 40, reason: "playerOnly" }), rowOf(2)];
    render(<Tab runId={runId} />);
    fireEvent.click(screen.getByRole("button", { name: "Save 1 matched" }));
    await onCount(1);
  });

  it("the last card going lands on the Needs you heading", async () => {
    show([1]);
    const only = screen.getByRole("button", { name: "Save #1 Player 1" });
    only.focus();
    fireEvent.keyDown(only, { key: "d" });
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it("cards arriving on the emptied lane take focus from the heading to the first card's Count", async () => {
    const { lane } = show([1]);
    const only = screen.getByRole("button", { name: "Save #1 Player 1" });
    only.focus();
    fireEvent.keyDown(only, { key: "d" });
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    lane([]);
    await act(async () => {});
    expect(document.activeElement).toBe(heading());
    lane([4, 5]);
    await onCount(4);
  });

  it("cards arriving take focus that fell to the page", async () => {
    const { lane } = show([1]);
    lane([]);
    await act(async () => {});
    (document.activeElement as HTMLElement | null)?.blur();
    lane([6]);
    await onCount(6);
  });

  it("cards arriving take focus from 'Done adding photos' too", async () => {
    const { lane } = show([1]);
    lane([]);
    const done = await screen.findByRole("button", { name: "Done adding photos" });
    act(() => done.focus());
    lane([7, 8]);
    await onCount(7);
  });

  it("cards arriving take focus from the drop zone's file input", async () => {
    const { lane } = show([1]);
    lane([]);
    await act(async () => {});
    const zone = screen.getByLabelText(ZONE_NAME);
    act(() => zone.focus());
    expect(document.activeElement).toBe(zone);
    lane([9, 10]);
    await onCount(9);
  });

  it("cards arriving never take focus from a text field the collector is typing in", async () => {
    const { lane } = show([1]);
    lane([]);
    await act(async () => {});
    const notes = document.createElement("input");
    notes.type = "text";
    notes.setAttribute("aria-label", "Notes");
    document.body.append(notes);
    try {
      act(() => notes.focus());
      lane([7, 8]);
      await pastFrames();
      expect(document.activeElement).toBe(notes);
    } finally {
      notes.remove();
    }
  });

  it("cards arriving never take focus from the Defaults panel's Notes or Location", async () => {
    const { lane } = show([1]);
    lane([]);
    await act(async () => {});
    fireEvent.click(defaultsButton());
    for (const label of ["Location", "Notes"]) {
      const field = screen.getByLabelText(label) as HTMLInputElement;
      act(() => field.focus());
      lane([7, 8]);
      await pastFrames();
      expect(document.activeElement).toBe(field);
      lane([]);
      await act(async () => {});
    }
  });

  it("a card joining a lane that already has cards takes no focus", async () => {
    const { lane } = show([1]);
    const done = await screen.findByRole("button", { name: "Done adding photos" });
    act(() => done.focus());
    lane([1, 2]);
    await act(async () => {});
    expect(document.activeElement).toBe(done);
  });

  /** Open card `n`'s drawer from its tile (the `o` key), returning the drawer's dialog. */
  const openDrawer = (n: number) => {
    const yes = screen.getByRole("button", { name: `Save #${n} Player ${n}` });
    yes.focus();
    fireEvent.keyDown(yes, { key: "o" });
    return screen.getByRole("dialog");
  };
  /** Past the frames the drawer's own focus-restore and the landing run in. */
  const pastFrames = async () => {
    for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    await act(async () => new Promise<void>((r) => setTimeout(r, 30)));
  };

  describe("from the card drawer", () => {
    it("scrolls under its title and Close, which stay put", () => {
      show([1]);
      const dialog = openDrawer(1);
      const scroller = dialog.querySelector<HTMLElement>(".overflow-y-auto")!;
      expect(scroller.contains(within(dialog).getByRole("button", { name: "Save this card" }))).toBe(true);
      expect(scroller.contains(within(dialog).getByRole("button", { name: /Set aside/ }))).toBe(true);
      expect(scroller.contains(within(dialog).getByRole("button", { name: "Close" }))).toBe(false);
      expect(scroller.contains(within(dialog).getByRole("heading", { level: 2 }))).toBe(false);
    });

    it.each([
      ["Save this card", /^Save this card$/],
      ["Unpair", /Unpair/],
      ["Set aside", /Set aside/],
    ])("%s on the second of three closes the drawer and lands on the first card's Count", async (_label, name) => {
      show([1, 2, 3]);
      const drawer = openDrawer(2);
      fireEvent.click(within(drawer).getByRole("button", { name }));
      expect(screen.queryByRole("dialog")).toBeNull();
      await pastFrames();
      expect(document.activeElement).toBe(count(1));
    });
  });

  describe("from a tile's buttons", () => {
    it("Save on the second of three lands on the first card's Count", async () => {
      show([1, 2, 3]);
      fireEvent.click(screen.getByRole("button", { name: "Save #2 Player 2" }));
      await onCount(1);
      await pastFrames();
      expect(document.activeElement).toBe(count(1));
    });
  });

  describe("cards arriving on a lane that opened empty", () => {
    const opensEmpty = () => {
      const runId = freshRunId();
      setRun(runId, { images: [] });
      mocks.data.pairs = [];
      mocks.data.matches = [];
      const view = render(<Tab runId={runId} />);
      const lane = (to: number[]) => {
        mocks.data.images = imagesOf(to);
        mocks.data.pairs = pairsOf(to);
        mocks.data.matches = to.map((n) => rowOf(n));
        view.rerender(<Tab runId={runId} />);
      };
      return { lane };
    };

    it("land on the first card's Count when focus is on the page", async () => {
      const { lane } = opensEmpty();
      await act(async () => {});
      (document.activeElement as HTMLElement | null)?.blur();
      lane([1, 2]);
      await onCount(1);
    });

    it("land on the first card's Count when focus is on the Needs you heading", async () => {
      const { lane } = opensEmpty();
      await act(async () => {});
      act(() => heading().focus());
      lane([1, 2]);
      await onCount(1);
    });

    it("land on the first card's Count when focus is on the drop zone, a fresh run's first card", async () => {
      const { lane } = opensEmpty();
      await act(async () => {});
      const zone = screen.getByLabelText(ZONE_NAME);
      act(() => zone.focus());
      lane([1]);
      await onCount(1);
    });

    it("leave focus in a dialog the tab did not open", async () => {
      const { lane } = opensEmpty();
      await act(async () => {});
      const other = document.createElement("div");
      other.setAttribute("role", "dialog");
      const inside = document.createElement("button");
      other.append(inside);
      document.body.append(other);
      try {
        act(() => inside.focus());
        lane([1, 2]);
        await pastFrames();
        expect(document.activeElement).toBe(inside);
      } finally {
        other.remove();
      }
    });
  });
});

describe("RealAddCardsTab set pick settles live (NEO-781)", () => {
  const NEXT = "1989 Topps Base";
  const MATCHED = `Cards are matched in ${NEXT}.`;
  const setVariant = () => mocks.mutation("intakeRuns.setIntakeRunVariant");
  const setButton = () => screen.getByRole("button", { name: /^Set: / });
  const panelOpen = () => screen.queryByRole("button", { name: "Pick it" }) !== null;
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  /** Lets a mutation's answer land (the announcement waits for it, NEO-795). */
  const settle = () => act(async () => {});
  /**
   * An open run on v1 whose remembered drill points at v2, and a pick of v2 made in the open panel
   * (opening alone commits nothing): a live pick starts.
   */
  const openOnNext = () => {
    mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
  };

  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  it("the drill stays subscribed while the panel is closed, so a quick reopen keeps its focus", () => {
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    expect(panelOpen()).toBe(true);
    fireEvent.click(setButton());
    expect(panelOpen()).toBe(false);
    fireEvent.click(setButton());
    expect(panelOpen()).toBe(true);
    // Closed or open, the drill is never switched off.
    expect(mocks.drillEnabled.length).toBeGreaterThan(0);
    expect(mocks.drillEnabled.every((enabled) => enabled === true)).toBe(true);
  });

  it("a checklist pick commits after 800 ms with the panel still open, and the status says so once the server answered", async () => {
    openOnNext();
    wait(799);
    expect(setVariant()).not.toHaveBeenCalled();
    expect(screen.queryByText(MATCHED)).toBeNull();
    wait(1);
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v2" });
    // NEO-795: said only when the pick applied, so not before the answer arrives.
    expect(screen.queryByText(MATCHED)).toBeNull();
    await settle();
    expect(panelOpen()).toBe(true);
    expect(screen.getByText(MATCHED).getAttribute("role")).toBe("status");
  });

  it("backing up to no checklist within 800 ms commits nothing", () => {
    openOnNext();
    wait(500);
    fireEvent.click(screen.getByRole("button", { name: "Back up" }));
    wait(5000);
    expect(setVariant()).not.toHaveBeenCalled();
    expect(screen.queryByText(MATCHED)).toBeNull();
  });

  it("returning to the run's own variant within 800 ms commits nothing", () => {
    openOnNext();
    wait(500);
    mocks.data.nextPick = { variantId: "v1", title: TITLE, name: "Base" };
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    wait(5000);
    expect(setVariant()).not.toHaveBeenCalled();
  });

  it("a drill that moves on restarts the 800 ms and only the last variant commits", () => {
    openOnNext();
    wait(500);
    mocks.data.nextPick = { variantId: "v3", title: "1990 Topps Base", name: "Base" };
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    wait(500);
    expect(setVariant()).not.toHaveBeenCalled();
    wait(300);
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v3" });
  });

  it("opening the panel on the run's own variant commits nothing", () => {
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    wait(5000);
    expect(setVariant()).not.toHaveBeenCalled();
  });

  it("opening on a remembered checklist that differs from the run's variant commits nothing", () => {
    mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    wait(5000);
    expect(setVariant()).not.toHaveBeenCalled();
    expect(screen.queryByText(MATCHED)).toBeNull();
    // Closing it again is no pick either.
    fireEvent.click(setButton());
    expect(setVariant()).not.toHaveBeenCalled();
  });

  it("a live commit mutes the tray's live region while the panel is open", () => {
    setRun(RUN_ID);
    mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
    render(<Tab runId={RUN_ID} />);
    const quiet = () => screen.getByLabelText("Waiting photos").getAttribute("aria-live");
    fireEvent.click(setButton());
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    expect(quiet()).toBe("polite");
    wait(800);
    expect(setVariant()).toHaveBeenCalledTimes(1);
    expect(quiet()).toBe("off");
  });

  it("the status is empty when the panel opens again, and is emptied 5 s after it is said", async () => {
    openOnNext();
    wait(800);
    await settle();
    expect(screen.getByText(MATCHED).getAttribute("role")).toBe("status");
    wait(4999);
    expect(screen.queryByText(MATCHED)).not.toBeNull();
    wait(1);
    expect(screen.queryByText(MATCHED)).toBeNull();
    // Said again, then the panel closes and reopens inside the 5 s: nothing is replayed.
    mocks.data.nextPick = { variantId: "v3", title: "1990 Topps Base", name: "Base" };
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    wait(800);
    await settle();
    expect(screen.queryByText("Cards are matched in 1990 Topps Base.")).not.toBeNull();
    fireEvent.click(setButton());
    fireEvent.click(setButton());
    expect(screen.queryByText(/^Cards are matched in/)).toBeNull();
  });

  it("the Use button shows only with a checklist, and names its full title", () => {
    openOnNext();
    expect(screen.getByRole("button", { name: `Use ${NEXT}` })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back up" }));
    expect(screen.queryByRole("button", { name: /^Use \d{4} / })).toBeNull();
  });

  it("while the drill sits above a variant, the panel says what the run is still matching in", () => {
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back up" }));
    expect(screen.getByText(`Still matching in ${TITLE}.`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use \d{4} / })).toBeNull();
    // Back on a variant: the line goes.
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
  });

  it("a run with no set yet says nothing while the drill sits above a variant", () => {
    setRun(RUN_ID, { homeKind: "box", variantId: null });
    mocks.data.checklistOn = false;
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
  });

  it("Use commits at once and folds the panel", () => {
    openOnNext();
    fireEvent.click(screen.getByRole("button", { name: `Use ${NEXT}` }));
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v2" });
    expect(panelOpen()).toBe(false);
    wait(5000);
    expect(setVariant()).toHaveBeenCalledTimes(1);
  });

  it("Enter on an empty box with a checklist commits at once and folds", () => {
    openOnNext();
    fireEvent.click(screen.getByRole("button", { name: "Enter on empty" }));
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v2" });
    expect(panelOpen()).toBe(false);
  });

  it("Enter on an empty box with no checklist does nothing", () => {
    openOnNext();
    fireEvent.click(screen.getByRole("button", { name: "Back up" }));
    fireEvent.click(screen.getByRole("button", { name: "Enter on empty" }));
    wait(5000);
    expect(setVariant()).not.toHaveBeenCalled();
    expect(panelOpen()).toBe(true);
  });

  it("a leaf pick commits and folds the panel", () => {
    openOnNext();
    fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v2" });
    expect(panelOpen()).toBe(false);
  });

  it("closing with the Set button flushes the pending pick", () => {
    openOnNext();
    wait(300);
    fireEvent.click(setButton());
    expect(setVariant()).toHaveBeenCalledExactlyOnceWith({ runId: RUN_ID, variantId: "v2" });
    expect(panelOpen()).toBe(false);
  });

  it("closing with the Set button after a backed-up drill commits nothing", () => {
    openOnNext();
    fireEvent.click(screen.getByRole("button", { name: "Back up" }));
    fireEvent.click(setButton());
    expect(setVariant()).not.toHaveBeenCalled();
  });

  describe("the price note shows on the fold, not on the live commit; Defaults is never opened by a pick", () => {
    const openNew = () => {
      newRunIntoBox(HELD);
      fireEvent.click(setButton());
      mocks.data.nextPick = mocks.data.pick;
      fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    };

    it("a live commit leaves the note unfocused until the panel folds, and Defaults stays shut throughout", async () => {
      // A missing condition as well: a missing price alone takes no focus (NEO-975).
      mocks.data.usualCondition = undefined;
      openNew();
      wait(800);
      await act(async () => {});
      expect(panelOpen()).toBe(true);
      expect(noMinPrice()).toBeNull();
      await act(async () => {
        fireEvent.click(setButton());
      });
      await frames();
      expect(noMinPrice()).toBeNull();
      expect(document.activeElement).toBe(conditionFix());
    });

    it("a fold that changed nothing does not open Defaults", async () => {
      openNew();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
      });
      await frames();
      expect(noMinPrice()).toBeNull();
      // Same variant again: the drill is on the set's own variant, so closing changes nothing.
      fireEvent.click(setButton());
      wait(5000);
      await act(async () => {
        fireEvent.click(setButton());
      });
      await frames();
      expect(noMinPrice()).toBeNull();
    });

    it("a fold says nothing: the status is empty when the panel opens again", async () => {
      openNew();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: `Use ${TITLE}` }));
      });
      await frames();
      fireEvent.click(setButton());
      expect(screen.queryByText(/^Cards are matched in/)).toBeNull();
    });

    it("a live commit on a new run says it too", async () => {
      openNew();
      wait(800);
      await settle();
      expect(screen.getByText("Cards are matched in 1988 Topps Base.")).toBeTruthy();
    });
  });
});

describe("RealAddCardsTab asks before a set change re-matches matched scans (NEO-795)", () => {
  const NEXT = "1989 Topps Base";
  const setVariant = () => mocks.mutation("intakeRuns.setIntakeRunVariant");
  const setButton = () => screen.getByRole("button", { name: /^Set: / });
  const panelOpen = () => screen.queryByRole("button", { name: "Pick it" }) !== null;
  const dialog = () => screen.queryByRole("dialog", { name: `Switch to ${NEXT}?` });
  const settle = () => act(async () => {});

  /** An open run on v1; the server holds the pick back because `count` scans are matched, unsaved. */
  const open = (count: number | null) => {
    mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
    setVariant().mockResolvedValue(count === null ? null : { choose: count });
    setRun(RUN_ID);
    render(<Tab runId={RUN_ID} />);
    fireEvent.click(setButton());
  };
  /** The pick as a live commit, the panel still open. */
  const pickLive = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Drill to the next" }));
    await act(async () => void vi.advanceTimersByTime(800));
    await settle();
  };
  const foldPanel = async () => {
    await act(async () => {
      fireEvent.click(setButton());
    });
    await settle();
  };

  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  it("a held-back live pick shows the question only after the Set panel folds", async () => {
    open(3);
    await pickLive();
    expect(setVariant()).toHaveBeenCalledTimes(1);
    expect(panelOpen()).toBe(true);
    expect(dialog()).toBeNull();
    await foldPanel();
    expect(dialog()).not.toBeNull();
    expect(screen.getByText("3 cards matched in 1988 Topps Base aren't saved yet.")).toBeTruthy();
  });

  it("a leaf pick that folds the panel shows the question at once", async () => {
    open(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
    });
    await settle();
    expect(dialog()).not.toBeNull();
    expect(screen.getByText("1 card matched in 1988 Topps Base isn't saved yet.")).toBeTruthy();
  });

  it("a held-back pick does not announce that cards are matched in the new set", async () => {
    open(2);
    await pickLive();
    expect(screen.queryByText(`Cards are matched in ${NEXT}.`)).toBeNull();
  });

  it("an answer of null asks nothing", async () => {
    open(null);
    await pickLive();
    await foldPanel();
    expect(dialog()).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Cancel makes no second mutation call, keeps the old set and returns focus to the Set button", async () => {
    open(2);
    await pickLive();
    await foldPanel();
    fireEvent.click(within(dialog()!).getByRole("button", { name: "Cancel" }));
    await frames();
    expect(dialog()).toBeNull();
    expect(setVariant()).toHaveBeenCalledTimes(1);
    expect(setButton().textContent).toContain(TITLE);
    expect(document.activeElement).toBe(setButton());
  });

  it("Cancel says the run stays in its set", async () => {
    open(2);
    await pickLive();
    await foldPanel();
    fireEvent.click(within(dialog()!).getByRole("button", { name: "Cancel" }));
    await frames();
    expect(statusTexts()).toContain(`Staying in ${TITLE}.`);
  });

  it("the Set panel opening again over a question that was showing cancels it, and it does not come back", async () => {
    open(2);
    await pickLive();
    await foldPanel();
    expect(dialog()).not.toBeNull();
    await act(async () => {
      fireEvent.click(setButton());
    });
    await settle();
    expect(dialog()).toBeNull();
    expect(panelOpen()).toBe(true);
    expect(statusTexts()).toContain(`Staying in ${TITLE}.`);
    await foldPanel();
    expect(dialog()).toBeNull();
    expect(setVariant()).toHaveBeenCalledTimes(1);
    expect(setButton().textContent).toContain(TITLE);
  });

  it("Cancel on a set change held at the handover puts the setup back on the set the run started with", async () => {
    mocks.realZone.current = true;
    armSend();
    const view = newRunIntoBox(PRICED);
    await dropOnZone([photoOf("a.jpg")]);
    await pickSet();
    await act(async () => {});
    mocks.data.run = undefined;
    view.rerender(<NewRun />);
    mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
    await pickSet();
    expect(setButton().textContent).toContain(NEXT);
    setVariant().mockResolvedValue({ choose: 2 });
    setRun(RUN_ID, { homeKind: "box" });
    Object.assign(mocks.data.run as object, { jobId: "j1", variantId: "v1", variantName: TITLE });
    view.rerender(<NewRun />);
    await act(async () => {});
    expect(dialog()).not.toBeNull();
    fireEvent.click(within(dialog()!).getByRole("button", { name: "Cancel" }));
    await frames();
    expect(dialog()).toBeNull();
    // The next New run starts from the setup: it is back on the run's own set.
    mocks.data.run = undefined;
    view.rerender(<NewRun />);
    await act(async () => {});
    expect(setButton().textContent).toContain(TITLE);
  });

  it("Keep my matches sends matched keep with the pick", async () => {
    open(2);
    await pickLive();
    await foldPanel();
    setVariant().mockResolvedValue(null);
    await act(async () => {
      fireEvent.click(within(dialog()!).getByRole("button", { name: "Keep my matches" }));
    });
    expect(setVariant()).toHaveBeenCalledTimes(2);
    expect(setVariant()).toHaveBeenLastCalledWith({ runId: RUN_ID, variantId: "v2", matched: "keep" });
    expect(dialog()).toBeNull();
  });

  it("Match them again sends matched again with the pick", async () => {
    open(2);
    await pickLive();
    await foldPanel();
    setVariant().mockResolvedValue(null);
    await act(async () => {
      fireEvent.click(within(dialog()!).getByRole("button", { name: "Match them again" }));
    });
    expect(setVariant()).toHaveBeenLastCalledWith({ runId: RUN_ID, variantId: "v2", matched: "again" });
    expect(dialog()).toBeNull();
  });

  describe("the question follows the latest pick", () => {
    const drillTo = async (variantId: string, title: string) => {
      mocks.data.nextPick = { variantId, title, name: "Base" };
      await pickLive();
    };

    it("a held-back pick, then a drill back to the run's own set: nothing is asked when the panel folds", async () => {
      open(3);
      await pickLive();
      await drillTo("v1", TITLE);
      expect(setVariant()).toHaveBeenCalledTimes(1);
      await foldPanel();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(setButton().textContent).toContain(TITLE);
    });

    it("a held-back pick, then Pick it on the run's own set: nothing is asked", async () => {
      open(3);
      await pickLive();
      await drillTo("v1", TITLE);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Pick it" }));
      });
      await settle();
      expect(setVariant()).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("a pick the server applied, then a drill back to the run's own set: the fold still shows the new set's price note", async () => {
      mocks.data.side = "inventory";
      mocks.data.gate = HELD;
      mocks.data.pick = { variantId: "v2", title: NEXT, name: "Base" };
      setVariant().mockResolvedValue(null);
      setRun(RUN_ID, { homeKind: "box" });
      const view = render(<Tab runId={RUN_ID} />);
      fireEvent.click(setButton());
      await pickLive();
      expect(setVariant()).toHaveBeenCalledTimes(1);
      await drillTo("v1", TITLE);
      await foldPanel();
      expect(screen.queryByRole("dialog")).toBeNull();
      // The server applied the pick: the run now has the new set, and its note shows with the choices.
      Object.assign(mocks.data.run as object, { variantId: "v2", variantName: NEXT });
      mocks.data.run = { ...(mocks.data.run as object) };
      view.rerender(<Tab runId={RUN_ID} />);
      await frames();
      expect(screen.getByRole("button", { name: `Set the common price for ${NEXT} to 18¢` })).toBeTruthy();
    });

    it("a held-back pick, then another held-back pick: the question names the latest", async () => {
      open(3);
      await pickLive();
      await drillTo("v3", "1990 Topps Base");
      expect(setVariant()).toHaveBeenCalledTimes(2);
      await foldPanel();
      expect(screen.queryByRole("dialog", { name: `Switch to ${NEXT}?` })).toBeNull();
      expect(screen.getByRole("dialog", { name: "Switch to 1990 Topps Base?" })).toBeTruthy();
      expect(screen.getByText("3 cards matched in 1988 Topps Base aren't saved yet.")).toBeTruthy();
    });
  });
});

describe("NEO-925: a card names the smart binders it fits, and files there in one tap", () => {
  const FITS_READ = "binderRules.smartBindersFor";
  const save = () => mocks.mutation("intakeRuns.saveIntakeMatch");
  const card = (n: number) => ({ _id: `card${n}`, cardNumber: String(n), cardName: `Player ${n}` });
  const label = (n: number) => `#${n} Player ${n}`;
  const rowOf = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: `match${n}`,
    pairId: `pair${n}`,
    frontIndex: n * 2,
    backIndex: n * 2 + 1,
    cardId: `card${n}`,
    card: card(n),
    candidates: [],
    variations: [],
    band: "matched",
    bulkGroup: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: true,
    ...extra,
  });
  const smart = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind: "binder",
    name,
    smartRule: { combine: "all", terms: [] },
    count: null,
    ...extra,
  });
  const fitsAnswer = (byCard: Record<string, { id: string; name: string; secondary?: true }[]>) =>
    Object.entries(byCard).map(([cardId, binders]) => ({ cardId, binders }));
  /** A run with cards `ns` waiting, and the shelf's smart binders. */
  const show = (ns: number[], rows: (n: number) => Record<string, unknown> = (n) => rowOf(n), homeKind: "binder" | "box" = "binder") => {
    const runId = freshRunId();
    setRun(runId, { images: ns.flatMap((n) => [photo(n * 2), photo(n * 2 + 1)]), homeKind });
    mocks.data.pairs = ns.map((n) => ({ frontIndex: n * 2, backIndex: n * 2 + 1 }));
    mocks.data.matches = ns.map(rows);
    const view = render(<Tab runId={runId} />);
    return { runId, ...view, rerender: () => view.rerender(<Tab runId={runId} />) };
  };
  const fileButton = (n: number, binder: string) => screen.findByRole("button", { name: `Fits: ${binder}, file ${label(n)} here` });

  beforeEach(() => {
    mocks.data.containers = [smart("b1", "Rookies"), smart("b2", "Dolphins"), { id: "home1", kind: "binder", name: "Binder", count: null }];
  });

  it("asks once for every open card, naming the run's home to leave out, and shows one button per binder", async () => {
    mocks.oneOff.mockResolvedValue(
      fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }, { id: "b2", name: "Dolphins" }], card2: [] }),
    );
    show([1, 2]);
    const rookies = await fileButton(1, "Rookies");
    expect(rookies.textContent).toBe("Fits: Rookies");
    expect((await fileButton(1, "Dolphins")).textContent).toBe("Fits: Dolphins");
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
    expect(mocks.oneOff).toHaveBeenCalledWith(FITS_READ, { cardIds: ["card1", "card2"], exceptHomeId: "home1" });
    // A card that fits nothing shows nothing.
    expect(screen.queryByRole("button", { name: new RegExp(`^Fits: .*, file ${label(2)} here$`) })).toBeNull();
  });

  it("asks nothing when the shelf has no smart binder but the run's home, or while signed out", async () => {
    mocks.data.containers = [{ id: "home1", kind: "binder", name: "Binder", count: null, smartRule: { combine: "all", terms: [] } }];
    show([1]);
    await act(async () => {});
    expect(mocks.oneOff).not.toHaveBeenCalled();
    cleanup();
    mocks.data.containers = [smart("b1", "Rookies")];
    mocks.oneOffReady.current = false;
    show([1]);
    await act(async () => {});
    expect(mocks.oneOff).not.toHaveBeenCalled();
  });

  it("never asks about a card with nothing picked, a saved card or one set aside", async () => {
    show([1, 2, 3, 4], (n) =>
      n === 1
        ? rowOf(1, { cardId: undefined, card: undefined, band: "none", reason: "noMatch", confidence: 0 })
        : n === 2
          ? rowOf(2, { savedAt: 5, savedCopyId: "copy2", savedQuantity: 1 })
          : n === 3
            ? rowOf(3, { setAside: true })
            : rowOf(4),
    );
    await waitFor(() => expect(mocks.oneOff).toHaveBeenCalledWith(FITS_READ, { cardIds: ["card4"], exceptHomeId: "home1" }));
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
  });

  it("asks a new card when it arrives, and never again for one already answered", async () => {
    mocks.oneOff.mockImplementation((_ref: string, args: { cardIds: string[] }) =>
      Promise.resolve(args.cardIds.map((cardId) => ({ cardId, binders: [{ id: "b1", name: "Rookies" }] }))),
    );
    const view = show([1]);
    await fileButton(1, "Rookies");
    mocks.data.images = [photo(2), photo(3), photo(4), photo(5)];
    mocks.data.pairs = [1, 2].map((n) => ({ frontIndex: n * 2, backIndex: n * 2 + 1 }));
    mocks.data.matches = [rowOf(1), rowOf(2)];
    view.rerender();
    await fileButton(2, "Rookies");
    expect(mocks.oneOff.mock.calls.map((c) => (c[1] as { cardIds: string[] }).cardIds)).toEqual([["card1"], ["card2"]]);
  });

  it("a tap sends Save's count, that binder and, on a box run, the card's own price for the copies the box takes (NEO-975)", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    mocks.data.common = { v1: 0.25 };
    const { runId } = show([1], (n) => rowOf(n, { haveHere: 2, minPriceCents: 300 }), "box");
    fireEvent.click(await fileButton(1, "Rookies"));
    // The server keeps it off the binder's copy.
    await waitFor(() =>
      expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, homeId: "b1", details: { minPriceCents: 300 } }),
    );
  });

  it("a typed count rides along, as it does on Save", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    const { runId } = show([1]);
    const qty = document.querySelector<HTMLInputElement>('[data-intake-qty="pair1"]')!;
    fireEvent.change(qty, { target: { value: "3" } });
    fireEvent.blur(qty);
    fireEvent.click(await fileButton(1, "Rookies"));
    await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 3, homeId: "b1" }));
  });

  it("NEO-974: a tap the box's share is refused for asks for the common price, as Save does, and saves nothing again", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    mocks.data.cards = {
      card1: { _id: "card1", set: { season: "1989", name: "Topps" }, variant: { id: "v9", kind: "base", name: "Base" } },
    };
    mocks.data.common = {};
    const line = "Set a common price for this checklist, or price this card, first.";
    // After the click's landing frame, as a server's refusal comes back.
    save().mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(Object.assign(new Error(line), { data: { code: "COMMON_PRICE_NEEDED", message: line } })), 50),
        ),
    );
    const { runId } = show([1], (n) => rowOf(n), "box");
    const qty = document.querySelector<HTMLInputElement>('[data-intake-qty="pair1"]')!;
    fireEvent.change(qty, { target: { value: "3" } });
    fireEvent.blur(qty);
    fireEvent.click(await fileButton(1, "Rookies"));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(line));
    expect(
      await screen.findByText(
        `Price tag first! ${label(1)} is in 1989 Topps Base, which has no common price yet. Set one, or price this card, then save it again.`,
      ),
    ).toBeTruthy();
    const note = screen.getByRole("group", { name: `Price tag first, ${label(1)}` });
    await waitFor(() => expect(note.contains(document.activeElement)).toBe(true));
    expect(save()).toHaveBeenCalledTimes(1);
    expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 3, homeId: "b1" });
  });

  it("NEO-974: a split save's line names both homes, the binder first", async () => {
    const split = (n: number, extra: Record<string, unknown>) =>
      rowOf(n, { savedAt: n, savedCopyId: `copy${n}`, savedQuantity: 1, savedRestCopyId: `rest${n}`, savedRestQuantity: 2, ...extra });
    show([1, 2, 3], (n) =>
      n === 1
        ? split(1, { savedHomeId: "b1", savedHomeName: "Rookies", savedRestHomeName: "For sale" })
        : n === 2
          ? split(2, { savedHomeId: "gone", savedRestHomeName: "For sale" })
          : split(3, { savedHomeId: "b1", savedHomeName: "Rookies" }),
    );
    expect(screen.getByText("Saved +1 to Rookies, +2 to For sale")).toBeTruthy();
    // A home since deleted goes unnamed.
    expect(screen.getByText("Saved +1, +2 to For sale")).toBeTruthy();
    expect(screen.getByText("Saved +1 to Rookies, +2")).toBeTruthy();
  });

  const splitSave = (n: number) =>
    rowOf(n, {
      savedAt: n,
      savedCopyId: `copy${n}`,
      savedQuantity: 1,
      savedHomeId: "b1",
      savedHomeName: "Rookies",
      savedRestCopyId: `rest${n}`,
      savedRestQuantity: 2,
      savedRestHomeName: "For sale",
    });
  const heard = () => statusTexts().map((text) => text.trim());

  it("NEO-974: says a card went to two homes when it saves, once per card", async () => {
    const view = show([1, 2, 3]);
    const said = `${label(1)}: Saved +1 to Rookies, +2 to For sale`;
    expect(heard()).not.toContain(said);
    mocks.data.matches = [splitSave(1), rowOf(2), rowOf(3)];
    view.rerender();
    await waitFor(() => expect(heard()).toContain(said));
    // A save into one home says nothing: the line still holds the last split.
    mocks.data.matches = [splitSave(1), rowOf(2, { savedAt: 2, savedCopyId: "copy2", savedQuantity: 3 }), rowOf(3)];
    view.rerender();
    await act(async () => {});
    expect(heard()).toContain(said);
    expect(heard().join(" ")).not.toContain(`${label(2)}: Saved`);
    mocks.data.matches = [splitSave(1), rowOf(2, { savedAt: 2, savedCopyId: "copy2", savedQuantity: 3 }), splitSave(3)];
    view.rerender();
    await waitFor(() => expect(heard()).toContain(`${label(3)}: Saved +1 to Rookies, +2 to For sale`));
  });

  it("NEO-974: cards already saved when the run is opened say nothing", async () => {
    const view = show([1], () => splitSave(1));
    await act(async () => {});
    mocks.data.matches = [splitSave(1)];
    view.rerender();
    await act(async () => {});
    expect(heard().join(" ")).not.toContain(`${label(1)}: Saved`);
  });

  it("follows Save: held while the card can't be saved, saying why", async () => {
    mocks.oneOff.mockImplementation(async (ref: string) =>
      ref === FITS_READ ? fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }) : [],
    );
    const { rerender } = show([1], (n) => rowOf(n));
    // A wide pick's card, described once and then loading again: kept, and not saveable.
    mocks.data.run = { ...(mocks.data.run as object), variantId: undefined, scope: { kind: "any" } };
    mocks.data.matches = [rowOf(1, { checkState: "done", versionBand: "matched" })];
    rerender();
    await fileButton(1, "Rookies");
    mocks.data.unread.add("card9");
    mocks.data.matches = [rowOf(1, { checkState: "done", versionBand: "matched", candidates: [card(9)] })];
    rerender();
    const button = await fileButton(1, "Rookies");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const why = document.getElementById(button.getAttribute("aria-describedby")!.split(" ")[0]);
    expect(why?.textContent).toBe("Still loading this card.");
    fireEvent.click(button);
    expect(notify).toHaveBeenCalledWith("Still loading this card.");
    expect(save()).not.toHaveBeenCalled();
  });

  it("a cameo fit wears the Cameo tag, heard as the button's description", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b2", name: "Dolphins", secondary: true }] }));
    show([1]);
    const button = await fileButton(1, "Dolphins");
    expect(within(button).getByText("Cameo")).toBeTruthy();
    const described = button.getAttribute("aria-describedby")!;
    expect(document.getElementById(described)?.textContent).toContain("a cameo card");
  });

  it("a saved copy asks again: a second copy still waiting keeps its buttons until the new answer lands", async () => {
    let release = () => {};
    mocks.oneOff
      .mockImplementationOnce(() => Promise.resolve(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] })))
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(fitsAnswer({ card1: [] })))));
    // Two tiles of one card, as after "Different Cards".
    const { runId } = show([1, 2], (n) => rowOf(n, { cardId: "card1", card: card(1), repeatIsSecondCopy: true }));
    // NEO-1073: each says which card it is.
    const name = new RegExp(`^Fits: Rookies, file ${label(1)}, card \\d of 2 here$`);
    const buttons = await screen.findAllByRole("button", { name });
    expect(buttons).toHaveLength(2);
    await act(async () => {
      fireEvent.click(buttons[0]);
    });
    expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, homeId: "b1" });
    await waitFor(() => expect(mocks.oneOff).toHaveBeenCalledTimes(2));
    // Mid-read the buttons stay mounted (never unmount under focus); the mock's rows never save.
    expect(screen.getAllByRole("button", { name })).toHaveLength(2);
    await act(async () => release());
    await waitFor(() => expect(screen.queryAllByRole("button", { name })).toHaveLength(0));
  });

  it("a refused save keeps the answer and asks nothing again", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    save().mockRejectedValueOnce(new Error("That binder isn't in your collection."));
    show([1]);
    const button = await fileButton(1, "Rookies");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(notify).toHaveBeenCalledWith("That binder isn't in your collection.");
    expect(screen.getByRole("button", { name: `Fits: Rookies, file ${label(1)} here` })).toBeTruthy();
    expect(mocks.oneOff).toHaveBeenCalledTimes(1);
  });

  it("the drawer offers the same buttons; a tap saves there and closes it", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    const { runId } = show([1]);
    await fileButton(1, "Rookies");
    fireEvent.click(screen.getByRole("button", { name: `Review ${label(1)}` }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: `Fits: Rookies, file ${label(1)} here` }));
    await waitFor(() => expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, homeId: "b1" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a card filed elsewhere says where on its one Saved line; one saved into the run's home says nothing more", async () => {
    show([1, 2], (n) =>
      rowOf(n, { savedAt: n, savedCopyId: `copy${n}`, savedQuantity: 1, ...(n === 1 ? { savedHomeId: "b1", savedHomeName: "Rookies" } : {}) }),
    );
    expect(screen.getByText("Saved +1 to Rookies")).toBeTruthy();
    expect(screen.getAllByText(/^Saved \+\d+ to /)).toHaveLength(1);
    expect(screen.getAllByText("Saved +1", { exact: true })).toHaveLength(1);
    expect(screen.queryByText(/^Saved to /)).toBeNull();
  });

  it("says it is checking while the answer is out, and nothing once an empty answer lands", async () => {
    let release = (_a: unknown) => {};
    mocks.oneOff.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    show([1]);
    const tile = screen.getByRole("article", { name: label(1) });
    await waitFor(() => expect(within(tile).getByText("Checking your binders…")).toBeTruthy());
    // Plain text in place, never a live region read out once per card.
    expect(within(tile).getByText("Checking your binders…").closest("[aria-live],[role=status]")).toBeNull();
    await act(async () => release(fitsAnswer({ card1: [] })));
    expect(within(tile).queryByText("Checking your binders…")).toBeNull();
    expect(within(tile).queryByRole("button", { name: /^Fits: / })).toBeNull();
  });

  it("the checking line gives way to the buttons, and says nothing when the shelf has no other smart binder", async () => {
    let release = (_a: unknown) => {};
    mocks.oneOff.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    show([1]);
    await screen.findByText("Checking your binders…");
    await act(async () => release(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] })));
    expect(await fileButton(1, "Rookies")).toBeTruthy();
    expect(screen.queryByText("Checking your binders…")).toBeNull();
    cleanup();
    mocks.data.containers = [{ id: "home1", kind: "binder", name: "Binder", count: null }];
    show([1]);
    await act(async () => {});
    expect(screen.queryByText("Checking your binders…")).toBeNull();
  });

  it("a failed read stops saying it is checking", async () => {
    mocks.oneOff.mockRejectedValue(new Error("offline"));
    show([1]);
    await waitFor(() => expect(mocks.oneOff).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Checking your binders…")).toBeNull());
  });

  it("on a box run the card's Price is on Save's row (NEO-1098), and the Fits row sits under both", async () => {
    mocks.oneOff.mockResolvedValue(fitsAnswer({ card1: [{ id: "b1", name: "Rookies" }] }));
    mocks.data.common = { v1: 0.25 };
    show([1], (n) => rowOf(n), "box");
    const fits = await fileButton(1, "Rookies");
    const tile = screen.getByRole("article", { name: label(1) });
    const saveButton = within(tile).getByRole("button", { name: `Save ${label(1)}` });
    const price = within(tile).getByRole("textbox", { name: `Price, ${label(1)}` });
    const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    // Read and tabbed in the order drawn: Save, the price beside it, then the Fits row.
    expect(follows(saveButton, price)).toBe(true);
    expect(follows(price, fits)).toBe(true);
    expect(saveButton.parentElement!.contains(price)).toBe(true);
    expect(saveButton.parentElement!.contains(fits)).toBe(false);
  });

  it("passes axe in light and dark with several binders, a cameo and a held card", async () => {
    mocks.oneOff.mockResolvedValue(
      fitsAnswer({
        card1: [{ id: "b1", name: "Rookies" }, { id: "b2", name: "Dolphins", secondary: true }],
        card2: [{ id: "b1", name: "Rookies" }],
      }),
    );
    const { container, rerender } = show([1, 2]);
    await fileButton(2, "Rookies");
    await expectAccessibleInBothModes(container, { label: "Intake, Fits buttons", rerender });
  });
});

describe("RealAddCardsTab on the Add Cards page (NEO-931)", () => {
  const onSide = vi.fn();
  const SHELF = [
    { id: "main", name: "Main", kind: "binder" as const },
    { id: "rainbow", name: "Rainbows", kind: "binder" as const },
    { id: "unsorted", name: "Unsorted", kind: "box" as const },
    { id: "show", name: "Show box", kind: "box" as const },
  ];
  const PICK_LINE = "Pick a binder or box first: the cards need somewhere to go.";

  const nav: { back: () => void; go: (to: string) => void } = { back: () => {}, go: () => {} };
  function Nav() {
    const navigate = useNavigate();
    useEffect(() => {
      nav.back = () => void navigate(-1);
      nav.go = (to) => void navigate(to);
    }, [navigate]);
    return null;
  }
  function Page({ initial = "/add-cards" }: { initial?: string }) {
    return (
      <MemoryRouter initialEntries={[initial]}>
        <PageApiContext.Provider value={pageApi}>
          <Nav />
          <RealAddCardsTab anyHome onSide={onSide} selectedCardId={null} />
          <Address />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
  }
  const picker = () => screen.getByRole("combobox", { name: "Put them in" }) as HTMLSelectElement;
  const pickHome = async (id: string) => {
    await act(async () => {
      fireEvent.change(picker(), { target: { value: id } });
    });
    await frames();
  };
  const optionsIn = (group: string) =>
    Array.from(within(picker()).getByRole("group", { name: group }).querySelectorAll("option")).map((o) => o.textContent);
  const checklist = () => screen.queryByRole("region", { name: "Checklist stand-in" });
  const statusLine = () => screen.getByRole("status", { name: "Add cards status" }).textContent;

  beforeEach(() => {
    onSide.mockClear();
    mocks.realZone.current = true;
    mocks.data.sided = true;
    mocks.data.run = null;
    mocks.data.job = null;
    mocks.data.homes = [...SHELF];
    mocks.data.gate = BINDER;
    mocks.data.gateByHome = { show: HELD, unsorted: PRICED };
    armSend();
  });

  it("starts with nothing picked: Main and Unsorted are offered, grouped, and no price or checklist shows", async () => {
    render(<Page />);
    expect(picker().value).toBe("");
    expect(picker().selectedOptions[0].textContent).toBe("Pick a binder or box");
    expect(picker().selectedOptions[0].disabled).toBe(true);
    expect(optionsIn("Binders")).toEqual(["Main", "Rainbows"]);
    expect(optionsIn("Boxes")).toEqual(["Unsorted", "Show box"]);
    await pickSet();
    expect(picker().value).toBe("");
    expect(checklist()).toBeNull();
    fireEvent.click(defaultsButton());
    expect(noMinPrice()).toBeNull();
  });

  it("a box run on this page offers the smart binders a card fits, and a tap files it there with no price (NEO-925)", async () => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(2), photo(3)], homeKind: "box" });
    mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
    mocks.data.matches = [
      {
        _id: "match1",
        pairId: "pair1",
        frontIndex: 2,
        backIndex: 3,
        cardId: "card1",
        card: { _id: "card1", cardNumber: "1", cardName: "Player 1" },
        candidates: [],
        variations: [],
        band: "matched",
        reason: "numberAndPlayer",
        confidence: 97,
        haveHere: 0,
      },
    ];
    mocks.data.common = { v1: 0.25 };
    mocks.data.containers = [
      { id: "rookies", kind: "binder", name: "Rookies", smartRule: { combine: "all", terms: [] }, count: null },
      { id: "home1", kind: "box", name: "For sale", count: null },
    ];
    mocks.oneOff.mockResolvedValue([{ cardId: "card1", binders: [{ id: "rookies", name: "Rookies" }] }]);
    render(<Page initial={`/add-cards?run=${runId}`} />);
    fireEvent.click(await screen.findByRole("button", { name: "Fits: Rookies, file #1 Player 1 here" }));
    await act(async () => {});
    expect(mocks.oneOff).toHaveBeenCalledWith("binderRules.smartBindersFor", { cardIds: ["card1"], exceptHomeId: "home1" });
    const save = mocks.mutation("intakeRuns.saveIntakeMatch");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ runId, pairId: "pair1", quantity: 1, homeId: "rookies" });
  });

  it("refuses a drop with no home, and holds the scanner code", async () => {
    render(<Page />);
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    await frames();
    expect(statusLine()).toBe(PICK_LINE);
    expect(readHeld(heldIntakeKey("u1", "any")).files).toEqual([]);
    expect(screen.queryByText(/waiting/)).toBeNull();
    const scanner = screen.getByRole("button", { name: "Use a scanner" });
    expect(scanner.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Pick a binder or box first, then get a code.")).toBeTruthy();
    expect(startStream()).not.toHaveBeenCalled();
    expect(createRun()).not.toHaveBeenCalled();
    // The pick answers the line.
    await pickHome("main");
    expect(statusLine()).toBe("");
  });

  it("refuses a drop while the shelf is still loading, when nothing is picked", async () => {
    mocks.data.containers = undefined;
    mocks.data.homes = [];
    render(<Page />);
    await dropOnZone([photoOf("a.jpg")]);
    expect(readHeld(heldIntakeKey("u1", "any")).files).toEqual([]);
    await frames();
    expect(statusLine()).toBe(PICK_LINE);
  });

  it("switching binder to box keeps the held photos, the set and the screen; only the box asks for a price", async () => {
    // No usual condition: the listed box holds for one, a binder holds for nothing.
    mocks.data.usualCondition = undefined;
    render(<Page />);
    await pickHome("main");
    await dropOnZone([photoOf("a.jpg")]);
    // No set yet: the photos wait.
    expect(screen.getByText("1 photo waiting. Pick a set and they're off.")).toBeTruthy();
    const input = zone();
    await pickHome("show");
    expect(zone()).toBe(input);
    expect(readHeld(heldIntakeKey("u1", "any")).files).toHaveLength(1);
    await pickSet();
    expect(screen.getByText("1 photo waiting on a condition.")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Price and condition first" })).toBeTruthy();
    expect(defaultsButton()).toBeTruthy();
    expect(checklist()?.getAttribute("data-home")).toBe("show");
    expect(onSide).toHaveBeenLastCalledWith("inventory");
    expect(createRun()).not.toHaveBeenCalled();

    // Back to a binder: the set is still picked, no price is asked, and the pile goes.
    await pickHome("rainbow");
    expect(screen.queryByRole("group", { name: "Price and condition first" })).toBeNull();
    expect(onSide).toHaveBeenLastCalledWith("collection");
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ homeId: "rainbow", variantId: "v1" });
  });

  it("a box's Default Price for Run never reaches a run into a binder, at its start or once it loads", async () => {
    const view = render(<Page />);
    await pickHome("show");
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await pickHome("main");
    expect(noMinPrice()).toBeNull();
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    const sent = createRun().mock.calls[0][0].defaults;
    expect(sent.minPriceCents).toBeUndefined();
    // The run loads with what it was sent: the setup's leftover is not written across.
    setRun(RUN_ID, { homeKind: "binder" });
    Object.assign(mocks.data.run as object, { homeId: "main", defaults: sent });
    view.rerender(<Page />);
    await act(async () => {});
    expect(mocks.mutation("intakeRuns.setIntakeRunDefaults")).not.toHaveBeenCalled();
  });

  it("a box's Default Price for Run rides on a run into a box", async () => {
    render(<Page />);
    await pickHome("unsorted");
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBe(150);
  });

  it("a picked home that is deleted reads as unpicked, and tray photos wait for the next pick", async () => {
    const view = render(<Page />);
    await pickHome("main");
    await dropOnZone([photoOf("a.jpg")]);
    mocks.data.homes = SHELF.filter((h) => h.id !== "main");
    view.rerender(<Page />);
    await act(async () => {});
    expect(picker().value).toBe("");
    expect(screen.getByText("1 photo waiting. Pick a binder or box and they're off.")).toBeTruthy();
    expect(checklist()).toBeNull();
    expect(createRun()).not.toHaveBeenCalled();
  });

  it.each([
    ["binder", ["Binders"], "collection"],
    ["box", ["Boxes"], "inventory"],
  ] as const)("an open %s run lists only its own kind and sets the side", async (homeKind, groups, side) => {
    setRun(RUN_ID, { homeKind });
    Object.assign(mocks.data.run as object, { homeId: homeKind === "box" ? "show" : "rainbow" });
    render(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await act(async () => {});
    expect(Array.from(picker().querySelectorAll("optgroup")).map((g) => g.label)).toEqual(groups);
    expect(picker().value).toBe(homeKind === "box" ? "show" : "rainbow");
    expect(checklist()?.getAttribute("data-home")).toBe(picker().value);
    expect(onSide).toHaveBeenLastCalledWith(side);
  });

  it("New run off a linked run leaves the picker empty", async () => {
    setRun(RUN_ID, { homeKind: "box" });
    Object.assign(mocks.data.run as object, { homeId: "show" });
    const view = render(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "New run" }));
    mocks.data.run = null;
    mocks.data.job = null;
    view.rerender(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await act(async () => {});
    expect(addressNow()).toBe("");
    expect(picker().value).toBe("");
    expect(optionsIn("Binders")).toEqual(["Main", "Rainbows"]);
  });

  it("recent runs list both kinds", () => {
    const recent = (n: number, homeKind: "binder" | "box", homeName: string) => ({
      _id: `intakerun000000000009${n}`,
      homeKind,
      homeName,
      lastActivityAt: 0,
    });
    mocks.data.recent = [recent(1, "binder", "Rainbows"), recent(2, "box", "Show box")];
    render(<Page />);
    const section = screen.getByRole("region", { name: "Recent runs" });
    expect(within(section).getAllByRole("button").map((b) => b.textContent?.split(",")[0])).toEqual([
      "Into Rainbows (binder)",
      "Into Show box (box)",
    ]);
  });

  it("a binder and a box of one name sit under their own headings, and each can be picked", async () => {
    mocks.data.homes = [
      { id: "b1", name: "Padres", kind: "binder" },
      { id: "x1", name: "Padres", kind: "box" },
    ];
    render(<Page />);
    expect(optionsIn("Binders")).toEqual(["Padres"]);
    expect(optionsIn("Boxes")).toEqual(["Padres"]);
    await pickHome("x1");
    expect(picker().value).toBe("x1");
    await pickHome("b1");
    expect(picker().value).toBe("b1");
  });

  it("a side's own tab still preselects its first home", () => {
    mocks.data.side = "inventory";
    render(
      <MemoryRouter initialEntries={["/inventory?tab=add"]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
        </PageApiContext.Provider>
      </MemoryRouter>,
    );
    const select = screen.getByRole("combobox", { name: "Put them in this box" }) as HTMLSelectElement;
    expect(select.value).toBe("unsorted");
    expect(select.querySelector("optgroup")).toBeNull();
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Unsorted", "Show box"]);
  });

  it("passes axe in light and dark with nothing picked and a drop refused", async () => {
    const { container, rerender } = render(<Page />);
    await dropOnZone([photoOf("a.jpg")]);
    await frames();
    await expectAccessibleInBothModes(container, { label: "Add Cards, nothing picked", rerender: () => rerender(<Page />) });
  });

  it("says a second refused drop again: the line is cleared, then said on the next frame", async () => {
    render(<Page />);
    await dropOnZone([photoOf("a.jpg")]);
    await frames();
    const region = screen.getByRole("status", { name: "Add cards status" });
    const heard: string[] = [];
    const watch = new MutationObserver(() => heard.push(region.textContent ?? ""));
    watch.observe(region, { childList: true, subtree: true, characterData: true });
    await dropOnZone([photoOf("b.jpg")]);
    await frames();
    watch.disconnect();
    expect(heard).toContain("");
    expect(heard.at(-1)).toBe(PICK_LINE);
    expect(heard.filter((line) => line === PICK_LINE)).toHaveLength(1);
  });

  /** What the drop zone shows of `line`, for the eye only; the status line says it, out of sight. */
  const inZone = (line: string) => {
    const label = zone().closest("label")!;
    return within(label).queryAllByText(line).filter((el) => el.getAttribute("aria-hidden") === "true");
  };
  const expectRefusedInZone = (line: string) => {
    expect(inZone(line)).toHaveLength(1);
    expect(inZone(line)[0].className).toContain("text-notice-warn-ink");
    const region = screen.getByRole("status", { name: "Add cards status" });
    expect(region.textContent).toBe(line);
    expect(within(region).getByText(line).className).toBe("sr-only");
    expect(statusTexts().filter((text) => text === line)).toHaveLength(1);
  };
  const zoneDescription = () => describedByIds(zone()).map((id) => document.getElementById(id)?.textContent);

  it("a refused drop shows in the zone in place of the hint, is said once, and goes on a pick", async () => {
    render(<Page />);
    const before = zoneDescription();
    await dropOnZone([photoOf("a.jpg")]);
    await frames();
    expectRefusedInZone(PICK_LINE);
    // What focus coming back to the zone reads has not changed, so the refusal isn't read a second time.
    expect(zoneDescription()).toEqual(before);
    expect(screen.getByText("Pick a binder or box up top, then add your photos.").className).toBe("sr-only");
    await pickHome("main");
    expect(screen.queryByText(PICK_LINE)).toBeNull();
    expect(statusLine()).toBe("");
  });

  it("a pick made before the refusal's frame leaves no line behind", async () => {
    render(<Page />);
    await act(async () => {
      fireEvent.drop(zone().closest("label")!, { dataTransfer: { files: [photoOf("a.jpg")] } });
      fireEvent.change(picker(), { target: { value: "main" } });
    });
    await frames();
    expect(statusLine()).toBe("");
  });

  it("the drop zone says to pick first until a home is picked", async () => {
    const HINT = "Pick a binder or box up top, then add your photos.";
    render(<Page />);
    expect(screen.getByText(HINT)).toBeTruthy();
    expect(screen.queryByText(/Uploading starts as soon as you choose/)).toBeNull();
    await pickHome("main");
    expect(screen.queryByText(HINT)).toBeNull();
    // Picked, no set yet: the screen's own waiting words.
    expect(screen.getByText(/They wait here until the run is set up/)).toBeTruthy();
  });

  it("a home deleted while the run is starting gives the pick line, not a server error", async () => {
    let answer!: (value: unknown) => void;
    startStream().mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const view = render(<Page />);
    await pickHome("main");
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    expect(startStream()).toHaveBeenCalledTimes(1);
    mocks.data.homes = SHELF.filter((h) => h.id !== "main");
    view.rerender(<Page />);
    await act(async () => {
      answer({ started: true, jobId: "j1" });
    });
    expect(createRun()).not.toHaveBeenCalled();
    expect(mocks.mutation("placeholderStream.closePlaceholderStream")).toHaveBeenCalledWith({ jobId: "j1" });
    expect(statusLine()).toBe(PICK_LINE);
    expect(readHeld(heldIntakeKey("u1", "any")).files).toHaveLength(1);
  });

  /** The run `createRun` answered, arriving: into `homeId`, of `homeKind`. */
  const arrive = (homeKind: "binder" | "box", homeId: string, homeName: string) => {
    setRun(RUN_ID, { homeKind });
    Object.assign(mocks.data.run as object, { homeId, homeName });
  };
  const elsewhereLine = (into: string, late: string) => `This run is going into ${into}. Press New run to use ${late}.`;

  describe.each(["a drop", "the scanner button"] as const)("a pick that lands after %s asked for the run", (via) => {
    const ask = async () => {
      if (via === "a drop") {
        await dropOnZone([photoOf("a.jpg")]);
      } else {
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
        });
      }
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(1);
    };
    /** Picked and set, the run asked for, and still loading. */
    const start = async (home: string) => {
      mocks.data.run = undefined;
      const view = render(<Page />);
      await pickHome(home);
      await pickSet();
      await ask();
      expect(addressNow()).toBe(`?run=${RUN_ID}`);
      return view;
    };

    it.each([
      ["main", "binder", "Main", "show", "Show box"],
      ["unsorted", "box", "Unsorted", "rainbow", "Rainbows"],
    ] as const)("of the other kind (%s): both homes are named, and New run offers the late one", async (home, homeKind, name, late, lateName) => {
      const view = await start(home);
      await pickHome(late);
      expect(notify).not.toHaveBeenCalled();
      arrive(homeKind, home, name);
      view.rerender(<Page />);
      await act(async () => {});
      expect(notify).toHaveBeenCalledTimes(1);
      const [into, other] = homeKind === "box" ? ["box", "binder"] : ["binder", "box"];
      expect(notify).toHaveBeenCalledWith(elsewhereLine(`${name} (${into})`, `${lateName} (${other})`));
      expect(mocks.mutation("intakeRuns.setIntakeRunHome")).not.toHaveBeenCalled();
      expect(picker().value).toBe(home);
      fireEvent.click(screen.getByRole("button", { name: "New run" }));
      mocks.data.run = null;
      mocks.data.job = null;
      view.rerender(<Page />);
      await act(async () => {});
      expect(picker().value).toBe(late);
    });

    it("that was switched back says nothing", async () => {
      const view = await start("main");
      await pickHome("show");
      await pickHome("main");
      arrive("binder", "main", "Main");
      view.rerender(<Page />);
      await act(async () => {});
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it("a pick of the same kind that lands before the run does moves the run, with no line", async () => {
    mocks.data.run = undefined;
    const view = render(<Page />);
    await pickHome("main");
    await pickSet();
    await dropOnZone([photoOf("a.jpg")]);
    await act(async () => {});
    await pickHome("rainbow");
    arrive("binder", "main", "Main");
    view.rerender(<Page />);
    await act(async () => {});
    expect(mocks.mutation("intakeRuns.setIntakeRunHome")).toHaveBeenCalledWith({ runId: RUN_ID, homeId: "rainbow" });
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ["a binder", "main", undefined],
    ["a box", "unsorted", 150],
  ] as const)("a run the scanner button starts into %s: the Default Price for Run it is sent", async (_name, home, sent) => {
    mocks.mutation("intakeScanner.scannerCodeForIntakeRun").mockResolvedValue("ABC123");
    render(<Page />);
    // Typed with a box picked, so a binder run has a leftover to leave off.
    await pickHome("show");
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await pickHome(home);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
    });
    await act(async () => {});
    expect(startStream()).toHaveBeenCalledWith({ source: "scanner" });
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0].homeId).toBe(home);
    expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBe(sent);
  });

  it("a drop on ?run= while the run is still loading is held, then goes into that run", async () => {
    mocks.data.run = undefined;
    const view = render(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    const files = [photoOf("a.jpg")];
    await dropOnZone(files);
    await frames();
    expect(statusLine()).toBe("");
    expect(readHeld(heldIntakeKey("u1", "any")).files).toHaveLength(1);
    expect(mocks.upload).not.toHaveBeenCalled();
    arrive("binder", "rainbow", "Rainbows");
    view.rerender(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await act(async () => {});
    expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: `job-${RUN_ID}` });
    expect(startStream()).not.toHaveBeenCalled();
    expect(createRun()).not.toHaveBeenCalled();
  });

  it("an open box run moved to Unsorted is moved by its id", async () => {
    arrive("box", "show", "Show box");
    render(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await act(async () => {});
    await pickHome("unsorted");
    expect(mocks.mutation("intakeRuns.setIntakeRunHome")).toHaveBeenCalledWith({ runId: RUN_ID, homeId: "unsorted" });
  });

  it("photos held bring the pick back on a remount; with none held the picker is empty", async () => {
    const first = render(<Page />);
    await pickHome("rainbow");
    first.unmount();
    const second = render(<Page />);
    expect(picker().value).toBe("");
    await pickHome("rainbow");
    // No set yet, so they wait.
    await dropOnZone([photoOf("a.jpg")]);
    second.unmount();
    render(<Page />);
    expect(picker().value).toBe("rainbow");
    expect(screen.getByText("1 photo waiting. Pick a set and they're off.")).toBeTruthy();
  });

  it.each([
    ["collection", "/collection?tab=add", "Into Rainbows"],
    ["inventory", "/inventory?tab=add", "Into Show box"],
  ] as const)("the %s tab lists only its own kind of recent runs", (side, path, only) => {
    mocks.data.side = side;
    mocks.data.recent = [
      { _id: "intakerun0000000000091", homeKind: "binder", homeName: "Rainbows", lastActivityAt: 0 },
      { _id: "intakerun0000000000092", homeKind: "box", homeName: "Show box", lastActivityAt: 0 },
    ];
    render(
      <MemoryRouter initialEntries={[path]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
        </PageApiContext.Provider>
      </MemoryRouter>,
    );
    const section = screen.getByRole("region", { name: "Recent runs" });
    expect(within(section).getAllByRole("button").map((b) => b.textContent?.split(",")[0])).toEqual([only]);
  });

  /* A send under way while another run is opened from Recent runs. */
  const OTHER_RUN = "intakerun0000000000002";
  const HOMES = {
    main: { kind: "binder", name: "Main" },
    rainbow: { kind: "binder", name: "Rainbows" },
    unsorted: { kind: "box", name: "Unsorted" },
    show: { kind: "box", name: "Show box" },
  } as const;
  const anyKey = heldIntakeKey("u1", "any");
  const tryAgain = () => screen.queryByRole("button", { name: "Try again: send the waiting photos" });
  const cancelBatch = () => mocks.mutation("placeholderPipeline.cancelPlaceholderBatch");

  /** A later promise, to hold an upload or a session open while the screen moves. */
  function deferred() {
    let answer!: (value: unknown) => void;
    const promise = new Promise((resolve) => (answer = resolve));
    return { promise, answer: async (value: unknown) => act(async () => answer(value)) };
  }
  const list = (home: keyof typeof HOMES) => {
    mocks.data.recent = [{ _id: OTHER_RUN, homeKind: HOMES[home].kind, homeName: HOMES[home].name, lastActivityAt: 0 }];
  };
  /** Press the Recent runs line for the run into `home`. */
  const openRecent = async (home: keyof typeof HOMES) => {
    setRun(OTHER_RUN, { homeKind: HOMES[home].kind });
    Object.assign(mocks.data.run as object, { homeId: home, homeName: HOMES[home].name });
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("region", { name: "Recent runs" })).getByRole("button", {
          name: new RegExp(`^Into ${HOMES[home].name}`),
        }),
      );
    });
    await act(async () => {});
    expect(addressNow()).toBe(`?run=${OTHER_RUN}`);
  };
  /** A Default Price for Run typed with the Show box picked, then `home` picked and a set. */
  const setUp = async (home: keyof typeof HOMES, gate: ListingGateView = PRICED) => {
    mocks.data.gateByHome = { show: gate, unsorted: PRICED };
    const view = render(<Page />);
    await pickHome("show");
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await pickHome(home);
    return view;
  };
  const MIRRORS = [
    ["a box pick with a binder run opened", "show", "rainbow", 150],
    ["a binder pick with a box run opened", "main", "unsorted", undefined],
  ] as const;

  describe.each(MIRRORS)("%s while the photos are going up", (_name, home, other, price) => {
    beforeEach(() => list(other));
    const expectStartedAtHome = () => {
      expect(createRun()).toHaveBeenCalledTimes(1);
      expect(createRun().mock.calls[0][0].homeId).toBe(home);
      expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBe(price);
      expect(addressNow()).toBe(`?run=${RUN_ID}`);
      expect(statusLine()).not.toBe(PICK_LINE);
      expect(readHeld(anyKey).files).toEqual([]);
    };

    it("a zip: the run starts in the pick and the screen moves to it", async () => {
      const upload = deferred();
      mocks.upload.mockImplementationOnce(() => upload.promise);
      await setUp(home);
      await dropOnZone([zipOf()]);
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      await openRecent(other);
      mocks.data.run = undefined;
      await upload.answer({ ok: true, kind: "zip", jobId: "jz", uploaded: 1, failed: 0, total: 1 });
      await act(async () => {});
      expectStartedAtHome();
      expect(cancelBatch()).not.toHaveBeenCalled();
    });

    it("loose photos: the run starts in the pick and they go into its session", async () => {
      const session = deferred();
      startStream().mockImplementationOnce(() => session.promise);
      await setUp(home);
      const files = [photoOf("a.jpg")];
      await dropOnZone(files);
      await openRecent(other);
      mocks.data.run = undefined;
      await session.answer({ started: true, jobId: "j1" });
      await act(async () => {});
      expectStartedAtHome();
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: "j1" });
      expect(mocks.mutation("placeholderStream.closePlaceholderStream")).not.toHaveBeenCalled();
    });

    it.each([
      ["a zip", () => zipOf(), "1 zip waiting. Press New run to send it."],
      ["a loose photo", () => photoOf("a.jpg"), "1 photo waiting. Press New run to send it."],
    ] as const)("%s whose send then fails waits: no Try again into that run, and New run sends it", async (_kind, file, line) => {
      const start = deferred();
      // A zip starts with its upload; loose photos with their session.
      if (file().type === "application/zip") mocks.upload.mockImplementationOnce(() => start.promise);
      else startStream().mockImplementationOnce(() => start.promise);
      await setUp(home);
      await dropOnZone([file()]);
      await openRecent(other);
      createRun().mockRejectedValueOnce(new Error("Nope"));
      await start.answer(
        file().type === "application/zip"
          ? { ok: true, kind: "zip", jobId: "jz", uploaded: 1, failed: 0, total: 1 }
          : { started: true, jobId: "j1" },
      );
      await act(async () => {});
      await frames();
      expect(statusLine()).toBe("Nope");
      expect(screen.getByText(line)).toBeTruthy();
      expect(tryAgain()).toBeNull();
      const uploads = mocks.upload.mock.calls.length;
      expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBe(price);
      // Nothing has gone into the run on screen, and nothing will by itself.
      expect(mocks.upload.mock.calls.some(([, opts]) => opts.jobId === `job-${OTHER_RUN}`)).toBe(false);
      expect(createRun()).toHaveBeenCalledTimes(1);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "New run" }));
      });
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(2);
      expect(createRun().mock.calls[1][0].homeId).toBe(home);
      expect(createRun().mock.calls[1][0].defaults.minPriceCents).toBe(price);
      expect(mocks.upload.mock.calls.length).toBeGreaterThan(uploads);
      expect(mocks.upload.mock.calls.some(([, opts]) => opts.jobId === `job-${OTHER_RUN}`)).toBe(false);
      expect(readHeld(anyKey).files).toEqual([]);
    });

    it("a send that failed before the run was opened doesn't go into it either", async () => {
      createRun().mockRejectedValueOnce(new Error("Nope"));
      await setUp(home);
      await dropOnZone([photoOf("a.jpg")]);
      await act(async () => {});
      expect(tryAgain()).not.toBeNull();
      const uploads = mocks.upload.mock.calls.length;
      await openRecent(other);
      await frames();
      expect(mocks.upload.mock.calls.length).toBe(uploads);
      expect(tryAgain()).toBeNull();
      expect(readHeld(anyKey).files).toHaveLength(1);
      expect(screen.getByText("1 photo waiting. Press New run to send it.")).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "New run" }));
      });
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(2);
      expect(createRun().mock.calls[1][0].homeId).toBe(home);
      expect(createRun().mock.calls[1][0].defaults.minPriceCents).toBe(price);
      expect(readHeld(anyKey).files).toEqual([]);
    });
  });

  it("a zip going up for Main, a box with no price picked, the run refused: the box stays picked, its Default Price for Run kept", async () => {
    const upload = deferred();
    mocks.upload.mockImplementationOnce(() => upload.promise);
    createRun().mockRejectedValueOnce(new Error("Nope."));
    await setUp("main", HELD);
    await dropOnZone([zipOf()]);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    await pickHome("show");
    await upload.answer({ ok: true, kind: "zip", jobId: "jz", uploaded: 1, failed: 0, total: 1 });
    await act(async () => {});
    await frames();
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0].homeId).toBe("show");
    expect(cancelBatch()).toHaveBeenCalledWith({ jobId: "jz" });
    expect(picker().value).toBe("show");
    expect(minPrice().value).toBe("1.50");
    expect(screen.getByRole("group", { name: "Price tag first" })).toBeTruthy();
    expect(screen.getByText("1 zip waiting.")).toBeTruthy();
    expect(readHeld(anyKey).homeKind).toBe("box");
  });

  it("the run opens on a pick made while the send started, then the upload throws: Try again sends them there", async () => {
    const session = deferred();
    const upload = deferred();
    startStream().mockImplementationOnce(() => session.promise);
    mocks.upload.mockImplementationOnce(() => upload.promise.then(() => Promise.reject(new Error("Offline"))));
    const view = await setUp("main");
    await dropOnZone([photoOf("a.jpg")]);
    await pickHome("show");
    mocks.data.run = undefined;
    await session.answer({ started: true, jobId: "j1" });
    await act(async () => {});
    expect(createRun().mock.calls[0][0].homeId).toBe("show");
    setRun(RUN_ID, { homeKind: "box" });
    Object.assign(mocks.data.run as object, { homeId: "show", homeName: "Show box" });
    view.rerender(<Page />);
    await act(async () => {});
    await upload.answer(null);
    await frames();
    expect(statusLine()).toBe("Offline");
    expect(waitingFiles()).toEqual(["a.jpg"]);
    expect(screen.queryByText(/^Your waiting photo is for a /)).toBeNull();
    expect(tryAgain()).not.toBeNull();
    await act(async () => {
      fireEvent.click(tryAgain()!);
    });
    await act(async () => {});
    expect(uploadedTo()).toEqual(["j1", `job-${RUN_ID}`]);
    expect(waitingFiles()).toEqual([]);
  });

  it("photos still waiting on a box's condition don't go into a binder run opened over them", async () => {
    mocks.data.usualCondition = undefined;
    list("rainbow");
    await setUp("show", HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await openRecent("rainbow");
    await frames();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(screen.getByText("1 photo waiting. Press New run to send it.")).toBeTruthy();
  });

  it("photos still waiting go into a run of the same kind opened over them, as on the side tabs", async () => {
    mocks.data.usualCondition = undefined;
    list("unsorted");
    await setUp("show", HELD);
    const files = [photoOf("a.jpg")];
    await dropOnZone(files);
    expect(mocks.upload).not.toHaveBeenCalled();
    // The run being opened has its condition.
    mocks.data.usualCondition = "Near Mint";
    await openRecent("unsorted");
    expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: `job-${OTHER_RUN}` });
  });

  it.each([
    ["repicked from a box to a binder, they go into a binder run", "show", "main", true],
    ["repicked from a binder to a box, they stay out of a binder run", "main", "show", false],
  ] as const)("waiting photos follow the picker: %s", async (_name, first, then, goes) => {
    list("rainbow");
    render(<Page />);
    await pickHome(first);
    // No set yet, so they wait through the repick.
    const files = [photoOf("a.jpg")];
    await dropOnZone(files);
    await pickHome(then);
    await openRecent("rainbow");
    await frames();
    expect(mocks.upload).toHaveBeenCalledTimes(goes ? 1 : 0);
    expect(readHeld(anyKey).files).toHaveLength(goes ? 0 : 1);
  });

  it("photos dropped onto an open run go into it, whatever kind the picker was left on", async () => {
    list("rainbow");
    await setUp("show");
    await openRecent("rainbow");
    const files = [photoOf("a.jpg")];
    await dropOnZone(files);
    await act(async () => {});
    expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: `job-${OTHER_RUN}` });
    expect(createRun()).not.toHaveBeenCalled();
  });

  it("a home deleted while the scanner's run is starting gives the pick line, not a server error", async () => {
    const session = deferred();
    startStream().mockImplementationOnce(() => session.promise);
    createRun().mockRejectedValue(new Error("Binder or box not found"));
    const view = render(<Page />);
    await pickHome("main");
    await pickSet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
    });
    mocks.data.homes = SHELF.filter((h) => h.id !== "main");
    view.rerender(<Page />);
    await session.answer({ started: true, jobId: "j1" });
    await act(async () => {});
    expect(createRun()).not.toHaveBeenCalled();
    expect(mocks.mutation("placeholderStream.closePlaceholderStream")).toHaveBeenCalledWith({ jobId: "j1" });
    expect(screen.getByRole("alert").textContent).toBe(PICK_LINE);
  });

  it("a side tab whose box is deleted mid-start asks the server, as it did before the Add Cards page", async () => {
    mocks.data.side = "inventory";
    mocks.data.homes = [{ id: "show", name: "Show box", kind: "box" }];
    mocks.data.gateByHome = { show: PRICED };
    const session = deferred();
    startStream().mockImplementationOnce(() => session.promise);
    createRun().mockRejectedValueOnce(new Error("Binder or box not found"));
    const tab = () => (
      <MemoryRouter initialEntries={["/inventory?tab=add"]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
        </PageApiContext.Provider>
      </MemoryRouter>
    );
    const view = render(tab());
    await pickSet();
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await dropOnZone([photoOf("a.jpg")]);
    expect(startStream()).toHaveBeenCalledTimes(1);
    mocks.data.homes = [];
    view.rerender(tab());
    await session.answer({ started: true, jobId: "j1" });
    await act(async () => {});
    expect(createRun()).toHaveBeenCalledTimes(1);
    expect(createRun().mock.calls[0][0]).toMatchObject({ homeId: "", jobId: "j1", defaults: { minPriceCents: 150 } });
    expect(mocks.data.worded).toEqual(["Binder or box not found"]);
  });

  it("a side tab with no home says so on the drop itself", async () => {
    mocks.data.side = "inventory";
    mocks.data.homes = [];
    render(
      <MemoryRouter initialEntries={["/inventory?tab=add"]}>
        <PageApiContext.Provider value={pageApi}>
          <RealAddCardsTab selectedCardId={null} />
        </PageApiContext.Provider>
      </MemoryRouter>,
    );
    await dropOnZone([photoOf("a.jpg")]);
    const line = "Make a box first: the cards need somewhere to go.";
    expect(statusLine()).toBe(line);
    // In the status line as before, not in the zone: only the Add Cards page moves it.
    expect(screen.getAllByText(line)).toEqual([screen.getByRole("status", { name: "Add cards status" })]);
  });

  /* Photos meant for one kind of home never reach the other unless the collector picks it. */
  const waitingFiles = () => readHeld(anyKey).files.map((f) => f.name);
  const newRun = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "New run" }));
    });
    await act(async () => {});
    await frames();
  };
  const goBack = async () => {
    await act(async () => nav.back());
    await act(async () => {});
    await frames();
  };
  const uploadedTo = () => mocks.upload.mock.calls.map(([, opts]) => (opts as { jobId?: string }).jobId);
  const openRecentLoading = async (home: keyof typeof HOMES) => {
    mocks.data.run = undefined;
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("region", { name: "Recent runs" })).getByRole("button", {
          name: new RegExp(`^Into ${HOMES[home].name}`),
        }),
      );
    });
  };
  /** The opened run's answer lands. */
  const load = async (view: ReturnType<typeof render>, home: keyof typeof HOMES, open = true) => {
    setRun(OTHER_RUN, { homeKind: HOMES[home].kind, open });
    Object.assign(mocks.data.run as object, { homeId: home, homeName: HOMES[home].name });
    view.rerender(<Page />);
    await act(async () => {});
    await frames();
  };
  const PICK_AGAIN = "waiting. Pick a binder or box and they're off.";

  describe.each([
    ["a binder run's photos, a box in the setup", "show", "rainbow", "main"],
    ["a box run's photos, a binder in the setup", "main", "unsorted", "show"],
  ] as const)("held photos and the other kind of home: %s", (_name, setupHome, opened, sameKind) => {
    const kind = HOMES[opened].kind;
    beforeEach(() => list(opened));

    /** Nothing went anywhere and the collector is asked; then `pick` takes them, with no leftover Default Price for Run. */
    const expectAsked = async (words: string, sent: number) => {
      expect(createRun()).not.toHaveBeenCalled();
      expect(mocks.upload).toHaveBeenCalledTimes(sent);
      expect(picker().value).toBe("");
      expect(screen.getByText(`${words} ${PICK_AGAIN}`)).toBeTruthy();
      expect(readHeld(anyKey).homeKind).toBe(kind);
    };

    const REFUSED = {
      "a zip it can't take": {
        files: () => [zipOf()],
        words: "1 zip",
        arm: () =>
          mocks.upload.mockImplementationOnce(() =>
            Promise.resolve({ ok: false, reason: "a zip starts its own run, so drop it on a new run" }),
          ),
      },
      "photos whose send failed": {
        files: () => [photoOf("a.jpg")],
        words: "1 photo",
        arm: () => mocks.upload.mockImplementationOnce(() => Promise.reject(new Error("Offline"))),
      },
    };

    it.each(
      (["New run", "Back"] as const).flatMap((leave) =>
        (Object.keys(REFUSED) as (keyof typeof REFUSED)[]).map((what) => [what, leave] as const),
      ),
    )("%s, left by %s: the pick is asked for again, and only a new pick sends them", async (what, leave) => {
      const { files, words, arm } = REFUSED[what];
      await setUp(setupHome);
      await openRecent(opened);
      arm();
      await dropOnZone(files());
      await act(async () => {});
      expect(uploadedTo()).toEqual([`job-${OTHER_RUN}`]);
      await (leave === "New run" ? newRun() : goBack());
      await expectAsked(words, 1);

      // Choosing the very home the setup had is a pick now, and it goes without a leftover price.
      await pickHome(setupHome);
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(1);
      expect(createRun().mock.calls[0][0].homeId).toBe(setupHome);
      expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBeUndefined();
      expect(waitingFiles()).toEqual([]);
    });

    it.each(["New run", "Back"] as const)("photos kept because the run closed, left by %s", async (leave) => {
      await setUp(setupHome);
      await openRecent(opened);
      mocks.upload.mockImplementationOnce((files: File[]) =>
        Promise.resolve({ ok: true, kind: "images", uploaded: 0, failed: 0, total: files.length, batchClosed: true, closedAt: 0 }),
      );
      await dropOnZone([photoOf("a.jpg")]);
      await act(async () => {});
      if (leave === "Back") {
        await goBack();
        expect(createRun()).not.toHaveBeenCalled();
        expect(picker().value).toBe("");
        expect(screen.getByText("1 photo waiting. Press New run to send it.")).toBeTruthy();
      }
      await newRun();
      await expectAsked("1 photo", 1);
      await pickHome(sameKind);
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(1);
      expect(createRun().mock.calls[0][0].homeId).toBe(sameKind);
    });

    it("New run pressed during the send, which then fails", async () => {
      const upload = deferred();
      await setUp(setupHome);
      await openRecent(opened);
      mocks.upload.mockImplementationOnce(() => upload.promise);
      await dropOnZone([photoOf("a.jpg")]);
      await newRun();
      await upload.answer({ ok: false, reason: "the network went away" });
      await frames();
      await expectAsked("1 photo", 1);
      // "They're off" holds even though the failure was on this very setup.
      await pickHome(setupHome);
      await act(async () => {});
      expect(createRun()).toHaveBeenCalledTimes(1);
      expect(createRun().mock.calls[0][0].homeId).toBe(setupHome);
    });

    it("New run pressed during the send, which then lands: the setup keeps its pick", async () => {
      const upload = deferred();
      await setUp(setupHome);
      await openRecent(opened);
      mocks.upload.mockImplementationOnce(() => upload.promise);
      await dropOnZone([photoOf("a.jpg")]);
      await newRun();
      await upload.answer({ ok: true, kind: "images", uploaded: 1, failed: 0, total: 1 });
      await frames();
      expect(waitingFiles()).toEqual([]);
      expect(createRun()).not.toHaveBeenCalled();
      expect(picker().value).toBe(setupHome);
    });

    it("a home picked while they were still going up is not a pick for them", async () => {
      const upload = deferred();
      await setUp(sameKind);
      await openRecent(opened);
      mocks.upload.mockImplementationOnce(() => upload.promise);
      await dropOnZone([photoOf("a.jpg")]);
      await newRun();
      await pickHome(setupHome);
      await upload.answer({ ok: false, reason: "the network went away" });
      await frames();
      await expectAsked("1 photo", 1);
    });

    it("off to another page and back: still asked, and a set or price landing late sends nothing", async () => {
      const first = await setUp(setupHome);
      await openRecent(opened);
      mocks.upload.mockImplementationOnce(() => Promise.reject(new Error("Offline")));
      await dropOnZone([photoOf("a.jpg")]);
      await act(async () => {});
      first.unmount();
      mocks.data.containers = undefined;
      const homes = mocks.data.homes;
      mocks.data.homes = [];
      const view = render(<Page />);
      await act(async () => {});
      mocks.data.containers = [];
      mocks.data.homes = homes;
      view.rerender(<Page />);
      await act(async () => {});
      await expectAsked("1 photo", 1);
      mocks.data.gateByHome = { show: { ...PRICED }, unsorted: { ...PRICED } };
      await pickSet();
      await expectAsked("1 photo", 1);
      await pickHome("show");
      await act(async () => {});
      expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBeUndefined();
    });

    it("dropped before the run loads: they are for that run once it has", async () => {
      const view = await setUp(setupHome);
      await openRecentLoading(opened);
      await dropOnZone([photoOf("a.jpg")]);
      expect(waitingFiles()).toEqual(["a.jpg"]);
      await load(view, opened, false);
      expect(readHeld(anyKey).homeKind).toBe(kind);
      expect(screen.getByText("1 photo waiting. This run's all in, so start a new run.")).toBeTruthy();
      await newRun();
      await expectAsked("1 photo", 0);
    });

    it.each(["left by Back before it loads", "gone when it answers"] as const)(
      "dropped before the run loads, and the run is %s: asked, never guessed",
      async (how) => {
        const view = await setUp(setupHome);
        await openRecentLoading(opened);
        await dropOnZone([photoOf("a.jpg")]);
        if (how === "left by Back before it loads") await goBack();
        else {
          mocks.data.run = null;
          view.rerender(<Page />);
          await act(async () => {});
          await frames();
        }
        expect(createRun()).not.toHaveBeenCalled();
        expect(picker().value).toBe("");
        expect(screen.getByText(`1 photo ${PICK_AGAIN}`)).toBeTruthy();
      },
    );

    it("a drop onto the run while photos wait for the other kind is refused", async () => {
      mocks.data.gateByHome = { show: PRICED, unsorted: PRICED };
      render(<Page />);
      await pickHome(setupHome);
      await dropOnZone([photoOf("a.jpg")]);
      await openRecent(opened);
      const home = HOMES[setupHome].kind;
      expect(
        screen.getByText(`Your waiting photo is for a ${home}. Press New run to send it, or remove it, then drop more.`),
      ).toBeTruthy();
      expect(screen.queryByText(/They wait here until the run is set up/)).toBeNull();
      await dropOnZone([photoOf("b.jpg"), photoOf("c.jpg")]);
      await frames();
      expectRefusedInZone(`Your waiting photo is for a ${home}. Press New run to send it, or remove it, then drop these.`);
      expect(waitingFiles()).toEqual(["a.jpg"]);
      expect(mocks.upload).not.toHaveBeenCalled();

      // Removed, as the line offers, the same drop goes into the run.
      fireEvent.click(screen.getByRole("button", { name: "Remove photos" }));
      const files = [photoOf("b.jpg"), photoOf("c.jpg")];
      await dropOnZone(files);
      await act(async () => {});
      expect(mocks.upload).toHaveBeenCalledWith(files, { source: "web", jobId: `job-${OTHER_RUN}` });
    });

    it("a home picked while the run loads is not a pick for photos already waiting", async () => {
      const view = render(<Page />);
      await pickHome(setupHome);
      await dropOnZone([photoOf("a.jpg")]);
      await openRecentLoading(opened);
      await pickHome(sameKind);
      await load(view, opened);
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(screen.getByText("1 photo waiting. Press New run to send it.")).toBeTruthy();
      await newRun();
      expect(picker().value).toBe("");
      await pickSet();
      expect(createRun()).not.toHaveBeenCalled();
      expect(screen.getByText(`1 photo ${PICK_AGAIN}`)).toBeTruthy();
    });

    it("a drop while the run loads never joins photos waiting for a home", async () => {
      const view = render(<Page />);
      await pickHome(setupHome);
      await dropOnZone([photoOf("a.jpg"), photoOf("b.jpg")]);
      await openRecentLoading(opened);
      await dropOnZone([photoOf("c.jpg")]);
      await frames();
      expect(waitingFiles()).toEqual(["a.jpg", "b.jpg"]);
      const LOADING = "Still loading this run. Drop more in a moment.";
      expectRefusedInZone(LOADING);
      // Once the run has loaded it is no longer true, so the zone stops showing it.
      await load(view, opened);
      expect(inZone(LOADING)).toHaveLength(0);
    });
  });

  it("dropped on a linked run that never loads, then another run opened: they don't go into it", async () => {
    list("rainbow");
    mocks.data.run = undefined;
    render(<Page initial={`/add-cards?run=${RUN_ID}`} />);
    await dropOnZone([photoOf("a.jpg")]);
    await dropOnZone([photoOf("b.jpg")]);
    expect(waitingFiles()).toEqual(["a.jpg", "b.jpg"]);
    await act(async () => nav.go("/add-cards"));
    expect(screen.getByText(`2 photos ${PICK_AGAIN}`)).toBeTruthy();
    await openRecent("rainbow");
    await frames();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(screen.getByText("2 photos waiting. Press New run to send them.")).toBeTruthy();
    await dropOnZone([photoOf("c.jpg")]);
    await frames();
    expect(statusLine()).toBe(
      "Your waiting photos are for another run. Press New run to send them, or remove them, then drop these.",
    );
    expect(waitingFiles()).toEqual(["a.jpg", "b.jpg"]);
  });

  it("a second drop on a run still loading joins the first, and both go into it", async () => {
    mocks.data.run = undefined;
    const view = render(<Page initial={`/add-cards?run=${OTHER_RUN}`} />);
    const [a, b] = [photoOf("a.jpg"), photoOf("b.jpg")];
    await dropOnZone([a]);
    await dropOnZone([b]);
    await load(view, "unsorted");
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.upload).toHaveBeenCalledWith([a, b], { source: "web", jobId: `job-${OTHER_RUN}` });
  });

  it("the refused drop's words fit several photos, and a zip", async () => {
    list("rainbow");
    for (const [files, line] of [
      [
        [photoOf("a.jpg"), photoOf("b.jpg")],
        "Your waiting photos are for a box. Press New run to send them, or remove them, then drop these.",
      ],
      [[zipOf()], "Your waiting zip is for a box. Press New run to send it, or remove it, then drop these."],
    ] as const) {
      render(<Page />);
      await pickHome("show");
      await dropOnZone([...files]);
      await openRecent("rainbow");
      await dropOnZone([photoOf("z.jpg")]);
      await frames();
      expect(statusLine()).toBe(line);
      clearAllHeld();
      cleanup();
    }
  });

  it("box photos waiting under a binder run keep the Default Price for Run typed for them; the reverse leaves none behind", async () => {
    mocks.data.usualCondition = undefined;
    list("rainbow");
    const view = await setUp("show", HELD);
    await dropOnZone([photoOf("a.jpg")]);
    await openRecent("rainbow");
    await newRun();
    expect(picker().value).toBe("show");
    expect(screen.getByText("1 photo waiting on a condition.")).toBeTruthy();
    expect(createRun()).not.toHaveBeenCalled();
    mocks.data.usualCondition = "Near Mint";
    view.rerender(<Page />);
    await act(async () => {});
    expect(createRun().mock.calls[0][0]).toMatchObject({ homeId: "show", defaults: { minPriceCents: 150 } });
  });

  it("binder photos waiting under a box run drop a leftover Default Price for Run, so a box picked for them later has none", async () => {
    list("unsorted");
    mocks.data.gateByHome = { show: PRICED, unsorted: PRICED };
    render(<Page />);
    // Typed for a box, then a binder picked; no set yet, so the photos wait.
    await pickHome("show");
    fireEvent.click(defaultsButton());
    fireEvent.change(minPrice(), { target: { value: "1.50" } });
    await act(async () => {
      fireEvent.blur(minPrice());
    });
    await pickHome("main");
    await dropOnZone([photoOf("a.jpg")]);
    await openRecent("unsorted");
    await newRun();
    expect(picker().value).toBe("main");
    await pickHome("show");
    await pickSet();
    await act(async () => {});
    expect(createRun().mock.calls[0][0].homeId).toBe("show");
    expect(createRun().mock.calls[0][0].defaults.minPriceCents).toBeUndefined();
  });

  it("the scanner's pick line goes once a home is picked", async () => {
    const session = deferred();
    startStream().mockImplementationOnce(() => session.promise);
    const view = render(<Page />);
    await pickHome("main");
    await pickSet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use a scanner" }));
    });
    mocks.data.homes = SHELF.filter((h) => h.id !== "main");
    view.rerender(<Page />);
    await session.answer({ started: true, jobId: "j1" });
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toBe(PICK_LINE);
    await pickHome("rainbow");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("NEO-939: a run whose pick is wider than one checklist", () => {
  const card = (n: number) => ({ _id: `card${n}`, cardNumber: String(n), cardName: `Player ${n}` });
  const rowOf = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: `match${n}`,
    pairId: `pair${n}`,
    frontIndex: n * 2,
    backIndex: n * 2 + 1,
    cardId: `card${n}`,
    card: card(n),
    candidates: [],
    variations: [],
    band: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: true,
    checkState: "done",
    versionBand: "matched",
    bulkGroup: "matched",
    checklistId: "list1",
    cardTitle: "2001 Acme Base",
    ...extra,
  });
  const checkThis = (n: number, extra: Record<string, unknown> = {}) =>
    rowOf(n, { band: "check", versionBand: "checkThis", versionReason: "unsure", bulkGroup: undefined, ...extra });
  const likely = (n: number) => rowOf(n, { band: "check", versionBand: "likelyBase", versionReason: "baseLessSure", bulkGroup: "likelyBase" });

  const show = (rows: ReturnType<typeof rowOf>[], { homeKind = "binder" }: { homeKind?: "binder" | "box" } = {}) => {
    const runId = freshRunId();
    const images = rows.flatMap((r) => [photo(r.frontIndex), photo(r.backIndex)]);
    setRun(runId, { images, homeKind, variantId: null });
    mocks.data.run = { ...(mocks.data.run as object), scope: { kind: "any" }, pickTitle: "Any sport" };
    mocks.data.pairs = rows.map((r) => ({ frontIndex: r.frontIndex, backIndex: r.backIndex }));
    mocks.data.matches = rows;
    const view = render(<Tab runId={runId} />);
    return { ...view, again: () => view.rerender(<Tab runId={runId} />) };
  };
  const save = () => mocks.mutation("intakeRuns.saveIntakeMatch");
  const button = (name: string) => screen.getByRole("button", { name });

  it("holds a card being checked in Reading & matching", () => {
    show([rowOf(1), rowOf(2, { checkState: "pending", versionBand: undefined, bulkGroup: undefined })]);
    expect(button("Save #1 Player 1")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Save #2 Player 2" })).toBeNull();
    expect(screen.getByText("Matching…")).toBeDefined();
  });

  it("saves Matched and Likely Base in bulk, each from its own button, without percentages", async () => {
    const view = show([rowOf(1), likely(2)]);
    expect(screen.getByText("Matched")).toBeDefined();
    expect(screen.getByText("Likely Base")).toBeDefined();
    expect(screen.getAllByText("2001 Acme Base")).toHaveLength(2);
    await expectAccessibleInBothModes(view.container, { label: "Intake, a wide pick", rerender: view.again });
    fireEvent.click(button("Save 1 Likely Base"));
    expect(save()).toHaveBeenCalledTimes(1);
    expect(save()).toHaveBeenLastCalledWith(expect.objectContaining({ pairId: "pair2", quantity: 1 }));
    fireEvent.click(button("Save 1 matched"));
    expect(save()).toHaveBeenLastCalledWith(expect.objectContaining({ pairId: "pair1" }));
  });

  it("edges a Likely Base tile blue, as the demo does, and leaves a Matched one plain", () => {
    show([rowOf(1), likely(2)]);
    const tile = (n: number) => button(`Save #${n} Player ${n}`).closest("article")!;
    expect(tile(2).classList.contains("border-notice-info-rule")).toBe(true);
    expect(tile(1).classList.contains("border-notice-info-rule")).toBe(false);
    expect(tile(1).classList.contains("border-rule")).toBe(true);
  });

  it("draws Save 0 Likely Base disabled, so the cards don't shift", () => {
    show([rowOf(1)]);
    expect((button("Save 0 Likely Base") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says why a card is Check this, and offers Try again and a wider look", async () => {
    show([checkThis(1, { versionReason: "lookupFailed", canRetry: true, lookWider: { title: "Baseball", anySport: false } })]);
    expect(screen.getByText("Check this")).toBeDefined();
    expect(screen.getByText("Couldn't finish looking this one up.")).toBeDefined();
    mocks.mutation("intakeRuns.retryIntakeMatchCheck").mockResolvedValueOnce("capped");
    fireEvent.click(button("Try again on #1 Player 1"));
    await waitFor(() =>
      expect(pageApi.inform).toHaveBeenCalledWith("The daily card-check limit is used up. Try again tomorrow."),
    );
    mocks.mutation("intakeRuns.lookInAllForIntakeMatch").mockResolvedValueOnce("queued");
    fireEvent.click(button("Look in all Baseball for #1 Player 1"));
    await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Checking #1 Player 1 again…"));
    expect(mocks.mutation("intakeRuns.lookInAllForIntakeMatch")).toHaveBeenCalledWith({
      runId: (mocks.data.run as { _id: string })._id,
      pairId: "pair1",
    });
  });

  it("offers Try again when the server says it would be taken, and only then", () => {
    show([
      checkThis(1, { versionReason: "lookupFailed", checkState: "failed", canRetry: false }),
      checkThis(2, { canRetry: true }),
    ]);
    expect(screen.queryByRole("button", { name: "Try again on #1 Player 1" })).toBeNull();
    expect(button("Try again on #2 Player 2")).toBeDefined();
  });

  it("keeps a focused Count while its card loads, held as Save is, with why", () => {
    const view = show([rowOf(1)]);
    const count = () => document.querySelector<HTMLInputElement>('[data-intake-qty="pair1"]')!;
    act(() => count().focus());
    mocks.data.unread.add("card1");
    mocks.data.run = { ...(mocks.data.run as object), homeId: "other" };
    view.again();
    expect(count().disabled).toBe(false);
    expect(count().readOnly).toBe(true);
    expect(count().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(count());
    const said = count().getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent);
    expect(said).toContain("Still loading this card.");
    fireEvent.keyDown(count(), { key: "Enter" });
    expect(pageApi.notify).toHaveBeenCalledWith("Still loading this card.");
    expect(save()).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(count());
    mocks.data.unread.clear();
    view.again();
    expect(count().readOnly).toBe(false);
    expect(count().getAttribute("aria-disabled")).toBeNull();
  });

  it("describes the drawer's Save this card while its card loads", () => {
    const view = show([rowOf(1)]);
    fireEvent.click(button("Review #1 Player 1"));
    const drawer = screen.getByRole("dialog", { name: "#1 Player 1" });
    const saveThis = () => within(drawer).getByRole("button", { name: "Save this card" });
    expect(saveThis().getAttribute("aria-describedby")).toBeNull();
    mocks.data.unread.add("card1");
    mocks.data.run = { ...(mocks.data.run as object), homeId: "other" };
    view.again();
    expect(saveThis().getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(saveThis().getAttribute("aria-describedby")!)!.textContent).toBe("Still loading this card.");
  });

  it("mounts the wide checklist only once this pick's rows name every saved card's checklist", () => {
    const runId = freshRunId();
    const saved = (extra: Record<string, unknown> = {}) => rowOf(1, { savedAt: 1, savedCopyId: "copy1", savedQuantity: 1, ...extra });
    setRun(runId, { images: [photo(2), photo(3)], homeKind: "binder" });
    mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
    // One checklist's rows name no checklist.
    mocks.data.matches = [saved({ checklistId: undefined, cardTitle: undefined })];
    const view = render(<Tab runId={runId} />);
    const panel = () => screen.queryByRole("region", { name: "Wide checklist stand-in" });
    const again = () => view.rerender(<Tab runId={runId} />);
    expect(panel()).toBeNull();

    // The run is switched to a wide pick: its rows are here, their cards not yet.
    mocks.data.unread.add("card1");
    mocks.data.run = { ...(mocks.data.run as object), variantId: undefined, variantName: undefined, scope: { kind: "any" }, pickTitle: "Any sport" };
    mocks.data.matches = [saved()];
    again();
    expect(panel()).toBeNull();
    mocks.data.unread.clear();
    again();
    expect(panel()).not.toBeNull();

    // A card saved later never takes the panel down while it is read.
    mocks.data.unread.add("card2");
    mocks.data.pairs = [...(mocks.data.pairs as unknown[]), { frontIndex: 4, backIndex: 5 }];
    mocks.data.matches = [saved(), rowOf(2, { savedAt: 2, savedCopyId: "copy2", savedQuantity: 1 })];
    again();
    expect(panel()).not.toBeNull();
  });

  it("NEO-1073: hands the wide checklist only the rows that hold a line, with when", () => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(2), photo(3), photo(4), photo(5)], homeKind: "binder", variantId: null });
    mocks.data.run = { ...(mocks.data.run as object), scope: { kind: "any" }, pickTitle: "Any sport" };
    mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }, { frontIndex: 4, backIndex: 5 }];
    const rows = (savedAt: number) => [
      rowOf(1, { savedAt, savedCopyId: "copy1", savedQuantity: 2 }),
      rowOf(2, { cardId: "card1", card: card(1), savedAt, savedQuantity: 0 }),
    ];
    mocks.data.matches = rows(1);
    const view = render(<Tab runId={runId} />);
    const handed = () =>
      JSON.parse(screen.getByRole("region", { name: "Wide checklist stand-in" }).getAttribute("data-saved")!);
    expect(handed()).toEqual([{ pairId: "pair1", cardId: "card1", checklistId: "list1", savedAt: 1 }]);
    mocks.data.matches = rows(7);
    view.rerender(<Tab runId={runId} />);
    expect(handed()).toEqual([{ pairId: "pair1", cardId: "card1", checklistId: "list1", savedAt: 7 }]);
  });

  describe("NEO-1098: which tiles ask for a serial number", () => {
    const serialBox = () => screen.queryByRole("textbox", { name: "Serial number, #1 Player 1" });
    const drawerSerial = () => {
      fireEvent.click(button("Review #1 Player 1"));
      return within(screen.getByRole("dialog", { name: "#1 Player 1" })).queryByRole("textbox", { name: "Serial number, #1 Player 1" });
    };

    it("asks for none where nothing has a print run and no serial was read; the review panel still asks", () => {
      show([rowOf(1, { hasPrintRun: false })]);
      expect(serialBox()).toBeNull();
      expect(drawerSerial()).not.toBeNull();
    });

    it("asks where the card or its checklist has a print run", () => {
      show([rowOf(1, { hasPrintRun: true })]);
      expect(serialBox()).not.toBeNull();
    });

    it("asks where a serial was read off the card, and still once it is cleared", () => {
      const view = show([rowOf(1, { hasPrintRun: false, serialNumber: "3/50" })]);
      expect((serialBox() as HTMLInputElement).value).toBe("3/50");
      mocks.data.matches = [rowOf(1, { hasPrintRun: false, serialNumber: "" })];
      view.again();
      expect((serialBox() as HTMLInputElement).value).toBe("");
    });

    it("never hides what the collector typed in the review panel", () => {
      mocks.mutation("intakeRuns.setIntakeMatchSerial").mockReturnValue(new Promise(() => {}));
      show([rowOf(1, { hasPrintRun: false })]);
      const inDrawer = drawerSerial()!;
      fireEvent.change(inDrawer, { target: { value: "7/25" } });
      fireEvent.blur(inDrawer);
      fireEvent.click(within(screen.getByRole("dialog", { name: "#1 Player 1" })).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog", { name: "#1 Player 1" })).toBeNull();
      expect((serialBox() as HTMLInputElement).value).toBe("7/25");
    });

    it("says no reading line on a wide pick, whose checks say their own progress", () => {
      show([rowOf(1, { hasPrintRun: false, checkState: "pending", versionBand: undefined, bulkGroup: undefined })]);
      expect(screen.queryByText("Still reading the serial number.")).toBeNull();
    });

    it("keeps the field while it has the keyboard, though Escape left it nothing to show", async () => {
      mocks.mutation("intakeRuns.setIntakeMatchSerial").mockRejectedValue(new Error("That card is already saved."));
      show([rowOf(1, { hasPrintRun: false })]);
      const inDrawer = drawerSerial()!;
      fireEvent.change(inDrawer, { target: { value: "7/25" } });
      await act(async () => void fireEvent.blur(inDrawer));
      fireEvent.click(within(screen.getByRole("dialog", { name: "#1 Player 1" })).getByRole("button", { name: "Close" }));
      const field = serialBox() as HTMLInputElement;
      act(() => field.focus());
      fireEvent.keyDown(field, { key: "Escape" });
      expect(serialBox()).toBe(field);
      expect(field.value).toBe("");
      expect(document.activeElement).toBe(field);
      // Once the keyboard leaves it, there is nothing to ask.
      await act(async () => button("Review #1 Player 1").focus());
      expect(serialBox()).toBeNull();
    });
  });

  it("sends a serial number typed just before Save, as one copy", () => {
    show([rowOf(1, { haveHere: 2 })]);
    const serial = screen.getByRole("textbox", { name: "Serial number, #1 Player 1" });
    fireEvent.change(serial, { target: { value: "12/99" } });
    const count = document.querySelector<HTMLInputElement>('[data-intake-qty="pair1"]')!;
    expect(count.value).toBe("3");
    expect(count.readOnly).toBe(true);
    // Read-only, not disabled: it still says its number.
    expect(count.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button("Save #1 Player 1"));
    expect(save()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", quantity: 1, serialNumber: "12/99" }));
  });

  it("keeps a typed serial number when the field is left, and lets it be cleared", () => {
    show([rowOf(1, { serialNumber: "3/50" })]);
    const serial = screen.getByRole("textbox", { name: "Serial number, #1 Player 1" }) as HTMLInputElement;
    expect(serial.value).toBe("3/50");
    fireEvent.change(serial, { target: { value: "" } });
    fireEvent.blur(serial);
    expect(mocks.mutation("intakeRuns.setIntakeMatchSerial")).toHaveBeenCalledWith({
      runId: (mocks.data.run as { _id: string })._id,
      pairId: "pair1",
      serialNumber: "",
    });
  });

  it("asks a group's version once and answers it for every card, a batch at a time", async () => {
    mocks.oneOff.mockImplementation((ref: string) =>
      Promise.resolve(
        ref === "intakeRuns.intakeVersionChoices"
          ? { versions: [{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }], tiedSets: [], truncated: false }
          : [],
      ),
    );
    const answer = mocks.mutation("intakeRuns.answerIntakeVersionGroup");
    answer.mockResolvedValueOnce({ answered: 1, left: 0, next: 2 }).mockResolvedValueOnce({ answered: 0, left: 1, next: null });
    show([checkThis(1, { groupKey: "g1" }), checkThis(2, { groupKey: "g1" })]);
    const picker = screen.getByRole("combobox", { name: "Version for #1 Player 1 and 1 more" });
    expect(screen.getByText("Which version are #1 Player 1 and 1 more?")).toBeDefined();
    fireEvent.focus(picker);
    fireEvent.mouseDown(await screen.findByRole("option", { name: "Acme Gold" }));
    await waitFor(() => expect(pageApi.inform).toHaveBeenCalledWith("Set 1 card to Acme Gold. 1 still needs you."));
    const runId = (mocks.data.run as { _id: string })._id;
    expect(answer.mock.calls).toEqual([
      [{ runId, groupKey: "g1", versionId: "list2" }],
      [{ runId, groupKey: "g1", versionId: "list2", after: 2 }],
    ]);
  });

  const versions = (list: { versionId: string; label: string; cards: unknown[] }[]) => ({ versions: list, tiedSets: [], truncated: false });
  const answerVersions = (value: unknown) =>
    mocks.oneOff.mockImplementation((ref: string) => (ref === "intakeRuns.intakeVersionChoices" ? Promise.resolve(value) : Promise.resolve([])));
  const groupPicker = () => screen.getByRole("combobox", { name: "Version for #1 Player 1 and 1 more" });

  it("holds a card out of Needs you until its card is read, and reads ids from a list that only grows", async () => {
    const view = show([rowOf(1)]);
    mocks.data.unread.add("card2");
    mocks.data.pairs = [...(mocks.data.pairs as unknown[]), { frontIndex: 4, backIndex: 5 }];
    mocks.data.matches = [rowOf(1), rowOf(2)];
    view.again();
    // Card 2's card is on its way: its pair still reads Matching…, and card 1 is as it was.
    expect(screen.queryByRole("button", { name: "Save #2 Player 2" })).toBeNull();
    expect(screen.getByText("Matching…")).toBeDefined();
    expect(button("Save #1 Player 1").getAttribute("aria-disabled")).toBe("false");
    mocks.data.unread.clear();
    view.again();
    expect(button("Save #2 Player 2").getAttribute("aria-disabled")).toBe("false");
    expect(screen.queryByText("Matching…")).toBeNull();
  });

  it("won't save a card while its new home's count is being read, one at a time or in bulk", () => {
    const view = show([rowOf(1)]);
    mocks.data.unread.add("card1");
    mocks.data.run = { ...(mocks.data.run as object), homeId: "other" };
    view.again();
    expect(button("Save #1 Player 1").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Still loading this card.")).toBeDefined();
    expect((button("Save 0 matched") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("Save #1 Player 1"));
    expect(save()).not.toHaveBeenCalled();
  });

  it("shows a kept Likely Base on a single checklist without a percent", () => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(2), photo(3)], homeKind: "binder" });
    mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
    mocks.data.matches = [rowOf(1, { versionBand: "likelyBase", band: "check", confidence: 70, bulkGroup: undefined })];
    render(<Tab runId={runId} />);
    expect(screen.getByText("Likely Base")).toBeDefined();
    expect(screen.queryByText(/Likely Base \d+%/)).toBeNull();
  });

  it("keeps focus on the card when a focused Try again goes", async () => {
    const view = show([checkThis(1, { versionReason: "lookupFailed", canRetry: true })]);
    button("Try again on #1 Player 1").focus();
    mocks.data.matches = [checkThis(1)];
    view.again();
    expect(screen.queryByRole("button", { name: "Try again on #1 Player 1" })).toBeNull();
    await waitFor(() => expect(document.activeElement?.closest("[data-intake-tile]")).not.toBeNull());
  });

  it("keeps focus in the drawer, on its title, when a focused Look in all goes", async () => {
    answerVersions(versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]));
    const view = show([checkThis(1, { versionReason: "notFound", lookWider: { title: "Baseball", anySport: false } })]);
    fireEvent.click(button("Review #1 Player 1"));
    const drawer = screen.getByRole("dialog", { name: "#1 Player 1" });
    within(drawer).getByRole("button", { name: "Look in all Baseball for #1 Player 1" }).focus();
    mocks.data.matches = [checkThis(1)];
    view.again();
    // On the title, inside the panel, where the drawer still hears Escape.
    await waitFor(() => expect(document.activeElement).toBe(within(drawer).getByRole("heading", { name: "#1 Player 1" })));
  });

  it("never answers a group with Enter on the row the list opened on", async () => {
    answerVersions(versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]));
    const answer = mocks.mutation("intakeRuns.answerIntakeVersionGroup");
    answer.mockResolvedValue({ answered: 2, left: 0, next: null });
    show([checkThis(1, { groupKey: "g1" }), checkThis(2, { groupKey: "g1" })]);
    fireEvent.focus(groupPicker());
    await screen.findByRole("option", { name: "Acme Gold" });
    // Said to a screen reader, since a bare Enter does nothing.
    expect(document.getElementById(groupPicker().getAttribute("aria-describedby")!)!.textContent).toBe(
      "Use the arrow keys, then Enter.",
    );
    fireEvent.keyDown(groupPicker(), { key: "Enter" });
    expect(answer).not.toHaveBeenCalled();
    fireEvent.keyDown(groupPicker(), { key: "ArrowDown" });
    fireEvent.keyDown(groupPicker(), { key: "Enter" });
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(pageApi.inform).toHaveBeenLastCalledWith("Set 2 cards to Acme Gold."));
    expect(pageApi.inform).toHaveBeenCalledWith("Setting 2 cards…");
  });

  it("answers a group with Enter after typing leaves a match", async () => {
    answerVersions(versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]));
    const answer = mocks.mutation("intakeRuns.answerIntakeVersionGroup");
    answer.mockResolvedValue({ answered: 2, left: 0, next: null });
    show([checkThis(1, { groupKey: "g1" }), checkThis(2, { groupKey: "g1" })]);
    fireEvent.focus(groupPicker());
    await screen.findByRole("option", { name: "Acme Gold" });
    fireEvent.change(groupPicker(), { target: { value: "gold" } });
    fireEvent.keyDown(groupPicker(), { key: "Enter" });
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
  });

  it("says a failed read of the versions and reads them again, the field kept", async () => {
    let fail = true;
    mocks.oneOff.mockImplementation((ref: string) => {
      if (ref !== "intakeRuns.intakeVersionChoices") return Promise.resolve([]);
      return fail ? Promise.reject(new Error("offline")) : Promise.resolve(versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]));
    });
    show([checkThis(1, { groupKey: "g1" }), checkThis(2, { groupKey: "g1" })]);
    const picker = groupPicker();
    picker.focus();
    fireEvent.focus(picker);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't load the versions.");
    expect(screen.queryByText("No version by that name")).toBeNull();
    expect(groupPicker()).toBe(picker);
    fail = false;
    fireEvent.click(button("Try again: versions for #1 Player 1 and 1 more"));
    expect(document.activeElement).toBe(picker);
    expect(await screen.findByRole("option", { name: "Acme Gold" })).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("moves focus to the first card when a version holds two or more", async () => {
    const two = [card(1), { ...card(1), _id: "card1b", variation: "Sliding" }];
    answerVersions(versions([{ versionId: "list2", label: "Acme Gold", cards: two }]));
    show([checkThis(1)]);
    fireEvent.click(button("Review #1 Player 1"));
    const picker = await screen.findByRole("combobox", { name: "Version" });
    fireEvent.focus(picker);
    fireEvent.mouseDown(await screen.findByRole("option", { name: "Acme Gold" }));
    const first = within(screen.getByRole("dialog")).getByRole("button", { name: "#1 Player 1" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(document.getElementById(first.getAttribute("aria-describedby")!)!.textContent).toBe("Which card in Acme Gold?");
  });

  it("keeps a serial number once on Enter, and saves the card with it", () => {
    show([rowOf(1)]);
    const serial = screen.getByRole("textbox", { name: "Serial number, #1 Player 1" });
    const write = mocks.mutation("intakeRuns.setIntakeMatchSerial");
    write.mockReturnValue(new Promise(() => {}));
    fireEvent.change(serial, { target: { value: "12/99" } });
    fireEvent.keyDown(serial, { key: "Enter" });
    fireEvent.blur(serial);
    expect(write).toHaveBeenCalledTimes(1);
    expect(save()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", quantity: 1, serialNumber: "12/99" }));
  });

  it("marks a refused serial number and names the card", async () => {
    show([rowOf(1)]);
    const serial = screen.getByRole("textbox", { name: "Serial number, #1 Player 1" });
    mocks.mutation("intakeRuns.setIntakeMatchSerial").mockRejectedValueOnce(new Error("That card is already saved."));
    fireEvent.change(serial, { target: { value: "12/99" } });
    fireEvent.blur(serial);
    await waitFor(() => expect(serial.getAttribute("aria-invalid")).toBe("true"));
    expect(pageApi.notify).toHaveBeenCalledWith("#1 Player 1: That card is already saved.");
    const reason = serial.getAttribute("aria-describedby")!.split(" ")[0];
    expect(document.getElementById(reason)!.textContent).toBe("That card is already saved.");
    fireEvent.change(serial, { target: { value: "1/99" } });
    expect(serial.getAttribute("aria-invalid")).toBeNull();
  });

  it("reads a run's cards a hundred at a time, and a later card never shifts an earlier chunk", () => {
    const rows = Array.from({ length: 101 }, (_, i) => rowOf(i + 1));
    const view = show(rows);
    expect(mocks.data.asked.map((ids) => ids.length)).toEqual([100, 1]);
    expect(button("Save #101 Player 101")).toBeDefined();
    const [first] = mocks.data.asked;
    // A verdict gives the first pair another candidate: it joins at the end of the list.
    mocks.data.matches = [{ ...rows[0], candidates: [card(500)] }, ...rows.slice(1)];
    view.again();
    expect(mocks.data.asked).toEqual([first, ["card101", "card500"]]);
  }, 20_000);

  it.each(["a card's drawer", "a group's question"])("says a version list is cut short, in %s", async (where) => {
    const value = { ...versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]), truncated: true };
    answerVersions(value);
    if (where === "a card's drawer") {
      show([checkThis(1)]);
      fireEvent.click(button("Review #1 Player 1"));
      fireEvent.focus(await screen.findByRole("combobox", { name: "Version" }));
    } else {
      show([checkThis(1, { groupKey: "g1" }), checkThis(2, { groupKey: "g1" })]);
      fireEvent.focus(groupPicker());
    }
    expect(await screen.findByText("This set has more versions than fit here.")).toBeDefined();
  });

  it("shows the wide checklist, and on a box run the sets that still need a price", () => {
    show([rowOf(1)], { homeKind: "box" });
    expect(screen.getByRole("region", { name: "Wide checklist stand-in" }).textContent).toBe("Any sport");
    expect(screen.getByRole("region", { name: "Common Prices stand-in" })).toBeDefined();
    expect(screen.queryByRole("region", { name: "Checklist stand-in" })).toBeNull();
  });

  describe("a bulk save on a box with checklists missing a common price", () => {
    const COMMON_LINE = "Set a common price for this checklist first.";
    const refusal = () => Object.assign(new Error(COMMON_LINE), { data: { code: "COMMON_PRICE_NEEDED", message: COMMON_LINE } });
    const onList = (n: number, list: string, extra: Record<string, unknown> = {}) => rowOf(n, { checklistId: list, ...extra });
    /** The server's answer to each save: refused for these pairs, as late as a round trip. */
    const refuse = (...pairs: string[]) =>
      save().mockImplementation(({ pairId }: { pairId: string }) =>
        pairs.includes(pairId) ? new Promise((_resolve, reject) => setTimeout(() => reject(refusal()), 30)) : Promise.resolve(null),
      );
    const rows = () => [onList(1, "list1"), onList(2, "list2"), onList(3, "list1"), onList(4, "list3")];
    const go = () => screen.getByRole("button", { name: "Go to Common Prices" });
    const gone = () => expect(screen.queryByRole("button", { name: "Go to Common Prices" })).toBeNull();

    it("sends every save and says once how many checklists need a price", async () => {
      mocks.data.common = { list3: 0.25 };
      refuse("pair1", "pair2", "pair3");
      const view = show(rows(), { homeKind: "box" });
      fireEvent.click(button("Save 4 matched"));
      expect(save().mock.calls.map(([args]) => (args as { pairId: string }).pairId)).toEqual(["pair1", "pair2", "pair3", "pair4"]);
      expect(await screen.findByText("2 checklists need a price first.")).toBeDefined();
      expect(screen.getAllByText(/need a price first|needs a price first/)).toHaveLength(1);
      expect(screen.queryByText(/Price tag first!/)).toBeNull();
      expect(notify).not.toHaveBeenCalled();
      // Announced as the single card's note is: focus lands in it, described by its line.
      await waitFor(() => expect(document.activeElement).toBe(go()));
      expect(document.getElementById(go().getAttribute("aria-describedby")!)!.textContent).toBe("2 checklists need a price first.");
      await expectAccessibleInBothModes(view.container, { label: "Intake, a bulk save missing prices", rerender: view.again });
    });

    it("goes to the first empty price field of Common Prices", async () => {
      refuse("pair1");
      show(rows(), { homeKind: "box" });
      fireEvent.click(button("Save 4 matched"));
      expect(await screen.findByText("1 checklist needs a price first.")).toBeDefined();
      const scroll = vi.fn();
      screen.getByRole("region", { name: "Common Prices stand-in" }).scrollIntoView = scroll;
      fireEvent.click(go());
      expect(scroll).toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Stand-in empty price" }));
    });

    it("counts down as prices land and goes once nothing is unpriced, focus kept on a card", async () => {
      refuse("pair1", "pair2");
      const view = show(rows(), { homeKind: "box" });
      fireEvent.click(button("Save 4 matched"));
      await screen.findByText("2 checklists need a price first.");
      await waitFor(() => expect(document.activeElement).toBe(go()));
      mocks.data.common = { list1: 0.25 };
      view.again();
      expect(screen.getByText("1 checklist needs a price first.")).toBeDefined();
      mocks.data.common = { list1: 0.25, list2: 0.25 };
      view.again();
      gone();
      await waitFor(() => expect(document.activeElement?.closest("[data-intake-tile]")).not.toBeNull());
      // A price still being read back never brings it back.
      mocks.data.common = undefined;
      view.again();
      gone();
    });

    it("Save N Likely Base says it the same way", async () => {
      refuse("pair2");
      show([rowOf(1), likely(2)], { homeKind: "box" });
      fireEvent.click(button("Save 1 Likely Base"));
      expect(await screen.findByText("1 checklist needs a price first.")).toBeDefined();
      expect(screen.queryByText(/Price tag first!/)).toBeNull();
    });

    it("leaves focus on a card when the list has gone by the time it is pressed", async () => {
      refuse("pair1");
      const view = show(rows(), { homeKind: "box" });
      fireEvent.click(button("Save 4 matched"));
      await screen.findByText("1 checklist needs a price first.");
      mocks.data.pricesGone = true;
      view.again();
      fireEvent.click(go());
      gone();
      await waitFor(() => expect(document.activeElement?.closest("[data-intake-tile]")).not.toBeNull());
    });

    it("says any other refusal as before", async () => {
      save().mockRejectedValueOnce(new Error("Nope."));
      show(rows(), { homeKind: "box" });
      fireEvent.click(button("Save 4 matched"));
      await waitFor(() => expect(notify).toHaveBeenCalledWith("Nope."));
      gone();
    });

    it("a single card's Save keeps its own note", async () => {
      mocks.data.cards = { card1: { _id: "card1", set: { season: "2001", name: "Acme" }, variant: { id: "list1", kind: "base", name: "Base" } } };
      refuse("pair1");
      show([onList(1, "list1")], { homeKind: "box" });
      fireEvent.click(button("Save #1 Player 1"));
      expect(await screen.findByText(/^Price tag first! #1 Player 1 is in/)).toBeDefined();
      expect(notify).toHaveBeenCalledWith(COMMON_LINE);
      gone();
    });

    it("a single checklist's bulk save keeps the per-card note", async () => {
      mocks.data.cards = { card1: { _id: "card1", set: { season: "2001", name: "Acme" }, variant: { id: "list1", kind: "base", name: "Base" } } };
      refuse("pair1");
      const runId = freshRunId();
      setRun(runId, { images: [photo(2), photo(3)], homeKind: "box" });
      mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
      mocks.data.matches = [rowOf(1, { checklistId: undefined })];
      render(<Tab runId={runId} />);
      fireEvent.click(button("Save 1 matched"));
      expect(await screen.findByText(/^Price tag first! #1 Player 1 is in/)).toBeDefined();
      expect(notify).toHaveBeenCalledWith(COMMON_LINE);
      gone();
    });
  });

  describe("the drawer's Version box", () => {
    const open = async () => {
      answerVersions(versions([{ versionId: "list2", label: "Acme Gold", cards: [card(1)] }]));
      show([checkThis(1)]);
      fireEvent.click(button("Review #1 Player 1"));
      const picker = await screen.findByRole("combobox", { name: "Version" });
      fireEvent.focus(picker);
      await screen.findByRole("option", { name: "Acme Gold" });
      return picker;
    };
    const pick = () => mocks.mutation("intakeRuns.pickIntakeCard");

    it("never picks with Enter on the row the list opened on", async () => {
      const picker = await open();
      fireEvent.keyDown(picker, { key: "Enter" });
      expect(pick()).not.toHaveBeenCalled();
      // Said to a screen reader, since a bare Enter does nothing.
      expect(document.getElementById(picker.getAttribute("aria-describedby")!)!.textContent).toBe("Use the arrow keys, then Enter.");
    });

    it.each(["arrowed", "typed"])("picks with Enter once it was %s", async (how) => {
      const picker = await open();
      if (how === "arrowed") fireEvent.keyDown(picker, { key: "ArrowDown" });
      else fireEvent.change(picker, { target: { value: "gold" } });
      fireEvent.keyDown(picker, { key: "Enter" });
      expect(pick()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", cardId: "card1" }));
    });
  });

  describe("the Version box on every card in Review", () => {
    const gold = { ...card(1), _id: "card1g" };
    const list = [
      { versionId: "list1", label: "Acme Base", cards: [card(1)] },
      { versionId: "list2", label: "Acme Gold", cards: [gold] },
    ];
    const byUser = () => rowOf(1, { byUser: true, versionBand: undefined, reason: "byUser", bulkGroup: undefined });
    const cards = [
      ["Matched", () => rowOf(1)],
      ["Likely Base", () => likely(1)],
      ["Check this", () => checkThis(1)],
      ["the collector picked", byUser],
    ] as const;
    const pick = () => mocks.mutation("intakeRuns.pickIntakeCard");
    const openBox = async (row: ReturnType<typeof rowOf>, choices: unknown = versions(list)) => {
      answerVersions(choices);
      const view = show([row]);
      fireEvent.click(button("Review #1 Player 1"));
      const picker = (await screen.findByRole("combobox", { name: "Version" })) as HTMLInputElement;
      return { picker, view };
    };
    const openList = async (picker: HTMLInputElement) => {
      act(() => picker.focus());
      return await screen.findByRole("option", { name: "Acme Base" });
    };

    it.each(cards)("shows the current version, marked in the list, on a card that is %s", async (_, row) => {
      const { picker } = await openBox(row());
      await waitFor(() => expect(picker.value).toBe("Acme Base"));
      const current = await openList(picker);
      expect(current.textContent).toBe("\u2713Acme Base");
      expect(current.getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("option", { name: "Acme Gold" }).textContent).toBe("Acme Gold");
      fireEvent.mouseDown(screen.getByRole("option", { name: "Acme Gold" }));
      expect(pick()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", cardId: "card1g" }));
    });

    it.each(cards.filter(([is]) => is !== "Check this"))("changes nothing when the current version is picked, on a card that is %s", async (_, row) => {
      const { picker } = await openBox(row());
      fireEvent.mouseDown(await openList(picker));
      fireEvent.keyDown(picker, { key: "ArrowDown" });
      fireEvent.keyDown(picker, { key: "ArrowUp" });
      fireEvent.keyDown(picker, { key: "Enter" });
      expect(pick()).not.toHaveBeenCalled();
      expect(picker.value).toBe("Acme Base");
      expect(screen.getByRole("dialog")).toBeDefined();
    });

    it("takes the version NB guessed as the collector's own pick on a Check this card", async () => {
      const { picker } = await openBox(checkThis(1));
      fireEvent.mouseDown(await openList(picker));
      expect(pick()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", cardId: "card1" }));
    });

    it.each(cards)("never picks with an untouched Enter, on a card that is %s", async (_, row) => {
      const { picker } = await openBox(row());
      await openList(picker);
      fireEvent.keyDown(picker, { key: "Enter" });
      expect(pick()).not.toHaveBeenCalled();
      expect(screen.getByRole("listbox")).toBeDefined();
    });

    it("asks nothing when the current version holds two cards", async () => {
      const two = [card(1), { ...card(1), _id: "card1b", variation: "Sliding" }];
      const { picker } = await openBox(rowOf(1), versions([{ versionId: "list1", label: "Acme Base", cards: two }]));
      fireEvent.mouseDown(await openList(picker));
      expect(screen.queryByText("Which card in Acme Base?")).toBeNull();
      expect(pick()).not.toHaveBeenCalled();
    });

    it("asks which card, then lets the question go with the answer", async () => {
      const two = [gold, { ...gold, _id: "card1gs", variation: "Sliding" }];
      const { picker } = await openBox(byUser(), versions([list[0], { versionId: "list2", label: "Acme Gold", cards: two }]));
      await openList(picker);
      fireEvent.mouseDown(screen.getByRole("option", { name: "Acme Gold" }));
      expect(screen.getByText("Which card in Acme Gold?")).toBeDefined();
      expect(pick()).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "#1 Player 1 (Sliding)" }));
      expect(pick()).toHaveBeenCalledWith(expect.objectContaining({ cardId: "card1gs" }));
      expect(screen.queryByText("Which card in Acme Gold?")).toBeNull();
    });

    it("puts the current version back when the box is left part-typed", async () => {
      const { picker } = await openBox(rowOf(1));
      await openList(picker);
      fireEvent.change(picker, { target: { value: "gol" } });
      expect(picker.value).toBe("gol");
      act(() => picker.blur());
      expect(picker.value).toBe("Acme Base");
      expect(pick()).not.toHaveBeenCalled();
    });

    it("names the checklist of a card that is none of the listed versions", async () => {
      const { picker } = await openBox(rowOf(1, { byUser: true, versionBand: undefined, checklistId: "other", cardTitle: "1999 Other Set" }));
      await waitFor(() => expect(picker.value).toBe("1999 Other Set"));
    });

    it("names tied sets only on a card still to be checked", async () => {
      const tied = { ...versions(list), tiedSets: [{ setId: "set1", title: "Acme" }] };
      await openBox(byUser(), tied);
      expect(screen.queryByText("It could be in: Acme.")).toBeNull();
    });

    it("keeps the tied sets on a Check this card", async () => {
      await openBox(checkThis(1), { ...versions(list), tiedSets: [{ setId: "set1", title: "Acme" }] });
      expect(await screen.findByText("It could be in: Acme.")).toBeDefined();
    });

    it("leaves a card with no versions as it was", async () => {
      answerVersions(versions([]));
      show([byUser()]);
      fireEvent.click(button("Review #1 Player 1"));
      await waitFor(() => expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull());
    });

    it("waits for the versions on a card that isn't being checked, so the box never goes once shown", async () => {
      let answer!: (value: unknown) => void;
      mocks.oneOff.mockImplementation((ref: string) =>
        ref === "intakeRuns.intakeVersionChoices" ? new Promise((done) => (answer = done)) : Promise.resolve([]),
      );
      show([rowOf(1)]);
      fireEvent.click(button("Review #1 Player 1"));
      expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull();
      await waitFor(() => expect(answer).toBeDefined());
      await act(async () => answer(versions(list)));
      expect(await screen.findByRole("combobox", { name: "Version" })).toBeDefined();
    });

    it("shows none, and reads none, on a single checklist", () => {
      const runId = freshRunId();
      setRun(runId, { images: [photo(2), photo(3)], homeKind: "binder" });
      mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
      mocks.data.matches = [rowOf(1, { versionBand: undefined, checklistId: undefined, cardTitle: undefined })];
      render(<Tab runId={runId} />);
      fireEvent.click(button("Review #1 Player 1"));
      expect(screen.queryByRole("combobox", { name: "Version" })).toBeNull();
      expect(mocks.oneOff).not.toHaveBeenCalledWith("intakeRuns.intakeVersionChoices", expect.anything());
    });
  });

  describe("a serial number that looks wrong", () => {
    const HIGHER = "120/99 is higher than its print run. Check the card.";
    const ODD = "That doesn't look like a serial number. Check the card.";
    const field = (scope: HTMLElement = document.body) =>
      within(scope).getByRole("textbox", { name: "Serial number, #1 Player 1" }) as HTMLInputElement;
    const tile = () => button("Save #1 Player 1").closest("article")!;
    const said = (input: HTMLInputElement) =>
      describedByIds(input).map((id) => document.getElementById(id)!.textContent);
    const tick = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
    const write = () => mocks.mutation("intakeRuns.setIntakeMatchSerial");
    // The row here never takes the write, so it stays on its way and the typed text stays up.
    beforeEach(() => {
      write().mockReturnValue(new Promise(() => {}));
    });
    const single = (rows: ReturnType<typeof rowOf>[]) => {
      const runId = freshRunId();
      setRun(runId, { images: rows.flatMap((r) => [photo(r.frontIndex), photo(r.backIndex)]), homeKind: "binder" });
      mocks.data.pairs = rows.map((r) => ({ frontIndex: r.frontIndex, backIndex: r.backIndex }));
      mocks.data.matches = rows.map((r) => ({ ...r, versionBand: undefined, checklistId: undefined, cardTitle: undefined }));
      render(<Tab runId={runId} />);
    };

    it.each([
      ["a wide pick", show],
      ["one checklist", single],
    ])("is judged when the field is left, not as it is typed, and said politely: %s", async (_, start) => {
      start([rowOf(1)]);
      act(() => field().focus());
      fireEvent.change(field(), { target: { value: "120/99" } });
      await tick();
      expect(screen.queryByText(HIGHER)).toBeNull();
      act(() => field().blur());
      const line = (await screen.findByText(HIGHER)).parentElement!;
      expect(line.getAttribute("aria-live")).toBe("polite");
      expect(line.className).toContain("text-notice-warn-ink");
      // Whose number it is, for a listener whose focus has moved on.
      expect(said(field())).toEqual([`#1 Player 1: ${HIGHER}`, "Enter saves and moves to the next card."]);
      expect(field().getAttribute("aria-invalid")).toBeNull();
    });

    it("goes as soon as the value is fine, and waits for the field to be left again", async () => {
      show([rowOf(1, { serialNumber: "0/99" })]);
      expect(screen.getByText(ODD)).toBeDefined();
      act(() => field().focus());
      fireEvent.change(field(), { target: { value: "1/99" } });
      expect(screen.queryByText(ODD)).toBeNull();
      expect(said(field())).toEqual(["Enter saves and moves to the next card."]);
      fireEvent.change(field(), { target: { value: "1/9x" } });
      await tick();
      expect(screen.queryByText(ODD)).toBeNull();
      act(() => field().blur());
      expect(await screen.findByText(ODD)).toBeDefined();
    });

    it("waits for the click that left the field to land", async () => {
      show([rowOf(1)]);
      act(() => field().focus());
      fireEvent.change(field(), { target: { value: "120/99" } });
      fireEvent.pointerDown(button("Review #1 Player 1"));
      act(() => field().blur());
      await tick();
      expect(screen.queryByText(HIGHER)).toBeNull();
      fireEvent.pointerUp(button("Review #1 Player 1"));
      expect(await screen.findByText(HIGHER)).toBeDefined();
    });

    it("waits for a press on another card's serial field to end", async () => {
      show([rowOf(1), rowOf(2)]);
      const other = screen.getByRole("textbox", { name: "Serial number, #2 Player 2" });
      act(() => field().focus());
      fireEvent.change(field(), { target: { value: "120/99" } });
      fireEvent.pointerDown(other);
      act(() => other.focus());
      await tick();
      expect(screen.queryByText(HIGHER)).toBeNull();
      fireEvent.pointerUp(other);
      expect(await screen.findByText(HIGHER)).toBeDefined();
      expect(document.activeElement).toBe(other);
    });

    it("is shown for a value NB read, on the tile and in Review, and follows the value typed there", async () => {
      show([rowOf(1, { serialNumber: "120/99" })]);
      expect(within(tile()).getByText(HIGHER)).toBeDefined();
      fireEvent.click(button("Review #1 Player 1"));
      const drawer = screen.getByRole("dialog");
      expect(within(drawer).getByText(HIGHER)).toBeDefined();
      act(() => field(drawer).focus());
      fireEvent.change(field(drawer), { target: { value: "1200/99" } });
      await tick();
      // Still odd: both say what they said, and neither judges the keystroke.
      expect(screen.getAllByText(HIGHER)).toHaveLength(2);
      fireEvent.change(field(drawer), { target: { value: "12/99" } });
      expect(screen.queryByText(HIGHER)).toBeNull();
    });

    it("says nothing when the value NB read arrives fine", () => {
      show([rowOf(1, { serialNumber: "12/99" })]);
      expect(screen.queryByText(/Check the card\./)).toBeNull();
    });

    it("keeps focus, and the card still saves from its button and from Enter", async () => {
      show([rowOf(1), rowOf(2)]);
      act(() => field().focus());
      fireEvent.change(field(), { target: { value: "120/99" } });
      fireEvent.keyDown(field(), { key: "Enter" });
      expect(save()).toHaveBeenLastCalledWith(expect.objectContaining({ pairId: "pair1", serialNumber: "120/99" }));
      await tick();
      expect(pageApi.notify).not.toHaveBeenCalled();
    });

    it("saves a card whose serial looks wrong from Save", () => {
      show([rowOf(1, { serialNumber: "120/99" })]);
      fireEvent.click(button("Save #1 Player 1"));
      expect(save()).toHaveBeenCalledWith(expect.objectContaining({ pairId: "pair1", quantity: 1 }));
    });

    it("saves it in bulk too", () => {
      show([rowOf(1, { serialNumber: "120/99" }), rowOf(2, { serialNumber: "nope" })]);
      expect(screen.getByText(HIGHER)).toBeDefined();
      expect(screen.getByText(ODD)).toBeDefined();
      fireEvent.click(button("Save 2 matched"));
      expect(save()).toHaveBeenCalledTimes(2);
    });
  });

  describe("an open Review whose card goes back to be checked", () => {
    const byUser = (n: number) => rowOf(n, { byUser: true, versionBand: undefined, reason: "byUser", bulkGroup: undefined });
    const pending = (n: number) => rowOf(n, { checkState: "pending", versionBand: undefined, bulkGroup: undefined });

    const askAgain = () => {
      const view = show([byUser(1), rowOf(2)]);
      fireEvent.click(button("Review #1 Player 1"));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Let the matcher pick again" }));
      mocks.data.matches = [pending(1), rowOf(2)];
      view.again();
      expect(screen.queryByRole("dialog")).toBeNull();
      return view;
    };

    it("moves focus to the first card left", async () => {
      askAgain();
      await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-intake-qty="pair2"]')));
    });

    it("is closed for good", () => {
      const view = askAgain();
      // The check answers: the card is back on its lane, and nothing opens by itself.
      mocks.data.matches = [rowOf(1), rowOf(2)];
      view.again();
      expect(button("Review #1 Player 1")).toBeDefined();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("leaves another card's Review open", () => {
      const view = show([byUser(1), rowOf(2)]);
      fireEvent.click(button("Review #2 Player 2"));
      mocks.data.matches = [pending(1), rowOf(2)];
      view.again();
      expect(screen.getByRole("dialog", { name: "#2 Player 2" })).toBeDefined();
      mocks.data.matches = [rowOf(1), rowOf(2)];
      view.again();
      expect(screen.getByRole("dialog", { name: "#2 Player 2" })).toBeDefined();
    });
  });

  describe("Saved tiles", () => {
    const saved = (extra: Record<string, unknown> = {}) => rowOf(1, { savedAt: 1, savedCopyId: "copy1", savedQuantity: 1, ...extra });
    const name = () => screen.getByText("#1 Player 1");

    it("say which checklist, and wrap the card's name", () => {
      show([saved()]);
      expect(screen.getByText("2001 Acme Base")).toBeDefined();
      expect(name().className).toContain("wrap-anywhere");
      expect(name().className).not.toContain("truncate");
    });

    it("stay as they were on a single checklist", () => {
      const runId = freshRunId();
      setRun(runId, { images: [photo(2), photo(3)], homeKind: "binder" });
      mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
      mocks.data.matches = [saved()];
      render(<Tab runId={runId} />);
      expect(screen.queryByText("2001 Acme Base")).toBeNull();
      expect(name().className).toContain("truncate");
      expect(name().className).not.toContain("wrap-anywhere");
    });
  });
});

describe("NEO-1073: a card scanned more than once is one tile", () => {
  const LABEL = "#1 Player 1";
  const card = (n: number) => ({ _id: `card${n}`, cardNumber: String(n), cardName: `Player ${n}` });
  /** Scan `n` of card 1, unless `extra` says another card. */
  const scan = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: `match${n}`,
    pairId: `pair${n}`,
    frontIndex: n * 2,
    backIndex: n * 2 + 1,
    cardId: "card1",
    card: card(1),
    candidates: [],
    variations: [],
    band: "matched",
    bulkGroup: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: true,
    ...extra,
  });
  const tileOf = (ns: number[], extra: Record<string, unknown> = {}) => ({
    pairIds: ns.map((n) => `pair${n}`),
    copies: ns.length,
    canSplit: ns.length > 1,
    raises: false,
    bandPairId: `pair${ns[0]}`,
    ...extra,
  });
  /** Scans `ns` as the server lists one tile: on the first, the rest folded in. */
  const merged = (ns: number[], each: Record<number, Record<string, unknown>> = {}, tile: Record<string, unknown> = {}) =>
    ns.map((n, at) => scan(n, { tile: at === 0 ? tileOf(ns, tile) : null, ...each[n] }));
  const show = (rows: ReturnType<typeof scan>[], { homeKind = "binder" }: { homeKind?: "binder" | "box" } = {}) => {
    const runId = freshRunId();
    const put = (next: ReturnType<typeof scan>[]) => {
      mocks.data.images = next.flatMap((r) => [photo(r.frontIndex), photo(r.backIndex)]);
      mocks.data.pairs = next.map((r) => ({ frontIndex: r.frontIndex, backIndex: r.backIndex }));
      mocks.data.matches = next;
    };
    setRun(runId, { homeKind });
    put(rows);
    const view = render(<Tab runId={runId} />);
    const again = () => view.rerender(<Tab runId={runId} />);
    /** The server's list moves on. */
    const serve = (next: ReturnType<typeof scan>[]) => {
      put(next);
      again();
    };
    return { runId, ...view, again, serve };
  };
  const count = (n: number) => document.querySelector<HTMLInputElement>(`[data-intake-qty="pair${n}"]`)!;
  const said = (field: HTMLElement) => field.parentElement!.querySelector('[aria-live="polite"]')!.textContent;
  const selected = (field: HTMLInputElement) => [field.selectionStart, field.selectionEnd];
  const save = () => mocks.mutation("intakeRuns.saveIntakeMatch");
  const split = () => mocks.mutation("intakeRuns.splitIntakeTile");
  const different = () => screen.getByRole("button", { name: "Different Cards" });
  const noDifferent = () => screen.queryByRole("button", { name: "Different Cards" });
  const tiles = () => screen.getAllByRole("article");
  const type = (field: HTMLInputElement, value: string) => fireEvent.change(field, { target: { value } });
  const enter = (field: HTMLElement) => fireEvent.keyDown(field, { key: "Enter" });
  const frames = async () => {
    for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
  };

  it("shows one tile with every scan's photos, a Count of them all and Different Cards", async () => {
    const view = show(merged([1, 2], { 1: { haveHere: 1 } }));
    expect(tiles()).toHaveLength(1);
    expect(screen.getByRole("region", { name: "Needs you, 1" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Had 1 →" })).toBe(count(1));
    expect(count(1).value).toBe("3");
    for (const name of ["Open front of", "Open back of"]) {
      expect(screen.getByRole("button", { name: `${name} ${LABEL}, scan 1 of 2` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `${name} ${LABEL}, scan 2 of 2` })).toBeTruthy();
    }
    expect(different().textContent).toBe("Different Cards");
    await expectAccessibleInBothModes(view.container, { label: "Intake, a tile of two scans", rerender: view.again });
  });

  it("a single scan has plain photo names and no button, unless it would raise a saved line", () => {
    const view = show([scan(1)]);
    expect(noDifferent()).toBeNull();
    expect(screen.getByRole("button", { name: `Open front of ${LABEL}` })).toBeTruthy();
    view.serve([scan(1, { haveHere: 1, tile: tileOf([1], { canSplit: true }) })]);
    expect(count(1).value).toBe("2");
    expect(different()).toBeTruthy();
  });

  it("Enter saves every scan shown and lands on the next card's Count", async () => {
    const { runId } = show([...merged([1, 2]), scan(3, { cardId: "card3", card: card(3) })]);
    act(() => count(1).focus());
    enter(count(1));
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId, pairId: "pair1", pairIds: ["pair1", "pair2"], quantity: 2 });
    await waitFor(() => expect(document.activeElement).toBe(count(3)));
  });

  it("Save N matched sends the same scans", () => {
    const { runId } = show(merged([1, 2]));
    const args = { runId, pairId: "pair1", pairIds: ["pair1", "pair2"], quantity: 2 };
    fireEvent.click(screen.getByRole("button", { name: "Save 1 matched" }));
    expect(save()).toHaveBeenCalledExactlyOnceWith(args);
  });

  it("y in the Count saves the number there", () => {
    const { runId } = show(merged([1, 2]));
    act(() => count(1).focus());
    fireEvent.keyDown(count(1), { key: "y" });
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId, pairId: "pair1", pairIds: ["pair1", "pair2"], quantity: 2 });
  });

  it("shows the least sure scan's band and reason, with what was read off it", () => {
    show(merged([1, 2], { 2: { band: "check", reason: "playerUnconfirmed" } }, { bandPairId: "pair2" }));
    expect(screen.getByText("Check this 97%")).toBeTruthy();
    expect(screen.getByText(/but the name read/)).toBeTruthy();
    expect(tiles()[0].classList.contains("border-notice-warn-rule")).toBe(true);
  });

  it("a scan arriving while the Count is focused updates it, reselects it and says it", () => {
    const view = show([scan(1)]);
    const field = count(1);
    act(() => field.focus());
    view.serve(merged([1, 2]));
    expect(count(1)).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("2");
    expect(selected(field)).toEqual([0, 1]);
    expect(said(field)).toBe("Count is now 2.");
    act(() => field.blur());
    expect(said(field)).toBe("");
  });

  it("a scan arriving while a number is typed leaves the tile as it was, and shows on its own", () => {
    const view = show([scan(1)]);
    const field = count(1);
    act(() => field.focus());
    type(field, "4");
    view.serve(merged([1, 2]));
    expect(count(1)).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("4");
    expect(said(field)).toBe("");
    expect(tiles()).toHaveLength(2);
    expect(count(2).value).toBe("1");
    enter(field);
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1", quantity: 4 });
  });

  it("a number typed and left keeps its scans, and two newcomers share one tile", () => {
    const view = show(merged([1, 2]));
    act(() => count(1).focus());
    type(count(1), "5");
    act(() => count(1).blur());
    view.serve(merged([1, 2, 3, 4]));
    expect(count(1).value).toBe("5");
    expect(tiles()).toHaveLength(2);
    expect(count(3).value).toBe("2");
    enter(count(1));
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1", pairIds: ["pair1", "pair2"], quantity: 5 });
  });

  it.each([
    ["Escape", (field: HTMLInputElement) => fireEvent.keyDown(field, { key: "Escape" })],
    [
      "clearing the field and leaving it",
      (field: HTMLInputElement) => {
        type(field, "");
        act(() => field.blur());
      },
    ],
  ])("%s drops the typed number, so later scans join the tile again", (_label, drop) => {
    const view = show([scan(1)]);
    act(() => count(1).focus());
    type(count(1), "4");
    drop(count(1));
    view.serve(merged([1, 2]));
    expect(tiles()).toHaveLength(1);
    expect(count(1).value).toBe("2");
  });

  it("a later scan read first keeps its tile when the earlier one joins", () => {
    const view = show([scan(2)]);
    const field = count(2);
    act(() => field.focus());
    view.serve(merged([1, 2]));
    expect(tiles()).toHaveLength(1);
    expect(count(2)).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("2");
    enter(field);
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair2", pairIds: ["pair1", "pair2"], quantity: 2 });
  });

  it("a pick that merges two cards keeps the focused tile", () => {
    const view = show([scan(1), scan(2, { cardId: "card2", card: card(2) })]);
    const field = count(2);
    act(() => field.focus());
    view.serve(merged([1, 2]));
    expect(tiles()).toHaveLength(1);
    expect(count(2)).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("a pick that merges two cards keeps the open drawer on its scan", () => {
    const view = show([scan(1), scan(2, { cardId: "card2", card: card(2), byUser: true })]);
    fireEvent.click(screen.getByRole("button", { name: "Review #2 Player 2" }));
    view.serve(merged([1, 2]));
    const drawer = screen.getByRole("dialog", { name: LABEL });
    expect(within(drawer).getByRole("group", { name: "Fix scan 2 of 2" })).toBeTruthy();
    expect(tiles()).toHaveLength(1);
    expect(count(2)).toBeTruthy();
  });

  it("Different Cards splits the scans, saves nothing and leaves the Count focused at one", async () => {
    const view = show(merged([1, 2]));
    const field = count(1);
    act(() => field.focus());
    type(field, "5");
    // The press never takes focus from the number being typed.
    expect(fireEvent.mouseDown(different())).toBe(false);
    fireEvent.click(different());
    expect(split()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1", pairIds: ["pair1", "pair2"] });
    await frames();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("2");
    view.serve([scan(1, { repeatIsSecondCopy: true }), scan(2, { repeatIsSecondCopy: true })]);
    expect(tiles()).toHaveLength(2);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("1");
    expect(selected(field)).toEqual([0, 1]);
    expect(noDifferent()).toBeNull();
    expect(save()).not.toHaveBeenCalled();
  });

  it("tabbing from a typed Count to Different Cards saves nothing, and the press drops the number", async () => {
    show(merged([1, 2]));
    act(() => count(1).focus());
    type(count(1), "5");
    act(() => different().focus());
    expect(count(1).value).toBe("5");
    fireEvent.click(different());
    await frames();
    expect(document.activeElement).toBe(count(1));
    expect(count(1).value).toBe("2");
    expect(save()).not.toHaveBeenCalled();
  });

  it("a number typed before another card is picked holds the tile that card lands on", async () => {
    const view = show([scan(1, { candidates: [card(9)] })]);
    act(() => count(1).focus());
    type(count(1), "4");
    act(() => count(1).blur());
    fireEvent.click(screen.getByRole("button", { name: "#9 Player 9" }));
    const nine = { cardId: "card9", card: card(9) };
    view.serve([scan(1, nine)]);
    view.serve(merged([1, 2], { 1: nine, 2: nine }));
    expect(tiles()).toHaveLength(2);
    expect(count(1).value).toBe("4");
  });

  describe("on a box run", () => {
    const priceField = () => screen.getByRole<HTMLInputElement>("textbox", { name: `Price, ${LABEL}` });
    const setPrice = () => mocks.mutation("intakeRuns.setIntakeMatchPrice");
    const commit = (value: string) => {
      act(() => priceField().focus());
      type(priceField(), value);
      act(() => priceField().blur());
    };
    beforeEach(() => {
      mocks.data.common = { v1: 0.25 };
    });

    it("the price is the first scan's own, else the line's, else the default", () => {
      const view = show(merged([1, 2], {}, { linePriceCents: 300 }), { homeKind: "box" });
      expect(priceField().value).toBe("3.00");
      view.serve(merged([1, 2], { 2: { minPriceCents: 700 } }, { linePriceCents: 300 }));
      expect(priceField().value).toBe("7.00");
      view.serve(merged([1, 2]));
      expect(priceField().value).toBe("0.25");
    });

    it.each([
      ["the run's price typed over its own is written, not read as the default", "0.25", 25],
      ["its own price cleared goes back to the line's", "", null],
    ])("%s", (_label, typed, priceCents) => {
      const view = show(merged([1, 2], { 1: { minPriceCents: 50 } }, { linePriceCents: 100 }), { homeKind: "box" });
      expect(priceField().value).toBe("0.50");
      commit(typed);
      expect(setPrice()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1", priceCents });
      view.serve(merged([1, 2], priceCents === null ? {} : { 1: { minPriceCents: priceCents } }, { linePriceCents: 100 }));
      expect(priceField().value).toBe(priceCents === null ? "1.00" : "0.25");
    });

    it("Different Cards comes after the price field and its buttons", () => {
      show(merged([1, 2]), { homeKind: "box" });
      const before = [count(1), priceField(), screen.getByRole("button", { name: `$1 quick price, fills 0.99, for ${LABEL}` })];
      for (const control of before) expect(control.compareDocumentPosition(different()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(different().closest("article")).toBe(priceField().closest("article"));
    });

    it("NEO-1098: a key entry goes when the last card with that price leaves the column", () => {
      const three = { cardId: "card3", card: card(3) };
      const view = show([scan(1), scan(3, three)], { homeKind: "box" });
      const { condition } = mocks.data.salesAsked.at(-1)![0];
      mocks.data.sales = new Map([
        [`card1|${condition ?? ""}`, { lowestListedCents: 25 }],
        [`card3|${condition ?? ""}`, { lastSoldCents: 46 }],
      ]);
      view.again();
      const keyed = () =>
        Array.from(document.querySelector("[data-seen-price-key]")!.children)
          .filter((el) => !el.className.includes("invisible"))
          .map((el) => el.textContent);
      expect(keyed()).toEqual(["Last sold", "Lowest listed"]);
      view.serve([scan(1)]);
      expect(keyed()).toEqual(["Lowest listed"]);
    });

    it("the quick prices still go by the run's price, not the line's", () => {
      show(merged([1, 2], {}, { linePriceCents: 1200 }), { homeKind: "box" });
      expect(screen.getByRole("button", { name: `$1 quick price, fills 0.99, for ${LABEL}` })).toBeTruthy();
    });

    it("a new price goes on the tile's first scan, whichever scan the tile sits on", () => {
      const view = show([scan(2)], { homeKind: "box" });
      view.serve(merged([1, 2]));
      commit("5");
      expect(setPrice()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1", priceCents: 500 });
    });

    it("clearing it clears every scan that has its own, and the save sends none", () => {
      const { runId } = show(merged([1, 2, 3], { 2: { minPriceCents: 700 }, 3: { minPriceCents: 800 } }), { homeKind: "box" });
      commit("");
      expect(setPrice().mock.calls.map(([args]) => args)).toEqual([
        { runId, pairId: "pair2", priceCents: null },
        { runId, pairId: "pair3", priceCents: null },
      ]);
      enter(count(1));
      expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", pairIds: ["pair1", "pair2", "pair3"], quantity: 3 });
    });

    it("the save carries another scan's own price", () => {
      const { runId } = show(merged([1, 2], { 2: { minPriceCents: 700 } }), { homeKind: "box" });
      enter(count(1));
      expect(save()).toHaveBeenCalledWith({
        runId,
        pairId: "pair1",
        pairIds: ["pair1", "pair2"],
        quantity: 2,
        details: { minPriceCents: 700 },
      });
    });
  });

  it("a typed serial number sends the tile's own scan alone, one copy", () => {
    const { runId } = show(merged([1, 2]));
    const serial = screen.getByRole("textbox", { name: `Serial number, ${LABEL}` });
    act(() => serial.focus());
    type(serial as HTMLInputElement, "3/99");
    enter(serial);
    expect(save()).toHaveBeenCalledExactlyOnceWith({ runId, pairId: "pair1", quantity: 1, serialNumber: "3/99" });
  });

  it("a Fits tap sends every scan of the tile", async () => {
    mocks.data.containers = [{ id: "b1", kind: "binder", name: "Rookies", smartRule: { combine: "all", terms: [] }, count: null }];
    mocks.oneOff.mockResolvedValue([{ cardId: "card1", binders: [{ id: "b1", name: "Rookies" }] }]);
    const { runId } = show(merged([1, 2]));
    fireEvent.click(await screen.findByRole("button", { name: `Fits: Rookies, file ${LABEL} here` }));
    expect(save()).toHaveBeenCalledWith({ runId, pairId: "pair1", pairIds: ["pair1", "pair2"], quantity: 2, homeId: "b1" });
  });

  it("a pick and a set-aside act on every scan of the tile", () => {
    const others = { candidates: [card(9)] };
    const { runId } = show(merged([1, 2], { 1: others }));
    fireEvent.click(screen.getByRole("button", { name: "#9 Player 9" }));
    expect(mocks.mutation("intakeRuns.pickIntakeCard")).toHaveBeenCalledWith({
      runId,
      pairId: "pair1",
      pairIds: ["pair1", "pair2"],
      cardId: "card9",
    });
    fireEvent.keyDown(screen.getByRole("button", { name: `Save ${LABEL}` }), { key: "d" });
    expect(mocks.mutation("intakeRuns.setIntakeMatchAside")).toHaveBeenCalledWith({
      runId,
      pairId: "pair1",
      pairIds: ["pair1", "pair2"],
      setAside: true,
    });
  });

  describe("swap and unpair act on one scan", () => {
    const swap = () => mocks.mutation("placeholderPairing.swapPairSides");
    const unpair = () => mocks.mutation("placeholderPairing.unpairPlaceholderImages");
    const press = (key: string) => fireEvent.keyDown(screen.getByRole("button", { name: `Save ${LABEL}` }), { key });
    const drawer = () => screen.getByRole("dialog", { name: LABEL });

    it.each(["s", "u"])("%s on a tile of several opens the drawer and does nothing else", (key) => {
      show(merged([1, 2]));
      press(key);
      expect(drawer()).toBeTruthy();
      fireEvent.keyDown(within(drawer()).getByRole("heading", { level: 2 }), { key });
      expect(swap()).not.toHaveBeenCalled();
      expect(unpair()).not.toHaveBeenCalled();
    });

    it("the drawer gives each scan its photos and its own Swap sides and Unpair", async () => {
      const view = show(merged([1, 2]));
      press("s");
      const inside = within(drawer());
      expect(inside.getByRole("button", { name: `Open front of ${LABEL}, scan 2 of 2` })).toBeTruthy();
      const second = within(inside.getByRole("group", { name: "Fix scan 2 of 2" }));
      fireEvent.click(second.getByRole("button", { name: "Swap sides, scan 2 of 2" }));
      expect(swap()).toHaveBeenCalledWith(expect.objectContaining({ frontIndex: 4, backIndex: 5 }));
      const whole = within(inside.getByRole("group", { name: "Fix this card" }));
      expect(whole.queryByRole("button", { name: /Swap sides|Unpair/ })).toBeNull();
      expect(whole.getByRole("button", { name: /Set aside/ })).toBeTruthy();
      await expectAccessibleInBothModes(drawer(), { label: "Intake, the drawer of two scans", rerender: view.again });
    });

    it("unpairing the scan the tile sits on keeps the drawer on the card", () => {
      const view = show(merged([1, 2]));
      press("u");
      fireEvent.click(within(drawer()).getByRole("button", { name: "Unpair, scan 1 of 2" }));
      expect(unpair()).toHaveBeenCalledWith(expect.objectContaining({ frontIndex: 2, backIndex: 3 }));
      view.serve([scan(2)]);
      expect(drawer()).toBeTruthy();
      expect(within(drawer()).getByRole("group", { name: "Fix this scan" })).toBeTruthy();
      // The tile it was opened from went with that scan: focus follows the card.
      fireEvent.click(within(drawer()).getByRole("button", { name: "Close" }));
      return waitFor(() => expect(document.activeElement).toBe(count(2)));
    });

    it("Different Cards in the drawer focuses the drawer's Count", async () => {
      const view = show(merged([1, 2]));
      press("s");
      fireEvent.click(within(drawer()).getByRole("button", { name: "Different Cards" }));
      expect(split()).toHaveBeenCalledWith({ runId: view.runId, pairId: "pair1", pairIds: ["pair1", "pair2"] });
      await frames();
      expect(document.activeElement).toBe(within(drawer()).getByRole("textbox", { name: "Count" }));
    });
  });

  it("set-aside scans of one card each have their own Bring back name", () => {
    const aside = { setAside: true };
    const { runId } = show([scan(1, aside), scan(2, aside), scan(3, { ...aside, cardId: "card3", card: card(3) })]);
    fireEvent.click(screen.getByRole("button", { name: `Bring back ${LABEL}, scan 2 of 2` }));
    expect(mocks.mutation("intakeRuns.setIntakeMatchAside")).toHaveBeenCalledExactlyOnceWith({
      runId,
      pairId: "pair2",
      setAside: false,
    });
    expect(screen.getByRole("button", { name: `Bring back ${LABEL}, scan 1 of 2` }).textContent).toBe("Bring back");
    expect(screen.getByRole("button", { name: "Bring back #3 Player 3" })).toBeTruthy();
  });

  describe("Different Cards on a tile drawn apart from a later scan", () => {
    const had = { haveHere: 1 };
    const raising = tileOf([1], { canSplit: true, raises: true });
    const first = `${LABEL}, card 1 of 2`;
    /** A count typed on one scan, then a second scan of the card: two tiles here, one on the server. */
    const carved = async () => {
      const view = show([scan(1, { ...had, tile: raising })]);
      act(() => count(1).focus());
      type(count(1), "4");
      act(() => count(1).blur());
      view.serve(merged([1, 2], { 1: had, 2: had }, { raises: true }));
      expect(tiles()).toHaveLength(2);
      fireEvent.click(within(screen.getByRole("article", { name: first })).getByRole("button", { name: "Different Cards" }));
      await frames();
      return view;
    };
    /** The server marks the pressed scan; the other still joins its tile there. */
    const marked = () => merged([1, 2], { 1: { ...had, repeatIsSecondCopy: true }, 2: had });

    it("splits that tile off alone, drops its typed number and leaves the other to raise the line", async () => {
      const view = await carved();
      expect(split()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair1" });
      expect(tiles()).toHaveLength(2);
      expect(count(1).value).toBe("2");
      view.serve(marked());
      expect(tiles()).toHaveLength(2);
      enter(count(2));
      expect(save()).toHaveBeenCalledExactlyOnceWith({ runId: view.runId, pairId: "pair2", quantity: 1 });
    });

    it("keeps them apart through a number typed and undone", async () => {
      const view = await carved();
      view.serve(marked());
      act(() => count(1).focus());
      type(count(1), "7");
      fireEvent.keyDown(count(1), { key: "Escape" });
      expect(tiles()).toHaveLength(2);
      type(count(1), "");
      act(() => count(1).blur());
      expect(tiles()).toHaveLength(2);
    });

    it("lets go once the split scan is set aside and brought back", async () => {
      const view = await carved();
      view.serve([scan(1, { ...had, setAside: true }), scan(2, had)]);
      fireEvent.click(screen.getByRole("button", { name: `Bring back ${LABEL}` }));
      view.serve(merged([1, 2], { 1: had, 2: had }));
      expect(tiles()).toHaveLength(1);
    });
  });

  describe("several tiles of one card say which", () => {
    it("a merged tile beside a split one numbers the tile by card and its photos by scan", () => {
      show([...merged([1, 2]), scan(3, { repeatIsSecondCopy: true })]);
      expect(screen.getByRole("article", { name: `${LABEL}, card 1 of 2` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Open front of ${LABEL}, card 1 of 2, scan 2 of 2` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Open front of ${LABEL}, card 2 of 2` })).toBeTruthy();
    });

    const described = (el: HTMLElement) =>
      el
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)!.textContent)
        .join(" ");

    it("numbers each tile's controls and what describes them; a lone or merged tile stays plain", () => {
      const view = show([scan(1, { repeatIsSecondCopy: true }), scan(2, { repeatIsSecondCopy: true })]);
      for (const n of [1, 2]) {
        const of = `${LABEL}, card ${n} of 2`;
        expect(screen.getByRole("article", { name: of })).toBeTruthy();
        for (const name of [`Save ${of}`, `Review ${of}`, `Open front of ${of}`, `Open back of ${of}`]) {
          expect(screen.getByRole("button", { name })).toBeTruthy();
        }
        expect(screen.getByRole("textbox", { name: `Serial number, ${of}` })).toBeTruthy();
        expect(described(count(n))).toContain(`${LABEL}, card ${n} of 2`);
      }
      view.serve(merged([1, 2]));
      expect(screen.getByRole("article", { name: LABEL })).toBeTruthy();
      expect(described(count(1))).toContain(LABEL);
      expect(described(count(1))).not.toContain(`${LABEL}, card`);
    });

    it("numbers the Price field on a box run", () => {
      mocks.data.common = { v1: 0.25 };
      show([scan(1), scan(2)], { homeKind: "box" });
      expect(screen.getByRole("textbox", { name: `Price, ${LABEL}, card 2 of 2` })).toBeTruthy();
    });
  });

  describe("several tiles of one card sit side by side", () => {
    const apart = { repeatIsSecondCopy: true };
    const other = (n: number) => scan(n, { cardId: `card${n}`, card: card(n) });
    /** The lane's tiles as drawn, by their Count fields. */
    const order = () => Array.from(document.querySelectorAll("[data-intake-qty]"), (el) => el.getAttribute("data-intake-qty"));
    const serverOrder = () => [scan(1, apart), other(3), scan(2, apart), other(4)];

    it("draws them at the place of the first, each saying Card N of M once to a screen reader", async () => {
      const view = show(serverOrder());
      expect(order()).toEqual(["pair1", "pair2", "pair3", "pair4"]);
      for (const n of [1, 2]) {
        const tile = screen.getByRole("article", { name: `${LABEL}, card ${n} of 2` });
        expect(within(tile).getByText(`Card ${n} of 2`).getAttribute("aria-hidden")).toBe("true");
      }
      expect(screen.getAllByText(/^Card \d of \d$/)).toHaveLength(2);
      await expectAccessibleInBothModes(view.container, { label: "Intake, two tiles of one card", rerender: view.again });
    });

    it("leaves a lane with no such tiles in the server's order, with no line", () => {
      show([other(5), scan(1), other(3)]);
      expect(order()).toEqual(["pair5", "pair1", "pair3"]);
      expect(screen.queryByText(/^Card \d of \d$/)).toBeNull();
    });

    it("a split leaves another tile's focus and typed number on the same field", () => {
      const view = show([...merged([1]), other(3), other(4)]);
      const field = count(3);
      act(() => field.focus());
      type(field, "6");
      view.serve([scan(1, apart), other(3), scan(2, apart), other(4)]);
      expect(order()).toEqual(["pair1", "pair2", "pair3", "pair4"]);
      expect(count(3)).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("6");
    });

    it("a tile that moves up to its twin keeps its field, focus and typed number", () => {
      const view = show([scan(1, apart), other(3), other(2)]);
      const field = count(2);
      act(() => field.focus());
      type(field, "6");
      view.serve([scan(1, apart), other(3), scan(2, apart)]);
      expect(order()).toEqual(["pair1", "pair2", "pair3"]);
      expect(count(2)).toBe(field);
      expect(document.activeElement).toBe(field);
      expect(field.value).toBe("6");
    });

    it("the keys step through the drawn order", async () => {
      show(serverOrder());
      act(() => count(1).focus());
      fireEvent.keyDown(count(1), { key: "j" });
      await frames();
      expect(document.activeElement).toBe(count(2));
      fireEvent.keyDown(count(2), { key: "j" });
      await frames();
      expect(document.activeElement).toBe(count(3));
    });

    it("saving the first lands on the one beside it, which stays where it was", async () => {
      const view = show([other(5), ...serverOrder().slice(0, 3)]);
      expect(order()).toEqual(["pair5", "pair1", "pair2", "pair3"]);
      view.serve(serverOrder().slice(0, 3));
      act(() => count(1).focus());
      enter(count(1));
      await frames();
      expect(document.activeElement).toBe(count(2));
      view.serve([scan(1, { ...apart, savedAt: 1, savedCopyId: "c1", savedQuantity: 1 }), other(3), scan(2, apart)]);
      expect(order()).toEqual(["pair2", "pair3"]);
      expect(document.activeElement).toBe(count(2));
      expect(screen.queryByText(/^Card \d of \d$/)).toBeNull();
    });
  });

  describe("the repeat still asked about", () => {
    const QUESTION = "This card is already in this run. Is it a second copy, or the same card scanned twice?";
    const repeat = () => scan(2, { tile: tileOf([2], { asksRepeat: true }), bulkGroup: undefined });
    const second = `${LABEL}, card 2 of 2`;
    const tile = () => screen.getByRole("article", { name: second });

    it("holds Count, Save and Fits, says why, and asks", async () => {
      mocks.data.containers = [{ id: "b1", kind: "binder", name: "Rookies", smartRule: { combine: "all", terms: [] }, count: null }];
      mocks.oneOff.mockResolvedValue([{ cardId: "card1", binders: [{ id: "b1", name: "Rookies" }] }]);
      const view = show([scan(1), repeat()]);
      expect(within(tile()).getByText(QUESTION)).toBeTruthy();
      expect(count(2).disabled).toBe(true);
      expect(count(1).disabled).toBe(false);
      const saveIt = screen.getByRole("button", { name: `Save ${second}` });
      expect(saveIt.getAttribute("aria-disabled")).toBe("true");
      expect(document.getElementById(saveIt.getAttribute("aria-describedby")!)!.textContent).toBe(
        "Say whether this is a second copy first.",
      );
      const fit = await screen.findByRole("button", { name: `Fits: Rookies, file ${second} here` });
      expect(fit.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(saveIt);
      expect(mocks.data.worded).toEqual([]);
      expect(save()).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Save 1 matched" })).toBeTruthy();
      await expectAccessibleInBothModes(view.container, { label: "Intake, a repeat asked about", rerender: view.again });
    });

    it("\"Second copy\" splits that scan; \"Same card, set it aside\" sets it aside", () => {
      const { runId } = show([scan(1), repeat()]);
      fireEvent.click(within(tile()).getByRole("button", { name: "Second copy" }));
      expect(split()).toHaveBeenCalledExactlyOnceWith({ runId, pairId: "pair2" });
      fireEvent.click(within(tile()).getByRole("button", { name: "Same card, set it aside" }));
      expect(mocks.mutation("intakeRuns.setIntakeMatchAside")).toHaveBeenCalledExactlyOnceWith({
        runId,
        pairId: "pair2",
        setAside: true,
      });
    });

    it("the drawer asks too, and setting it aside there closes it", async () => {
      const { runId } = show([scan(1), repeat()]);
      fireEvent.click(screen.getByRole("button", { name: `Review ${second}` }));
      const drawer = within(screen.getByRole("dialog"));
      expect(drawer.getByText(QUESTION)).toBeTruthy();
      fireEvent.click(drawer.getByRole("button", { name: "Same card, set it aside" }));
      expect(mocks.mutation("intakeRuns.setIntakeMatchAside")).toHaveBeenCalledWith({ runId, pairId: "pair2", setAside: true });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    const answered = () => [scan(1), scan(2, { repeatIsSecondCopy: true })];
    const review = () => screen.getByRole("button", { name: `Review ${second}` });

    it("\"Second copy\" on the tile rests on Review, then lands on that Count once it enables", async () => {
      const view = show([scan(1), repeat()]);
      fireEvent.click(within(tile()).getByRole("button", { name: "Second copy" }));
      await frames();
      // Not answered yet (or refused): focus stays on the card.
      expect(document.activeElement).toBe(review());
      view.serve(answered());
      expect(document.activeElement).toBe(count(2));
    });

    it("\"Second copy\" in the drawer lands on the drawer's Count once it enables", async () => {
      const view = show([scan(1), repeat()]);
      fireEvent.click(review());
      const drawer = within(screen.getByRole("dialog"));
      fireEvent.click(drawer.getByRole("button", { name: "Second copy" }));
      await frames();
      expect(document.activeElement).toBe(drawer.getByRole("heading", { level: 2 }));
      view.serve(answered());
      expect(document.activeElement).toBe(drawer.getByRole("textbox", { name: "Count" }));
    });

    it("\"Second copy\" in the drawer scrolls to a Count that is already enabled", async () => {
      const view = show([scan(1), repeat()]);
      fireEvent.click(review());
      const drawer = within(screen.getByRole("dialog"));
      fireEvent.click(drawer.getByRole("button", { name: "Second copy" }));
      // The answer lands before focus is placed. On a short screen the row flows, so focus must scroll to it.
      view.serve(answered());
      const qty = drawer.getByRole("textbox", { name: "Count" });
      const focus = vi.spyOn(qty, "focus");
      await frames();
      expect(document.activeElement).toBe(qty);
      expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: false });
    });

    it.each(["tile", "drawer"])("\"Second copy\" on the %s leaves focus where the collector has since put it", async (from) => {
      const view = show([scan(1), repeat()]);
      if (from === "drawer") fireEvent.click(review());
      const scope = () => within(from === "drawer" ? screen.getByRole("dialog") : tile());
      fireEvent.click(scope().getByRole("button", { name: "Second copy" }));
      await frames();
      const rest = from === "drawer" ? scope().getByRole("heading", { level: 2 }) : review();
      expect(document.activeElement).toBe(rest);
      const serial = scope().getByRole<HTMLInputElement>("textbox", { name: /^Serial number/ });
      act(() => serial.focus());
      view.serve(answered());
      expect(document.activeElement).toBe(serial);
    });

    it("a typed serial is kept on the row before the save, and the question shows when the server flags it", () => {
      const view = show([scan(1)]);
      const serial = screen.getByRole("textbox", { name: `Serial number, ${LABEL}` });
      type(serial as HTMLInputElement, "3/50");
      enter(serial);
      const kept = mocks.mutation("intakeRuns.setIntakeMatchSerial");
      expect(kept.mock.invocationCallOrder[0]).toBeLessThan(save().mock.invocationCallOrder[0]);
      view.serve([scan(1, { serialNumber: "3/50", tile: tileOf([1], { asksRepeat: true }) })]);
      expect(screen.getByText(QUESTION)).toBeTruthy();
    });
  });

  describe("a serial typed on the only tile, which holds several scans", () => {
    const numbered = { serialNumber: "3/99", tile: tileOf([1]) };
    const saved = { serialNumber: "3/99", savedAt: 5, savedCopyId: "copy1", savedQuantity: 1 };
    const enterSerial = () => {
      const serial = screen.getByRole<HTMLInputElement>("textbox", { name: `Serial number, ${LABEL}` });
      act(() => serial.focus());
      type(serial, "3/99");
      enter(serial);
    };

    it.each([
      ["the serial lands, then the save", true],
      ["both land at once", false],
    ])("leaves focus on the other scans' Count: %s", async (_label, twoSteps) => {
      // A frame an earlier test asked for runs first, not over this one's focus.
      await frames();
      const view = show(merged([1, 2, 3]));
      enterSerial();
      await frames();
      if (twoSteps) view.serve([scan(1, numbered), ...merged([2, 3])]);
      view.serve([scan(1, saved), ...merged([2, 3])]);
      await frames();
      expect(document.activeElement).toBe(count(2));
    });

    it("the same from the drawer, which closes onto it", async () => {
      await frames();
      const view = show(merged([1, 2]));
      fireEvent.click(screen.getByRole("button", { name: `Review ${LABEL}` }));
      const serial = within(screen.getByRole("dialog")).getByRole<HTMLInputElement>("textbox", { name: `Serial number, ${LABEL}` });
      act(() => serial.focus());
      type(serial, "3/99");
      enter(serial);
      view.serve([scan(1, numbered), scan(2)]);
      view.serve([scan(1, saved), scan(2)]);
      await frames();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(count(2));
    });
  });

  it("a saved tile is one line: the scans saved with it show nowhere", () => {
    show([
      scan(1, { savedAt: 5, savedCopyId: "copy1", savedQuantity: 2 }),
      scan(2, { savedAt: 5, savedQuantity: 0 }),
    ]);
    expect(screen.getByRole("region", { name: "Saved, 1" })).toBeTruthy();
    expect(screen.getByText("Saved +2")).toBeTruthy();
    expect(screen.queryByText("Saved +0")).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
  });
});

describe("NEO-1087: a Needs you tile copies a line to search for comps", () => {
  const CARD = "#LA-ML Makai Lemon";
  const LINE = "2026 Stadium Club Lonestar Autographs Makai Lemon";
  const row = (extra: Record<string, unknown> = {}) => ({
    _id: "match1",
    pairId: "pair1",
    frontIndex: 0,
    backIndex: 1,
    cardId: "card1",
    card: { _id: "card1", cardNumber: "LA-ML", cardName: "Makai Lemon" },
    candidates: [],
    variations: [],
    band: "matched",
    setAside: false,
    byUser: false,
    compsLine: LINE,
    ...extra,
  });
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  });

  const show = (run: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(0), photo(1)] });
    mocks.data.run = { ...(mocks.data.run as object), ...run };
    mocks.data.pairs = [{ frontIndex: 0, backIndex: 1 }];
    mocks.data.matches = [row(extra)];
    return render(<Tab runId={runId} />);
  };
  const press = async (name: string) => {
    const button = await screen.findByRole("button", { name });
    await act(async () => void fireEvent.click(button));
    return button;
  };
  /** The button's own live region. */
  const said = (button: HTMLElement) => button.parentElement!.querySelector('[role="status"]')!.textContent;

  it("copies the server's line for the card, and saves nothing", async () => {
    show({});
    const button = await press(`Copy ${CARD}`);
    expect(writeText).toHaveBeenCalledWith(LINE);
    expect(said(button)).toBe("Copied");
    // Enter and Space press the button itself: the tile's card keys leave them be.
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: " " });
    await frames();
    expect(mocks.mutation("intakeRuns.saveIntakeMatch")).not.toHaveBeenCalled();
  });

  it("a refused copy shows the line itself, and selecting it doesn't jump to Count", async () => {
    writeText.mockImplementation(() => Promise.reject(new Error("denied")));
    show({});
    const button = await press(`Copy ${CARD}`);
    expect(said(button)).toBe(`Copy failed — select and copy: ${LINE}`);
    button.focus();
    fireEvent.click(button.parentElement!.querySelector('[role="status"]')!);
    expect(document.activeElement).toBe(button);
    // The title beside it still does.
    fireEvent.click(screen.getByText(CARD, { selector: "p" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Count" }));
  });

  it("sits beside the title, outside the text that describes Count", async () => {
    show({});
    const button = await screen.findByRole("button", { name: `Copy ${CARD}` });
    const count = screen.getByRole("textbox", { name: "Count" });
    const title = document.getElementById(count.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(title.textContent).toBe(CARD);
    expect(title.contains(button)).toBe(false);
  });

  it("on a wide run copies the line that comes with the card", async () => {
    show(
      { variantId: undefined, variantName: undefined, scope: { kind: "any" }, pickTitle: "Any sport" },
      { checklistId: "list1", cardTitle: "2026 Stadium Club Lonestar Autographs" },
    );
    await press(`Copy ${CARD}`);
    expect(writeText).toHaveBeenCalledWith(LINE);
  });

  it("a card picked again starts over: no \"Copied\" left from the last one", async () => {
    const view = show({});
    expect(said(await press(`Copy ${CARD}`))).toBe("Copied");
    mocks.data.matches = [row({ cardId: "card2", card: { _id: "card2", cardNumber: "LA-CP", cardName: "Cole Payton" }, byUser: true })];
    view.rerender(<Tab runId={(mocks.data.run as { _id: never })._id} />);
    expect(said(await screen.findByRole("button", { name: "Copy #LA-CP Cole Payton" }))).toBe("");
  });

  it("has no button while no card is picked", async () => {
    show({}, { cardId: undefined, card: null, compsLine: undefined, band: "none", reason: "noMatch" });
    await screen.findByRole("button", { name: /^Review / });
    expect(screen.queryByRole("button", { name: /^Copy / })).toBeNull();
  });

  const SOLD = "https://www.ebay.com/sch/i.html?_nkw=makai&LH_Sold=1&LH_Complete=1";
  const soldLink = () => screen.queryByRole("link", { name: `eBay sold listings for ${CARD}, opens in a new tab` });

  it("NEO-1098: links the card's eBay sold search beside the copy button, on a wide run too", async () => {
    show({}, { soldSearchUrl: SOLD });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    expect(soldLink()!.getAttribute("href")).toBe(SOLD);
    expect(soldLink()!.getAttribute("target")).toBe("_blank");
    cleanup();
    show(
      { variantId: undefined, variantName: undefined, scope: { kind: "any" }, pickTitle: "Any sport" },
      { checklistId: "list1", soldSearchUrl: SOLD },
    );
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    expect(soldLink()!.getAttribute("href")).toBe(SOLD);
  });

  const SEEN_BOTH = { lastSoldCents: 46, lowestListedCents: 25 };
  const CAVEAT = "Doesn't cover every marketplace.";
  const lastSold = `$0.46 last sold, fills 0.46, for ${CARD}`;
  const lowestListed = `$0.25 lowest listed, fills 0.25, for ${CARD}`;
  const lane = () => screen.getByRole("region", { name: /^Needs you/ });

  it("NEO-1098: a box run's seen prices are quick prices, asked once in the run's condition", async () => {
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    const tile = screen.getByRole("article", { name: CARD });
    const names = within(tile)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? "")
      .filter((name) => name.includes(", fills "));
    // In the one list, after the run's shortcuts.
    expect(names.slice(-2)).toEqual([lastSold, lowestListed]);
    expect(names.slice(0, -2).every((name) => name.includes("quick price"))).toBe(true);
    // No sentence on the card, and the caveat once, after the lane's last card.
    expect(within(tile).queryByText(/we've seen/)).toBeNull();
    expect(within(tile).queryByText(CAVEAT)).toBeNull();
    expect(screen.getAllByText(CAVEAT)).toHaveLength(1);
    const footnote = within(lane()).getByText(CAVEAT);
    expect(footnote.getAttribute("data-price-caveat")).toBe("footnote");
    expect(tile.compareDocumentPosition(footnote)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(footnote).toBe(lane().lastElementChild);
    expect(mocks.data.salesAsked.at(-1)).toEqual([{ cardId: "card1", condition: "Good", graded: false }]);
    expect(soldLink()).toBeNull();
  });

  const keyOf = () => lane().querySelector<HTMLElement>("[data-seen-price-key]");
  /** The key's words a sighted collector sees. */
  const keyed = () =>
    Array.from(keyOf()?.children ?? [])
      .filter((el) => !el.className.includes("invisible"))
      .map((el) => el.textContent);

  it("NEO-1098: a tile's seen prices carry no captions; the column has one key, beside the Save buttons", async () => {
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: lowestListed });
    const tile = screen.getByRole("article", { name: CARD });
    expect(within(tile).queryByText("Last sold")).toBeNull();
    expect(within(tile).queryByText("Lowest listed")).toBeNull();
    expect(keyed()).toEqual(["Last sold", "Lowest listed"]);
    expect(keyOf()!.parentElement).toBe(within(lane()).getByRole("button", { name: /^Save \d+ matched$/ }).parentElement);
  });

  it("NEO-1098: the key shows only what a card there shows, and only on a box run", async () => {
    mocks.data.sales = new Map([["card1|Good", { lowestListedCents: 25 }]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: lowestListed });
    expect(keyed()).toEqual(["Lowest listed"]);
    cleanup();
    mocks.data.sales = new Map();
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    // Its room is held for the prices to land in.
    expect(keyOf()).not.toBeNull();
    expect(keyed()).toEqual([]);
    cleanup();
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    expect(keyOf()).toBeNull();
  });

  it("NEO-1098: a tile reads × and $, its fields keeping their names, on one row with Save", async () => {
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    const tile = within(screen.getByRole("article", { name: CARD }));
    const count = tile.getByRole("textbox", { name: "Count" }) as HTMLInputElement;
    const price = tile.getByRole("textbox", { name: `Price, ${CARD}` }) as HTMLInputElement;
    expect(count.labels![0].textContent).toBe("×");
    expect(price.labels![0].textContent).toBe("$");
    expect(tile.queryByText("Count")).toBeNull();
    expect(tile.queryByText("Price $")).toBeNull();
    const row = tile.getByRole("button", { name: `Save ${CARD}` }).parentElement!;
    expect(row.contains(count)).toBe(true);
    expect(row.contains(price)).toBe(true);
    // The drawer keeps its words.
    fireEvent.click(tile.getByRole("button", { name: `Review ${CARD}` }));
    const drawer = within(await screen.findByRole("dialog"));
    expect((drawer.getByRole("textbox", { name: "Count" }) as HTMLInputElement).labels![0].textContent).toBe("Count");
    expect((drawer.getByRole("textbox", { name: `Price, ${CARD}` }) as HTMLInputElement).labels![0].textContent).toBe("Price $");
  });

  it("NEO-1098: a press fills the price with that exact amount, keeps it, and saves no card", async () => {
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    const price = screen.getByRole("textbox", { name: `Price, ${CARD}` }) as HTMLInputElement;
    const described = price.getAttribute("aria-describedby");
    fireEvent.click(screen.getByRole("button", { name: lastSold }));
    expect(price.value).toBe("0.46");
    expect(document.activeElement).toBe(price);
    expect([price.selectionStart, price.selectionEnd]).toEqual([0, 4]);
    expect(screen.getByRole("article", { name: CARD })).toBeTruthy();
    expect(price.getAttribute("aria-describedby")).toBe(described);
    fireEvent.click(screen.getByRole("button", { name: lowestListed }));
    expect(price.value).toBe("0.25");
  });

  it("NEO-1098: one value shows one button, and none shows nothing", async () => {
    mocks.data.sales = new Map([["card1|Good", { lowestListedCents: 25 }]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: lowestListed });
    expect(screen.queryByRole("button", { name: /last sold, fills/ })).toBeNull();
    cleanup();
    mocks.data.sales = new Map();
    show({ homeKind: "box", defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    expect(screen.queryByRole("button", { name: /(last sold|lowest listed), fills/ })).toBeNull();
    expect(screen.queryByText(CAVEAT)).toBeNull();
  });

  it("NEO-1098: the review drawer's price has the same two, and says the caveat once itself", async () => {
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ homeKind: "box", defaults: { condition: "Good" } });
    fireEvent.click(await screen.findByRole("button", { name: `Review ${CARD}` }));
    const drawer = await screen.findByRole("dialog");
    // No column key in the drawer: each button keeps its caption.
    expect(within(drawer).getByText("Last sold")).toBeTruthy();
    expect(within(drawer).getByText("Lowest listed")).toBeTruthy();
    const caveat = within(drawer).getByText(CAVEAT);
    expect(caveat.getAttribute("data-price-caveat")).toBe("form");
    expect(caveat.className).toContain("w-full");
    // The lane's stays as it was, behind the modal.
    expect(within(lane()).getAllByText(CAVEAT)).toHaveLength(1);
    expect(screen.getAllByText(CAVEAT)).toHaveLength(2);
    fireEvent.click(within(drawer).getByRole("button", { name: lastSold }));
    expect((within(drawer).getByRole("textbox", { name: `Price, ${CARD}` }) as HTMLInputElement).value).toBe("0.46");
  });

  it("NEO-1098: a review drawer with no seen price says no caveat", async () => {
    mocks.data.sales = new Map();
    show({ homeKind: "box", defaults: { condition: "Good" } });
    fireEvent.click(await screen.findByRole("button", { name: `Review ${CARD}` }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByRole("textbox", { name: `Price, ${CARD}` })).toBeTruthy();
    expect(within(drawer).queryByText(CAVEAT)).toBeNull();
  });

  it("NEO-1098: a binder run has no price field, so it shows neither value", async () => {
    mocks.data.sales = new Map([["card1|Good", SEEN_BOTH]]);
    show({ defaults: { condition: "Good" } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    expect(screen.queryByRole("button", { name: /(last sold|lowest listed), fills/ })).toBeNull();
    expect(screen.queryByText(CAVEAT)).toBeNull();
  });

  it("NEO-1098: a graded run asks as graded and shows none", async () => {
    mocks.data.sales = new Map([["card1|", { lastSoldCents: 46 }]]);
    show({ homeKind: "box", defaults: { grading: { grader: "PSA", grade: "10" } } });
    await screen.findByRole("button", { name: `Copy ${CARD}` });
    // A box run: the price field is there, with nothing seen beside it.
    expect(screen.getByRole("textbox", { name: `Price, ${CARD}` })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /(last sold|lowest listed), fills/ })).toBeNull();
    expect(screen.queryByText(CAVEAT)).toBeNull();
    expect(mocks.data.salesAsked.at(-1)).toEqual([{ cardId: "card1", condition: undefined, graded: true }]);
  });
});

describe("NEO-1098: a one-checklist tile whose serial is still being read", () => {
  const READING = "Still reading the serial number.";
  const rowOf = (extra: Record<string, unknown> = {}) => ({
    _id: "match1",
    pairId: "pair1",
    frontIndex: 2,
    backIndex: 3,
    cardId: "card1",
    card: { _id: "card1", cardNumber: "1", cardName: "Player 1" },
    candidates: [],
    variations: [],
    band: "matched",
    bulkGroup: "matched",
    reason: "numberAndPlayer",
    confidence: 97,
    haveHere: 0,
    hasPrintRun: false,
    checkState: "pending",
    ...extra,
  });
  const show = (row: ReturnType<typeof rowOf>) => {
    const runId = freshRunId();
    setRun(runId, { images: [photo(2), photo(3)] });
    mocks.data.pairs = [{ frontIndex: 2, backIndex: 3 }];
    mocks.data.matches = [row];
    const view = render(<Tab runId={runId} />);
    return {
      answer: (next: ReturnType<typeof rowOf>) => {
        mocks.data.matches = [next];
        view.rerender(<Tab runId={runId} />);
      },
    };
  };
  const serialBox = () => screen.queryByRole("textbox", { name: "Serial number, #1 Player 1" });
  const review = () => screen.getByRole("button", { name: "Review #1 Player 1" });

  it("says so where the field would be, and drops the line when the read ends, the keyboard staying put", () => {
    const view = show(rowOf());
    expect(screen.getByText(READING)).toBeTruthy();
    expect(serialBox()).toBeNull();
    act(() => review().focus());
    view.answer(rowOf({ checkState: "done" }));
    expect(screen.queryByText(READING)).toBeNull();
    expect(serialBox()).toBeNull();
    expect(document.activeElement).toBe(review());
  });

  it("says no line of its own where the field is already there", () => {
    show(rowOf({ hasPrintRun: true }));
    expect(serialBox()).not.toBeNull();
    // The field says it, to a screen reader only.
    expect(screen.getByText(READING).classList.contains("sr-only")).toBe(true);
  });
});
