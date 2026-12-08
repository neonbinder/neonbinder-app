import { demoCard } from "../../data/demoStore";
import { playerNames } from "../../data/labels";
import type {
  ListingProblemReason,
  PlatformSyncStatus,
  QueuedSyncCard,
  QueuedSyncSet,
  SyncProblem,
  SyncSetResult,
  SyncStatus,
  SyncStep,
} from "../../data/types";
import { cards as fixtureCards } from "@/app/collection/prototypes/_shared/data";

/**
 * NEO-759 — the Sync status demo's fake data, in the real `SyncStatus`
 * shape (`../../data/types`), so the screen draws it as it draws the real one. Every card a problem or a queued row
 * names is a card of the demo's own catalog, so its link opens the real demo
 * card drawer.
 *
 * The cast: a 2024 Topps Chrome Refractor sync going up to eBay now; two cards
 * queued and a 300-card set waiting on eBay; a Score Gold
 * Zone card eBay turned down; a card with no league on eBay; a BuySportsCards sync that came back unreadable; a card with no BuySportsCards match (the dashboard demo's); a MySlabs rejection;
 * and a few sets that simply went up.
 *
 * Nothing here is marketplace data. The held-back reasons that are no error
 * (a price not set, a card with no photo) are deliberately absent: the
 * screen never shows them, and the unit test hands them in to prove it.
 */

/** The demo card at (set, variant name, number): exactly one, or the fixture is wrong. */
function cardAt(setId: string, variantName: string | null, cardNumber: string) {
  const hits = fixtureCards.filter(
    (c) => c.setId === setId && c.variantPath.name === variantName && c.cardNumber === cardNumber && c.variation === null,
  );
  if (hits.length !== 1) throw new Error(`sync status demo fixture: ${setId} ${variantName ?? "Base"} #${cardNumber} matched ${hits.length}`);
  const card = demoCard(hits[0].id);
  if (!card) throw new Error(`sync status demo fixture: no demo card ${hits[0].id}`);
  return card;
}

function problem(
  at: [setId: string, variant: string | null, number: string],
  reason: ListingProblemReason,
  detail?: string,
): SyncProblem {
  const card = cardAt(...at);
  return {
    reason,
    cardId: card.id,
    cardNo: card.cardNumber,
    cardLabel: playerNames(card),
    ...(detail !== undefined ? { detail } : {}),
  };
}

function queued(at: [string, string | null, string], setLabel: string, variantId: string, changedAt: number): QueuedSyncCard {
  const card = cardAt(...at);
  return { cardId: card.id, cardNo: card.cardNumber, cardLabel: playerNames(card), variantId, setLabel, changedAt };
}

const MIN = 60_000;

/** A finished run's counts: what the screen reads is `listed` alone. */
function listed(n: number): SyncSetResult["counts"] {
  return { listed: n, pushed: 0, zeroed: 0, skipped: 0 };
}

function ok(variantId: string, setLabel: string, at: number, n: number): SyncSetResult {
  return { variantId, setLabel, status: "idle", lastRunAt: at, lastSuccessAt: at, counts: listed(n), problems: [], problemsTotal: 0 };
}

const CHROME = "2024-topps-chrome-baseball";
const SCORE = "2024-score-football";
const FINEST = "1993-finest-baseball";
const CONTENDERS = "1996-playoff-contenders";
const UPPER_DECK = "1996-97-upper-deck-hockey";

const CHROME_REFRACTOR = { id: `${CHROME}:refractor`, label: "2024 Topps Chrome Refractor" };
const CHROME_BASE = { id: `${CHROME}:base`, label: "2024 Topps Chrome Base" };
const CHROME_AUTOS = { id: `${CHROME}:chrome-rookie-autographs`, label: "2024 Topps Chrome Chrome Rookie Autographs" };
const SCORE_GOLD_ZONE = { id: `${SCORE}:gold-zone`, label: "2024 Score Gold Zone" };
const FINEST_BASE = { id: `${FINEST}:base`, label: "1993 Topps Finest Base" };
const FINEST_REFRACTOR = { id: `${FINEST}:refractor`, label: "1993 Topps Finest Refractor" };
const CONTENDERS_BASE = { id: `${CONTENDERS}:base`, label: "1996 Playoff Contenders Base" };
const UPPER_DECK_BASE = { id: `${UPPER_DECK}:base`, label: "1996-97 Upper Deck Base" };
const SCORE_1989 = { id: "1989-score-football:base", label: "1989 Score Base" };

/** The eBay run going now, three steps in: gathered and photos up, the cards going live. */
const EBAY_STEPS: SyncStep[] = [
  { kind: "check", status: "done" },
  { kind: "photos", status: "done" },
  { kind: "items", status: "working" },
  { kind: "offers", status: "waiting" },
  { kind: "publish", status: "waiting" },
  { kind: "withdraw", status: "waiting" },
];

const NOT_ON_HOLD = { connected: true, listing: true, needsReauth: false, paused: false, sellerConflict: false };

/** Cards listed now on each platform. A set list is capped, so this is its own number. */
const LISTED_TOTAL = { bsc: 1284, ebay: 342, myslabs: 27 } as const;

/**
 * What waits for the next sync on each platform, by set, with the server's
 * own counts: two single cards in a set (listed card by card) and a big set
 * on eBay (one line, 300 cards; the server names a few of them at most, so
 * the count is not the length of any list).
 */
