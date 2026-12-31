import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useAction, useConvex, useQuery, type ConvexReactClient } from "convex/react";
import * as Sentry from "@sentry/react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { activateOnEnter } from "@/lib/dom/activate-on-enter";
import { useFieldTestClass } from "@/src/hooks/useFieldTestClass";
import NeonButton from "../modules/NeonButton";
import { mintWaitKey } from "@/lib/marketplace/wait-key";
import { ConfirmDialog } from "../modules/confirm-dialog";
import { SIDE_LABEL, type SyncSide } from "./selector-sync-feedback";
import {
  LiveLine,
  RunGlyph,
  SleeveStrip,
  pulseText,
} from "../modules/RunLedger";
import { ParallelTitlesDoor, type ParallelTitleCount } from "./ParallelTitlesDialog";
// NEO-940: the two sentences moved to `convex/lib/setUp/sentences.ts` (so `convex/`
// can say them); re-exported here for every existing importer.
import { blockedText, failedText, plural } from "../../convex/lib/setUp/sentences";
import { copiedUnlistedText } from "../../convex/lib/setUp/buildNote";
import { BLOCKED_NOTHING_BUILT } from "../../convex/lib/parallelBuildRefusals";

// NEO-325 — the ledger pieces moved to `modules/RunLedger` on their second
// use; re-exported so every existing import of them from here keeps working.
export { SLEEVE_TONE, pulseText } from "../modules/RunLedger";

/**
 * NEO-312 — building an insert's parallels from the insert's own checklist.
 *
 * A parallel is the same checklist as its insert, printed in another colour.
 * So a parallel's cards are a COPY of the insert's NB cards, each re-linked to
 * the parallel's own marketplace card on every side the parallel holds an id
 * for (`convex/parallelChecklistBuild.ts`). Nothing is fetched by name and
 * nothing is matched by hand: there is no pairing dialog, no content review
 * and no entity wizard on a parallel (J4).
 *
 * Two ways in, one server call (`buildParallelChecklist`):
 *
 *   - **After an insert's checklist is saved** (J1), every parallel under it
 *     is built, one at a time, automatically — including the ones that
 *     already have cards, which are rebuilt without a confirm (Jason,
 *     2026-09-28). `useParallelBuildRun` is the runner and
 *     `ParallelBuildPanel` is what it says on screen, under the "Saved N
 *     cards." notice. The operator can stop it between parallels, never
 *     mid-call.
 *   - **On a parallel's own row** (J4), `ParallelBuildButton` stands where the
 *     Sync button stands on every other row: "Build from Anime", or — once the
 *     parallel has cards — "Rebuild from Anime" behind a confirm (J3).
 *
 * ## Where the runner lives
 *
 * In the SET BUILDER (`modules/SetSelector.tsx`), handed down to the
 * checklist — not in the checklist and not in the panel. The operator moves
 * around the set builder while a run goes (into the parallel it just built,
 * up to another variant type, to a sibling insert), and every one of those
 * moves either reuses the checklist through a `cards === undefined` beat or
 * unmounts it outright. The set builder is the one owner that outlives all
 * of them, and it shows the panel itself whenever no checklist is open to
 * show it (hobby review A10).
 *
 * Leaving the set builder entirely does end the run: the call in flight
 * finishes on the server and nothing after it is sent. Two things keep that
 * from being silent: a `beforeunload` prompt while a run is live (closing or
 * reloading the tab), and a record left behind (`leftBehind`) that the next
 * set builder picks up, so the insert's panel reads "stopped when you left".
 *
 * ## One build per parallel, per tab
 *
 * The runner owns the set of parallels with a build in flight (security
 * review 4), and every build goes through it — the automatic run AND the
 * parallel-row button. A button that was unmounted and remounted mid-build
 * still sees its parallel as busy, and the run waits for a manual build of
 * the same parallel to land before rebuilding it. The server has its own
 * guard for everything a tab cannot see.
 *
 * ## Any SOURCE, not only an insert (NEO-321)
 *
 * The copy is the same whatever the parallels are copied FROM, so the runner
 * and the panel speak of a SOURCE: an insert's own checklist (above), or the
 * Base checklist for the base set's parallels — the rows under the variant
 * type whose NB role is `parallel`. The server resolves which (`source` on
 * `getParallelsForBuild`); the client only says where it stands. The Base run
 * is started from `BaseParallelsBuildSection` and only when the operator
 * presses its button (Jason, D2), and a base parallel's own row gets the same
 * "Build from Base" button an insert's parallel has (D3).
 *
 * Every Convex reference is read at CALL time (`convex.query`/`convex.action`
 * inside the run, `useAction` only inside the parallel-row button, which mounts
 * only on a parallel row), so a component test that hand-builds the `api`
 * mock without this module keeps rendering the checklist.
 *
 * Copy is DRAFT (Jason signs off); every string is one constant or one pure
 * function here so the sign-off is one file.
 */

// ---------------------------------------------------------------------------
// The contract (M5). Declared here, not re-derived, so the view is typed
// against what it renders; the calls below are NOT cast, so a server that
// returns a different shape fails the typecheck at the assignment.
// ---------------------------------------------------------------------------

/** One parallel of the source, as `getParallelsForBuild` lists it. */
export type ParallelPlanEntry = {
  _id: Id<"selectorOptions">;
  value: string;
  /** Which marketplace ids the parallel ITSELF holds (M4 — never inherited). */
  owned: { bsc: boolean; sportlots: boolean };
  /** Which sides a build would ask right now (ids complete, not paused). */
  sides: { bsc: boolean; sportlots: boolean };
  hasCards: boolean;
  /**
   * Set when the server already knows a build would be refused — judged by
   * the build's own rules (NEO-496), so a parallel shown buildable here is
   * one the build will try.
   */
  blocked?: string;
  /**
   * NEO-752 — the parallel holds cards in a collection or inventory, so a
   * build never replaces them: it asks the marketplaces for cards the parallel
   * does not have yet and adds only those. Sent in place of `blocked`.
   */
  addOnly?: boolean;
};

/** What the parallels are copied from, as the server resolved it (NEO-321). */
export type ParallelBuildSource = {
  id: Id<"selectorOptions">;
  value: string;
  /**
   * An insert's own checklist, the Base checklist for the base set's
   * parallels, or (NEO-673, a set with no Base) the parallel the operator
   * picked for the others to copy from.
   */
  kind: "insert" | "base" | "chosenParallel";
  hasCards: boolean;
  /**
   * NEO-673 — a chosen parallel only: its index in the type's child order,
   * for the picker to slot it back into the list.
   */
  position?: number;
};

export type ParallelBuildPlan = {
  parallels: ParallelPlanEntry[];
  truncated: boolean;
  /**
   * Optional in this type so the view reads it defensively: a row the server
   * could not resolve a source for answers without one, and the run falls
   * back to what the caller said it stands on.
   */
  source?: ParallelBuildSource | null;
  /** Why there is no `source` (a Parallel variant type with no single Base). */
  sourceBlocked?: string;
  /**
   * NEO-673 — no source, no Base in the set, and parallels to choose from:
   * the panel asks which one the others copy from.
   */
  sourcePickable?: boolean;
};

type SideCounts = { bsc: number; sportlots: number };
/** Card labels ("#12 Player Name"), at most 50 per list. */
type SideCardLists = { bsc: string[]; sportlots: string[] };

export type ParallelBuildResult = {
  status: "built" | "blocked";
  copied: number;
  notCopied: number;
  unlinked: SideCounts;
  ambiguous: SideCounts;
  sidesFetched: SyncSide[];
  sidesSkipped: SyncSide[];
  earlierLinksMissing: SideCounts;
  rebuilt: boolean;
  blockedReason?: string;
  /** Per side: old links that were NOT carried over although the marketplace still lists the card. */
  stillListedNotRelinked: SideCounts;
  /** Per side: old links that pointed at the source's own cards, removed. */
  legacyLinksRemoved: SideCounts;
  skippedChangedSource: number;
  /**
   * Old cards already deleted when a block fired mid-delete — the parallel is
   * short that many cards until it is built again.
   */
  deletedCount?: number;
  /** Per side: cards the parallel's marketplace lists that the source does not have and the build did not keep (a rival, a number too long to store). */
  extraOnMarketplace: {
    bsc: { count: number; cards: string[] };
    sportlots: { count: number; cards: string[] };
  };
  /**
   * NEO-1107 — the parallel's marketplace cards not built because the source
   * leaves them out (counted once across sides).
   */
  leftOutOnSource: { count: number; cards: string[] };
  /** NEO-1107 — no marketplace listed a card: the source was copied unlinked. */
  copiedUnlisted?: true;
  /** NEO-1107 — with `copiedUnlisted`: the parallel's paused sides, not read. */
  sidesPaused?: SyncSide[];
  /** WHICH cards, per bucket — each list capped at 50. */
  cards: {
    leftOff: string[];
    unlinked: SideCardLists;
    ambiguous: SideCardLists;
  };
  /**
   * NEO-535 — copies born with a title that still fails (over 80, or short a
   * first name, with no hand edit on the source to carry): the Card titles
   * dialog's count.
   */
  titlesToFix?: number;
  /**
   * NEO-752 — `addNew` when the parallel held collected cards and the build
   * only looked for new ones; absent or `rebuild` for a full rebuild. The
   * fields below are read only for `addNew`.
   */
  mode?: "rebuild" | "addNew";
  /**
   * Cards born from a marketplace row this run, which cards (capped at 50).
   * NEO-917: a rebuild sets it too, for the marketplace's own cards no source
   * card claimed, which it keeps as cards of the parallel.
   */
  added?: { count: number; cards: string[] };
  /** Per side: marketplace cards that might already be here — left for the operator. */
  ties?: {
    bsc: { count: number; cards: string[] };
    sportlots: { count: number; cards: string[] };
  };
  /** Per side: marketplace cards the parallel already holds. */
  alreadyHere?: SideCounts;
};

