/**
 * NEO-536 — which held-back cards a collector can report to the admin team.
 *
 * A sync holds a card back for one of NB's own reasons
 * (`convex/schema.ts` `listingProblemReasonValidator`). Some of those the
 * collector fixes themselves (a price, a condition, a photo, their eBay
 * settings); the rest live in NB's shared catalog or in how NB reads the
 * platform, so only the admin team can fix them. Only that second kind is
 * reportable. NEO-720: a failed sync is reportable too (the report names
 * NB's failure sentence and may name no card).
 *
 * Env-free: the dashboard decides whether to offer "Report" with this, and
 * `convex/syncReports.ts` decides what a report copies with the same rule.
 */

import { PLATFORM_NAME, type ListingPlatformKey } from "../marketplace/listing-copy";

/**
 * Reasons only the admin team can fix: the card's link, its sheet row, what
 * the platform said, the card's league (NEO-569) or how it was signed (`noAutographType`,
 * NEO-978), which only an admin sets,
 * or its title (`titleTooLong`, NEO-535: a title over the listing limit is
 * shortened in the set builder, which is the admin team's).
 */
export const REPORTABLE_SYNC_REASONS = [
  "noLink",
  "sharedLink",
  "numberMismatch",
  "notOnSheet",
  "rejected",
  "missingAspect",
  "noLeague",
  "titleTooLong",
  "noAutographType",
] as const;

export type ReportableSyncReason = (typeof REPORTABLE_SYNC_REASONS)[number];

const REPORTABLE: ReadonlySet<string> = new Set(REPORTABLE_SYNC_REASONS);

/** True for a held-back reason the collector cannot fix themselves. */
export function isReportableSyncReason(reason: string): reason is ReportableSyncReason {
  return REPORTABLE.has(reason);
}

/**
 * NEO-762 — a refused card (`rejected`) is reportable but is not framed as the
 * crew's to fix: the dashboard's Sync status leaves off the "Our crew has to
 * fix these" lead and the "On our crew" pill for it, and still offers Report
 * (Jason, 2026-12-09: "Refused cards drop the 'Our crew has to fix these'
 * header and 'On our crew' pill; the Report button stays so they can still ask
 * the crew."). Every other reportable reason is a crew fix.
 */
export function isCrewFixSyncReason(reason: string): reason is ReportableSyncReason {
  return isReportableSyncReason(reason) && reason !== "rejected";
}

/**
 * NEO-759 — reasons that tell the seller nothing to act on: the card is just
 * not one this marketplace lists (a graded copy, a grader it does not take).
 * Sync status and the dashboard leave them out (Jason: "Those should stay in
 * the sync dashboard. The ones that are purely informational should go
 * away."). The seller-fix reasons (noPrice, noCondition, noPhoto,
 * setupIncomplete) are not in this list.
 */
export const INFORMATIONAL_SYNC_REASONS = ["graded", "graderNotTaken"] as const;

const INFORMATIONAL: ReadonlySet<string> = new Set(INFORMATIONAL_SYNC_REASONS);

/** True for a held-back reason that is information only, never something to fix or report. */
export function isInformationalSyncReason(reason: string): boolean {
  return INFORMATIONAL.has(reason);
}

/**
 * NEO-774 — reasons that are NB's own decision not to list a card: no price,
 * no condition, no photo, a copy with another's title (`sharedTitle`, NEO-979:
 * the seller adds words to it), setup unfinished (`priceTooHigh` is historical,
 * NEO-809: old records carry it, `isRetiredHold` drops it). The dashboard
 * tells the seller to fix these; Inventory's Sync status tab never shows them (Jason, 2026-12-10: "The same rules as
 * everything else. If it is an NB decision, ie missing price, price to low,
 * etc then it does not show up. However if it is an error of any sort,
 * including May be on MySlabs then it does"; NEO-759/NEO-762: NB holds are not
 * errors). The graded holds (`INFORMATIONAL_SYNC_REASONS`) are NB decisions too.
 */
export const NB_DECISION_SYNC_REASONS = [
  "noPrice",
  "priceTooHigh",
  "noCondition",
  "noPhoto",
  "setupIncomplete",
  "sharedTitle",
] as const;

const NB_DECISION: ReadonlySet<string> = new Set(NB_DECISION_SYNC_REASONS);

/** True for a held-back reason that is NB's own decision not to list (informational ones included). */
export function isNbDecisionSyncReason(reason: string): boolean {
  return NB_DECISION.has(reason) || isInformationalSyncReason(reason);
}

