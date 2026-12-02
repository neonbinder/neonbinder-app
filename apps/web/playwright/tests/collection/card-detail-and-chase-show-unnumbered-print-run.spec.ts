// NEO-714 (R1): a card born with a print run that is not serial numbered (a checklist's "PR25812"
// suffix) shows it to the collector: the Collection card detail has its own "Print run (not
// numbered)" row reading 25812 (as the title writes it, no thousands comma, never "Numbered"), only
// on the card that has one, and the dashboard names the card by a listing title carrying "PR 25812".
//
// R3: set-checklist-pr-suffix-becomes-unnumbered-print-run owns the parse, the Set Builder drawer,
// the edit and the clear; this spec owns the collector's two surfaces (CardDetail's row and the
// dashboard's client-built title, `dash-card.ts`). The dashboard's own title is read off The
// Chase, the one dashboard surface a card reaches with no copy, binder or visit backdate: a Want
// puts it there, newest first.
//
// R2: the row is proved by its term and its definition "25812" in the open card's detail (from the
// checklist, then again from The Chase's panel), paired with no "25,812" and no "Print run" (/N)
// term, and by card #2 (no run) whose detail has its Player row and no "Print run (not numbered)"
// row. The title by The Chase tile's accessible name (its text is the title).
//
// NOT here: the eBay "Print Run" aspect (convex/lib/ebayListing.ts). No screen shows the aspects
// NB sends, so no perceivable handle can prove it; the unit tests cover it.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `upd`): ONE hand-made set per attempt, `upd<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), `Insert` › `Base`, no
// marketplace id anywhere beneath it: a pasted two-row checklist is the one source (no Match Cards,
// no BSC). The rows name catalogue players the seed holds once each (read only), each `No Team`:
//   1 "Gunnar Henderson PR25812"   born with an unnumbered print run of 25812
//   2 "Colt Keith"                 no print run
// Card #1 is wanted and unwanted again; both cards are DELETED at the end, so no catalogue player
// keeps a card here; the set and its Base stand (per attempt, read by no other spec). Re-runnable
// without a re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { drillToCollectorChecklist } from "../../support/collection";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { settleWalkAfterCommit } from "../../support/tidy-walk";

const YEAR = "2024";
const RUN = "25812";
const WITH_RUN = { number: "1", player: "Gunnar Henderson", cell: "Gunnar Henderson PR25812" } as const;
const WITHOUT = { number: "2", player: "Colt Keith", cell: "Colt Keith" } as const;
const short = (c: { number: string; player: string }) => `#${c.number} ${c.player}`;