/**
 * Where the open checklist sits in the source → parallel pair. `insert`: an
 * insert, whose save builds its parallels (J1). `parallel`: a parallel — of an
 * insert, or of the base set (NEO-321 D3) — whose Sync slot builds from its
 * source instead.
 */
export type ParallelBuildRole =
  | { role: "insert" }
  | {
      role: "parallel";
      /** Undefined while the source is still being read. */
      sourceId?: Id<"selectorOptions">;
      /** Undefined while the source loads; the button waits for it. */
      sourceValue?: string;
      /**
       * NEO-321 (a11y) — set when the source is KNOWN to be missing (a base
       * parallel in a set with no single Base): the id of the element on the
       * page that says why, which the stand-in button is described by.
       * Unset while the source is merely loading.
       */
      unavailableReasonId?: string;
    };

/** One parallel's line in the panel. */
export type ParallelLine =
  | { kind: "waiting" }
  /**
   * `countAfter` — NEO-933, where this build's running count starts
   * (`getParallelCountStart`); absent until that is known, and then no count
   * shows.
   */
  | { kind: "building"; countAfter?: number }
  | { kind: "built"; result: ParallelBuildResult }
  /** `result` (NEO-1107): the server's answer, for the cards it names. */
  | { kind: "blocked"; reason?: string; deleted?: number; result?: ParallelBuildResult }
  | { kind: "stopped" }
  | { kind: "failed"; message: string }
  /** Was being built when the set builder was left; its result never came back here. */
  | { kind: "unfinished" };

export type ParallelRunEntry = {
  id: Id<"selectorOptions">;
  value: string;
  line: ParallelLine;
};

export type ParallelRun = {
  /** The row the run was started from: an insert, or the Parallel variant type. */
  startedFrom: Id<"selectorOptions">;
  /** The checklist the parallels are copied from — the insert, or the Base row. */
  sourceId: Id<"selectorOptions">;
  sourceValue: string;
  sourceKind: ParallelBuildSource["kind"];
  entries: ParallelRunEntry[];
  truncated: boolean;
  /**
   * `running` → the loop is live. `stopping` → Stop was pressed and the one
   * in flight is finishing. `finished` / `stopped` → the loop has ended.
   * `left` → the set builder was left mid-run, and this is what it left.
   */
  phase: "running" | "stopping" | "finished" | "stopped" | "left";
  /** Index of the entry most recently sent to the server; null before the first. */
  atIndex: number | null;
  /** What the live region says; see `ParallelBuildPanel`. */
  announcement: string;
  /**
   * NEO-487 — this run's key for `marketplaceWaits`, minted when the run
   * starts and sent with every build in it, so the host can show "Waiting on
   * BuySportsCards…" while a build is held up. Absent on a left-behind run.
   */
  waitKey?: string;
};

// ---------------------------------------------------------------------------
// Copy (DRAFT)
// ---------------------------------------------------------------------------

const SIDES = ["bsc", "sportlots"] as const;

/**
 * "Base's", "Anime's" — and "Gold Wave Refractors'": a name ending in "s"
 * takes a bare apostrophe. The one place the build copy forms a possessive
 * from a row's name (here and in `BaseParallelsBuildSection`).
 */
export function possessive(name: string): string {
  return /s$/i.test(name) ? `${name}'` : `${name}'s`;
}

export const WAITING_TEXT = "Waiting";
export const BUILDING_TEXT = "Building…";
export const STOPPED_TEXT = "Stopped";
export const UNFINISHED_TEXT =
  "Still building when you left — open it to check";
export const STOP_LABEL = "Stop after this one";
export const STOPPING_LABEL = "Stopping after this one…";
export const RESULTS_GROUP_LABEL = "Parallel build results";
export const BUILD_BUSY_LABEL = "Building…";
export const REBUILD_CONFIRM_LABEL = "Replace the cards";
export const REBUILD_BUSY_LABEL = "Rebuilding…";
export const SEE_CARDS_LABEL = "See which cards";
/** NEO-752 — a collected parallel's button: it looks for new cards, never replaces. */
export const CHECK_NEW_LABEL = "Check for new cards";
export const CHECK_NEW_BUSY_LABEL = "Checking…";
export const CHECK_NEW_STATUS = "Checking for new cards…";
/** NEO-752 — why the button says "Check for new cards" and not "Rebuild". */
export const CHECK_NEW_REASON = "In a collection, so only new cards get added.";

/** NEO-752 — the build only looked for new cards (the parallel holds collected cards). */
export const isAddNewResult = (result: ParallelBuildResult): boolean =>
  result.mode === "addNew";

/**
 * NEO-752 — "Added 2 new cards", or "No new cards"; then, per side, the
 * marketplace cards that might already be here. Said instead of the
 * rebuild clauses: nothing was copied, replaced or dropped.
 */
export function addedText(result: ParallelBuildResult, sourceValue?: string): string {
  const added = result.added?.count ?? 0;
  const parts = [
    added > 0 ? `Added ${plural(added, "new card", "new cards")}` : "No new cards",
  ];
  for (const side of SIDES) {
    const k = result.ties?.[side]?.count ?? 0;
    if (k > 0) {
      parts.push(`${k} on ${SIDE_LABEL[side]} might already be here`);
    }
  }
  const leftOut = result.leftOutOnSource?.count ?? 0;
  if (leftOut > 0) {
    parts.push(leftOutText(leftOut, sourceValue));
  }
  if ((result.titlesToFix ?? 0) > 0) {
    parts.push(titlesToFixText(result.titlesToFix ?? 0));
  }
  return parts.join(", ");
}

/** "3 left off — not on either marketplace's list": the built line's clause (NEO-917). The Set Up ledger says just "3 left off". */
export function leftOffText(count: number, sidesFetched?: readonly SyncSide[]): string {
  return `${count} left off — ${onNoList(sidesFetched)}`;
}

/** NEO-1107 — with no marketplace to ask, the parallel's own checklist decided. */
function onNoList(sidesFetched?: readonly SyncSide[]): string {
  return sidesFetched?.length === 0
    ? "not on its checklist"
    : "not on either marketplace's list";
}

/** "Anime leaves it out" / "Anime leaves them out": why a card was left out. */
function leavesOut(count: number, sourceValue = "the source"): string {
  return `${sourceValue} leaves ${count === 1 ? "it" : "them"} out`;
}

/** NEO-1107 — the clause for marketplace cards the source leaves out. */
export function leftOutText(count: number, sourceValue?: string): string {
  return `${count} left out — ${leavesOut(count, sourceValue)}`;
}

/** NEO-535 — the built line's clause for copies whose titles need a fix. */
export function titlesToFixText(count: number): string {
  return `${count} ${count === 1 ? "title needs" : "titles need"} a fix`;
}

/** NEO-535 — the ticker's Card titles button (the checklist's reads "Fix card titles"). */
export function fixRunTitlesLabel(count: number): string {
  return `Fix ${count} card ${count === 1 ? "title" : "titles"}`;
}

/** NEO-535 — the end-of-run sentence's tail when copies' titles need a fix. */
export function runTitlesAnnouncement(count: number): string {
  return count === 1
    ? "1 card title needs a fix."
    : `${count} card titles need a fix.`;
}

/** NEO-535 — the built parallels whose copies' titles need a fix, and how many in all. */
export function runTitlesToFix(run: Pick<ParallelRun, "entries">): {
  parallels: Array<{ id: Id<"selectorOptions">; value: string }>;
  total: number;
} {
  const parallels: Array<{ id: Id<"selectorOptions">; value: string }> = [];
  let total = 0;
  for (const entry of run.entries) {
    const count =
      entry.line.kind === "built" ? (entry.line.result.titlesToFix ?? 0) : 0;
    if (count <= 0) continue;
    parallels.push({ id: entry.id, value: entry.value });
    total += count;
  }
  return { parallels, total };
}

/** The sentence a run that has ended says: its heading, then the titles left to fix. */
export function endedAnnouncement(run: ParallelRun): string {
  const titles = runTitlesToFix(run).total;
  return titles > 0
    ? `${panelHeading(run)}. ${runTitlesAnnouncement(titles)}`
    : `${panelHeading(run)}.`;
}

