/**
 * NEO-645 — the per-card Tidy Up walk ("Tidy up <year> <set> [<variant>]").
 *
 * It replaced the pre-save entity-review wizard and the post-save attention
 * walker. The cards are SAVED before the walk opens
 * (Match Cards ends in the commit), and every tile saves the moment it is
 * answered (J1), so nothing here commits and nothing rolls back:
 *
 *   - the walk opens by itself after a commit that left a card needing a
 *     person, or from the checklist's "N need you" pill (`openTidyWalk`);
 *   - one card at a time: a card face, a header line ("#38b · Image Variation
 *     · Mike Trout"; no tally under it, NEO-645) and tiles, each a `group`
 *     named by its heading (`tidyTile`): "Sources disagree", "Player", "Card
 *     name", "Career", "Team", "Autograph", "Listing title", "Caption" (NEO-831,
 *     the price sticker's line), "More about this card";
 *   - focus, on every card shown and after a tile answer: the first pink tile's
 *     filled button when it has one (the Player tile's "Add as new player" or
 *     "Link to X", NEO-842, never its "Edit names" pencil), else the first
 *     control of that tile; with nothing pink, "Save & next (Enter)";
 *   - a tile's level is in its accessible DESCRIPTION, not its colour: "To fix"
 *     (pink, holds Save & next), "To check" (blue), "Waiting" (a skeleton), none
 *     (plain);
 *   - the footer: "Back", "Save for later (Esc)" (closes the walk, writes
 *     nothing), "Skip: not ready to list" (moves on, writes nothing), "Save &
 *     next (Enter)" (moves on; held while anything is pink; with a Career gap
 *     on screen it ADDS the default stint to the player, NEO-656 D14), and the
 *     status line "N to fix before this card can save. Skip it and it can't be
 *     listed until it's fixed.";
 *   - the header's progress bar ("Wizard progress"), with no count beside it
 *     (NEO-681, Jason 2026-11-28: "lets just have the green bar"): its
 *     `aria-valuenow` is the rounded percent of a total counted when the sitting
 *     starts that the cards still to do have left unfilled (NEO-811, Jason
 *     2026-12-13: "count the total possible cards up front and fix that and then
 *     just fill it"). A card passed, or one that stops needing a person (Apply
 *     to all, Not a player, a delete), only moves it forward; it steps back only
 *     when the count grows past the total, which lifts the total
 *     (`expectWalkProgress`, `expectWalkLeft`). In a Tidy Up All run it spans
 *     every tidy row of the run;
 *   - the end screen: a verdict line by each walked card's LIVE level (NEO-656
 *     B20): pink "N cards skipped, not ready to list", else blue "N cards still
 *     to check", else "All tidy. Nothing on this checklist needs you."; the
 *     tally "F cards fixed, S skipped[, C still to check]." (`expectTidyEndScreen`,
 *     `readTidyEndScreen`); "Still looking up teams for N cards…"; and a "Done
 *     (Esc)" button. Nothing is stored about a card anyone looked at, so a blue
 *     card Saved & next'd still counts as "still to check" while it is blue.
 *
 * The position is in the URL (`?tidy=<card>|first|done`), so a move is proved by
 * the address changing and the browser's Back walks back through the cards.
 *
 * Every wait here is 7 s (R5): the walk's moves are client-side and its answers
 * are our own single writes. A lookup an answer starts is never waited for. The
 * one exception is the fetch that opens the walk on a real set
 * (`fetchChecklistToTidyWalk`, `fetchOneMarketplaceSetChecklistToTidyWalk`, at
 * the end of this file), which waits on the marketplace by the BSC rule.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { LISTING_TITLE_MAX } from "../../convex/features/listingLimits";
import type { FlowEnv } from "./env";
import { expectAccessible, test } from "./fixtures";
import { expectAfterMarketplace, expectStepWithSportLots } from "./marketplace-wait";
import { CHECKLISTS, settleChecklistFetch, usePublishersChecklist, type ChecklistName } from "./published-checklist";
import {
  DRILL_DEFAULTS,
  ONE_MARKETPLACE_DEFAULTS,
  drillToBaseVariant,
  openOneMarketplaceSetBase,
  syncChecklistButton,
  type DrillTarget,
  type OneMarketplaceSet,
} from "./set-builder";

/** The walk's dialog name starts with this (NEO-497: it then names the checklist it tidies). */
export const TIDY_WALK_NAME = /^Tidy up /;

/**
 * NEO-497: the walk's full name for the checklist at `<year> / <set> /
 * <variant>`: the year row, the SET row (never the manufacturer) and the
 * checklist's own row, in that order. `variant` is the words the title shows,
 * taken exactly: a parallel under an insert reads "<insert> <parallel>" (the
 * insert's name first, unless the parallel's own name already starts with it),
 * so the caller passes that whole text; this helper does not re-derive the
 * rule, so it cannot agree with a broken one.
 *
 * A Base checklist's title does not say "Base" (Jason, 2026-11-11): leave
 * `variant` out for it ("Tidy up 2024 Topps Chrome"). Passing "Base" throws,
 * so an expectation cannot quietly bring the word back.
 */
export function tidyUpName({ year, set, variant }: { year: string; set: string; variant?: string }): string {
  if (variant?.trim().toLowerCase() === "base") {
    throw new Error(
      'tidyUpName: a Base checklist\'s title does not say "Base" (NEO-497); leave `variant` out for it',
    );
  }
  return variant === undefined ? `Tidy up ${year} ${set}` : `Tidy up ${year} ${set} ${variant}`;
}

/** The footer's words (Jason-approved copy, NEO-645 contracts). */
export const TIDY_FOOTER = {
  back: "Back",
  saveForLater: "Save for later (Esc)",
  skip: "Skip: not ready to list",
  saveAndNext: "Save & next (Enter)",
  done: "Done (Esc)",
} as const;

/** A tile's heading, which is its group's accessible name. */
export type TidyTileName =
  | "Sources disagree"
  | "Player"
  | "Card name"
  | "Career"
  | "Team"
  | "Autograph"
  | "Listing title"
  | "Caption"
  | "Card tag"
  | "More about this card";

/** The sr-only level a pink tile is described by. */
const TO_FIX = "To fix";

/** "Not a player (checklist, team card, stadium)", plus " <printed name>" on a multi-player card. */
const NOT_A_PLAYER = /^Not a player \(checklist, team card, stadium\)( .+)?$/;
/** "Not a team", plus " <printed name>" on a card with more than one team name. */
const NOT_A_TEAM = /^Not a team( .+)?$/;
/**
 * An answered player or team row's Edit, "Edit <name>" (the linked player's or team's name; the
 * printed name on a not-a-player / not-a-team row). Cameo rows ("Edit cameo <name>") are excluded:
 * callers scope it to the row's group ("Player <printed>" / "Team <printed>").
 */
export const EDIT = /^Edit (?!cameo )/;

/** The open walk. Contract: a locator, nothing waited for. */
export function tidyWalk(page: Page): Locator {
  return page.getByRole("dialog", { name: TIDY_WALK_NAME });
}

/** The header's progress bar ("Wizard progress"): a percent alone, no value text (NEO-681). */
export function tidyWalkProgress(page: Page): Locator {
  return tidyWalk(page).getByRole("progressbar", { name: "Wizard progress" });
}

/** One footer button by its words. `usable` drops an aria-disabled one (a held Save & next). */
export function tidyFooterButton(page: Page, name: keyof typeof TIDY_FOOTER, { usable = false } = {}): Locator {
  return tidyWalk(page).getByRole("button", {
    name: TIDY_FOOTER[name],
    exact: true,
    ...(usable ? { disabled: false } : {}),
  });
}

/** One tile of the open card, by its heading. Contract: a locator, nothing waited for. */
export function tidyTile(page: Page, name: TidyTileName): Locator {
  return tidyWalk(page).getByRole("group", { name, exact: true });
}

/**
 * The tile named `name` while it is PINK (its description reads "To fix"). A
 * locator: count it on a settled card (`expectCardSettled`) to branch, or
 * assert `toHaveCount(0)` after answering it.
 */
export function pinkTile(page: Page, name: TidyTileName): Locator {
  return tidyTile(page, name).filter({ has: page.getByText(TO_FIX, { exact: true }) });
}

/** The footer status that says why Save & next is held ("N to fix before this card can save. …"). */
export function mustFixLine(page: Page): Locator {
  return tidyWalk(page).getByText(/^[0-9]+ to fix before this card can save\. Skip it and it can't be listed until it's fixed\.$/);
}

/**
 * The open card's header line, whole ("#38b · Image Variation · Mike Trout").
 * Clicking it puts focus on the card outside any control, where Enter is Save
 * & next and Escape is Save for later. Contract: a locator, nothing waited for.
 */
export function tidyCardHeader(page: Page, line: string): Locator {
  return tidyWalk(page).getByText(line, { exact: true });
}

/** The end screen's own control. */
function endScreen(page: Page): Locator {
  return tidyFooterButton(page, "done");
}

/** A card is on screen: its "More about this card" tile is mounted on every card the walk shows. */
function cardOnScreen(page: Page): Locator {
  return tidyTile(page, "More about this card");
}