test(
  "Collection card detail shows a card's Print run (not numbered) as 25812, only when it has one, and the dashboard titles it PR 25812 (NEO-714)",
  { tag: ["@collection"] },
  async ({ page, signIn, env }) => {
    const SET = `upd${env.ATTEMPT_TOKEN}`;

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE FIXTURE: a hand-made leaf, two pasted rows, a checklist-only Sync ══
    const leaf = { sport: "Baseball", year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" };
    await drillToCustom(page, leaf);
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const csv = ["number,player,team", ...[WITH_RUN, WITHOUT].map((c) => `${c.number},"${c.cell}",No Team`)].join("\n");
    await usePastedChecklist(page, `${csv}\n`, 2);
    await syncChecklistButton(page).click();
    const saved = page.getByText(/^Saved 2 cards\./).first();
    // Our own commit, no marketplace: the standard 7 s.
    await expect(saved).toBeVisible();
    expect(await settleWalkAfterCommit(page, saved, { opens: false }), "no card needs a person").toBe(false);

    // ══ THE COLLECTION: the set's checklist, both cards listed ══
    await page.goto("/collection?tab=checklists");
    await expect(page.getByRole("heading", { level: 1, name: "Collection" })).toBeVisible();
    const checklist = await drillToCollectorChecklist(page, {
      sport: "Baseball",
      year: YEAR,
      manufacturer: "Topps",
      set: SET,
      checklist: { type: "Insert", name: "Base" },
    });
    // The page's binder scope rides along; look through everything.
    await checklist.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
    const details = (c: typeof WITH_RUN | typeof WITHOUT) =>
      checklist.getByRole("button", { name: `Details for ${short(c)}`, exact: true });
    await expect(details(WITH_RUN)).toBeVisible();
    await expect(details(WITHOUT)).toBeVisible();

    /** The open card's detail, whoever opened it: the collection's drawer or the dashboard's panel. */
    const detailOf = (c: typeof WITH_RUN | typeof WITHOUT) =>
      page.getByRole("dialog", { name: new RegExp(`${escapeRe(short(c))}\\b`) });
    const unnumberedTerm = (d: ReturnType<typeof detailOf>) => d.getByRole("term").filter({ hasText: /^Print run \(not numbered\)$/ });
    /** The row: its term, and its value as the title writes it (no thousands comma), never as a serial /N. */
    const expectUnnumberedRow = async (d: ReturnType<typeof detailOf>) => {
      await expect(unnumberedTerm(d)).toBeVisible();
      await expect(d.getByRole("definition").filter({ hasText: new RegExp(`^${RUN}$`) })).toBeVisible();
      await expect(d.getByText("25,812")).toHaveCount(0);
      await expect(d.getByRole("term").filter({ hasText: /^Print run$/ })).toHaveCount(0);
      await expect(d.getByRole("definition").filter({ hasText: /^Numbered / })).toHaveCount(0);
    };

    // ══ CARD #1: the row is there ══
    const urlBefore = page.url();
    await details(WITH_RUN).click();
    const withRun = detailOf(WITH_RUN);
    await expect(withRun).toBeVisible();
    await expectUnnumberedRow(withRun);
    await expectAccessible(page, { within: withRun, label: "Collection card detail, a card with a print run not numbered" });
    // The detail is a history step: Back closes it onto the checklist.
    await page.goBack();
    await expect(withRun).toBeHidden();
    expect(page.url(), "Back returns to the checklist's own address").toBe(urlBefore);
    await expect(details(WITH_RUN)).toBeVisible();

    // ══ CARD #2: no run, no row ══
    await details(WITHOUT).click();
    const without = detailOf(WITHOUT);
    await expect(without).toBeVisible();
    // Positive first (R2): the detail has drawn its rows.
    await expect(without.getByRole("term").filter({ hasText: /^Player$/ })).toBeVisible();
    await expect(without.getByRole("definition").filter({ hasText: new RegExp(`^${WITHOUT.player}$`) })).toBeVisible();
    await expect(unnumberedTerm(without)).toHaveCount(0);
    await expect(without.getByText(RUN)).toHaveCount(0);
    await without.getByRole("button", { name: "Close card detail" }).click();
    await expect(without).toBeHidden();

    // ══ THE DASHBOARD: card #1 wanted, so The Chase names it by its listing title ══
    const wantOff = checklist.getByRole("button", { name: `Want ${short(WITH_RUN)}`, exact: true, pressed: false });
    const wantOn = checklist.getByRole("button", { name: `Want ${short(WITH_RUN)}`, exact: true, pressed: true });
    await wantOff.click();
    await expect(wantOn).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: `${short(WITH_RUN)} is on your Want List` })).toBeVisible();

    await page.goto("/dashboard");
    const chase = page.getByRole("region", { name: "The Chase" });
    await expect(chase).toBeVisible();
    // The tile is a link whose words are the card's full listing title; the newest want leads.
    const tile = chase.getByRole("link", { name: new RegExp(`^${YEAR} Topps ${escapeRe(SET)}\\b`) });
    await expect(tile).toHaveCount(1);
    // The card's player and number are in it (their order is the title generator's), and the run as "PR 25812".
    await expect(tile).toHaveAccessibleName(new RegExp(`(?=.* ${WITH_RUN.player} )(?=.* #${WITH_RUN.number} ).* PR ${RUN}( |$)`));
    // Never as a serial /N, and never the checklist's own spelling.
    await expect(tile).not.toHaveAccessibleName(new RegExp(`/${RUN}\\b`));
    await expect(tile).not.toHaveAccessibleName(/PR(25812|:)/);
    await expectAccessible(page, { label: "Dashboard, The Chase with a card carrying a print run not numbered" });

    // The tile opens the same card detail over the dashboard, the row in it; Back closes it.
    await tile.click();
    await expect(page).toHaveURL(/\/dashboard\?detail=[^&]+$/);
    await expect(withRun).toBeVisible();
    await expectUnnumberedRow(withRun);
    await page.goBack();
    await expect(withRun).toBeHidden();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(tile).toBeFocused();

    // ══ TIDY: the want comes off, then both cards go (the set and its Base stand) ══
    await page.goto("/collection?tab=checklists");
    const again = await drillToCollectorChecklist(page, {
      sport: "Baseball",
      year: YEAR,
      manufacturer: "Topps",
      set: SET,
      checklist: { type: "Insert", name: "Base" },
    });
    await again.getByRole("combobox", { name: "Binder" }).selectOption({ label: "All" });
    await again.getByRole("button", { name: `Want ${short(WITH_RUN)}`, exact: true, pressed: true }).click();
    await expect(again.getByRole("button", { name: `Want ${short(WITH_RUN)}`, exact: true, pressed: false })).toBeVisible();

    await drillToCustom(page, leaf);
    for (const card of [WITH_RUN, WITHOUT]) {
      await deleteCardButton(page, card.number).click();
      await confirmDeleteCardButton(page, card.number).click();
      await expect(editCardButton(page, card.number)).toHaveCount(0);
    }
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
  },
);