/**
 * NEO-581 — the run with each built parallel's titles-to-fix count replaced
 * by the live one (parallel id to count). The count stored when a build ended
 * goes stale once titles are fixed; everything the panel says about titles
 * (the built line's clause, the button, the end-of-run sentence) reads the
 * run through this. A parallel with no live count keeps what was stored, and
 * a run nothing changed in is returned as it came.
 */
export function withLiveTitles(
  run: ParallelRun,
  counts: Readonly<Record<string, number>>,
): ParallelRun {
  let changed = false;
  const entries = run.entries.map((entry) => {
    const live = counts[entry.id];
    if (live === undefined || entry.line.kind !== "built") return entry;
    if ((entry.line.result.titlesToFix ?? 0) === live) return entry;
    changed = true;
    return {
      ...entry,
      line: { ...entry.line, result: { ...entry.line.result, titlesToFix: live } },
    };
  });
  if (!changed) return run;
  const next: ParallelRun = { ...run, entries };
  if (run.phase === "finished" || run.phase === "stopped") {
    next.announcement = endedAnnouncement(next);
  }
  return next;
}

/** The heading's id, for a held control's `aria-describedby` on the source. */
export const PARALLEL_BUILD_HEADING_ID = "parallel-build-heading";
/** A ledger line's id, for a held control's `aria-describedby` on that parallel. */
export const parallelLineId = (parallelId: string) =>
  `parallel-build-line-${parallelId}`;

/**
 * "Built 48 cards" — or "Rebuilt 48 cards" — then only the clauses that are
 * true, per side and never summed (a card can be unlinked or ambiguous on
 * both, and a summed count would claim more cards than there are):
 *
 *   "Rebuilt 45 cards, 2 without a BSC card, 1 matched more than one
 *    SportLots card, 3 left off — not on either marketplace's list, 2 BSC
 *    links dropped — those cards didn't come back, 4 on BSC that Anime
 *    doesn't have"
 *
 * NEO-1107 — a copy made because no marketplace lists the parallel leads with
 * the Set Up ledger's own sentence, in place of the count and the "without a
 * BSC card" clauses it already says.
 *
 * A first build that copied nothing gets one sentence saying why instead of
 * "Built 0 cards, 48 left off". `sourceValue` names the source (the insert,
 * or Base) in the clauses that need it; without one they say "the source".
 */
export function builtText(
  result: ParallelBuildResult,
  sourceValue?: string,
): string {
  if (isAddNewResult(result)) return addedText(result, sourceValue);
  const source = sourceValue ?? "the source";
  const extras = SIDES.map(
    (side) => [side, result.extraOnMarketplace?.[side]?.count ?? 0] as const,
  ).filter(([, count]) => count > 0);
  const extraClauses = extras.map(
    ([side, count]) => `${count} on ${SIDE_LABEL[side]} that ${source} doesn't have`,
  );

  const leftOut = result.leftOutOnSource?.count ?? 0;
  const leftOutClauses = leftOut > 0 ? [leftOutText(leftOut, sourceValue)] : [];
  const added = result.added?.count ?? 0;
  if (!result.rebuilt && result.copied === 0 && added === 0) {
    const total = result.copied + result.notCopied;
    return [
      `Nothing copied — none of ${possessive(source)} ${plural(total, "card", "cards")} turned up on this parallel's marketplace checklists`,
      ...leftOutClauses,
      ...extraClauses,
    ].join(", ");
  }

  const verb = result.rebuilt ? "Rebuilt" : "Built";
  // NEO-917 — a parallel with nothing copied but cards added is a build of those.
  const parts = [
    result.copiedUnlisted
      ? copiedUnlistedText(result)
      : `${verb} ${plural(result.copied > 0 || added === 0 ? result.copied : added, "card", "cards")}`,
  ];
  for (const side of SIDES) {
    if (result.unlinked[side] > 0 && !result.copiedUnlisted) {
      parts.push(`${result.unlinked[side]} without a ${SIDE_LABEL[side]} card`);
    }
  }
  for (const side of SIDES) {
    if (result.ambiguous[side] > 0) {
      parts.push(
        `${result.ambiguous[side]} matched more than one ${SIDE_LABEL[side]} card`,
      );
    }
  }
  if (result.notCopied > 0) {
    parts.push(leftOffText(result.notCopied, result.sidesFetched));
  }
  parts.push(...leftOutClauses);
  if ((result.skippedChangedSource ?? 0) > 0) {
    parts.push(
      `${result.skippedChangedSource} skipped — ${source} changed them mid-build`,
    );
  }
  if ((result.titlesToFix ?? 0) > 0) {
    parts.push(titlesToFixText(result.titlesToFix ?? 0));
  }
  for (const side of SIDES) {
    const k = result.stillListedNotRelinked?.[side] ?? 0;
    if (k > 0) {
      parts.push(
        k === 1
          ? `1 ${SIDE_LABEL[side]} link not re-linked — still listed, check it`
          : `${k} ${SIDE_LABEL[side]} links not re-linked — still listed, check them`,
      );
    }
  }
  for (const side of SIDES) {
    const k = result.earlierLinksMissing[side];
    if (k > 0) {
      parts.push(
        k === 1
          ? `1 ${SIDE_LABEL[side]} link dropped — that card didn't come back`
          : `${k} ${SIDE_LABEL[side]} links dropped — those cards didn't come back`,
      );
    }
  }
  const legacy =
    (result.legacyLinksRemoved?.bsc ?? 0) +
    (result.legacyLinksRemoved?.sportlots ?? 0);
  if (legacy > 0) {
    parts.push(
      `${plural(legacy, "old link", "old links")} to ${possessive(source)} cards removed`,
    );
  }
  if (added > 0) {
    parts.push(`${added} added that ${source} doesn't have`);
  }
  parts.push(...extraClauses);
  return parts.join(", ");
}

/** "BSC only" / "SportLots only" when exactly one side was fetched. */
export function sideOnlyText(result: ParallelBuildResult): string | null {
  if (result.sidesFetched.length !== 1) return null;
  return `${SIDE_LABEL[result.sidesFetched[0]]} only`;
}

export { blockedText, failedText };

/** A line's status, without the parallel's name. */
export function lineStatusText(line: ParallelLine, sourceValue?: string): string {
  switch (line.kind) {
    case "waiting":
      return WAITING_TEXT;
    case "building":
      return BUILDING_TEXT;
    case "built":
      return builtText(line.result, sourceValue);
    case "blocked":
      return blockedText(line.reason, line.deleted);
    case "stopped":
      return STOPPED_TEXT;
    case "failed":
      return failedText(line.message);
    case "unfinished":
      return UNFINISHED_TEXT;
  }
}

/**
 * "Anime Kanji — Built 48 cards". One string in one element on purpose: the
 * E2E driver's `text:` is an element's own text nodes, so a line split across
 * spans could never be asserted whole.
 */
export function parallelLineText(
  value: string,
  line: ParallelLine,
  sourceValue?: string,
): string {
  return `${value} — ${lineStatusText(line, sourceValue)}`;
}

/** Built lines in a run, rebuilds included. */
const countKind = (run: ParallelRun, kind: ParallelLine["kind"]) =>
  run.entries.filter((e) => e.line.kind === kind).length;

/**
 * The heading.
 *
 *   running  "Building parallels of Anime — 2 of 5"   (the line being built)
 *   finished "Anime parallels — 3 built, 1 blocked, 1 failed"  (non-zero parts only)
 *   stopped  "Anime parallels — stopped after 2 of 5"  (2 = built)
 *   left     "Anime parallels — stopped when you left, 2 of 5 built"
 */
export function panelHeading(run: ParallelRun): string {
  const total = run.entries.length;
  const source = run.sourceValue;
  if (run.phase === "running" || run.phase === "stopping") {
    const at =
      run.atIndex ??
      Math.max(
        0,
        run.entries.findIndex((e) => e.line.kind === "waiting"),
      );
    return `Building parallels of ${source} — ${Math.min(at + 1, total)} of ${total}`;
  }
  const built = countKind(run, "built");
  if (run.phase === "stopped") {
    return `${source} parallels — stopped after ${built} of ${total}`;
  }
  if (run.phase === "left") {
    return `${source} parallels — stopped when you left, ${built} of ${total} built`;
  }
  const parts = [
    [built, "built"],
    [countKind(run, "blocked"), "blocked"],
    [countKind(run, "failed"), "failed"],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, word]) => `${n} ${word}`);
  return `${source} parallels — ${parts.join(", ")}`;
}

/**
 * NEO-933 — how many cards the parallel being built has gained: "60 cards so
 * far". Beside the heading, never in it, so the heading keeps its own name.
 */
export function cardsSoFarText(count: number): string {
  return `${plural(count, "card", "cards")} so far`;
}

/** Said once as a run starts: "Building 5 parallels of Anime". */
export function startText(sourceValue: string, total: number): string {
  return `Building ${plural(total, "parallel", "parallels")} of ${sourceValue}`;
}

/** Shown when the server capped the list (M5: at most 500 parallels). */
export function truncatedText(count: number): string {
  return `Only the first ${count} parallels are listed — build the rest from their own rows.`;
}