/**
 * The bar's percent for `done` of `planned` cards, as the walk rounds it
 * (`aria-valuenow`); 0 when nothing is planned (an empty bar).
 */
export function walkPercent(done: number, planned: number): number {
  if (!(planned > 0)) return 0;
  return Math.round((100 * Math.min(planned, Math.max(0, done))) / planned);
}

/**
 * NEO-681: the walk's bar reads `done` of `planned`, exactly (the rounded
 * percent, `walkPercent`), and carries no value text (the "N cards left" count
 * is gone: Jason, 2026-11-28, "lets just have the green bar").
 *
 * - `done`: the cards this sitting moved past (Save & next or Skip), counted
 *   once each, whatever they read now. Opening the walk (the pill, a commit)
 *   starts a new sitting at 0; Back moves no card back. While "Review the
 *   skipped" is on, the cards it reopened and that are not yet left again do
 *   not count.
 * - `planned`: `done` plus the flagged (pink or blue) cards not moved past, the
 *   open card included while it is flagged. NEO-811: it is the sitting's fixed
 *   total, so use this when no card leaves or joins the walk mid-sitting. When
 *   one does (Apply to all, Not a player, a delete, a lookup), the total stays
 *   and the cards still to do shrink: use `expectWalkLeft(page, left, total)`.
 * - Tidy Up All: `done` also counts the cards earlier rows moved past, and
 *   `planned` adds the later tidy rows' cards, so the bar spans the run.
 *
 * A move between two states with the same percent proves nothing here: prove
 * it by the card that lands. Contract: a 7 s web-first assert.
 */
export async function expectWalkProgress(page: Page, done: number, planned: number): Promise<void> {
  const bar = tidyWalkProgress(page);
  const percent = walkPercent(done, planned);
  await expect(bar, `the walk's bar reads ${done} of ${planned} cards (${percent}%)`).toHaveAttribute(
    "aria-valuenow",
    String(percent),
  );
  await expect(bar, "the walk's bar carries no count (NEO-681)").not.toHaveAttribute("aria-valuetext");
}

/**
 * NEO-811: the walk's bar for a sitting whose cards still to do (`left`: the flagged cards
 * not moved past, the open card included while it is flagged) shrink by more than the cards
 * passed: it reads `(total - left) / total`, where `total` is the most `done + left` the
 * sitting has counted so far (the number it started with, lifted only when the count grew).
 * Same contract as `expectWalkProgress`: a 7 s web-first assert, no value text.
 */
export async function expectWalkLeft(page: Page, left: number, total: number): Promise<void> {
  await expectWalkProgress(page, total - left, total);
}

/**
 * The checklist's "N need you" pill, read with the walk open, names exactly `n`
 * cards (its ", M to fix" suffix, if any, is not pinned). Before the walk has
 * moved past any card, those are the walk's own plan, live: the settle signal
 * for an answer or an Apply to all that takes a card out of the walk before
 * the first move, where the bar reads 0 whatever is planned (NEO-681), and the
 * wait a spec needs before Save & next so the walk moves on from the settled
 * plan. The pill and the walk read the same live rows. Contract: a 7 s
 * web-first assert; `n` is at least 1 (with none the pill is not rendered).
 */
export async function expectCardsNeedingYou(page: Page, n: number): Promise<void> {
  await expect(needsYouPill(page), `the checklist counts ${n} cards needing a person`).toHaveAccessibleName(
    new RegExp(`^${n} ${n === 1 ? "needs" : "need"} you(, [0-9]+ to fix)?$`),
  );
}

/**
 * The walk is open and holds still: its progress bar is up and it shows a card
 * (its tiles mounted, none still "Looking at this card") or its end screen.
 * `title` pins the dialog's whole name (`tidyUpName`).
 * Contract: 7 s each.
 */
export async function expectTidyWalkOpen(page: Page, { title }: { title?: string } = {}): Promise<void> {
  const walk = tidyWalk(page);
  await expect(walk, "the Tidy Up walk is open").toBeVisible();
  if (title !== undefined) await expect(walk).toHaveAccessibleName(title);
  await expect(tidyWalkProgress(page)).toBeVisible();
  await expect(cardOnScreen(page).or(endScreen(page)).first(), "the walk shows a card or its end screen").toBeVisible();
  if (await cardOnScreen(page).isVisible()) await expectCardSettled(page);
}

/**
 * The open card's tiles have loaded: the card is on screen (positive) and no
 * tile is still the "Looking at this card" skeleton (the card's names, players
 * and teams are read). A tile waiting on a disagreement ("Waiting on the
 * spelling above") stays a skeleton until that is answered, and is not waited
 * for. Contract: 7 s each.
 */
export async function expectCardSettled(page: Page): Promise<void> {
  await expect(cardOnScreen(page), "a card is open in the walk").toBeVisible();
  await expect(tidyWalk(page).getByText("Looking at this card", { exact: true }), "the card's tiles are still loading").toHaveCount(0);
}

/**
 * Open the walk from the checklist's "N need you" pill (the one entry point by
 * hand; a commit that leaves a card needing a person opens it by itself).
 * Contract: ENTRY the checklist is on screen with the pill. EXIT the walk is
 * open and settled (`expectTidyWalkOpen`).
 */
export async function openTidyWalk(page: Page, options: { title?: string } = {}): Promise<void> {
  await needsYouPill(page).click();
  await expectTidyWalkOpen(page, options);
}

/**
 * The checklist's "N need you" / "1 needs you" pill (rendered only while a card
 * needs a person), plus ", M to fix" when M of those cards have something pink
 * ("3 need you, 2 to fix"). Its text is its name: a spec that knows its cards
 * asserts the whole string, suffix included.
 */
export function needsYouPill(page: Page): Locator {
  return page.getByRole("button", { name: /^[0-9]+ needs? you(, [0-9]+ to fix)?$/ });
}

/**
 * After a commit's "Saved N cards." line is on screen, settle whether the walk
 * opened. Returns whether the walk is open.
 *
 * The line and the walk are NOT one render's work (NEO-656). The commit sets
 * the line and arms the walk together, but the walk opens only once the
 * checklist's live career-gap query (`useLeafCareerGaps`, its own
 * subscription) has answered for the saved cards, tens to hundreds of ms
 * after the line. Until then a card whose only item is a career gap shows no
 * pill either. Nothing on the checklist says that query has answered, so a
 * shut walk is never a settled answer, only an absence at the time of the read.
 *
 * - `opens: true` (the caller's cards need a person; prefer it whenever the
 *   spec knows): waits for the walk web-first (`expectTidyWalkOpen`), so a
 *   walk opened by career gaps alone is caught when it opens.
 * - `opens: false`: asserts no pill and no walk at the time of the read. That
 *   is a negative with no settled signal behind it; pair it with the cards'
 *   own positives (R2).
 * - omitted (a spec where either shape is legitimate): a pill or an open walk
 *   at the read means the walk opens (the pill counts the same live rows the
 *   walk opens on), and the walk is then awaited; neither means false, which
 *   is only as good as the read (a career-gap-only walk can still open after).
 *
 * Contract: ENTRY `saved` is visible (the caller asserted it). EXIT either the
 * walk is open and settled, or the pill and the walk were absent at the read.
 */
export async function settleWalkAfterCommit(
  page: Page,
  saved: Locator,
  { opens }: { opens?: boolean } = {},
): Promise<boolean> {
  await expect(saved).toBeVisible();
  const walk = tidyWalk(page);
  if (opens === true || (opens === undefined && (await needsYouPill(page).or(walk).first().isVisible()))) {
    await expectTidyWalkOpen(page);
    return true;
  }
  await expect(needsYouPill(page), "no card needs a person, so no pill").toBeHidden();
  await expect(walk, "no card needs a person, so the walk stays shut").toBeHidden();
  return false;
}

/**
 * "Save for later (Esc)": close the walk. Every tile already saved what it was
 * given, so nothing is written or rolled back here. Contract: EXIT the walk is
 * gone and the address no longer carries its position.
 */
export async function saveForLater(page: Page): Promise<void> {
  await tidyFooterButton(page, "saveForLater").click();
  await expect(tidyWalk(page), "Save for later closed the walk").toBeHidden();
  await expect(page, "Save for later took the walk's position out of the address").not.toHaveURL(/[?&]tidy=/);
}

/**
 * The end screen's "Done (Esc)": close a walk that has run out of cards.
 * Contract: ENTRY the end screen is up. EXIT the walk is gone.
 */
export async function finishTidyWalk(page: Page): Promise<void> {
  await endScreen(page).click();
  await expect(tidyWalk(page), "Done closed the walk").toBeHidden();
  await expect(page).not.toHaveURL(/[?&]tidy=/);
}

// ── the end screen ───────────────────────────────────────────────────────────

/** The pink verdict: "6 cards skipped, not ready to list" (cards walked that are still pink). */
export function cardsSkippedText(n: number): string {
  return `${n} ${n === 1 ? "card" : "cards"} skipped, not ready to list`;
}

/** The blue verdict: "2 cards still to check" (cards walked that are blue and nothing worse). */
export function cardsStillToCheckText(n: number): string {
  return `${n} ${n === 1 ? "card" : "cards"} still to check`;
}

