// NEO-714 (R1): a print run written on the end of a checklist's player name ("PR25812",
// "PR: 25,812") is taken off the name and kept as the card's "Print run (not numbered)". The card
// is born with a clean name and the number in its drawer's attributes; its listing title says
// "PR 25812" (never "/25812"), its description says "Print run: 25,812 (not serial
// numbered)."; and the operator edits and clears the value in the drawer, the description following
// at once and the title on Regenerate.
//
// Jason (2026-12-01): "yes PR### and "PR: ####" should be parsed for every set"; the title token is
// "PR #####" and sits where "/N" goes.
//
// R2: the paste preview already shows each clean name with its "PR 25812" tag (and a screen reader
// hears "<name>, print run 25812"), neither source form left in it; the strip is proved by the
// stored card name (the row's Edit button is named "Edit card <n>, <card name>", and the drawer's
// Card name field), paired with the absence of either PR form on the open checklist; the value by
// the drawer's own "Print run (not numbered)" field beside an empty "Print run" (/N); the title by
// the drawer's Card title and its "Title built from" chip; the edit and the clear by their saved
// lines, the description, the regenerated title and a reopened drawer's read-back; a 0 typed first
// is refused in the field's own alert and writes nothing.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `upr`): ONE hand-made set per attempt, `upr<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (the cards link catalogue players), `Insert` › `Base`, no
// marketplace id anywhere beneath it: a pasted two-row checklist is the one source (no Match Cards,
// no BSC). The rows name the two catalogue players the seed holds once each (Gunnar Henderson, Colt
// Keith; read only), each `No Team` (a claim, so neither card is asked anything and no walk opens):
//   1 "Gunnar Henderson PR25812"     the BSC-style suffix
//   2 "Colt Keith PR: 25,812"        the other form, with its thousands comma (a quoted CSV cell)
// Both cards are COMMITTED, read back and DELETED at the end, so no catalogue player keeps a card
// here; the set and its Base stand (per attempt, read by no other spec). Re-runnable without a
// re-seed.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { cardDescription, cardTitle, closeCardDrawer, openCardDrawer, playerChip } from "../../support/also-pictured";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { needsYouPill, settleWalkAfterCommit, tidyWalk } from "../../support/tidy-walk";

const YEAR = "2024";
const RUN = 25812;
const CARDS = [
  { number: "1", player: "Gunnar Henderson", cell: "Gunnar Henderson PR25812" },
  { number: "2", player: "Colt Keith", cell: "Colt Keith PR: 25,812" },
] as const;
/** The value the operator types over the born one. */
const EDITED = 7500;

/** The title token: "PR <n>", a whole word of the title. */
const titleToken = (run: number) => new RegExp(`(^| )PR ${run}( |$)`);
/** The description's own line for the run. */
const descriptionLine = (run: number) => `Print run: ${run.toLocaleString("en-US")} (not serial numbered).`;
/** The drawer's notice for a field: the field's own words, then ". Description rebuilt" when the row rebuilt it. */
const drawerNotice = (text: string) => new RegExp(`^${escapeRe(text)}(\\. Description rebuilt)?$`);
/** The drawer's refusal for a run that is not a whole number from 1 to 1,000,000 (CardDetailFields). */
const UNNUMBERED_REFUSAL = "Print run (not numbered) must be a whole number between 1 and 1,000,000.";
/** Either source form of the suffix ("PR25812", "PR: 25,812"), anywhere; never the title's own "PR 25812". */
const SUFFIX_FORMS = /PR(25812|:\s*25,?812)/;