/** Appended to "Saved N cards." when the parallels could not even be listed. */
export function planFailedText(message: string): string {
  return `Parallels not built — ${message}`;
}

/** The parallel row's button. */
export function buildButtonLabel(sourceValue: string, hasCards: boolean) {
  return hasCards ? `Rebuild from ${sourceValue}` : `Build from ${sourceValue}`;
}

/** Said to a screen reader for a held control during a parallel-row build. */
export function manualBuildNote(sourceValue: string): string {
  return `Building from ${sourceValue}…`;
}

/**
 * The rebuild confirm (J3). The title is the question; the description is
 * what a rebuild does to the cards already there.
 */
export function rebuildConfirmCopy(
  parallelValue: string,
  sourceValue: string,
  cardCount: number,
): { title: string; description: string } {
  return {
    title: `Replace ${possessive(parallelValue)} ${plural(cardCount, "card", "cards")} with a fresh copy of ${possessive(sourceValue)}?`,
    description: `Every card is made fresh from ${sourceValue}: hand edits on ${possessive(parallelValue)} cards are replaced. Cards keep their SKU when they're the same card. Cards ${possessive(parallelValue)} marketplaces don't list are left off.`,
  };
}

/**
 * What a parallel-row build says in the checklist's notice line, and in which
 * tone. Named, because the operator may have moved to another checklist by
 * the time it lands. A refusal and a failure are alerts; a build is the
 * committed notice (cards landed, so the attention call-to-action may follow).
 */
export function buildNotice(
  result: ParallelBuildResult,
  parallelValue: string,
  sourceValue: string,
): { text: string; tone: "status" | "error" } {
  if (result.status === "blocked") {
    return {
      text: `${parallelValue} — ${blockedText(result.blockedReason, result.deletedCount)}`,
      tone: "error",
    };
  }
  // A check for new cards names the side as what it looked at, not as a
  // trailing "BSC only." that reads like the row's badge (NEO-752).
  if (isAddNewResult(result)) {
    const only = sideOnlyText(result);
    const checked = only ? ` (checked ${SIDE_LABEL[result.sidesFetched[0]]})` : "";
    return {
      text: `${parallelValue} — ${builtText(result, sourceValue)}${checked}.`,
      tone: "status",
    };
  }
  const only = sideOnlyText(result);
  return {
    text: `${parallelValue} — ${builtText(result, sourceValue)}.${only ? ` ${only}.` : ""}`,
    tone: "status",
  };
}

// ---------------------------------------------------------------------------
// Which cards (the disclosure)
// ---------------------------------------------------------------------------

type DetailBucket = { label: string; count: number; cards: string[] };

/**
 * The per-bucket card lists behind a built line — which cards were left off or
 * left out, which have no card on a side, which matched more than one, and what
 * the parallel's marketplace lists that the source does not. Only non-empty
 * buckets; the count is the server's (lists are capped at 50, counts are not).
 * NEO-1107: a blocked answer has lists only when nothing was built for want of
 * a card to write.
 */
export function detailBuckets(
  result: ParallelBuildResult,
  sourceValue: string,
): DetailBucket[] {
  if (result.status === "blocked" && result.blockedReason !== BLOCKED_NOTHING_BUILT) {
    return [];
  }
  const leftOutCount = result.leftOutOnSource?.count ?? 0;
  const leftOut: DetailBucket = {
    label: `Left out — ${leavesOut(leftOutCount, sourceValue)}`,
    count: leftOutCount,
    cards: result.leftOutOnSource?.cards ?? [],
  };
  if (isAddNewResult(result)) {
    return [
      {
        label: "Added",
        count: result.added?.count ?? 0,
        cards: result.added?.cards ?? [],
      },
      ...SIDES.map((side) => ({
        label: `On ${SIDE_LABEL[side]}, might already be here`,
        count: result.ties?.[side]?.count ?? 0,
        cards: result.ties?.[side]?.cards ?? [],
      })),
      leftOut,
    ].filter((b) => b.cards.length > 0);
  }
  const lists = result.cards;
  const buckets: DetailBucket[] = [
    // NEO-917 — the marketplace's own cards a rebuild kept as cards of the parallel.
    { label: "Added", count: result.added?.count ?? 0, cards: result.added?.cards ?? [] },
    {
      label: `Left off — ${onNoList(result.sidesFetched)}`,
      count: result.notCopied,
      cards: lists?.leftOff ?? [],
    },
    leftOut,
    ...SIDES.map((side) => ({
      label: `Without a ${SIDE_LABEL[side]} card`,
      count: result.unlinked[side],
      cards: lists?.unlinked?.[side] ?? [],
    })),
    ...SIDES.map((side) => ({
      label: `Matched more than one ${SIDE_LABEL[side]} card`,
      count: result.ambiguous[side],
      cards: lists?.ambiguous?.[side] ?? [],
    })),
    ...SIDES.map((side) => ({
      label: `On ${SIDE_LABEL[side]}, not in ${sourceValue}`,
      count: result.extraOnMarketplace?.[side]?.count ?? 0,
      cards: result.extraOnMarketplace?.[side]?.cards ?? [],
    })),
  ];
  return buckets.filter((b) => b.cards.length > 0);
}

/** "…and 12 more" under a capped list. */
export function moreText(count: number): string {
  return `…and ${count} more`;
}

/**
 * The lists themselves. Quiet on purpose: sentence-case bucket labels in the
 * banner's own weight, card labels in a flowing two-column list, a thin rule
 * in the banner's border blue tying the block to the line it opened from.
 */