/**
 * NEO-774 — a held-back reason the Sync status tab shows as "held back": an
 * error of some sort that is not a reportable one (those are the pink errors),
 * today only MySlabs' `mayBeListed`. Everything that is neither an NB decision
 * nor reportable lands here, so a reason added later shows rather than hides.
 */
export function isTabHeldSyncReason(reason: string): boolean {
  return !isReportableSyncReason(reason) && !isNbDecisionSyncReason(reason);
}

/**
 * NEO-803 — MySlabs no longer reports a card with no price of its own: it never
 * takes the common price, so such a card is a common NB does not send, not an
 * error (NEO-762: an NB decision not to list is never reported card by card).
 * A record stored before then may still carry those holds until its variant's
 * next run rewrites it, so the readers drop them (BSC and eBay take the common
 * price, so their `noPrice` stays).
 *
 * NEO-809 — `priceTooHigh`, on every platform: BSC has no price ceiling (real
 * BSC kept $1,500 and $100,000) and no other platform produced it, so a stored
 * one is a retired hold too. Jason: "These should not be errors. They are just
 * the listing rules."
 */
export function isRetiredHold(platform: string, reason: string): boolean {
  return (platform === "myslabs" && reason === "noPrice") || reason === "priceTooHigh";
}

/**
 * NEO-803 — a record's held-back list and total with its retired holds
 * (`isRetiredHold`) taken out. A record with none is returned as it is. An old
 * record that is also cut short (`total` past what it kept; the cut is
 * `MAX_STORED_PROBLEMS`) counts only the problems it kept: the unseen rest is
 * almost certainly the same retired holds, and the variant's next run rewrites
 * the record. An old record that was not cut short loses exactly its retired
 * holds. Both readers (`syncAlerts`, `syncSetProblems`) count through this, so
 * they cannot disagree.
 */
export function liveHoldsOf<P extends { reason: string }>(
  platform: string,
  problems: readonly P[],
  total: number,
): { problems: P[]; total: number } {
  const kept = problems.filter((p) => !isRetiredHold(platform, p.reason));
  if (kept.length === problems.length) return { problems: problems.slice(), total };
  const truncated = total > problems.length;
  return { problems: kept, total: truncated ? kept.length : Math.max(0, total - (problems.length - kept.length)) };
}

/**
 * NEO-973 — a record can hold one card twice for one reason in the same words
 * (two copies of a 1/1 with no photo, two conditions with no price). That is one
 * held-back card: one line, and one in the count. A problem naming no card is
 * kept as it is. `total` loses the repeats seen among the kept problems.
 */