test(
  "Set checklist — a print run on the end of a pasted checklist's player name (PR25812, PR: 25,812) becomes the card's Print run (not numbered), titled PR 25812, and the drawer edits and clears it (NEO-714)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `upr${env.ATTEMPT_TOKEN}`;
    // The fixture really carries both forms (a lost suffix would make every assert below vacuous).
    for (const card of CARDS) expect(card.cell).toMatch(SUFFIX_FORMS);

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET AND ITS CHECKLIST: a hand-made leaf, two pasted rows, a checklist-only Sync ══
    await drillToCustom(page, { sport: "Baseball", year: YEAR, manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const csv = ["number,player,team", ...CARDS.map((c) => `${c.number},"${c.cell}",No Team`)].join("\n");
    await usePastedChecklist(page, `${csv}\n`, CARDS.length, {
      // ══ THE PREVIEW: each row's name is already clean, its run shown beside it as the title says it ══
      beforeUse: async (dialog) => {
        const table = dialog.getByRole("table");
        for (const card of CARDS) {
          const row = table.getByRole("row").filter({ hasText: card.player });
          await expect(row, `the preview lists #${card.number}`).toHaveCount(1);
          // Seen: the clean name and the run's "PR 25812" tag (aria-hidden, so read by its text).
          await expect(row).toContainText(card.player);
          await expect(row.getByText(`PR ${RUN}`, { exact: true }), `#${card.number}'s preview tag`).toBeVisible();
          // Heard: the Players cell reads the name, then the run in words (the sr-only span is
          // absolutely positioned, so the accessible name may join it with a space before the comma).
          await expect(
            row.getByRole("cell", { name: new RegExp(`^${escapeRe(card.player)} ?, print run ${RUN}$`) }),
            `#${card.number}'s Players cell, as a screen reader hears it`,
          ).toBeVisible();
        }
        // Paired with the positives above (R2): neither source form survives into the preview.
        await expect(table.getByText(SUFFIX_FORMS)).toHaveCount(0);
        await expectAccessible(page, { within: dialog, label: "Official checklist preview, two rows carrying a print run not numbered" });
      },
    });
    await syncChecklistButton(page).click();
    const saved = page.getByText(/^Saved 2 cards\./).first();
    // Our own commit, no marketplace: the standard 7 s.
    await expect(saved).toBeVisible();
    // Both names are catalogue players named once, both rows claim No Team: nobody is asked.
    expect(await settleWalkAfterCommit(page, saved, { opens: false }), "no card needs a person").toBe(false);

    // ══ CLEAN NAMES: the stored card name is the player's, with no PR on it ══
    for (const card of CARDS) {
      await expect(
        page.getByRole("button", { name: `Edit card ${card.number}, ${card.player}`, exact: true }),
        `card #${card.number} is named ${card.player}, without its print run`,
      ).toBeVisible();
    }
    // Paired with the two positives above (R2): neither source form is on the open checklist.
    await expect(page.getByText(SUFFIX_FORMS)).toHaveCount(0);
    await expect(tidyWalk(page)).toHaveCount(0);
    await expect(needsYouPill(page)).toHaveCount(0);

    // ══ BORN WITH THE RUN: each card's drawer, title and description ══
    for (const card of CARDS) {
      const drawer = await openCardDrawer(page, card.number);
      await expect(playerChip(drawer, card.player), `#${card.number} links ${card.player}`).toBeVisible();
      await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(card.player);
      await expect(drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true })).toHaveValue(String(RUN));
      // Never a serial run: the /N field stays empty.
      await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue("");
      await expect(cardTitle(drawer), `#${card.number}'s title says PR ${RUN}`).toHaveValue(titleToken(RUN));
      await expect(cardTitle(drawer), "never as /N").not.toHaveValue(new RegExp(`/${RUN}\\b`));
      await expect(cardTitle(drawer), "never the source's spelling").not.toHaveValue(SUFFIX_FORMS);
      const chip = drawer
        .getByRole("list", { name: "Title built from" })
        .getByRole("listitem")
        .filter({ hasText: "Print run (not numbered)" });
      await expect(chip).toContainText(`PR ${RUN}`);
      await expect(cardDescription(drawer)).toHaveValue(new RegExp(escapeRe(descriptionLine(RUN))));
      if (card.number === CARDS[0].number) {
        await expectAccessible(page, { within: drawer, label: "Card drawer, a card born with a print run not numbered" });
      }
      await closeCardDrawer(drawer);
    }

    // ══ EDIT: card #1's run changed in the drawer; the description follows, the title on Regenerate ══
    const first = CARDS[0];
    let drawer = await openCardDrawer(page, first.number);
    const field = drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true });
    const regenerate = drawer.getByRole("button", { name: "Regenerate card title", exact: true });
    // A run of 0 is no print run: refused in the drawer's own words, tied to the field, nothing saved.
    await field.fill("0");
    await field.press("Enter");
    const refusal = drawer.getByRole("alert").filter({ hasText: UNNUMBERED_REFUSAL });
    await expect(refusal).toHaveText(UNNUMBERED_REFUSAL);
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(UNNUMBERED_REFUSAL);
    await expect(drawer.getByRole("status").getByText(drawerNotice("Saved Print run (not numbered)"))).toHaveCount(0);
    await expect(cardDescription(drawer), "the refused value wrote nothing").toHaveValue(new RegExp(escapeRe(descriptionLine(RUN))));
    await expectAccessible(page, { within: drawer, label: "Card drawer, print run not numbered refused (0)" });
    // A whole number in range then saves, and the refusal goes.
    await field.fill(String(EDITED));
    await field.press("Enter");
    // The drawer appends ". Description rebuilt" to the field's notice once the row brings the
    // rebuilt description (the house pattern, card-trait-chips-drive-title-and-reveal-fields).
    await expect(drawer.getByRole("status").getByText(drawerNotice("Saved Print run (not numbered)"))).toBeVisible();
    await expect(field).toHaveValue(String(EDITED));
    await expect(refusal).toHaveCount(0);
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    await expect(cardDescription(drawer)).toHaveValue(new RegExp(escapeRe(descriptionLine(EDITED))));
    await expect(cardDescription(drawer)).not.toHaveValue(new RegExp(escapeRe(descriptionLine(RUN))));
    await regenerate.click();
    await expect(cardTitle(drawer)).toHaveValue(titleToken(EDITED));
    await expect(cardTitle(drawer)).not.toHaveValue(titleToken(RUN));
    await expect(page.getByText(/Saved Card title/).first()).toBeVisible();
    await expectAccessible(page, { within: drawer, label: "Card drawer, print run not numbered edited and the title rebuilt" });

    // ══ CLEAR: the field emptied; the line and the token go ══
    await field.clear();
    await field.press("Enter");
    await expect(drawer.getByRole("status").getByText(drawerNotice("Cleared Print run (not numbered)"))).toBeVisible();
    await expect(field).toHaveValue("");
    // Positive first (R2): the description is still the card's, naming its player.
    await expect(cardDescription(drawer)).toHaveValue(new RegExp(first.player));
    await expect(cardDescription(drawer)).not.toHaveValue(/not serial numbered/);
    await regenerate.click();
    await expect(cardTitle(drawer)).toHaveValue(new RegExp(first.player));
    await expect(cardTitle(drawer), "no PR token once the run is cleared").not.toHaveValue(/(^| )PR \d/);
    await expect(
      drawer.getByRole("list", { name: "Title built from" }).getByRole("listitem").filter({ hasText: "Print run (not numbered)" }),
    ).toHaveCount(0);
    await expectAccessible(page, { within: drawer, label: "Card drawer, print run not numbered cleared and the title rebuilt" });
    await closeCardDrawer(drawer);

    // Read back from the stored card: reopened, the field is empty and the title has no token.
    drawer = await openCardDrawer(page, first.number);
    await expect(drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true })).toHaveValue("");
    await expect(cardTitle(drawer)).toHaveValue(new RegExp(first.player));
    await expect(cardTitle(drawer)).not.toHaveValue(/(^| )PR \d/);
    await closeCardDrawer(drawer);

    // ══ TIDY: the cards name catalogue players, so they go (the set and its Base stand) ══
    await page.getByRole("searchbox", { name: "Search cards" }).fill("");
    for (const card of CARDS) {
      await deleteCardButton(page, card.number).click();
      await confirmDeleteCardButton(page, card.number).click();
      await expect(editCardButton(page, card.number)).toHaveCount(0);
    }
  },
);