export function ParallelBuildDetails({
  id,
  result,
  sourceValue,
}: {
  id: string;
  result: ParallelBuildResult;
  sourceValue: string;
}) {
  const buckets = detailBuckets(result, sourceValue);
  return (
    <div
      id={id}
      className="mt-1 mb-2 ml-[1.375rem] border-l border-notice-info-rule pl-3 space-y-2"
    >
      {buckets.map((bucket) => (
        <div key={bucket.label}>
          <p className="font-semibold">{`${bucket.label} (${bucket.count})`}</p>
          <ul className="mt-0.5 columns-1 sm:columns-2 gap-x-6">
            {bucket.cards.map((card, i) => (
              <li key={`${card}-${i}`} className="break-inside-avoid leading-5">
                {card}
              </li>
            ))}
          </ul>
          {bucket.count > bucket.cards.length && (
            <p className="italic">{moreText(bucket.count - bucket.cards.length)}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function errorMessage(error: unknown): string {
  return userFacingMessage(
    error,
    error instanceof Error ? error.message : "Unknown error",
  );
}

// ---------------------------------------------------------------------------
// The runner (J1)
// ---------------------------------------------------------------------------

/**
 * Lines the server has already answered: one the plan marks `blocked` would
 * be refused, so it is not sent to the action.
 *
 * NEO-496 (NQ2): a parallel holding no marketplace id of its own is built
 * like any other. It gets a copy of every card of its source, with no
 * marketplace link (the source's ids are never borrowed — M4). Rows with and
 * without ids behave the same (product invariant 6).
 */
function initialLine(entry: ParallelPlanEntry): ParallelLine {
  if (entry.blocked) return { kind: "blocked", reason: entry.blocked };
  return { kind: "waiting" };
}

/**
 * Above this many parallels, plain successes are not announced one by one;
 * the live region pulses "12 of 40 done" every `PULSE_EVERY` instead.
 */
const PULSE_AFTER = 10;
const PULSE_EVERY = 5;

/**
 * The run a set builder was showing when it unmounted mid-run, for the next
 * one to pick up. Module scope because the owner is gone by definition; one
 * slot, because only the most recent run can still be news.
 */
let leftBehind: ParallelRun | null = null;

function asLeftBehind(run: ParallelRun): ParallelRun {
  return {
    ...run,
    phase: "left",
    entries: run.entries.map((e) =>
      e.line.kind === "waiting"
        ? { ...e, line: { kind: "stopped" } }
        : e.line.kind === "building"
          ? { ...e, line: { kind: "unfinished" } }
          : e,
    ),
  };
}

export type ParallelBuildRunner = {
  run: ParallelRun | null;
  /** True while the loop is live — the checklist holds its edit controls. */
  active: boolean;
  /** Parallels with a build in flight from this tab, automatic or by hand. */
  inFlight: ReadonlySet<string>;
  /**
   * List the source's parallels and build each in turn. `from` is the row the
   * caller stands on — an insert, or the Parallel variant type (NEO-321) — and
   * its name; the server resolves the source from it. Resolves when the loop
   * has ended; resolves to a message only when the LIST could not be read
   * (nothing was built), so the caller can say so beside "Saved N".
   */
  start: (
    from: { id: Id<"selectorOptions">; value: string },
    /** The Convex client to build through; see `useHostedParallelBuildRun`. */
    client?: BuildClient,
  ) => Promise<string | null>;
  /** Finish the parallel in flight, then build no more. */
  stop: () => void;
  /**
   * Run one build of one parallel through the registry. Resolves `undefined`
   * WITHOUT calling when that parallel already has a build in flight — the
   * parallel-row button's path. The run itself waits its turn instead.
   */
  buildOne: <T>(
    parallelId: string,
    call: () => Promise<T>,
  ) => Promise<T | undefined>;
};

/** The two calls the run makes — a `ConvexReactClient`, as `useConvex()` returns it. */
export type BuildClient = Pick<ConvexReactClient, "query" | "action">;

/**
 * The runner, with the component's own Convex client as the default for
 * `start`. What a checklist on its own (and a test) uses.
 */
export function useParallelBuildRun(): ParallelBuildRunner {
  return useRunnerCore(useConvex());
}

/**
 * The runner for a HOST that does not talk to Convex itself (the set
 * builder): the caller that starts a run hands its client to `start`. Kept
 * free of `useConvex` so hosting it adds no Convex dependency to the host —
 * the checklist, which always starts the run, already holds a client.
 */
export function useHostedParallelBuildRun(): ParallelBuildRunner {
  return useRunnerCore(null);
}

function useRunnerCore(defaultClient: BuildClient | null): ParallelBuildRunner {
  // A set builder opened after one was left mid-run starts on what it left.
  // Read here, cleared in the mount effect below: an initializer must stay
  // pure (StrictMode runs it twice).
  const [run, setRun] = useState<ParallelRun | null>(() => leftBehind);
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /** The builds in flight, as promises — what a second caller waits on. */
  const inFlightRef = useRef(new Map<string, Promise<unknown>>());
  /** Read between calls; set by Stop, cleared by the next start. */
  const stopRef = useRef(false);
  /** Which start is current — a superseded loop stops writing. */
  const runIdRef = useRef(0);
  /** The loop sends nothing more once its owner is gone. */
  const aliveRef = useRef(true);
  /** The latest run, for the unmount record. */
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  }, [run]);
  useEffect(() => {
    aliveRef.current = true;
    leftBehind = null;
    return () => {
      aliveRef.current = false;
      const last = runRef.current;
      if (last && (last.phase === "running" || last.phase === "stopping")) {
        leftBehind = asLeftBehind(last);
      }
    };
  }, []);

  const active = run?.phase === "running" || run?.phase === "stopping";

  /**
   * Closing or reloading the tab mid-run ends it; ask first. The browser
   * shows its own wording — the text is not settable.
   */
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);

  const track = useCallback(
    <T,>(parallelId: string, call: () => Promise<T>): Promise<T> => {
      const tracked = (async () => {
        try {
          return await call();
        } finally {
          inFlightRef.current.delete(parallelId);
          setInFlight((prev) => {
            const next = new Set(prev);
            next.delete(parallelId);
            return next;
          });
        }
      })();
      inFlightRef.current.set(parallelId, tracked);
      setInFlight((prev) => new Set(prev).add(parallelId));
      return tracked;
    },
    [],
  );

  const buildOne = useCallback(
    async <T,>(
      parallelId: string,
      call: () => Promise<T>,
    ): Promise<T | undefined> => {
      if (inFlightRef.current.has(parallelId)) return undefined;
      return track(parallelId, call);
    },
    [track],
  );

  const start = useCallback(
    async (
      from: { id: Id<"selectorOptions">; value: string },
      client?: BuildClient,
    ): Promise<string | null> => {
      const convex = client ?? defaultClient;
      if (!convex) {
        throw new Error("A hosted parallel-build runner needs a Convex client to start.");
      }
      const myRun = ++runIdRef.current;
      stopRef.current = false;
      const current = () => aliveRef.current && runIdRef.current === myRun;

      let plan: ParallelBuildPlan;
      try {
        plan = await convex.query(
          api.parallelChecklistBuild.getParallelsForBuild,
          { sourceId: from.id },
        );
      } catch (error) {
        return current() ? errorMessage(error) : null;
      }
      if (!current()) return null;
      if (plan.parallels.length === 0) {
        setRun(null);
        return null;
      }

      // The loop's own copy, written through and handed to React as a fresh
      // array on every change. Once Stop is pressed every line still waiting
      // is handed over as "Stopped" — `stop()` already showed it that way,
      // and a later publish must not put "Waiting" back.
      const entries: ParallelRunEntry[] = plan.parallels.map((p) => ({
        id: p._id,
        value: p.value,
        line: initialLine(p),
      }));
      const addOnlyIds = new Set(
        plan.parallels.filter((p) => p.addOnly === true).map((p) => p._id),
      );
      const total = entries.length;
      const pulses = total > PULSE_AFTER;
      const snapshot = (): ParallelRunEntry[] =>
        stopRef.current
          ? entries.map((e) =>
              e.line.kind === "waiting"
                ? { ...e, line: { kind: "stopped" } }
                : e,
            )
          : [...entries];
      const publish = (patch: Partial<ParallelRun>) =>
        setRun((prev) =>
          prev ? { ...prev, ...patch, entries: snapshot() } : prev,
        );

      // The source as the server resolved it: for an insert, the insert
      // itself; for the Parallel variant type, the Base row — which is what
      // the checklist compares against to hold the Base's edits mid-run. The
      // caller's own name wins when it has one, so an insert's run reads
      // exactly as it always has.
      const sourceValue = from.value || plan.source?.value || "";
      // NEO-487 — one key for the whole run: the wait line reads whichever
      // build is in flight.
      const waitKey = mintWaitKey();
      const opening: ParallelRun = {
        startedFrom: from.id,
        sourceId: plan.source?.id ?? from.id,
        sourceValue,
        sourceKind: plan.source?.kind ?? "insert",
        entries: [...entries],
        truncated: plan.truncated,
        phase: "running",
        atIndex: null,
        announcement: "",
        waitKey,
      };
      // Worded apart from the heading on purpose, so the page never carries
      // the heading's text twice (a text find would match both).
      opening.announcement = startText(sourceValue, total);
      setRun(opening);

      for (let i = 0; i < entries.length; i++) {
        if (!current()) return null;
        if (entries[i].line.kind !== "waiting") continue;
        if (stopRef.current) break;
        entries[i] = { ...entries[i], line: { kind: "building" } };
        publish({ atIndex: i });
        const parallelId = entries[i].id;
        let line: ParallelLine;
        try {
          // A build of this parallel from its own row may still be in
          // flight (started before this save): let it land, then rebuild
          // from the checklist just saved.
          const pending = inFlightRef.current.get(parallelId);
          if (pending) await pending.catch(() => undefined);
          // NEO-933 — where this build's count starts, asked for just ahead of
          // the build and never waited on: the build reads its source, its old
          // cards and its marketplaces before it writes a card. No answer, no
          // count; it is never the build's problem.
          void (async () => {
            try {
              const { after } = await convex.query(
                api.parallelChecklistBuild.getParallelCountStart,
                { parallelId },
              );
              if (!current() || entries[i].line.kind !== "building") return;
              entries[i] = {
                ...entries[i],
                line: { kind: "building", countAfter: after },
              };
              publish({});
            } catch {
              // The run goes on without a count.
            }
          })();
          const result: ParallelBuildResult = await track(parallelId, () =>
            convex.action(api.parallelChecklistBuild.buildParallelChecklist, {
              parallelId,
              waitKey,
              // The list said only new cards get added: so the server stops,
              // rather than replace, if nothing is collected by the time it looks.
              ...(addOnlyIds.has(parallelId) ? { expectMode: "addNew" as const } : {}),
            }),
          );
          line =
            result.status === "blocked"
              ? {
                  kind: "blocked",
                  reason: result.blockedReason,
                  deleted: result.deletedCount,
                  result,
                }
              : { kind: "built", result };
        } catch (error) {
          // One parallel failing is that parallel's news, not the run's end.
          line = { kind: "failed", message: errorMessage(error) };
        }
        if (!current()) return null;
        entries[i] = { ...entries[i], line };
        // Blocked and failed are always said, one by one — each asks for a
        // look. A plain success is said one by one on a small run, and as a
        // "12 of 40 done" pulse on a large one; see the panel's live region.
        const done = i + 1;
        const announce =
          line.kind !== "built" || !pulses
            ? parallelLineText(entries[i].value, line, sourceValue)
            : done % PULSE_EVERY === 0
              ? pulseText(done, total)
              : undefined;
        publish(announce === undefined ? {} : { announcement: announce });
      }

      const stopped = stopRef.current;
      setRun((prev) => {
        if (!prev) return prev;
        const done: ParallelRun = {
          ...prev,
          entries: snapshot(),
          phase: stopped ? "stopped" : "finished",
        };
        // The heading as a sentence — the full stop keeps it a different
        // string from the heading itself, for the same reason as the start.
        // NEO-535 — and the titles left to fix, which the Card titles button
        // under the ledger opens.
        done.announcement = endedAnnouncement(done);
        return done;
      });
      return null;
    },
    [defaultClient, track],
  );

  const stop = useCallback(() => {
    if (stopRef.current) return;
    stopRef.current = true;
    // Said at once rather than after the call in flight returns: the lines
    // still waiting will not be built from this moment on.
    setRun((prev) =>
      prev && prev.phase === "running"
        ? {
            ...prev,
            phase: "stopping",
            entries: prev.entries.map((e) =>
              e.line.kind === "waiting"
                ? { ...e, line: { kind: "stopped" } }
                : e,
            ),
          }
        : prev,
    );
  }, []);

  return { run, active, inFlight, start, stop, buildOne };
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

// The glyphs, sleeves and live line are the shared run ledger
// (modules/RunLedger, NEO-325): a parallel's line kinds are `RunLineKind`s,
// which `RunGlyph`'s and `SleeveStrip`'s types hold this file to.

/**
 * NEO-321 (Jason, on the preview) — the ledger grows with its lines and the
 * PAGE scrolls; a short box that showed 5 of 42 lines above an empty screen
 * was the complaint. Only a run past this many lines (the server caps the
 * list at 500; real parallel rainbows stop well short of 100) is held to a
 * viewport-relative height and scrolls inside the panel, so a pathological
 * run cannot push the checklist under it thousands of pixels down. 100 lines
 * is ~2,200px, taller than `70vh` on any screen, so a capped ledger is never
 * shorter than its content while there is room for it.
 */
const SCROLL_AFTER = 100;

/**
 * NEO-933 (Jason) — "Building parallels of Base — 2 of 4 · 60 cards so far":
 * the cards this build has saved on the parallel so far, read live off the
 * cards. Nothing at 0. Plain text, not a live region: it moves every
 * second or less, and the live line already says how each parallel ends.
 *
 * Counted a window at a time (`countParallelCardsSince`): a full window's
 * cards are added up and the subscription moves past them, so a big parallel
 * is never re-read from its first card on every save. Mounted per build
 * (keyed by the parallel and its start), so each one counts from nothing.
 */
function CardsSoFar({
  parallelId,
  after,
}: {
  parallelId: Id<"selectorOptions">;
  after: number;
}) {
  const [counted, setCounted] = useState({ cards: 0, after });
  const answer = useQuery(api.parallelChecklistBuild.countParallelCardsSince, {
    parallelId,
    after: counted.after,
  });
  const count = counted.cards + (answer?.count ?? 0);
  // Set while rendering, not in an effect: the full window's cards are already
  // in `count`, and the next render asks for the window after them.
  if (answer && answer.next !== null) {
    setCounted({ cards: count, after: answer.next });
  }
  if (count === 0) return null;
  return (
    <>
      <span aria-hidden="true" className="absolute left-0">
        ·
      </span>
      <span>{cardsSoFarText(count)}</span>
    </>
  );
}

export default function ParallelBuildPanel({
  run: storedRun,
  onStop,
  headingLevel = 3,
  waitingSlot,
}: {
  run: ParallelRun;
  onStop: () => void;
  /**
   * NEO-487 — the host's "Waiting on BuySportsCards…" line for this run
   * (`WaitingOnMarketplaceRun` keyed on `run.waitKey`), shown under the
   * ledger. A slot rather than a subscription here, so every host decides how
   * it reads the wait. (The one query the panel makes itself is the running
   * count, `CardsSoFar`, mounted only while a parallel is being built.)
   */
  waitingSlot?: ReactNode;
  /**
   * NEO-321 (a11y) — 4 when the panel sits inside a section that has its own
   * h3 (the Base-parallels section), so the outline nests. Text and id are
   * the same either way.
   */
  headingLevel?: 3 | 4;
}) {
  const Heading = headingLevel === 4 ? "h4" : "h3";
  const panelRef = useRef<HTMLElement>(null);
  // a11y (NEO-321 audit) — the live line is `LiveLine`, which enters the tree
  // EMPTY and writes "Building 5 parallels of Anime" after the commit, so the
  // first announcement is a change a screen reader speaks.
  const scrollerRef = useRef<HTMLDivElement>(null);
  // NEO-260: the E2E driver re-finds a focused control by an XPath built from
  // its class, so Stop carries the document-unique marker class — never a
  // DOM id (which would also hide an aria-label from its `id:` finds).
  const fieldClass = useFieldTestClass();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const live = storedRun.phase === "running" || storedRun.phase === "stopping";
  const stopping = storedRun.phase === "stopping";
  const scrolls = storedRun.entries.length > SCROLL_AFTER;
  // NEO-933 — the one parallel being built, while the run is live.
  const beingBuilt =
    live && storedRun.atIndex !== null ? storedRun.entries[storedRun.atIndex] : undefined;
  // NEO-535 — once the run has ended, the parallels whose copies' titles need
  // a fix get the Card titles button. It opens on its own once when the run
  // ends while the operator is here (keyed by the run, so a remount or a
  // left-behind pickup never reopens it); a run picked up after leaving gets
  // the button only.
  // NEO-581 — the count stored when a build ended goes stale the moment a
  // title is fixed (and was stale already on a reload). The Card titles door
  // reports the live count per parallel (its load, its recount after a close,
  // and one on mount); the panel reads the run through it, so the clause, the
  // button and the end-of-run sentence all drop together. Held with the run
  // they belong to, like the door's line.
  const runKey = `parallel-run:${storedRun.waitKey ?? storedRun.startedFrom}`;
  const [liveTitles, setLiveTitles] = useState<{
    run: string;
    counts: Record<string, number>;
  } | null>(null);
  const onTitleCounts = useCallback(
    (counts: readonly ParallelTitleCount[]) =>
      setLiveTitles((prev) => ({
        run: runKey,
        counts: {
          ...(prev?.run === runKey ? prev.counts : {}),
          ...Object.fromEntries(counts.map((c) => [c.id, c.count])),
        },
      })),
    [runKey],
  );
  const liveCounts = liveTitles?.run === runKey ? liveTitles.counts : null;
  const run = useMemo(
    () => (liveCounts ? withLiveTitles(storedRun, liveCounts) : storedRun),
    [storedRun, liveCounts],
  );
  const { parallels: titleParallels, total: titleTotal } = useMemo(
    () => runTitlesToFix(run),
    [run],
  );
  // The door leaves the moment the live count reaches zero. Its dialog is
  // already closed by then (the recount runs after a close, and a load that
  // finds nothing opens none), so nothing is torn out. The door's busy
  // window is its own (`aria-busy`); the checklist, whose door hangs off a
  // live flag count, needs `onActiveChange` and this panel does not.
  const doorShown = !live && titleParallels.length > 0;
  const doorLabel = fixRunTitlesLabel(titleTotal);
  const titlesAutoOpenKey =
    run.phase === "finished" || run.phase === "stopped" ? runKey : undefined;
  // NEO-535 (a11y) — the Card titles door's lines ("Loading titles…", "Saved
  // 12 titles.") are said through this panel's one live line, not a second
  // live region inside the banner. Held with the run they belong to.
  const [titlesLine, setTitlesLine] = useState<{ run: string; line: string } | null>(null);
  const onTitlesLine = useCallback(
    (line: string) => setTitlesLine({ run: runKey, line }),
    [runKey],
  );
  const doorLine = titlesLine?.run === runKey ? titlesLine.line : "";

  /**
   * a11y (WCAG 2.4.3) — the door leaves once its last title is fixed. If it
   * had focus the browser drops it to `<body>`; park it on the panel, whose
   * live line has just said "Saved N titles." Only when the door really held
   * focus (a silent recount on a reload focused nothing, and must not steal
   * it) and focus was then dropped: anywhere else, the operator put it there.
   */
  const wasDoorShownRef = useRef(doorShown);
  const doorHadFocusRef = useRef(false);
  useEffect(() => {
    const gone = wasDoorShownRef.current && !doorShown;
    wasDoorShownRef.current = doorShown;
    if (!gone) return;
    const hadFocus = doorHadFocusRef.current;
    doorHadFocusRef.current = false;
    if (!hadFocus) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [doorShown]);

  /**
   * a11y (WCAG 2.4.3) — Stop unmounts when the run ends. If it had focus the
   * browser drops it to `<body>`; park it on the panel, whose heading now
   * says how the run ended. Only when focus really was dropped: anywhere
   * else, the operator put it there (the house guard, as in the solo-fetch
   * and fill-teams parks).
   */
  const wasLiveRef = useRef(live);
  useEffect(() => {
    const ended = wasLiveRef.current && !live;
    wasLiveRef.current = live;
    if (!ended) return;
    if (document.activeElement !== document.body) return;
    // `preventScroll`: the panel is as tall as its ledger now, and a plain
    // focus() would scroll the page to bring the whole section into view —
    // jumping it under an operator reading the lines at the end of a run.
    // The heading the park reads out sits where Stop was, already in view.
    panelRef.current?.focus({ preventScroll: true });
  }, [live]);

  /**
   * a11y (WCAG 2.4.3) — the other end of the same gap. A run starts right
   * after a save, and holding the source's controls for the run can blur the
   * one that had focus; the solo-fetch park's answer applies — land on the
   * thing that now says what is happening, whose Stop is one Tab away. Once,
   * on mount, and only if focus was dropped.
   */
  useEffect(() => {
    if (!wasLiveRef.current) return;
    const active = document.activeElement;
    // A focused button that has just gone `disabled` counts as dropped: the
    // browser's focus fix-up that moves it to <body> can land after this.
    const dropped =
      active === document.body ||
      (active instanceof HTMLButtonElement && active.disabled);
    if (!dropped) return;
    // `preventScroll`, as above: the panel mounts under the control that
    // started the run (the "Saved N cards." notice, the Base section's
    // button), where the operator is already looking.
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  /**
   * Keep the line being built in view INSIDE a capped ledger (past
   * SCROLL_AFTER; an uncapped one has nothing of its own to scroll).
   * `scrollTop` rather than `scrollIntoView`, which would also scroll the
   * page under an operator who is reading something else.
   */
  useEffect(() => {
    if (!scrolls || run.atIndex === null) return;
    const scroller = scrollerRef.current;
    const row = scroller?.querySelector<HTMLElement>(
      `[data-parallel-line="${run.atIndex}"]`,
    );
    if (!scroller || !row) return;
    scroller.scrollTop = Math.max(
      0,
      row.offsetTop - scroller.clientHeight / 2 + row.offsetHeight / 2,
    );
  }, [run.atIndex, scrolls]);

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const list = (
    <ul className="space-y-0.5">
      {run.entries.map((entry, i) => {
        const built = entry.line.kind === "built" ? entry.line.result : null;
        // NEO-1107: a blocked line opens its cards too; the side badge is a built line's.
        const result =
          built ?? (entry.line.kind === "blocked" ? (entry.line.result ?? null) : null);
        const only = built ? sideOnlyText(built) : null;
        const text = parallelLineText(entry.value, entry.line, run.sourceValue);
        const hasDetail =
          result !== null && detailBuckets(result, run.sourceValue).length > 0;
        const expanded = open.has(entry.id);
        const detailId = `parallel-build-detail-${entry.id}`;
        return (
          <li
            key={entry.id}
            id={parallelLineId(entry.id)}
            data-parallel-line={i}
            className="leading-5"
          >
            {/* a11y (2.5.8): py-0.5 makes every row 24px (the 20px line plus
                4px), and the disclosure button reclaims that padding with
                -my-0.5 py-0.5, so its target is the full 24px while its text
                sits exactly where a plain row's does. */}
            <div className="flex items-start gap-1.5 py-0.5">
              <RunGlyph kind={entry.line.kind} />
              {hasDetail ? (
                // The line IS the disclosure: its text is the button's name,
                // so each one is unique and the E2E driver still reads the
                // whole line as one text node. The chevron is the only mark
                // that says it opens.
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={detailId}
                  onClick={() => toggle(entry.id)}
                  onKeyDown={(event) =>
                    activateOnEnter(event, () => toggle(entry.id))
                  }
                  className="group -my-0.5 min-w-0 break-words py-0.5 text-left rounded-sm underline decoration-dotted underline-offset-2 hover:decoration-solid"
                >
                  {text}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={`ml-1 inline h-3.5 w-3.5 align-[-2px] motion-safe:transition-transform ${expanded ? "rotate-90" : ""}`}
                  />
                </button>
              ) : (
                <span className="min-w-0 break-words">{text}</span>
              )}
              {only && (
                <span className="ml-auto shrink-0 rounded-full border border-notice-info-rule px-1.5 text-[11px] font-medium leading-4 mt-0.5">
                  {only}
                </span>
              )}
            </div>
            {hasDetail && expanded && result && (
              <ParallelBuildDetails
                id={detailId}
                result={result}
                sourceValue={run.sourceValue}
              />
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    // a11y — a labelled region, NOT a live one. The ledger changes on every
    // step ("Waiting" → "Building…" → "Built 48 cards") and the heading's
    // counter ticks with it; a live panel would read all of that aloud. The
    // one live line is the sr-only status below. `tabIndex={-1}`: the focus
    // park for a Stop that unmounted under focus, with its own ring because a
    // programmatic target still needs one (2.4.7).
    <section
      ref={panelRef}
      tabIndex={-1}
      aria-labelledby={PARALLEL_BUILD_HEADING_ID}
      className="p-3 mb-3 bg-notice-info-bg border border-notice-info-rule shadow-offset rounded-md text-notice-info-ink text-sm focus-outline"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {/* NEO-933 — the running count sits beside the heading, outside it, so
            the heading's text and the section's name never tick. Its box is
            there, empty, for the whole run and as wide as the biggest count, so
            the line wraps (or not) once, when the run starts, and the panel
            never moves as the count comes and goes. When it does wrap, the dot
            falls outside the row's left edge and is clipped with it. */}
        <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-start gap-x-5 overflow-x-clip">
          <Heading
            id={PARALLEL_BUILD_HEADING_ID}
            className="min-w-0 break-words font-semibold tabular-nums"
          >
            {panelHeading(run)}
          </Heading>
          {live && (
            <span className="relative -ml-3 block min-h-5 min-w-[min(10rem,calc(100%+0.75rem))] pl-3 tabular-nums">
              {beingBuilt?.line.kind === "building" &&
                beingBuilt.line.countAfter !== undefined && (
                  // A count query that throws takes only the count with it.
                  // Keyed here, so the next parallel tries again.
                  <Sentry.ErrorBoundary
                    key={`${beingBuilt.id}:${beingBuilt.line.countAfter}`}
                    fallback={<></>}
                  >
                    <CardsSoFar
                      parallelId={beingBuilt.id}
                      after={beingBuilt.line.countAfter}
                    />
                  </Sentry.ErrorBoundary>
                )}
            </span>
          )}
        </div>
        {live && (
          // The in-banner button shape the solo fetch's Cancel and the
          // post-commit call-to-action already use, with the same 32px hit
          // area (`py-1.5 -my-1.5`, SC 2.5.8) and the UA focus ring left in
          // place. Its text is its name. `aria-disabled` (never native
          // `disabled`) once pressed, so focus stays on it for the rest of
          // the call in flight rather than blurring to <body>. Enter is
          // handled here because the E2E driver's `pressKey` has no default
          // action.
          <button
            type="button"
            onClick={() => {
              if (!stopping) onStop();
            }}
            onKeyDown={(event) => activateOnEnter(event, onStop, stopping)}
            aria-disabled={stopping || undefined}
            className={`${fieldClass("stop")} shrink-0 rounded-sm font-semibold underline decoration-dotted hover:decoration-solid py-1.5 -my-1.5 aria-disabled:no-underline aria-disabled:cursor-not-allowed aria-disabled:opacity-75`}
          >
            {stopping ? STOPPING_LABEL : STOP_LABEL}
          </button>
        )}
      </div>

      <SleeveStrip
        items={run.entries.map((entry) => ({
          key: entry.id,
          kind: entry.line.kind,
          title: parallelLineText(entry.value, entry.line, run.sourceValue),
        }))}
      />

      <div className="mt-2 text-xs">
        {scrolls ? (
          // Past SCROLL_AFTER only. A scroller a keyboard cannot focus cannot
          // be scrolled from the keyboard; a named, focusable group is the
          // pairing the lint rule and `ConfirmDialog` already use. Below the
          // threshold the list is plain flow content: no scroller, so no tab
          // stop and no ring.
          <div
            ref={scrollerRef}
            role="group"
            aria-label={RESULTS_GROUP_LABEL}
            tabIndex={0}
            className="relative max-h-[70vh] overflow-y-auto pr-1 rounded-sm focus-outline"
          >
            {list}
          </div>
        ) : (
          list
        )}
      </div>

      {run.truncated && (
        <p className="mt-2 text-xs">{truncatedText(run.entries.length)}</p>
      )}

      {doorShown && (
        <div
          className="mt-2"
          // Whether the door held focus when it left (see the blur handler).
          onFocusCapture={() => {
            doorHadFocusRef.current = true;
          }}
          onBlurCapture={(event) => {
            if (event.relatedTarget) {
              doorHadFocusRef.current = false;
              return;
            }
            // No `relatedTarget`: focus went nowhere (a click on blank page)
            // or the door was removed under it. After the commit the wrapper
            // is still there in the first case, gone in the second; and if focus is
            // back inside it by then (a blur on removal, then the door regained
            // focus at once), the door still holds it.
            const wrapper = event.currentTarget;
            queueMicrotask(() => {
              if (wrapper.isConnected && !wrapper.contains(document.activeElement)) {
                doorHadFocusRef.current = false;
              }
            });
          }}
        >
          <ParallelTitlesDoor
            parallels={titleParallels}
            label={doorLabel}
            autoOpenKey={titlesAutoOpenKey}
            announceStatus={false}
            onStatusChange={onTitlesLine}
            onCounts={onTitleCounts}
            countOnMount
          />
        </div>
      )}

      {/* NEO-581 — the door's last line ("Saved 12 titles.") once the door has
          gone with the last title, so a sighted operator sees why it left.
          Plain text: the live line below says it. */}
      {!doorShown && doorLine && (
        <span className="mt-2 block text-xs">{doorLine}</span>
      )}

      {waitingSlot}

      {/*
        a11y — the one live line, and deliberately POLITE for everything it
        says, failures included. The house split (routine → role="status",
        failure → role="alert") is for a single result the operator is
        waiting on. A run is a stream: on a 40-parallel insert, an assertive
        region per blocked or failed parallel would cut into whatever the
        screen reader is reading every few seconds, for minutes, about
        parallels the operator is not being asked to act on mid-run. So each
        blocked or failed line is still said on its own (never folded into a
        count), plain successes are said one by one on a small run and as a
        "12 of 40 done" pulse on a large one, and the whole run is summed up
        in the final heading, said once at the end. Every line also stays in
        the ledger above to be read at leisure.
      */}
      {/* NEO-535 — the Card titles door's latest line takes the live line
          once the run has ended; a new run's announcement replaces it. */}
      <LiveLine text={doorLine || run.announcement} />
    </section>
  );
}

// ---------------------------------------------------------------------------
// The parallel row's button (J4)
// ---------------------------------------------------------------------------

/** What a parallel-row build hands the checklist's notice line. */
export type ParallelBuildReport = {
  /** Which parallel — the operator may have moved on by the time it lands. */
  parallelId: Id<"selectorOptions">;
  sourceValue: string;
  text: string;
  tone: "status" | "error";
  /** Cards landed. */
  committed: boolean;
  result?: ParallelBuildResult;
};

/**
 * Stands where the Sync button stands on every other row, and follows the
 * NEO-306 set-row action contract: the visible text is the accessible name
 * (no `aria-label`), busy and held are `aria-busy`/`aria-disabled` (never
 * native `disabled`, which would blur the button just pressed), Enter is
 * activation, and the trigger is `inert` while its confirm is up.
 *
 * Drawn as the `NeonButton` it replaces rather than a `SetRowActionButton`
 * chip: that component's quiet tone is grey-on-dark for the always-dark
 * attributes panel, and this sits on the checklist card, which is white in
 * a light OS theme — where `gray-200` text would all but vanish. Same slot,
 * same weight as its neighbours (Add Card, Add Cross-Release Cards). A long
 * source name truncates, with the whole label in `title`.
 *
 * With a `runner`, the build goes through its in-flight registry, so a
 * button remounted mid-build (the operator moved away and back) still shows
 * its parallel as busy, and cannot start a second build of it.
 */
export function ParallelBuildButton({
  parallelId,
  parallelValue,
  sourceValue,
  cardCount,
  primary = false,
  held = false,
  runner,
  buttonRef,
  onResult,
  onWaitKey,
}: {
  /**
   * NEO-487 — told this build's `marketplaceWaits` key when it starts, and
   * `null` when it ends, so the host can show "Waiting on BuySportsCards…"
   * while the build is held up by a BSC call. NEO-752 — `addOnly` says the
   * run is a check for new cards (never a build or rebuild); it is absent when
   * the run ends.
   */
  onWaitKey?: (waitKey: string | null, addOnly?: boolean) => void;
  parallelId: Id<"selectorOptions">;
  parallelValue: string;
  sourceValue: string;
  /** The parallel's cards right now: 0 builds, anything else confirms a rebuild. */
  cardCount: number;
  /** The empty-state call-to-action is the primary green; the header one is secondary. */
  primary?: boolean;
  /** Held while the source's own run is building parallels. */
  held?: boolean;
  runner?: Pick<ParallelBuildRunner, "inFlight" | "buildOne">;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** The checklist's notice line. */
  onResult: (report: ParallelBuildReport) => void;
}) {
  const buildParallel = useAction(
    api.parallelChecklistBuild.buildParallelChecklist,
  );
  const fieldClass = useFieldTestClass();
  const [confirming, setConfirming] = useState(false);
  const [building, setBuilding] = useState(false);
  /**
   * The trigger goes `inert` under the confirm, and going inert blurs it, so
   * the dialog's own restore captured `<body>`. Put focus back here in an
   * effect, after the commit that lifts `inert` (the house pattern).
   */
  const restoreRef = useRef(false);
  const ownRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = buttonRef ?? ownRef;
  useEffect(() => {
    if (confirming || !restoreRef.current) return;
    restoreRef.current = false;
    triggerRef.current?.focus();
  }, [confirming, triggerRef]);

  const hasCards = cardCount > 0;
  // NEO-752 — a parallel with collected cards is never replaced: the button
  // looks for new cards instead. Only a parallel with cards can be collected,
  // so an empty one does not subscribe. Until the query answers the button does
  // not know which it is, so it is not ready: same label, `aria-disabled` and
  // `aria-busy`, and pressing it does nothing (no confirm opens for a check
  // that is not a rebuild). The server decides again when the build lands.
  const mode = useQuery(
    api.parallelChecklistBuild.getParallelBuildMode,
    hasCards ? { parallelId } : "skip",
  );
  const addOnly = hasCards && mode?.addOnly === true;
  const modePending = hasCards && mode === undefined;
  const busy = building || (runner?.inFlight.has(parallelId) ?? false);
  const blocked = busy || held || modePending;

  const build = async () => {
    if (busy) return;
    setBuilding(true);
    const waitKey = mintWaitKey();
    onWaitKey?.(waitKey, addOnly);
    try {
      // A check says so: the server then refuses to turn it into a replacement
      // if nothing is collected any more.
      const call = () =>
        addOnly
          ? buildParallel({ parallelId, waitKey, expectMode: "addNew" })
          : buildParallel({ parallelId, waitKey });
      const result: ParallelBuildResult | undefined = runner
        ? await runner.buildOne(parallelId, call)
        : await call();
      // Undefined: another build of this parallel was already in flight, and
      // its own caller reports it.
      if (result) {
        const notice = buildNotice(result, parallelValue, sourceValue);
        onResult({
          parallelId,
          sourceValue,
          ...notice,
          committed: result.status === "built",
          result,
        });
      }
    } catch (error) {
      onResult({
        parallelId,
        sourceValue,
        text: `${parallelValue} — ${failedText(errorMessage(error))}`,
        tone: "error",
        committed: false,
      });
    } finally {
      onWaitKey?.(null);
      setBuilding(false);
      if (confirming) restoreRef.current = true;
      setConfirming(false);
    }
  };

  const activate = () => {
    if (blocked) return;
    if (hasCards && !addOnly) setConfirming(true);
    else void build();
  };

  const copy = rebuildConfirmCopy(parallelValue, sourceValue, cardCount);
  const reasonId = useId();
  const label = addOnly
    ? busy
      ? CHECK_NEW_BUSY_LABEL
      : CHECK_NEW_LABEL
    : busy && !confirming
      ? BUILD_BUSY_LABEL
      : buildButtonLabel(sourceValue, hasCards);

  return (
    <>
      <NeonButton
        ref={triggerRef}
        className={`${fieldClass("build")} max-w-[18rem]`}
        variant={primary ? "primary" : "secondary"}
        onClick={activate}
        onKeyDown={(event) => activateOnEnter(event, activate, blocked)}
        aria-disabled={blocked || undefined}
        aria-busy={busy || modePending || undefined}
        aria-describedby={addOnly ? reasonId : undefined}
        aria-haspopup={hasCards && !addOnly ? "dialog" : undefined}
        inert={confirming || undefined}
        // The button's own hover hint says why it is a check, not a rebuild.
        title={addOnly ? CHECK_NEW_REASON : label}
      >
        <span className="min-w-0 truncate">{label}</span>
      </NeonButton>
      {addOnly && (
        <span id={reasonId} className="sr-only">
          {CHECK_NEW_REASON}
        </span>
      )}
      {/* Always mounted, so the region exists before it speaks (the house
          live-region pattern). A check has no dialog and no result line until
          it lands: this is what a screen reader hears while it runs. */}
      <span role="status" className="sr-only">
        {busy && addOnly ? CHECK_NEW_STATUS : ""}
      </span>
      {confirming && (
        <ConfirmDialog
          title={copy.title}
          description={copy.description}
          confirmLabel={REBUILD_CONFIRM_LABEL}
          busyLabel={REBUILD_BUSY_LABEL}
          busy={building}
          onConfirm={() => void build()}
          onCancel={() => {
            if (building) return;
            restoreRef.current = true;
            setConfirming(false);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// The parallel row's stand-in, before its source is known (NEO-321 a11y)
// ---------------------------------------------------------------------------

export const SOURCE_LOADING_LABEL = "Loading…";
export const SOURCE_MISSING_LABEL = "Can't build yet";

/**
 * Holds the Sync slot on a parallel whose source has no name yet, so the slot
 * is never empty and the real button does not shift the header when it
 * lands. Same shape and weight as `ParallelBuildButton`, `aria-disabled`
 * (focusable, so the reason is reachable), and does nothing when pressed.
 * Loading says so; a source known to be missing says it can't build, and is
 * described by the line on the page that says why.
 */
export function ParallelBuildPlaceholder({
  primary = false,
  reasonId,
}: {
  primary?: boolean;
  reasonId?: string;
}) {
  const label = reasonId ? SOURCE_MISSING_LABEL : SOURCE_LOADING_LABEL;
  return (
    <NeonButton
      className="max-w-[18rem]"
      variant={primary ? "primary" : "secondary"}
      aria-disabled
      aria-busy={reasonId ? undefined : true}
      aria-describedby={reasonId}
      title={label}
    >
      <span className="min-w-0 truncate">{label}</span>
    </NeonButton>
  );
}