/** The verdict when no walked card is pink or blue (and no team lookup is still out). */
export const TIDY_ALL_CLEAR = "All tidy. Nothing on this checklist needs you.";

/**
 * The tally under the verdict: "9 cards fixed, 2 skipped." or "9 cards fixed, 0 skipped, 1 still
 * to check."; a sitting with nothing skipped or left to check and something fixed adds " Totally rad.".
 */
export function cardsTallyText(fixed: number, skipped: number, stillToCheck = 0): string {
  const head = `${fixed} ${fixed === 1 ? "card" : "cards"} fixed, ${skipped} skipped${
    stillToCheck > 0 ? `, ${stillToCheck} still to check` : ""
  }.`;
  return skipped === 0 && stillToCheck === 0 && fixed > 0 ? `${head} Totally rad.` : head;
}

const END_VERDICT = /^([0-9]+ cards? skipped, not ready to list|[0-9]+ cards? still to check|All tidy\. Nothing on this checklist needs you\.)$/;
const END_TALLY = /^([0-9]+) cards? fixed, ([0-9]+) skipped(?:, ([0-9]+) still to check)?\.( Totally rad\.)?$/;

/** What the end screen says, read off it. `verdict`/`tally` are null where the screen shows none. */
export interface TidyEndScreen {
  /** The status line: pink skipped, else blue still to check, else "All tidy…"; none while team lookups are out. */
  verdict: string | null;
  /** The tally line; none when the sitting walked no card. */
  tally: string | null;
  /** The tally's numbers (0 when there is no tally). */
  fixed: number;
  skipped: number;
  stillToCheck: number;
}

/**
 * Read the end screen's verdict and tally, for a caller that does not know its
 * counts up front (a seed walk); a spec that knows them asserts with
 * `expectTidyEndScreen`. The verdict and the tally are by each walked card's
 * LIVE level when the walk ended (NEO-656 B20), not by the button pressed on it.
 * Contract: ENTRY the walk is open. EXIT unchanged; the end screen is up (7 s).
 */
export async function readTidyEndScreen(page: Page): Promise<TidyEndScreen> {
  await expect(endScreen(page), "the walk is on its end screen").toBeVisible();
  const verdicts = await tidyWalk(page).getByRole("status").filter({ hasText: END_VERDICT }).allTextContents();
  const tallies = await tidyWalk(page).getByText(END_TALLY).allTextContents();
  expect(verdicts.length, "the end screen shows at most one verdict").toBeLessThanOrEqual(1);
  expect(tallies.length, "the end screen shows at most one tally").toBeLessThanOrEqual(1);
  const tally = tallies[0]?.trim() ?? null;
  const m = tally === null ? null : END_TALLY.exec(tally);
  return {
    verdict: verdicts[0]?.trim() ?? null,
    tally,
    fixed: m ? Number(m[1]) : 0,
    skipped: m ? Number(m[2]) : 0,
    stillToCheck: m?.[3] ? Number(m[3]) : 0,
  };
}

/**
 * The end screen reads exactly: the verdict (pink `cardsSkippedText(skipped)`
 * when any walked card is still pink, else blue `cardsStillToCheckText`, else
 * `TIDY_ALL_CLEAR`) and the tally `cardsTallyText(fixed, skipped, stillToCheck)`.
 * A walked card counts by its LIVE level at the end (B20): a blue card Saved &
 * next'd or Skipped is "still to check" either way, and a card fixed elsewhere
 * in the sitting counts as fixed. Not for a walk still waiting on team lookups
 * (no verdict then). Contract: ENTRY the walk is open. EXIT unchanged; 7 s each.
 */
export async function expectTidyEndScreen(
  page: Page,
  { fixed, skipped = 0, stillToCheck = 0 }: { fixed: number; skipped?: number; stillToCheck?: number },
): Promise<void> {
  await expect(endScreen(page), "the walk is on its end screen").toBeVisible();
  const verdict = skipped > 0 ? cardsSkippedText(skipped) : stillToCheck > 0 ? cardsStillToCheckText(stillToCheck) : TIDY_ALL_CLEAR;
  await expect(tidyWalk(page).getByRole("status").filter({ hasText: END_VERDICT }), "the end screen's verdict").toHaveText(verdict);
  await expect(tidyWalk(page).getByText(END_TALLY), "the end screen's tally").toHaveText(cardsTallyText(fixed, skipped, stillToCheck));
}

/**
 * The open card's "#<number>" text on the card. The header line ("#38b · Image
 * Variation · Mike Trout") draws its number in a span of its own (so "#FS-3"
 * never wraps), and `getByText` keeps the innermost match, so this yields
 * "#38b" ALONE, never the variation or the player: read a card's NUMBER off it,
 * never its player. Who is on the card is the face's name (`cardFace`, "Card
 * #NNO, Pete Incaviglia, Texas Rangers"), which also tells apart two cards whose
 * numbers read the same (every NNO). A locator; read it with `allTextContents`
 * before a move.
 */
