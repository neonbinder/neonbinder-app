import { TIDY_UP_STEP_NUMBER, TIDY_UP_STEP_TEAM } from "../../../convex/features/generateListing";
import { LISTING_TITLE_MAX } from "../../../convex/features/listingLimits";

/**
 * NEO-711 — "Drop Team when necessary" / "Drop Number when necessary" in the
 * Tidy Up walk.
 *
 * Jason's spec: each is a toggle that can be switched off, showing how many
 * waiting cards it would release; held only while Tidy Up is open, nothing
 * stored. A card that lost both shows both and leaves only when both are on.
 *
 * A toggle changes WHO IS WAITING, never a title (plan D1): a released card
 * keeps its stored title and its stored `listingTitleTruncated`. The walk reads
 * its rows through `releasedRow`, which hands it a copy without the flag, so
 * the card's blue "titleCut" item is gone for the sitting only.
 *
 * Why a card was cut comes from the server (`tidyTitleCuts.titleCutReasons`,
 * read once per card and title, `useTitleCutReasons`). An answer counts only for
 * the title it was judged against: once the card's title changes it says
 * nothing about it (plan D4, D5).
 */

/** The cut steps the toggles quiet: the team (14) and the number (15), the generator's own. */
export const DROP_TEAM_STEP = TIDY_UP_STEP_TEAM;
export const DROP_NUMBER_STEP = TIDY_UP_STEP_NUMBER;

/** One card's answer from `tidyTitleCuts.titleCutReasons` (NEO-711 contract C2). */
export type TitleCutReason = {
  cardId: string;
  /** The title the server judged; the answer is about this title only. */
  title: string;
  /** The Tidy Up steps (14 and up) whose cut is still out of the title. */
  steps: readonly number[];
  /** Whether quieting the team, the number, or both stops this card waiting. */
  releasedBy: { team: boolean; number: boolean; both: boolean };
};

/** The two toggles, as the walk holds them. */
export type QuietToggles = { readonly team: boolean; readonly number: boolean };
export type QuietWhich = keyof QuietToggles;

export const QUIET_OFF: QuietToggles = { team: false, number: false };

/** The row fields read here. */
export type QuietRow = {
  _id: string;
  listingTitle?: string;
  listingTitleTruncated?: boolean;
};

/**
 * A card the walk asks the server about: its title carries the cut flag and
 * fits (a title over the cap is a pink stop, never a cut to release).
 */
export function asksForReason(row: QuietRow): boolean {
  const title = row.listingTitle ?? "";
  return row.listingTitleTruncated === true && title.length > 0 && title.length <= LISTING_TITLE_MAX;
}

/** The card's answer, if it is about the title the card carries now. */
export function reasonFor(
  row: QuietRow,
  reasons: ReadonlyMap<string, TitleCutReason>,
): TitleCutReason | undefined {
  const reason = reasons.get(row._id);
  return reason && reason.title === row.listingTitle ? reason : undefined;
}

/** The toggles stop this card waiting for its title. */
export function isReleased(
  row: QuietRow,
  reason: TitleCutReason | undefined,
  toggles: QuietToggles,
): boolean {
  if (!reason || !asksForReason(row) || reason.title !== row.listingTitle) return false;
  const { team, number, both } = reason.releasedBy;
  return (team && toggles.team) || (number && toggles.number) || (both && toggles.team && toggles.number);
}

/**
 * The row as the walk reads it: a released card without its cut flag, any
 * other the very same object (so nothing downstream sees a change it did not get).
 */
export function releasedRow<Row extends QuietRow>(
  row: Row,
  reason: TitleCutReason | undefined,
  toggles: QuietToggles,
): Row {
  if (!isReleased(row, reason, toggles)) return row;
  const copy = { ...row };
  delete copy.listingTitleTruncated;
  return copy;
}

/** Every row as the walk reads it; `rows` itself when no card is released. */
export function releasedRows<Row extends QuietRow>(
  rows: readonly Row[],
  reasons: ReadonlyMap<string, TitleCutReason>,
  toggles: QuietToggles,
): readonly Row[] {
  if (!toggles.team && !toggles.number) return rows;
  let changed = false;
  const out = rows.map((row) => {
    const next = releasedRow(row, reasonFor(row, reasons), toggles);
    if (next !== row) changed = true;
    return next;
  });
  return changed ? out : rows;
}

/**
 * Plan D7: the cards this toggle moves. With it off, the cards it would
 * release; with it on, the cards it is releasing (they come back if it is
 * switched off). The other toggle stays as it is now. A card counts only when
 * its place in the walk flips, so a card still waiting for something else
 * (pink, a career gap) is not counted.
 *
 * `waits(row)` is the walk's own membership question for a row as the walk
 * would read it (`needsTidyUp` with the card's live career gaps).
 */
export function dropCount<Row extends QuietRow>(
  rows: readonly Row[],
  reasons: ReadonlyMap<string, TitleCutReason>,
  toggles: QuietToggles,
  which: QuietWhich,
  waits: (row: Row) => boolean,
): number {
  const flipped: QuietToggles = { ...toggles, [which]: !toggles[which] };
  let count = 0;
  for (const row of rows) {
    const reason = reasonFor(row, reasons);
    if (!reason) continue;
    const now = releasedRow(row, reason, toggles);
    const then = releasedRow(row, reason, flipped);
    if (now === then) continue;
    if (waits(now) !== waits(then)) count += 1;
  }
  return count;
}

/** "Drop Team when necessary" / "Drop Number when necessary", without the count. */
export function dropLabel(which: QuietWhich): string {
  return which === "team" ? "Drop Team when necessary" : "Drop Number when necessary";
}

/** "(1 card)", "(14 cards)", "(0 cards)". */
export function dropCountText(count: number): string {
  return `(${count} ${count === 1 ? "card" : "cards"})`;
}

/** The chip's whole name: "Drop Team when necessary (14 cards)". */
export function dropChipName(which: QuietWhich, count: number): string {
  return `${dropLabel(which)} ${dropCountText(count)}`;
}

/** Whether the open card's answer shows this toggle (its cut left this step out). */
export function showsDrop(reason: TitleCutReason | undefined, which: QuietWhich): boolean {
  if (!reason) return false;
  return reason.steps.includes(which === "team" ? DROP_TEAM_STEP : DROP_NUMBER_STEP);
}