export function oncePerCard<P extends { cardId?: string; reason: string; detail?: string }>(
  problems: readonly P[],
  total: number,
): { problems: P[]; total: number } {
  const seen = new Set<string>();
  const once = problems.filter((p) => {
    if (p.cardId === undefined) return true;
    const key = JSON.stringify([p.cardId, p.reason, p.detail ?? ""]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { problems: once, total: total - (problems.length - once.length) };
}

/** How many of a record's kept problems the Sync status tab counts as held back (`isTabHeldSyncReason`). */
export function tabHeldBackOf(problems: ReadonlyArray<{ reason: string }>): number {
  return problems.filter((p) => isTabHeldSyncReason(p.reason)).length;
}

/**
 * How many cards a sync run holds back that the collector is told about: the
 * record's own total, less the purely informational holds among the problems
 * it kept (`INFORMATIONAL_SYNC_REASONS`). The dashboard's Sync status count;
 * the Sync status tab counts with `tabHeldBackOf`.
 */
export function heldBackOf(total: number, problems: ReadonlyArray<{ reason: string }>): number {
  return Math.max(0, total - problems.filter((p) => isInformationalSyncReason(p.reason)).length);
}

/** Does any of these held-back cards carry a reason worth reporting? */
export function hasReportableCard(cards: ReadonlyArray<{ reason: string }>): boolean {
  return cards.some((c) => isReportableSyncReason(c.reason));
}

/** Does any of these held-back cards carry a reason only the crew can fix (a refused card is not one)? */
export function hasCrewFixCard(cards: ReadonlyArray<{ reason: string }>): boolean {
  return cards.some((c) => isCrewFixSyncReason(c.reason));
}

/**
 * NEO-759 — a set's queued cards are listed one by one while fewer than this
 * many wait; from this many the Sync status queue says one line for the set
 * (Jason: "show all the cards if the count is less than 5, otherwise just show
 * the Set info.").
 */
export const QUEUE_SET_LINE_FROM = 5;

/**
 * NEO-759 — what a sync record keeps when its held-back list is cut at `max`
 * (`MAX_STORED_PROBLEMS`). A list that fits is kept as it is; a longer one
 * keeps the reportable reasons first, then the ones the Sync status tab shows
 * as held back (`isTabHeldSyncReason`, e.g. MySlabs' `mayBeListed`), then the
 * rest (stable within each group), so a cut never drops an error the seller can
 * report, or a hold the tab and `releaseMyslabsPosting` need, in favour of an NB
 * decision hold.
 */
export function storedProblems<P extends { reason: string }>(problems: readonly P[], max: number): P[] {
  if (problems.length <= max) return problems.slice();
  const errors = problems.filter((p) => isReportableSyncReason(p.reason));
  const tabHeld = problems.filter((p) => isTabHeldSyncReason(p.reason));
  const rest = problems.filter((p) => !isReportableSyncReason(p.reason) && !isTabHeldSyncReason(p.reason));
  return [...errors, ...tabHeld, ...rest].slice(0, max);
}

/** Held-back cards one report keeps (the rest still count in its `heldBack`). */
export const MAX_SYNC_REPORT_CARDS = 30;
/** Open reports one collector may hold at once. */
export const MAX_OPEN_SYNC_REPORTS = 50;
/** A collector's note on a report, and an admin's note when closing one. */
export const MAX_SYNC_REPORT_NOTE = 500;
/** The problem detail a report snapshots, for `rejected` and `missingAspect` only. */
export const MAX_SYNC_REPORT_DETAIL = 200;
/**
 * Reports one admin "close" settles at once (every open report on that set
 * and platform). Past it the close refuses rather than half-doing it.
 */
export const MAX_SYNC_REPORT_GROUP = 100;
/**
 * The admin queue counts the other collectors who reported the same set at
 * most this far: `alsoReportedBy` equal to it reads "20+".
 */
export const SYNC_REPORT_GROUP_COUNT_CAP = 20;

/** The reasons a sync holds a card back, as `listingProblemReasonValidator` lists them. */
export type HeldBackReason =
  | "noLink"
  | "sharedLink"
  | "numberMismatch"
  | "noPrice"
  | "priceTooHigh"
  | "noCondition"
  | "graded"
  | "notOnSheet"
  | "rejected"
  | "missingAspect"
  | "noPhoto"
  | "setupIncomplete"
  | "noLeague"
  | "titleTooLong"
  | "noAutographType"
  | "sharedTitle"
  | "graderNotTaken"
  | "mayBeListed";

/**
 * NEO-720 — the sentence a held-back card carries in a request's Sync status
 * (`syncReports.myStatus`), said the way the dashboard's Sync status says it
 * (`app/collection/final/inventory/listing/copy.ts` `problemSentence(…, false,
 * platform, "dashboard")`). A hand copy, because a Convex module cannot import
 * from `app/`: KEEP IN STEP with that file (a test pins the two equal).
 *
 * `where` is the surface: "dashboard" (the default) is the dashboard's words,
 * which send the collector to Report a crew-only reason; "thread" is the
 * request's own Sync status, where the card is already reported, so that
 * clause is dropped (`noLeague` only: no other reason says it).
 */
function titleCapWords(platform: ListingPlatformKey): string {
  switch (platform) {
    case "bsc":
      return "too long to list";
    case "ebay":
      return "over the 80-character limit for listings";
    case "myslabs":
      return "over the 150-character limit for listings";
  }
}

function priceTooHighWords(name: string): string {
  return `Priced over the most ${name} takes.`;
}

export function heldBackSentence(
  problem: { reason: HeldBackReason; detail?: string },
  platform: ListingPlatformKey,
  where: "dashboard" | "thread" = "dashboard",
): string {
  const name = PLATFORM_NAME[platform];
  const detail = problem.detail?.trim();
  const titleCap = titleCapWords(platform);
  const stacked = problem.reason === "sharedTitle" ? stackedCopiesOf(detail) : undefined;
  if (stacked) return `This line holds more than one copy of ${stacked}. ${SPLIT_STACKED_LINE}`;
  if (problem.reason === "missingAspect" && detail) {
    return `${name} wants this card's ${detail}, and we don't have it yet, so it's held back.`;
  }
  const base: Record<HeldBackReason, string> = {
    noLink: `${name} has no match for this card yet, so there's nowhere to list it.`,
    sharedLink: `Its ${name} link points at another card too. We won't guess which one is yours.`,
    numberMismatch: `${name} numbers this card differently. We held it back so the wrong card can't list.`,
    noPrice: "No price yet. Set a common price above, or a minimum price on the card.",
    priceTooHigh: priceTooHighWords(name),
    noCondition: "A copy has no condition. Pick one on the card.",
    graded: "Graded cards don't list here yet. Raw copies only for now.",
    notOnSheet: `${name} doesn't show this card for this set, so it can't list there.`,
    rejected: `${name} turned this one down.`,
    missingAspect: `${name} wants a card detail we don't have yet, so it's held back.`,
    noPhoto: `${name} listings need a photo. Add one to a copy of this card and it goes up.`,
    setupIncomplete: `Finish your ${name} setup in Profile → Credentials → ${name} and this one goes up.`,
    noLeague:
      where === "thread"
        ? `${name} listings need a league, and this card doesn't have one yet.`
        : `${name} listings need a league, and this card doesn't have one yet. Report it and our crew sets it.`,
    titleTooLong: `Its title is ${titleCap}, and we won't chop it. Once we shorten it on our end, it goes up on the next sync.`,
    noAutographType: "We don't know yet if this is an on-card auto or a sticker auto, so it's held back. Once we set it on our end, it goes up on the next sync.",
    graderNotTaken: `${name} doesn't take this grading company, so this graded copy is held back.`,
    sharedTitle: "Another copy of this card already lists under this title. Add a few words to this copy and it goes up.",
    mayBeListed: `We may have already listed this card on ${name}, but never heard back. Check your ${name} listings before you list it again.`,
  };
  const sentence = base[problem.reason];
  if (problem.reason === "rejected" && detail) return `${sentence} Reason: ${/[.!?]$/.test(detail) ? detail : `${detail}.`}`;
  return sentence;
}

/**
 * NEO-979 — the `detail` of a `sharedTitle` hold on a line that holds two or
 * more copies of a 1/1 or numbered card: it needs splitting, not words.
 */
export const STACKED_ONE_OF_ONE_DETAIL = "stackedOneOfOne";
export const STACKED_NUMBERED_DETAIL = "stackedNumbered";

/** What a held line holds more than one copy of, for such a hold; `undefined` for any other detail. */
export function stackedCopiesOf(detail: string | undefined): "a 1/1" | "a numbered card" | undefined {
  if (detail === STACKED_ONE_OF_ONE_DETAIL) return "a 1/1";
  return detail === STACKED_NUMBERED_DETAIL ? "a numbered card" : undefined;
}

/** What to do about such a line, said after what it holds. */
export const SPLIT_STACKED_LINE = "Set it to 1 and add the other as its own copy.";

/**
 * The detail a report keeps for one held-back card: what the platform said
 * (`rejected`) or the field it asked for (`missingAspect`), trimmed and cut
 * to `MAX_SYNC_REPORT_DETAIL`. Display-only for the admin, never NB data.
 * Every other reason keeps none: `titleTooLong` is NB's own hold and its sync
 * records no detail (the admin reads the title itself in the set builder).
 */
export function syncReportDetail(reason: string, detail: string | undefined): string | undefined {
  if (reason !== "rejected" && reason !== "missingAspect") return undefined;
  const trimmed = detail?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_SYNC_REPORT_DETAIL ? trimmed.slice(0, MAX_SYNC_REPORT_DETAIL) : trimmed;
}

/**
 * What a report copies from a sync's held-back list: the reportable problems
 * that name an NB card (a platform row NB cannot tie to a card names none),
 * at most `MAX_SYNC_REPORT_CARDS`, and how many there are in all. A repeat
 * is one card, as the set's row counts it (`oncePerCard`, NEO-973).
 */
export function reportableProblems<R extends string, C extends string>(
  problems: ReadonlyArray<{ cardId?: C; reason: R; detail?: string }>,
): { cards: Array<{ cardId: C; reason: R; detail?: string }>; heldBack: number } {
  const cards: Array<{ cardId: C; reason: R; detail?: string }> = [];
  let heldBack = 0;
  for (const p of oncePerCard(problems, problems.length).problems) {
    if (p.cardId === undefined || !isReportableSyncReason(p.reason)) continue;
    heldBack += 1;
    if (cards.length >= MAX_SYNC_REPORT_CARDS) continue;
    const detail = syncReportDetail(p.reason, p.detail);
    cards.push({ cardId: p.cardId, reason: p.reason, ...(detail !== undefined ? { detail } : {}) });
  }
  return { cards, heldBack };
}