function cardIdentity(page: Page): Locator {
  return tidyWalk(page).getByText(/^#\S+( · .+)?$/);
}

/**
 * The open card's "#…" number text (`cardIdentity`: the number alone, never the
 * player), for a spec that proves a move by hand between cards with different
 * numbers, e.g. the browser's Back returning to the card it read: read it with
 * `allTextContents`, then assert `toHaveText(before)`. To branch on WHO is on
 * the card, assert on the face's name (`getByRole("img", { name: /^Card #…, <who>/ })`).
 */
export function tidyCardIdentity(page: Page): Locator {
  return cardIdentity(page);
}

/**
 * The open card's face: ONE `img` named "Card #<number>, <who>[, <teams>]"
 * (TidyCardFace). Its name tells two cards with the same "#…" lines apart: on
 * a checklist where every number is NNO, every card's lines read "#NNO".
 */
function cardFace(page: Page): Locator {
  return tidyWalk(page).getByRole("img", { name: /^Card #/ });
}

/** What a move is proved against: the card's "#…" lines and its face's name. */
type CardSeen = { lines: string[]; face: string | null };

async function readCardSeen(page: Page): Promise<CardSeen> {
  return {
    lines: await cardIdentity(page).allTextContents(),
    face: await cardFace(page).first().getAttribute("aria-label"),
  };
}

/** `s` as a literal inside a RegExp. */
function literal(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wait until a footer move has landed. The address changes BEFORE the next
 * card renders (the router updates history, then React renders), so the
 * address alone would let the old card's tiles be read as the new one's: the
 * move is proved by the address AND by what is on screen, the end screen when
 * the address says `done`, else a card whose face is named otherwise than
 * `before`'s (the name carries the number, so it differs wherever the "#…"
 * lines do, and also between two NNO cards). Falls back to the "#…" lines on
 * a face with no name.
 */
async function expectMovedFrom(page: Page, from: string, before: CardSeen, what: string): Promise<void> {
  await expect(page, `${what} moved the walk on`).not.toHaveURL(from);
  if (/[?&]tidy=done(&|$)/.test(page.url())) {
    await expect(endScreen(page), `${what} reached the end screen`).toBeVisible();
    return;
  }
  if (before.face) {
    const another = tidyWalk(page).getByRole("img", { name: new RegExp(`^(?!${literal(before.face)}$)Card #`) });
    await expect(another, `${what} put another card on screen`).toBeVisible();
  } else {
    await expect(cardIdentity(page), `${what} put another card on screen`).not.toHaveText(before.lines);
  }
  await expectCardSettled(page);
}

/**
 * "Skip: not ready to list": move on with no write (the card stays flagged and
 * the end screen counts it). Pink never holds Skip. Contract: ENTRY a card is
 * open. EXIT the next card or the end screen is up.
 */
export async function skipCard(page: Page): Promise<void> {
  const from = page.url();
  const before = await readCardSeen(page);
  await tidyFooterButton(page, "skip", { usable: true }).click();
  await expectMovedFrom(page, from, before, "Skip");
}

/**
 * "Save & next (Enter)": move on. With a Career gap on screen it ADDS the
 * default stint (the set's year) to that player first (NEO-656 D14): a spec
 * that does not mean to write a career skips such a card (`skipCard`).
 * Contract: ENTRY a card is open with nothing pink (Save & next is usable,
 * waited for 7 s: a card with pink left fails here, by name). EXIT the next
 * card or the end screen is up.
 */
export async function saveAndNext(page: Page): Promise<void> {
  const from = page.url();
  const save = tidyFooterButton(page, "saveAndNext", { usable: true });
  await expect(save, "Save & next is usable (nothing on the card is pink)").toBeVisible();
  const before = await readCardSeen(page);
  await save.click();
  await expectMovedFrom(page, from, before, "Save & next");
}

/**
 * Skip cards until `target` (a locator on the open card, e.g. `pinkTile(page,
 * "Player")`) is on screen. A walk that runs out first fails by name.
 * `maxCards` is a runaway guard.
 */
export async function skipUntil(page: Page, target: Locator, { maxCards = 50 }: { maxCards?: number } = {}): Promise<void> {
  for (let i = 0; i < maxCards; i++) {
    await expect(cardOnScreen(page).or(endScreen(page)).first()).toBeVisible();
    if (await endScreen(page).isVisible()) break;
    await expectCardSettled(page);
    if ((await target.count()) > 0) break;
    await skipCard(page);
  }
  await expect(target.first(), "the walk reached a card with what the spec is looking for").toBeVisible();
}

// ── answering the Player tile ────────────────────────────────────────────────

/** The Player tile's name rows still waiting for an answer (each offers "Not a player …"). */
function openPlayerRows(page: Page): Locator {
  return tidyTile(page, "Player")
    .getByRole("group", { name: /^Player / })
    .filter({ has: page.getByRole("button", { name: NOT_A_PLAYER }) });
}

/** Most Player rows a card can show: the product's cap on players per card (`MAX_CARD_PLAYERS`). */
const MAX_PLAYER_ROWS = 20;

/** Every row of the open card's Player tile, answered or not ("Player <printed>"). */
function playerRows(page: Page): Locator {
  return tidyTile(page, "Player").getByRole("group", { name: /^Player / });
}

/** The Player row named `rowName` ("Player <printed>"), answered or not. */
function playerRow(page: Page, rowName: string): Locator {
  return tidyTile(page, "Player").getByRole("group", { name: rowName, exact: true });
}

/**
 * The name of the open card's first Player row not in `seen`, read off EVERY
 * row (`playerRows`), never off the open ones: NEO-680's link on open answers a
 * row in the background as the card opens, so a row read through the "Not a
 * player" filter can drop out between the count and the read. A row keeps its
 * group, named the same, when it is answered.
 */
async function nextPlayerRowName(page: Page, seen: ReadonlySet<string>): Promise<string | undefined> {
  for (const row of await playerRows(page).all()) {
    const name = (await row.getAttribute("aria-label")) ?? "";
    if (!seen.has(name)) return name;
  }
  return undefined;
}

/** The answered row named `Player <printed>`: its Edit is up and its "Not a player" is gone. */
async function expectPlayerRowAnswered(page: Page, rowName: string): Promise<void> {
  const row = tidyTile(page, "Player").getByRole("group", { name: rowName, exact: true });
  await expect(row.getByRole("button", { name: EDIT }), `"${rowName}" was answered`).toBeVisible();
  await expect(row.getByRole("button", { name: NOT_A_PLAYER })).toHaveCount(0);
}

/**
 * The button the row PROMOTES when NeonBinder has one player to suggest: a
 * single exact namesake ("Link to <name>") or a one-namesake-in-another-sport
 * preselect ("Link to <name> (<sport>)"). The row can show other "Link to …"
 * buttons at the same time, each inside a list ("Possible player matches",
 * "Fuller names for <name>"), so the promoted one is the "Link to" whose name
 * no list repeats. Names only (accessible names, read off the controls).
 */
async function promotedPlayerLink(row: Locator): Promise<Locator | undefined> {
  const listed = new Set<string>();
  for (const button of await row.getByRole("list").getByRole("button").all()) {
    listed.add(((await button.getAttribute("aria-label")) ?? (await button.textContent()) ?? "").trim());
  }
  for (const button of await row.getByRole("button", { name: /^Link to (?!existing)/ }).all()) {
    const name = ((await button.getAttribute("aria-label")) ?? (await button.textContent()) ?? "").trim();
    if (!listed.has(name)) return row.getByRole("button", { name, exact: true });
  }
  return undefined;
}

/** The player-create button, plain or one-name, never "… anyway"; `( .+)?` is a multi-name card's suffix. */
const CREATE_PLAYER = /^(Add as new player|Add as a one-name player)(?! anyway)( .+)?$/;
/** The decline of a promoted link ("Add as new player anyway"), which only OPENS the plain create. */
const CREATE_ANYWAY = /^Add as new player anyway( .+)?$/;

/**
 * Answer every pink row of the open card's Player tile the way the old seed's
 * "Add remaining players as new" did (origin/main `decideAllRemaining`):
 *  - a same-name pick step ("Which <name> is this?", two or more players on
 *    file under the name) links its top candidate: the bulk left those rows
 *    alone and the seed linked the first candidate, never minting one more
 *    same-name player (NEO-332);
 *  - every other name is CREATED. A row that promotes one player to link (an
 *    exact namesake, or NEO-424's one namesake in another sport, "Link to
 *    <name> (<sport>)") is declined with "Add as new player anyway", which
 *    opens the plain create, then "Add as new player": the bulk created those
 *    too (its ambiguity test reads the name's own sport only). `promoted:
 *    "link"` takes the promoted link instead.
 * Never "Not a player", never a near match from "Possible player matches".
 *
 * Each row is read only once its lookups have answered: the row says
 * "Checking for players by that name…" and holds its create until both the
 * near-match and the name-fragment reads land, and either can turn "new" into
 * a promoted link, a pick step or the fragment question.
 *
 * Contract: ENTRY a settled card. EXIT no Player row is waiting for an answer
 * and the tile is not pink (a tile still pink after the last row fails here,
 * by name). Returns how many rows this helper answered (0 when the tile was
 * not pink); a row that already reads answered, or that the link on open
 * (NEO-680) answers while it is read, is left alone and not counted.
 * `maxRows` is a runaway guard on answers.
 */
export async function answerPinkPlayerTiles(
  page: Page,
  { maxRows = 8, promoted = "create" }: { maxRows?: number; promoted?: "create" | "link" } = {},
): Promise<number> {
  if ((await pinkTile(page, "Player").count()) === 0) return 0;
  let answered = 0;
  const seen = new Set<string>();
  for (let i = 0; i < MAX_PLAYER_ROWS && answered < maxRows; i++) {
    const rowName = await nextPlayerRowName(page, seen);
    if (rowName === undefined) break;
    seen.add(rowName);
    // By its exact name, never through the "Not a player" filter: the link on open (NEO-680) can
    // answer this row while it is read, and a filtered locator would then match nothing.
    const row = playerRow(page, rowName);
    // Settle the row into ONE state before reading it: the lookups have answered (the hold
    // line is gone) and either a usable answer is up or the row already reads answered (R2:
    // the positive under the negative).
    await expect(row.getByText("Checking for players by that name…"), `"${rowName}" is still checking`).toHaveCount(0);
    const pick = row
      .getByRole("list", { name: "Players already filed under this name" })
      .getByRole("button", { disabled: false });
    const create = row.getByRole("button", { name: CREATE_PLAYER, disabled: false });
    const anyway = row.getByRole("button", { name: CREATE_ANYWAY, disabled: false });
    const edit = row.getByRole("button", { name: EDIT });
    await expect(edit.or(pick).or(create).or(anyway).first(), `"${rowName}" offers an answer or reads answered`).toBeVisible();
    if ((await edit.count()) > 0) {
      // Answered already (on file, or linked on open, NEO-680): nothing to press, and not
      // counted, since this walk answered nothing on it.
      await expectPlayerRowAnswered(page, rowName);
      continue;
    }
    if ((await pick.count()) > 0) {
      // NEO-332: never mint one more same-name player; the top candidate is the seed's answer.
      await pick.first().click();
    } else if ((await anyway.count()) > 0) {
      const link = promoted === "link" ? await promotedPlayerLink(row) : undefined;
      if (link !== undefined) {
        await link.click();
      } else {
        await anyway.click();
        // "anyway" only opens the plain create (and asks Wikidata about the name); the create
        // is pressed once it is usable.
        await expect(anyway, `"${rowName}" left its promoted link for the plain create`).toHaveCount(0);
        await create.click();
      }
    } else {
      await create.click();
    }
    await expectPlayerRowAnswered(page, rowName);
    answered++;
  }
  await expect(openPlayerRows(page), `Player rows still waiting after ${maxRows} answers`).toHaveCount(0);
  await expect(pinkTile(page, "Player"), "the Player tile is still pink with every row answered").toHaveCount(0);
  return answered;
}

/** The open card's first unanswered Player row that offers a plain create ("Add as new player" / one-name). */
export function creatablePlayerRow(page: Page): Locator {
  return openPlayerRows(page).filter({ has: page.getByRole("button", { name: CREATE_PLAYER }) });
}

/**
 * Answer ONE open Player row as a new player: the first row offering a plain
 * create. A spec whose intent is "this name is new" takes this; one that walks
 * past names takes `answerPinkPlayerTiles`. Contract: ENTRY a settled card with
 * such a row (waited for, 7 s). EXIT that row reads answered (its Edit is up).
 * Returns the row's name ("Player <printed>").
 */
export async function createPlayerOnOpenRow(page: Page): Promise<string> {
  const first = creatablePlayerRow(page).first();
  await expect(first, "the card has a Player row offering Add as new player").toBeVisible();
  const rowName = (await first.getAttribute("aria-label")) ?? "";
  // By its exact name from here: the filtered locator would match another row, or none, once
  // this one is answered.
  const row = playerRow(page, rowName);
  await expect(row.getByText("Checking for players by that name…"), "the row is still checking").toHaveCount(0);
  const create = row.getByRole("button", { name: CREATE_PLAYER, disabled: false });
  // ONE settled state (R2): the create is usable, or the link on open (NEO-680) answered the row
  // because a player answers to the name, which breaks this helper's premise ("the name is new").
  await expect(create.or(row.getByRole("button", { name: EDIT })).first(), `"${rowName}" settled`).toBeVisible();
  await expect(create, `"${rowName}" is new: nothing answers to it, so opening the card linked nothing`).toBeVisible();
  await create.click();
  await expectPlayerRowAnswered(page, rowName);
  return rowName;
}

// ── Apply to all cards printing a name ──────────────────────────────────────

/** A pressed Apply to all's line: "Linked 3 more cards." / "Cleared 1 more card.", plus " N left as they were.". */
const APPLY_DONE = /^(Linked|Cleared) [0-9]+ more cards?\.( [0-9]+ left as (it was|they were)\.)?$/;
/** Every settled Apply to all line, a press that changed nothing included. */
const APPLY_SETTLED = /^((Linked|Cleared) [0-9]+ more cards?\.( [0-9]+ left as (it was|they were)\.)?|No cards changed\.|Applied\.)$/;

/**
 * NEO-656 (B1): an answer to a printed name links the OPEN card only. "Apply
 * to all cards printing “<printed>”" (under the answered name on the `tile`)
 * offers the same answer to the checklist's other cards still WAITING on that
 * name (J3: a card linked to something else is never moved), parallels
 * included. Press it and return the line it leaves: "Linked N more cards." (a
 * link) or "Cleared N more cards." (Not a player / Not a team), plus " M left
 * as they were." when the server refused some. A press that changed nothing
 * ("No cards changed.") or failed fails here, by name.
 *
 * Contract: ENTRY a settled card whose `printed` name is answered, and at least
 * one other card waiting on it (the button is shown only then; waited for, 7 s).
 * EXIT the line is up. The caller asserts the count it expects.
 */
export async function applyNameToAll(page: Page, tile: "Player" | "Team", printed: string): Promise<string> {
  const scope = tidyTile(page, tile);
  const label = `Apply to all cards printing “${printed}”`;
  const button = scope.getByRole("button", { name: label, exact: true, disabled: false });
  // One status per Apply to all on the tile; an earlier press's line can still be up.
  const settled = scope.getByRole("status").filter({ hasText: APPLY_SETTLED });
  await expect(button, `the ${tile} tile offers ${label}`).toBeVisible();
  const before = await settled.allTextContents();
  await button.click();
  // A failed press shows "Didn't apply, try again." and no line, so it fails on this count, by name.
  await expect(settled, `${label} reported what it changed (no line: did it fail?)`).toHaveCount(before.length + 1);
  await expect(scope.getByRole("alert").filter({ hasText: "Didn't apply, try again." }), `${label} failed`).toHaveCount(0);
  const after = await settled.allTextContents();
  for (const line of before) after.splice(after.indexOf(line), 1);
  const line = (after[0] ?? "").trim();
  expect(line, `${label} linked or cleared other cards`).toMatch(APPLY_DONE);
  return line;
}

// ── answering the Team tile ──────────────────────────────────────────────────

/** The Team tile's printed-name rows still waiting for an answer (each offers "Not a team"). */
function openTeamRows(page: Page): Locator {
  return tidyTile(page, "Team")
    .getByRole("group", { name: /^Team / })
    .filter({ has: page.getByRole("button", { name: NOT_A_TEAM }) });
}

/**
 * Any preselected fill chip, by its WHOLE name "<team>, suggested" or "<team>, suggested · <why>"
 * (TeamFillChips). Anchored, and the team's last character is not a space: a name that reads
 * "<team> , suggested" (the sr-only word padded off the team, NEO-656 BUG-2) is not one.
 */
const ANY_SUGGESTED_CHIP = /^\S(.*\S)?, suggested( · \S.*)?$/;

/**
 * The open card's preselected fill chip for `team`, by its EXACT accessible name: "<team>,
 * suggested · <why>" (`why` is "<player> played here" on a career chip), or "<team>, suggested"
 * when the chip names no player (`why` left out). Contract: a locator, nothing waited for; a chip
 * that is offered but not preselected never matches.
 */
export function suggestedTeamChip(page: Page, team: string, why?: string): Locator {
  const name = why === undefined ? `${team}, suggested` : `${team}, suggested · ${why}`;
  return tidyTile(page, "Team").getByRole("button", { name, exact: true });
}

/** Answer one printed team name by creating it in the inline New team form (the row's "+ New team"). */
async function createTeamFromRow(page: Page, open: Locator): Promise<void> {
  // Re-anchor the row by its own name: the open form hides "Not a team", so a row found by
  // that button (`openTeamRows`) stops matching the moment "+ New team" is pressed.
  const rowName = (await open.getAttribute("aria-label")) ?? "";
  const row = tidyTile(page, "Team").getByRole("group", { name: rowName, exact: true });
  await expect(row.getByText("Checking for teams by that name…"), "the team row is still checking").toHaveCount(0);
  await row.getByRole("button", { name: /^\+ New team( .+)?$/, disabled: false }).click();
  const form = row.getByRole("group", { name: /^New team: / });
  await expect(form).toBeVisible();
  const create = form.getByRole("button", { name: /^Create team( .+)?$/, disabled: false });
  // NEO-307/602: a name another team holds as an alias offers "Link to <holder>" and holds Create.
  const holder = form.getByRole("button", { name: /^Link to / });
  await expect(create.or(holder).first()).toBeVisible();
  if (await holder.first().isVisible()) {
    await holder.first().click();
    return;
  }
  await create.click();
  // An era refusal ("… already exists for …. Create again to add this as a second era.") would
  // mint a second era of a team on file; this helper never does that: it fails here, by name.
  await expect(form.getByRole("alert"), "creating the team was refused").toHaveCount(0);
}

/**
 * Answer ONE open printed team name by creating it (the row's "+ New team",
 * then "Create team"). Contract: ENTRY a settled card with an open team row
 * (waited for, 7 s). EXIT that row reads answered. Returns its name ("Team <printed>").
 */
export async function createTeamOnOpenRow(page: Page): Promise<string> {
  const row = openTeamRows(page).first();
  await expect(row, "the card has a team name waiting for an answer").toBeVisible();
  const rowName = (await row.getAttribute("aria-label")) ?? "";
  await createTeamFromRow(page, row);
  const done = tidyTile(page, "Team").getByRole("group", { name: rowName, exact: true });
  await expect(done.getByRole("button", { name: EDIT }), `"${rowName}" was answered`).toBeVisible();
  return rowName;
}

/**
 * Answer every pink part of the open card's Team tile:
 *  - each printed team name: link the one the product offers (the first of
 *    "We've got N teams … Pick the one on this card", or an exact single "Link
 *    to <team>"), else create it in the inline New team form. Never "Not a
 *    team". Each answer reaches every card in the scope that prints the name.
 *  - a card with no team (`noTeam`): `"prefilled"` (default) saves the chips the
 *    product pre-selected (a click on a team chip saves it; the preselected chip
 *    is named "<team>, suggested[ · <why>]", `suggestedTeamChip`) and leaves a
 *    card with none pink; `"noTeamOnCard"` answers "No team on this card";
 *    `"prefilledElseNoTeamOnCard"` clicks a suggested chip when there is one,
 *    else answers "No team on this card", so no card is left pink (NEO-661: any
 *    pink card holds a parallel build). Every choice waits for the tile's
 *    "Looking up teams…" to go first (7 s), so no answer beats a suggestion.
 *
 * Contract: ENTRY a settled card. EXIT no printed team name is waiting. The
 * tile can stay pink only for a no-team card the `"prefilled"` rule left alone
 * (the caller skips it). Returns how many answers were written; `onNoTeam` is
 * told each time "No team on this card" was the answer.
 */
export type NoTeamAnswer = "prefilled" | "noTeamOnCard" | "prefilledElseNoTeamOnCard";

export async function answerPinkTeamTiles(
  page: Page,
  {
    noTeam = "prefilled",
    maxRows = 8,
    onNoTeam,
  }: { noTeam?: NoTeamAnswer; maxRows?: number; onNoTeam?: () => void } = {},
): Promise<number> {
  const tile = tidyTile(page, "Team");
  if ((await pinkTile(page, "Team").count()) === 0) return 0;
  let answered = 0;
  for (let i = 0; i < maxRows; i++) {
    const rows = openTeamRows(page);
    if ((await rows.count()) === 0) break;
    const row = rows.first();
    const rowName = (await row.getAttribute("aria-label")) ?? "";
    const candidates = row.getByRole("list", { name: /^We've got [0-9]+ teams / }).getByRole("button", { disabled: false });
    // Settle first: "+ New team" is held while the row checks for teams by that name (an exact
    // match turns the answer into a link), and the hold line says so.
    await expect(row.getByText("Checking for teams by that name…"), `"${rowName}" is still checking`).toHaveCount(0);
    await expect(
      candidates.or(row.getByRole("button", { name: /^(Link to |\+ New team)/, disabled: false })).first(),
      `"${rowName}" offers an answer`,
    ).toBeVisible();
    if (await row.getByText(/^Which team: /).isVisible()) {
      await expect(candidates.first()).toBeVisible();
      await candidates.first().click();
    } else {
      // Outside the candidate step the row's only "Link to" is the exact single match.
      const exact = row.getByRole("button", { name: /^Link to /, disabled: false });
      if ((await exact.count()) > 0) await exact.first().click();
      else await createTeamFromRow(page, row);
    }
    const done = tile.getByRole("group", { name: rowName, exact: true });
    await expect(done.getByRole("button", { name: EDIT }), `"${rowName}" was answered`).toBeVisible();
    await expect(done.getByRole("button", { name: NOT_A_TEAM })).toHaveCount(0);
    answered++;
  }
  await expect(openTeamRows(page), `Team rows still waiting after ${maxRows} answers`).toHaveCount(0);

  if ((await pinkTile(page, "Team").count()) > 0) {
    // What is left pink is a card with no team: the fill chips. A preselected chip's whole name
    // is "<team>, suggested[ · <why>]" (`suggestedTeamChip`); a click on it saves the pre-fill.
    const preselected = tile.getByRole("button", { name: ANY_SUGGESTED_CHIP, disabled: false });
    const none = tile.getByRole("button", { name: "No team on this card", exact: true, disabled: false });
    await expect(none, "the Team tile is pink with no name row left, so it is asking for a team").toBeVisible();
    // NEO-661: the chips preselect nothing while the tile's suggestions load, and it says so
    // ("Looking up teams…", a role=status mounted with the chips, so the line is read in the same
    // render as `none` above). Wait it out before choosing, or "No team on this card" could beat a
    // suggestion that was on its way. By text: the tile can hold more than one status.
    await expect(
      tile.getByText("Looking up teams…", { exact: true }),
      "the Team tile is still looking up teams to suggest",
    ).toHaveCount(0);
    if (noTeam === "noTeamOnCard") {
      await none.click();
      onNoTeam?.();
    } else if ((await preselected.count()) > 0) {
      await preselected.first().click();
    } else if (noTeam === "prefilledElseNoTeamOnCard") {
      await none.click();
      onNoTeam?.();
    } else {
      return answered;
    }
    await expect(pinkTile(page, "Team"), "the card's team answer landed").toHaveCount(0);
    answered++;
  }
  return answered;
}

/**
 * NEO-345 on the walk: a pink Autograph tile ("How is this card signed?") gets
 * `choice` (a radio in the "Autograph format" radiogroup) and is proved answered
 * (checked, the tile no longer pink).
 */
export async function answerPinkAutographTile(
  page: Page,
  choice: "On-card auto" | "Sticker auto" = "On-card auto",
): Promise<boolean> {
  if ((await pinkTile(page, "Autograph").count()) === 0) return false;
  const formats = tidyTile(page, "Autograph").getByRole("radiogroup", { name: "Autograph format", exact: true });
  const radio = formats.getByRole("radio", { name: choice, exact: true, disabled: false });
  await radio.click();
  await expect(formats.getByRole("radio", { name: choice, exact: true, checked: true })).toBeVisible();
  await expect(pinkTile(page, "Autograph")).toHaveCount(0);
  return true;
}

/**
 * NEO-661 on the walk: a pink "Listing title" tile (over the 80-character limit)
 * opens its title box by itself ("Card title for #<n>", TitleTile). Cut the
 * stored title at the last word boundary that fits, save it ("Save title"),
 * and prove it landed: the tile is no longer pink and shows the saved words.
 * Returns the saved title, or `undefined` when the tile was not pink.
 *
 * Contract: ENTRY a settled card, every other tile already answered (a later
 * answer can rebuild the title). EXIT the Listing title tile is not pink.
 */
export async function answerPinkTitleTile(page: Page): Promise<string | undefined> {
  if ((await pinkTile(page, "Listing title").count()) === 0) return undefined;
  const tile = tidyTile(page, "Listing title");
  const box = tile.getByRole("textbox", { name: /^Card title for #/ });
  await expect(box, "an over-limit title opens ready to edit").toBeVisible();
  const over = (await box.inputValue()).replace(/\s+/g, " ").trim();
  expect(over.length, `the pink title is over ${LISTING_TITLE_MAX} characters: "${over}"`).toBeGreaterThan(LISTING_TITLE_MAX);
  const head = over.slice(0, LISTING_TITLE_MAX + 1);
  const space = head.lastIndexOf(" ");
  const cut = (space > 0 ? head.slice(0, space) : over.slice(0, LISTING_TITLE_MAX)).trim();
  await box.fill(cut);
  await tile.getByRole("button", { name: "Save title", exact: true, disabled: false }).click();
  await expect(pinkTile(page, "Listing title"), "the cut title saved and fits").toHaveCount(0);
  await expect(tile.getByText(cut, { exact: true }), "the tile shows the saved title").toBeVisible();
  return cut;
}

/** NEO-831: a caption over this many characters is pink and holds the card (`captionOverLimit`). */
const STICKER_CAPTION_MAX = 20;
/** The pink Caption tile's note (`CaptionTile`'s `CAPTION_PINK_NOTE`). */
const CAPTION_PINK_NOTE = "Over 20 characters, so it can't print.";

/**
 * NEO-831 on the walk: a pink "Caption" tile (the price sticker's line, over 20
 * characters: "Over 20 characters, so it can't print.") opens its box by itself
 * ("Caption for #<n>"). Jason: "Stay pink, fix by hand", so an operator types a
 * shorter caption. This drops whole words from the front (the year, set and
 * number lead; the name follows) until it fits, else keeps the first 20
 * characters of a lone long word: "65 Encarnacion-Strand" (21) saves as
 * "Encarnacion-Strand" (18). It saves with "Save caption" and proves it landed:
 * the tile is no longer pink and shows the saved words. Returns the saved
 * caption, or `undefined` when the tile was not pink.
 *
 * Contract: ENTRY a settled card, every other tile already answered. EXIT the
 * Caption tile is not pink.
 */
export async function answerPinkCaptionTile(page: Page): Promise<string | undefined> {
  const tile = tidyTile(page, "Caption");
  if ((await pinkTile(page, "Caption").count()) === 0) {
    // Never a silent no-op: a tile that SAYS it can't print but is not found pink means the
    // pink locator (or the tile's level) broke, and the walk would skip the card unanswered.
    await expect(
      tile.getByText(CAPTION_PINK_NOTE, { exact: true }),
      "a Caption tile says it can't print but does not read pink (To fix)",
    ).toHaveCount(0);
    return undefined;
  }
  const box = tile.getByRole("textbox", { name: /^Caption for #/ });
  await expect(box, "an over-limit caption opens ready to edit").toBeVisible();
  await expect(tile.getByText(CAPTION_PINK_NOTE, { exact: true })).toBeVisible();
  const over = (await box.inputValue()).replace(/\s+/g, " ").trim();
  expect(over.length, `the pink caption is over ${STICKER_CAPTION_MAX} characters: "${over}"`).toBeGreaterThan(
    STICKER_CAPTION_MAX,
  );
  let words = over.split(" ");
  while (words.length > 1 && words.join(" ").length > STICKER_CAPTION_MAX) words = words.slice(1);
  const short = words.join(" ").slice(0, STICKER_CAPTION_MAX).trim();
  await box.fill(short);
  await tile.getByRole("button", { name: "Save caption", exact: true, disabled: false }).click();
  await expect(pinkTile(page, "Caption"), "the shorter caption saved and fits").toHaveCount(0);
  await expect(tile.getByText(short, { exact: true }), "the tile shows the saved caption").toBeVisible();
  return short;
}

export interface WalkTally {
  /** Cards shown. */
  cards: number;
  /** Cards left with Save & next. */
  saved: number;
  /** Cards left with Skip (something pink this walk does not answer). */
  skipped: number;
  /** Player rows answered (link or create). */
  players: number;
  /** Team answers written (rows linked or created, no-team cards answered). */
  teams: number;
  /** Of `teams`, the cards answered "No team on this card" (`noTeam`'s fallback or `"noTeamOnCard"`). */
  noTeamOnCard: number;
  /** Over-limit titles cut to fit and saved (`title: "cut"`). */
  titlesCut: number;
  /** Over-limit sticker captions shortened and saved (`caption: "shorten"`, the default; NEO-831). */
  captionsShortened: number;
  /** Cards that opened with a pink "Sources disagree" tile (never answered here; such a card is skipped). */
  disagreements: number;
  /**
   * Cards left with Skip because a Career gap was on screen and nothing was pink (`career: "skip"`,
   * the default). They are blue, so the end screen counts them "still to check" (B20).
   */
  careerSkipped: number;
  /** Skipped cards per tile still pink when they were skipped (a card counts under each of its pink tiles). */
  skippedFor: Partial<Record<TidyTileName, number>>;
}

/** The tiles that can be pink, in the walk's order. */
const PINKABLE: readonly TidyTileName[] = [
  "Sources disagree",
  "Player",
  "Card name",
  "Team",
  "Autograph",
  "Listing title",
  "Caption",
];

/**
 * Walk the open walk to its end screen, answering on each card what a seed or
 * a spec that does not care about the card would: every pink Player row
 * (`answerPinkPlayerTiles`), every pink Team part (`answerPinkTeamTiles`, with
 * `noTeam`), a pink Autograph tile (`autograph`, "On-card auto" by default; the
 * old wizard's required answer), and, with `title: "cut"`, an over-limit title
 * (`answerPinkTitleTile`, since a team answer rebuilds the title), and, unless
 * `caption: "leave"`, an over-20 sticker caption (`answerPinkCaptionTile`,
 * last; NEO-831, Jason: "Stay pink, fix by hand", which this does). Then
 * Save & next when nothing is pink, else Skip (a sources disagreement, a card
 * with no name, and by default an over-long title: not this helper's to
 * decide). Does NOT press Done: the caller asserts the end screen first, then
 * `finishTidyWalk`.
 *
 * Career gaps (blue, NEO-656 D14/D17): Save & next with a Career tile on screen
 * ADDS a stint from the set's year to that player's career (main's default).
 * A walk that does not care about careers must not write them onto shared
 * catalogue players, so by default (`career: "skip"`) a card with nothing pink
 * and a Career tile up is Skipped instead (no write; it stays blue, so the end
 * screen counts it "still to check") and counted in `careerSkipped`. There is
 * no "Keep as is" any more (B23). `career: "add"` presses Save & next over the
 * gaps, so it writes them: never on a catalogue player.
 * A new player made on the card (Add as new player) whose card names one NB team
 * has that team's default stint (`defaultGapStint`: the set's year, open-ended
 * for a set from this year, NEO-842) prefilled in an open career form (NEO-657):
 * Save & next adds it as shown, so `career: "add"` writes it to the walk's own
 * player, never a shared catalogue row. An operator who emptied that form
 * (Clear, NEO-842) leaves the career as it is: Save & next writes nothing.
 *
 * Contract: ENTRY the walk is open. EXIT the end screen is up. Returns the
 * tally. `maxCards` is a runaway guard (the seed's Base is 335 cards).
 */
export async function walkAnsweringEverything(
  page: Page,
  {
    maxCards = 400,
    noTeam = "prefilled",
    autograph = "On-card auto",
    title = "leave",
    career = "skip",
    caption = "shorten",
    captionsAtLeast = 0,
  }: {
    maxCards?: number;
    noTeam?: NoTeamAnswer;
    autograph?: "On-card auto" | "Sticker auto" | "leave";
    title?: "cut" | "leave";
    career?: "skip" | "add";
    caption?: "shorten" | "leave";
    /**
     * The fewest over-20 captions this walk must shorten: a caller that knows a card is pink
     * for its caption says so, so a walk that stopped finding the tile fails here, never
     * skipping the card in silence (NEO-831).
     */
    captionsAtLeast?: number;
  } = {},
): Promise<WalkTally> {
  const tally: WalkTally = {
    cards: 0,
    saved: 0,
    skipped: 0,
    players: 0,
    teams: 0,
    noTeamOnCard: 0,
    titlesCut: 0,
    captionsShortened: 0,
    disagreements: 0,
    careerSkipped: 0,
    skippedFor: {},
  };
  await expectTidyWalkOpen(page);
  for (let i = 0; i < maxCards; i++) {
    if (await endScreen(page).isVisible()) break;
    await expectCardSettled(page);
    tally.cards++;
    if ((await pinkTile(page, "Sources disagree").count()) > 0) tally.disagreements++;
    tally.players += await answerPinkPlayerTiles(page);
    tally.teams += await answerPinkTeamTiles(page, { noTeam, onNoTeam: () => tally.noTeamOnCard++ });
    if (autograph !== "leave") await answerPinkAutographTile(page, autograph);
    if (title === "cut" && (await answerPinkTitleTile(page)) !== undefined) tally.titlesCut++;
    if (caption === "shorten" && (await answerPinkCaptionTile(page)) !== undefined) tally.captionsShortened++;
    // Settled into one state: the status line says what is still pink, or Save & next is usable.
    const save = tidyFooterButton(page, "saveAndNext", { usable: true });
    await expect(save.or(mustFixLine(page)).first()).toBeVisible();
    if ((await save.isVisible()) && career === "skip" && (await tidyTile(page, "Career").count()) > 0) {
      // A Career gap is open: Save & next would write its default stint onto the player.
      await skipCard(page);
      tally.careerSkipped++;
    } else if (await save.isVisible()) {
      await saveAndNext(page);
      tally.saved++;
    } else {
      for (const name of PINKABLE) {
        if ((await pinkTile(page, name).count()) > 0) tally.skippedFor[name] = (tally.skippedFor[name] ?? 0) + 1;
      }
      await skipCard(page);
      tally.skipped++;
    }
  }
  await expect(endScreen(page), `the walk did not end within ${maxCards} cards`).toBeVisible();
  expect(
    tally.captionsShortened,
    `the walk shortened ${tally.captionsShortened} over-20 captions; the caller knows of at least ${captionsAtLeast}`,
  ).toBeGreaterThanOrEqual(captionsAtLeast);
  return tally;
}

/**
 * NEO-661 (Jason, 2026-11-24: "if there is anything that would cause a pink box
 * we should hold the parallels back"): an insert's parallels (or a Base's) are
 * built only once no card of the checklist they copy is pink, whatever the
 * pink item (`blocksParallelBuild`). A spec whose subject is the build walks
 * the open walk answering every pink it can (`walkAnsweringEverything`, by
 * default with `noTeam: "prefilledElseNoTeamOnCard"` and `title: "cut"`: it
 * fails by name on a player or team name it could not answer), proves it
 * skipped no card (a skipped card is still pink, so it holds the build; the
 * message names the tiles), and closes the walk with Done.
 *
 * Contract: ENTRY the walk is open. EXIT the walk is gone, and no card the walk
 * showed holds its parallels back. Returns the tally.
 */
export async function tidyForTheParallelBuild(
  page: Page,
  options: Parameters<typeof walkAnsweringEverything>[1] = {},
): Promise<WalkTally> {
  const tally = await walkAnsweringEverything(page, { noTeam: "prefilledElseNoTeamOnCard", title: "cut", ...options });
  expect(
    tally.skipped,
    `cards skipped still pink hold the parallel build (NEO-661), by tile: ${JSON.stringify(tally.skippedFor)}`,
  ).toBe(0);
  // The walk's counts, on the report (no console output in a spec).
  test.info().annotations.push({ type: "tidy walk before a parallel build", description: JSON.stringify(tally) });
  await finishTidyWalk(page);
  return tally;
}

// ── ruling names out, and taking one source's side ───────────────────────────

/**
 * Answer every open row of the open card's Player tile "Not a player" (a
 * storyline caption, a team card's title), except the printed names in
 * `keep`. Each answer reaches every card in the scope that prints the name.
 * A row that already reads answered (on file, or linked on open, NEO-680) is
 * left as it is and not returned.
 * Contract: ENTRY a settled card. EXIT every row not kept reads answered (its
 * Edit is up). Returns the printed names it ruled out, in order. `maxRows` is
 * a runaway guard on answers.
 */
export async function ruleOutOpenPlayerRows(
  page: Page,
  { keep = [], maxRows = 8 }: { keep?: readonly string[]; maxRows?: number } = {},
): Promise<string[]> {
  // Kept rows are never visited; every other row is visited once, by its exact name (the link on
  // open, NEO-680, can answer a row while it is read: see `nextPlayerRowName`).
  const seen = new Set(keep.map((n) => `Player ${n}`));
  const ruledOut: string[] = [];
  for (let i = 0; i < MAX_PLAYER_ROWS && ruledOut.length < maxRows; i++) {
    const rowName = await nextPlayerRowName(page, seen);
    if (rowName === undefined) break;
    seen.add(rowName);
    const row = playerRow(page, rowName);
    const notAPlayer = row.getByRole("button", { name: NOT_A_PLAYER, disabled: false });
    // ONE settled state (R2): the row offers "Not a player", or it already reads answered (on
    // file, or linked on open), and then it is left as it is.
    await expect(notAPlayer.or(row.getByRole("button", { name: EDIT })).first(), `"${rowName}" settled`).toBeVisible();
    if ((await notAPlayer.count()) === 0) {
      await expectPlayerRowAnswered(page, rowName);
      continue;
    }
    await notAPlayer.click();
    await expectPlayerRowAnswered(page, rowName);
    await expect(row.getByText(/ is not a player\.$/), `"${rowName}" reads not a player`).toBeVisible();
    ruledOut.push(rowName.replace(/^Player /, ""));
  }
  return ruledOut;
}

/**
 * Answer every open printed team name of the open card "Not a team". Contract:
 * ENTRY a settled card. EXIT no team name is waiting. Returns the printed names.
 */
export async function ruleOutOpenTeamRows(page: Page, { maxRows = 8 }: { maxRows?: number } = {}): Promise<string[]> {
  const ruledOut: string[] = [];
  for (let i = 0; i < maxRows; i++) {
    const rows = openTeamRows(page);
    if ((await rows.count()) === 0) break;
    const rowName = (await rows.first().getAttribute("aria-label")) ?? "";
    const row = tidyTile(page, "Team").getByRole("group", { name: rowName, exact: true });
    await row.getByRole("button", { name: NOT_A_TEAM, disabled: false }).click();
    await expect(row.getByRole("button", { name: EDIT }), `"${rowName}" was answered`).toBeVisible();
    await expect(row.getByText(/ is not a team\.$/), `"${rowName}" reads not a team`).toBeVisible();
    ruledOut.push(rowName.replace(/^Team /, ""));
  }
  await expect(openTeamRows(page)).toHaveCount(0);
  return ruledOut;
}

/**
 * On a PINK "Sources disagree" tile, take `source`'s side ("Checklist", "BSC",
 * "SportLots") in every unsettled entry: its column's value is read off the
 * "What each source says: …" list and its `Use “<value>”` button pressed. An
 * entry NeonBinder already decided (blue, `Use “…” instead`) is left as it is.
 * Contract: ENTRY a settled card. EXIT the tile is not pink (an entry `source`
 * did not name fails here, by name). Returns how many entries were answered.
 */
export async function takeSourceSide(page: Page, source: "Checklist" | "BSC" | "SportLots"): Promise<number> {
  if ((await pinkTile(page, "Sources disagree").count()) === 0) return 0;
  // The whole tile, not the pink filter: it stops matching that the moment its last entry is answered.
  const tile = tidyTile(page, "Sources disagree");
  let answered = 0;
  for (const list of await tile.getByRole("list", { name: /^What each source says: / }).all()) {
    const field = ((await list.getAttribute("aria-label")) ?? "").replace(/^What each source says: /, "");
    const text = ((await list.getByRole("listitem").filter({ hasText: new RegExp(`^${source}`) }).first().textContent()) ?? "")
      .replace(new RegExp(`^${source}`), "")
      .replace(/In NeonBinder$/, "")
      .trim();
    const none = field === "Team name" ? "No team on the card" : "No player on the card";
    const said = text === none ? `no ${field === "Team name" ? "team" : "player"}` : `“${text}”`;
    const use = `Use ${said}`;
    const button = tile.getByRole("button", { name: use, exact: true, disabled: false });
    // A settled entry offers only its "Change the <field>": nothing to press.
    if ((await button.count()) === 0) continue;
    await button.click();
    await expect(tile.getByRole("status").filter({ hasText: `Using ${said}` }), `${source}'s ${field} was taken`).toBeVisible();
    answered++;
  }
  await expect(pinkTile(page, "Sources disagree"), `every disagreement took ${source}'s side`).toHaveCount(0);
  return answered;
}

// ── fetching a real set's checklist into the walk ───────────────────────────

/**
 * A live marketplace fetch: the ceiling a step that also drives a LIVE
 * SportLots round trip keeps (`expectStepWithSportLots`). BuySportsCards alone
 * is the fake and takes the standard 7 s (NEO-552).
 */
const FETCH = 120_000;

/**
 * Drill to a real set's Base checklist (2024 Topps Stars of MLB Network by
 * default, a 10-card set the seed maps and leaves empty), upload its
 * publisher's checklist (NEO-489; the default set always has one), fetch, and
 * settle it on the file's Match Cards fact (`settleChecklistFetch`): confirm
 * the dialog keeping every marketplace card when it opens, or read the skip's
 * saved line when every card matched (NEO-640). With no checklist: live, the
 * two marketplaces pair the same way; with SportLots paused it is the
 * one-marketplace solo path ("Kept all N cards from BSC").
 *
 * NEO-645: the cards SAVE first (Confirm, or the skip) and the walk opens on
 * them by itself after the save, so this helper is for a fetch whose cards
 * need a person (any unknown name does). The fetch WRITES the set: the default set is read-only for every
 * spec but its registered sole writer (R7a, SET-REGISTRY.md).
 *
 * `firstFetch`: the precondition of a FIRST fetch ("No cards in this checklist
 * yet."), asserted before the upload; a local re-run on an already-fetched seed
 * fails there, by name: re-seed first.
 *
 * Contract: EXIT the walk is open, named for the set it fetched ("Tidy up 2024
 * Topps Stars of MLB Network" by default; a Base checklist's title leaves
 * "Base" out), settled and axe-clean.
 */
export async function fetchChecklistToTidyWalk(
  page: Page,
  env: FlowEnv,
  target: DrillTarget = {},
  {
    checklist = target.set === undefined ? CHECKLISTS.starsOfMlbNetwork : undefined,
    firstFetch = false,
  }: { checklist?: ChecklistName; firstFetch?: boolean } = {},
): Promise<void> {
  const drilled = { set: "Topps Stars of MLB Network", ...target };
  await drillToBaseVariant(page, env, drilled);
  if (firstFetch) await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  const facts = checklist === undefined ? undefined : await usePublishersChecklist(page, checklist);
  await syncChecklistButton(page).click();

  const confirmMatches = page.getByRole("button", { name: "Confirm card matches" });
  if (facts !== undefined) {
    // NEO-496 (D10, NQ1): BSC plus the checklist are two sources, so the fetch is settled on the
    // file's own Match Cards fact, even with SportLots paused (NEO-640: a full 100% skips it).
    await settleChecklistFetch(page, env, { facts, what: "the fetch of the Base checklist" });
  } else if (!env.SL_PAUSED) {
    await expect(page.getByText(/Match Cards/).first()).toBeVisible({ timeout: FETCH });
    // The button reads "Loading…" (aria-disabled) while cards still stream in: wait for the usable one.
    const ready = page.getByRole("button", { name: "Confirm card matches", disabled: false });
    await expect(ready).toBeVisible({ timeout: FETCH });
    await ready.click();
  } else {
    // One marketplace answered: the solo path keeps its cards without pairing. One live BSC
    // round trip: 7 s of our own time plus the seconds the screen says it is waiting on BSC
    // (NEO-487), never a flat ceiling.
    await expectAfterMarketplace(page, page.getByText(/Kept all [0-9]+ cards? from BSC/), {
      platform: "BuySportsCards",
      what: "the solo fetch's kept-cards line",
    });
    await expect(page.getByText(/Match Cards/)).toBeHidden();
    await expect(confirmMatches).toBeHidden();
  }
  // Live, the walk opens after the pairing's Confirm (a live SportLots + BSC round trip's
  // aftermath); paused, or after a skip's save, once the commit has landed: our own work, 7 s.
  await expectStepWithSportLots(page, tidyWalk(page), env, { liveMs: FETCH, what: "the Tidy Up walk opening", statusLine: false });
  await expectTidyWalkOpen(page, {
    title: tidyUpName({ year: drilled.year ?? DRILL_DEFAULTS.year, set: drilled.set ?? DRILL_DEFAULTS.set }),
  });
  // The helper's product is this screen, so it checks it (GUIDE "Accessibility checks").
  await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up walk" });
}

/**
 * The one-marketplace twin of `fetchChecklistToTidyWalk` (NEO-330): open the
 * set's Base with ONE marketplace attached (`openOneMarketplaceSetBase`), fetch
 * the never-fetched checklist, and land in the walk. With `checklist`, BSC and
 * the uploaded file are two sources (NEO-496, NQ1), settled on the file's Match
 * Cards fact (`settleChecklistFetch`): confirmed keeping every BSC card (and
 * `extraRows`, the cards the file alone names, NEO-574) when it opens, or past
 * the skip's saved line when every card matched (NEO-640); without one, the
 * solo path keeps BSC's cards. Either way the save lands first, then the walk.
 *
 * Contract: ENTRY the set is registered one-marketplace and never fetched (a
 * fetched set fails on "No cards in this checklist yet.", by name: re-seed).
 * EXIT the walk is open, named for the set ("Tidy up 1995 <set>" by default),
 * settled and axe-clean. The fetch saved the cards: the caller is the set's
 * registered sole writer (SET-REGISTRY.md).
 */
export async function fetchOneMarketplaceSetChecklistToTidyWalk(
  page: Page,
  env: FlowEnv,
  target: OneMarketplaceSet,
): Promise<void> {
  await openOneMarketplaceSetBase(page, env, target);
  await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  const facts =
    target.checklist === undefined
      ? undefined
      : await usePublishersChecklist(page, target.checklist, target.extraRows ? { extraRows: target.extraRows } : {});
  await syncChecklistButton(page).click();

  if (facts !== undefined) {
    // One live BSC round trip, waited on inside with `expectAfterMarketplace` (NEO-487).
    await settleChecklistFetch(page, env, {
      facts,
      what: `the fetch of ${target.set}`,
      keepChecklistOnly: target.extraRows?.length,
    });
  } else {
    // `soloKeptMessage` prints only on the NEO-255 branch, once the streamed batch has arrived in
    // full, and names the one side it asked: the sync point and the proof one marketplace answered.
    await expectAfterMarketplace(page, page.getByText(/Kept all [0-9]+ cards? from BSC/), {
      platform: "BuySportsCards",
      what: "the solo fetch's kept-cards line",
    });
  }
  // The commit and the walk opening are our own work once the fetch has landed: 7 s.
  await expectTidyWalkOpen(page, {
    title: tidyUpName({ year: target.year ?? ONE_MARKETPLACE_DEFAULTS.year, set: target.set }),
  });
  await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up walk" });
}