function queuedSets(now: number): { bsc: QueuedSyncSet[]; ebay: QueuedSyncSet[] } {
  return {
    bsc: [
      {
        variantId: CHROME_BASE.id,
        setLabel: CHROME_BASE.label,
        count: 1,
        oldestAt: now - 3 * MIN,
        cards: [queued([CHROME, null, "2"], CHROME_BASE.label, CHROME_BASE.id, now - 3 * MIN)],
      },
    ],
    ebay: [
      {
        variantId: CHROME_BASE.id,
        setLabel: CHROME_BASE.label,
        count: 1,
        oldestAt: now - 6 * MIN,
        cards: [queued([CHROME, null, "3"], CHROME_BASE.label, CHROME_BASE.id, now - 6 * MIN)],
      },
      { variantId: FINEST_BASE.id, setLabel: FINEST_BASE.label, count: 300, oldestAt: now - 48 * MIN },
    ],
  };
}

/** The fake collector's Sync status at `now`. */
export function demoSyncStatus(now: number): SyncStatus {
  const waiting = queuedSets(now);
  const bsc: PlatformSyncStatus = {
    ...NOT_ON_HOLD,
    platform: "bsc",
    running: null,
    lastDrainAt: now - 11 * MIN,
    scheduledAt: now + 4 * MIN,
    queued: { cards: [], more: false },
    queuedSets: waiting.bsc,
    listedTotal: LISTED_TOTAL.bsc,
    sets: [
      ok(CHROME_REFRACTOR.id, CHROME_REFRACTOR.label, now - 11 * MIN, 38),
      {
        variantId: CONTENDERS_BASE.id,
        setLabel: CONTENDERS_BASE.label,
        status: "error",
        lastRunAt: now - 26 * MIN,
        lastError: "BuySportsCards sent back something we couldn't read. Nothing went up this run.",
        problems: [],
        problemsTotal: 0,
      },
      {
        // The dashboard's demo tells the same story: this set's #2 has no BuySportsCards match yet (`app/dashboard/fake-data.ts`, "sync-bsc-finest").
        ...ok(FINEST_BASE.id, FINEST_BASE.label, now - 3 * 60 * MIN, 31),
        problems: [problem([FINEST, null, "2"], "noLink")],
        problemsTotal: 1,
      },
      ok(UPPER_DECK_BASE.id, UPPER_DECK_BASE.label, now - 5 * 60 * MIN, 24),
      ok(SCORE_1989.id, SCORE_1989.label, now - 26 * 60 * MIN, 52),
    ],
  };

  const ebay: PlatformSyncStatus = {
    ...NOT_ON_HOLD,
    platform: "ebay",
    running: { startedAt: now - 2 * MIN, setLabel: CHROME_REFRACTOR.label, variantId: CHROME_REFRACTOR.id, steps: EBAY_STEPS },
    lastDrainAt: now - 41 * MIN,
    queued: { cards: [], more: false },
    queuedSets: waiting.ebay,
    listedTotal: LISTED_TOTAL.ebay,
    sets: [
      {
        variantId: CHROME_REFRACTOR.id,
        setLabel: CHROME_REFRACTOR.label,
        status: "running",
        lastRunAt: now - 2 * MIN,
        problems: [],
        problemsTotal: 0,
        steps: EBAY_STEPS,
      },
      {
        variantId: SCORE_GOLD_ZONE.id,
        setLabel: SCORE_GOLD_ZONE.label,
        status: "idle",
        lastRunAt: now - 41 * MIN,
        counts: listed(12),
        // The rejection is an error; the unpriced card beside it is not, and never shows.
        problems: [problem([SCORE, "Gold Zone", "301"], "rejected", "It didn't go live."), problem([SCORE, "Gold Zone", "1"], "noPrice")],
        problemsTotal: 2,
      },
      {
        variantId: CHROME_AUTOS.id,
        setLabel: CHROME_AUTOS.label,
        status: "idle",
        lastRunAt: now - 2 * 60 * MIN,
        counts: listed(2),
        problems: [problem([CHROME, "Chrome Rookie Autographs", "RA-JH"], "noLeague")],
        problemsTotal: 1,
      },
      ok(FINEST_BASE.id, FINEST_BASE.label, now - 3 * 60 * MIN, 12),
      ok(CONTENDERS_BASE.id, CONTENDERS_BASE.label, now - 4 * 60 * MIN, 9),
      ok(UPPER_DECK_BASE.id, UPPER_DECK_BASE.label, now - 5 * 60 * MIN, 17),
    ],
  };

  const myslabs: PlatformSyncStatus = {
    ...NOT_ON_HOLD,
    platform: "myslabs",
    running: null,
    lastDrainAt: now - 57 * MIN,
    queued: { cards: [], more: false },
    queuedSets: [],
    listedTotal: LISTED_TOTAL.myslabs,
    sets: [
      ok(CHROME_REFRACTOR.id, CHROME_REFRACTOR.label, now - 12 * MIN, 4),
      {
        variantId: FINEST_REFRACTOR.id,
        setLabel: FINEST_REFRACTOR.label,
        status: "idle",
        lastRunAt: now - 57 * MIN,
        counts: listed(3),
        problems: [problem([FINEST, "Refractor", "5"], "rejected")],
        problemsTotal: 1,
      },
      ok(SCORE_1989.id, SCORE_1989.label, now - 26 * 60 * MIN, 3),
    ],
  };

  return { platforms: [bsc, ebay, myslabs] };
}
