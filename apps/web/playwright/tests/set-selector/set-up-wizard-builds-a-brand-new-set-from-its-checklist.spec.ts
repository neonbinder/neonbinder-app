// NEO-681 (R1): the Set Up wizard takes a brand-new set from its checklist to its built cards in
// one sitting. From the set's own row in the Set Builder, "Set up this set" opens the wizard on its
// first step; one Next in one fixed footer (or Enter, from anywhere Enter means nothing else) walks
// every step: Checklist (the set's official checklist, pasted here), Fetch from marketplaces (a set
// with no marketplace id has nothing to ask), Map Base (NEO-724: reached by Next with its one
// pre-pick, the checklist's BASE CARDS section, it saves that pick itself and goes on; revisited by
// Back it saves nothing and its button reads "Next"), the two Reconcile steps and Group Parallels
// skipped (the set has no Insert or Parallel type), Next from a step going past every step the rail
// shows checked (Checklist's Next lands on Attributes once Fetch and Map Base are done),
// Attributes (NEO-710: no Release Date, Total Cards or Card prefix column any more, those live in the drawer only; the Base's "Print run" set to 25, the default for its new
// cards, with no Print run cell on the whole set; an empty "Set name in titles" fills its
// placeholder in as text on focus, and leaving it untouched saves nothing), then "Build it", which
// opens the Build step at once. The Build step's ledger shows the Base's build, which the server
// runs (NEO-940; a closed tab does not stop it: set-up-wizard-build-goes-on-with-the-tab-closed), and
// reaches "Built 1 of 1 · Base: Built 2 cards". NEO-872 (Jason: "when I click done instead of
// leaving me on the Set Builder page it should bring me back to the Sets to Build, with the same
// filter selected"): the wizard is opened as Sets to Build's "Set up" link opens it, with
// `&from=sets-to-build&sport=<Baseball's id>` (the link itself, which lists only this year's BSC
// sets, is pinned by admin-sets-to-build.spec.ts; this hand-made set can never be listed there), both
// params ride every step move, and Done lands on `/catalog/sets-to-build?sport=<id>` with the Sport
// filter on Baseball and the list read for Baseball. (Done with no `from` opening the Set Builder is
// pinned by set-up-wizard-build-skip-sets-a-failed-row-aside-and-done-unlocks.spec.ts.) Back returns
// to the Build step; its "Back to the Set Builder" link opens the Set Builder on the set's own row
// (its drill path), where the two cards are on the Base, each born /25 (the checklist
// brings no run, so the Base's default reached the built cards), and the row has no door any more
// (a run whose every job is built has nothing to continue, and no marketplace can link its cards).
// NEO-779: that holds while SportLots is paused. With SportLots live (it lists the set by sport and
// year, and Fetch had no SportLots link for the Base, so the build skipped it) the finished Build
// says "Some cards still need linking." with "Link remaining cards" in Done's place, the spec leaves
// by "Back to the Set Builder", and the row's door reads "Link remaining cards" (unproven while
// SportLots is paused).
//
// R2: each step is proved by its own heading as it opens (the shell focuses it, so Enter from there
// is the keyboard path), each held Next by its accessible state before the press, Map Base's own save
// by the wizard landing past it (URL step=attributes) with no press and the rail's "Map Base, done",
// the skipped steps by the step that lands after Map Base, the shell's sr-only status saying what
// Next did ("Base set linked. Moved on to Attributes."; "Skipped Fetch from marketplaces and Map
// Base, already done."; nothing after Back or an ordinary Next), the build by the ledger's own headline and row, and the
// cards by the Set Builder's checklist rows. The footer's place (NEO-724: the card fills the screen
// whatever the step's length, and Jason: "put the same amount of padding below the Set Up component
// as there is above it so that it doesn't actually touch the bottom") by measured boxes against the
// viewport: the gap above the card (the "Back to the Set Builder" link's bottom to the top of the
// card, the region named by the wizard's title) is the gap from the footer's bottom edge to the
// screen's bottom within 2px, at the top of the page, on Checklist, on short Fetch and on
// Attributes, with the footers' and primary buttons' bottoms equal within 1px; and at the end of the
// page on Fetch (which fits a phone's screen) and Attributes, the card's own bottom edge is that gap
// above the screen's bottom too (so the card, not only its sticky footer, stops short of the
// bottom). Browser Back walks the steps one at a time (the step is in the URL): Back from Fetch
// reopens Checklist, Forward returns.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `sua`): ONE hand-made set per attempt, `sua<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (the cards link the catalogue's players, so a real sport),
// with ONE variant type titled `Base` made by hand. No marketplace id anywhere beneath it, so the
// wizard never reaches a marketplace. The set's checklist is pasted (one section, BASE CARDS, two
// rows naming two catalogue players the seed holds once each, Gunnar Henderson and Colt Keith, each
// "No Team": a claim, so neither card is asked anything and the Base builds clean). The two cards
// are COMMITTED by the build, read back and DELETED at the end, so no catalogue player is left with
// a card on this set; the set, its Base, its checklist and its finished run stand (per attempt,
// read by no other spec). Re-runnable without a re-seed.
import type { Locator } from "@playwright/test";
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { confirmDeleteCardButton, deleteCardButton, editCardButton, escapeRe } from "../../support/cards";

const CARDS = [
  { number: "1", player: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith" },
] as const;

test(
  "Set Up wizard — Next and Enter walk a brand-new hand-made set from its pasted checklist through every step to Build, and the build makes its cards (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env, isMobile }) => {
    const SET = `sua${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const footer = page.getByRole("group", { name: "Wizard actions" });
    const next = (name = "Next") => footer.getByRole("button", { name, exact: true });
    const stepHeading = (name: string) => page.getByRole("heading", { name, exact: true, level: 2 });
    // NEO-724: the shell's sr-only polite status, set only when Next did more than move one step.
    const skipNote = page.getByRole("status").filter({ hasText: /^Skipped|^Base set linked/ });
    // NEO-724: the gap under the wizard is the gap above it. Both are measured: above, from the
    // "Back to the Set Builder" link's bottom edge to the card's top (the card is the region named by
    // the wizard's title, "Set up <year> <set>"; the Fetch and Build ledgers are regions too, so never
    // a bare region); below, from the footer's bottom edge to the screen's bottom (sticky on a tall
    // step; on one that fits, the card ends the gap up and the footer 1px inside its border). The
    // card's own bottom edge is checked against the gap at the end of the page (cardGapAtPageEnd).
    // footerGapAtScreenBottom returns the footer's and its primary button's bottom edges, to compare steps.
    const card = page.getByRole("region", { name: `Set up ${target.year} ${SET}`, exact: true });
    const backToBuilder = page.getByRole("link", { name: "Back to the Set Builder", exact: true });
    const topOf = async (what: Locator) => (await what.boundingBox())?.y ?? Number.NaN;
    const bottomOf = async (what: Locator) => {
      const box = await what.boundingBox();
      return box ? box.y + box.height : Number.NaN;
    };
    const gapAboveCard = async () => (await topOf(card)) - (await bottomOf(backToBuilder));
    // NEO-757: Home and End move the page with Chromium's animated scroll, and every gap here is two
    // box reads taken one after the other, so a read made while the page still moves compares two
    // different scroll positions (the CI red read the gap above the card at -5px, its screenshot
    // mid-scroll). Each press therefore waits for the page to come to rest before anything is read:
    // the card and its link hold the same place on three reads in a row, 100ms apart (a scroll that
    // is moving, or about to start, moves them between reads). Measured by the same boxes the gaps
    // are read from (hard rule 8 licenses no evaluate here). A page that never stops fails at 7 s.
    const pressAndSettle = async (key: "Home" | "End") => {
      await page.keyboard.press(key);
      let last = "";
      let sameInARow = 0;
      await expect
        .poll(
          async () => {
            const now = `${await topOf(card)} ${await topOf(backToBuilder)}`;
            sameInARow = now === last && !now.includes("NaN") ? sameInARow + 1 : 0;
            last = now;
            return sameInARow;
          },
          { message: `the page comes to rest after ${key}`, intervals: [100] },
        )
        .toBeGreaterThanOrEqual(2);
    };
    const footerGapAtScreenBottom = async (step: string, primary: Locator) => {
      await expect(card).toBeVisible();
      await expect(backToBuilder).toBeVisible();
      const screenBottom = page.viewportSize()!.height;
      // Polled: the card's height settles (measured on layout); the scroll has (pressAndSettle).
      // Polled as the distance between the two gaps, both ways: a footer flush with the screen's
      // bottom (gap 0) and a card that stops at its content (a large gap) both fail. NaN (a box
      // gone) never passes.
      await expect
        .poll(async () => Math.abs(screenBottom - (await bottomOf(footer)) - (await gapAboveCard())), {
          message: `on ${step}, px between the footer's gap to the screen's bottom (${screenBottom}px) and the gap above the card`,
        })
        .toBeLessThanOrEqual(2);
      // The gap is a gap: the card does not touch the line above it (so, by the poll, nor the bottom).
      expect(await gapAboveCard(), `on ${step}, px from "Back to the Set Builder" to the card`).toBeGreaterThan(2);
      await expect(primary).toBeInViewport();
      return { footer: await bottomOf(footer), button: await bottomOf(primary) };
    };
    // The card's own bottom edge, at the end of the page: on a step that fits the screen (Fetch on a
    // phone) that is where it already is; on one taller than the screen (every desktop step, whose
    // rail alone outgrows the 1024-wide screen, and Attributes) the end of the page brings it into
    // view. Either way it stops the gap above it short of the screen's bottom, so the card itself,
    // not only its sticky footer, never touches the bottom. Ends back at the top (Home).
    const cardGapAtPageEnd = async (step: string) => {
      const screenBottom = page.viewportSize()!.height;
      await pressAndSettle("End");
      await expect
        .poll(async () => Math.abs(screenBottom - (await bottomOf(card)) - (await gapAboveCard())), {
          message: `on ${step}, at the end of the page, px between the card's gap to the screen's bottom (${screenBottom}px) and the gap above it`,
        })
        .toBeLessThanOrEqual(2);
      await pressAndSettle("Home");
    };

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET: a fresh hand-made set with one type titled Base (R9) ══
    await drillToCustom(page, target);
    await selectOrCreate(page, "Variant Types", "Base", { via: "list", confirm: "required" });
    await expect(columnSelection(page, "Variant Types", "Base")).toBeVisible();
    // Back to the set row itself: the door is on the set, not on its Base.
    await page.goBack();
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    const door = page.getByRole("link", { name: "Set up this set", exact: true });
    await expect(door).toBeVisible();

    // NEO-872: the drill path names the sport (`sport=<id>`), the id Sets to Build's filter puts in its URL.
    await expect(page).toHaveURL(/[?&]sport=[^&]+/);
    const sportId = new URL(page.url()).searchParams.get("sport")!;

    // ══ 1. CHECKLIST ══
    await door.click();
    await expect(stepHeading("Checklist")).toBeVisible();
    await expect(page).toHaveURL(/\/catalog\/set-builder\/set-up\?set=/);
    // NEO-872: reopened as Sets to Build's "Set up" link opens it, filtered to this set's sport (that
    // page lists only this year's BSC sets, so it can never list this hand-made one; the link's href
    // is admin-sets-to-build.spec.ts's proof). Both params must ride every step move to reach Done.
    const fromSetsToBuild = new URL(page.url());
    fromSetsToBuild.searchParams.set("from", "sets-to-build");
    fromSetsToBuild.searchParams.set("sport", sportId);
    await page.goto(fromSetsToBuild.toString());
    await expect(stepHeading("Checklist")).toBeVisible();
    const keepsTheReturn = new RegExp(`[?&]from=sets-to-build&sport=${escapeRe(sportId)}(&|$)`);
    await expect(page).toHaveURL(keepsTheReturn);
    // Held until the set has a checklist (Skip beside it is NEO-714's own spec).
    await expect(next()).toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Checklist, none yet" });

    const panel = setChecklistPanel(page);
    await panel.getByRole("button", { name: "Paste one instead" }).click();
    const preview = page.getByRole("dialog", { name: "Checklist preview" });
    await expect(preview).toBeVisible();
    await preview
      .getByRole("textbox", { name: "Paste the set's checklist" })
      .fill(`BASE CARDS\n${CARDS.map((c) => `${c.number} ${c.player} - No Team`).join("\n")}\n`);
    await expect(preview.getByText("1 section", { exact: true })).toBeVisible();
    await expect(preview.getByText("2 cards", { exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "Save checklist" }).click();
    await expect(preview).toBeHidden();
    await expect(page.getByText("Checklist saved: 1 section, 2 cards.").first()).toBeVisible();
    await expect(next()).not.toHaveAttribute("aria-disabled", "true");

    // ══ THE FOOTER SITS AS FAR ABOVE THE SCREEN'S BOTTOM AS THE CARD SITS BELOW ITS LINK (NEO-724) ══ measured at the top of the page (Home)
    // on Checklist here, on Fetch (a short step: a card that stopped at its content would leave the
    // footer well above the bottom) and on Attributes below; all three must match.
    await stepHeading("Checklist").click();
    await pressAndSettle("Home");
    const onChecklist = await footerGapAtScreenBottom("Checklist", next());
    // ...and the card's own bottom edge at the end of the page, as on Fetch and Attributes below.
    await cardGapAtPageEnd("Checklist");

    // Enter presses Next from anywhere Enter means nothing else: the step's heading.
    await expect(stepHeading("Checklist")).toBeFocused();
    await page.keyboard.press("Enter");

    // ══ 2. FETCH FROM MARKETPLACES: nothing to ask ══
    await expect(stepHeading("Fetch from marketplaces")).toBeVisible();
    // The ledger's headline (its live line repeats it, sr-only). The Base's one line says why each side
    // asks nothing: the set has no BuySportsCards link, and SportLots is paused or has none either.
    const nothingToFetch = page.getByRole("paragraph").filter({ hasText: /^Nothing to fetch$/ });
    await expect(nothingToFetch).toBeVisible();
    const sportLots = env.SL_PAUSED ? "Paused" : "No link";
    await expect(page.getByRole("list", { name: "Fetch results" }).getByRole("listitem")).toHaveText(
      new RegExp(`^Base\\s*BuySportsCards: No link\\s*SportLots: ${sportLots}$`),
    );
    await expect(next()).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Fetch, nothing to fetch" });

    // The step is in the URL: Back reopens Checklist, Forward returns.
    await page.goBack();
    await expect(stepHeading("Checklist")).toBeVisible();
    await page.goForward();
    await expect(stepHeading("Fetch from marketplaces")).toBeVisible();
    await expect(nothingToFetch).toBeVisible();
    await expect(stepHeading("Fetch from marketplaces")).toBeFocused();
    // Fetch is short ("Nothing to fetch" and one line; on a phone it fits the screen): the card still
    // reaches the gap above the screen's bottom, so the footer and its Next sit where Checklist's did,
    // and at the end of the page the card itself ends that gap short of the bottom.
    await pressAndSettle("Home");
    const onFetch = await footerGapAtScreenBottom("Fetch", next());
    await cardGapAtPageEnd("Fetch");
    expect(Math.abs(onFetch.footer - onChecklist.footer), "the footer's bottom, Fetch vs Checklist").toBeLessThanOrEqual(1);
    expect(Math.abs(onFetch.button - onChecklist.button), "Next's bottom, Fetch vs Checklist").toBeLessThanOrEqual(1);
    await expect(stepHeading("Fetch from marketplaces")).toBeFocused();
    await page.keyboard.press("Enter");

    // ══ 3. MAP BASE SAVES ITSELF (NEO-724, Jason: "Yes, save and skip"): reached by Next with the Base
    // unmapped, the picker's one pre-pick (the checklist's BASE CARDS; neither marketplace is asked, the
    // set has no link) is linked with no press, and the wizard goes on to the next step that needs the
    // admin. No Insert or Parallel type, so the two Reconcile steps and Group Parallels are skipped and
    // it lands on Attributes. The only way past an unmapped Map Base without a press is its own save
    // closing "mapped", so the URL past step=base is the save's proof; the rail marks Map Base done.
    const attributes = stepHeading("Attributes");
    await expect(attributes).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    // NEO-872: the save's own move (past three skipped steps) kept where the wizard came from.
    await expect(page).toHaveURL(keepsTheReturn);
    await expect(attributes).toBeFocused();
    // Said to a screen reader (NEO-724): the save, and where it went. The steps it went past are
    // skipped (not in this set), not checked, so it "moved on" rather than "skipped to".
    await expect(skipNote).toHaveText("Base set linked. Moved on to Attributes.");
    // ══ ...AND IN THE SAME PLACE ON A LONGER STEP (NEO-724, Jason: "even if we don't need all the
    // space we should go full height so that the next button is consistently in the same place") ══
    // Attributes, at the top of the page: the footer is the gap above the screen's bottom again, and its
    // primary button ("Build it" here, "Next" on Fetch) is where Fetch's Next was.
    await pressAndSettle("Home");
    const onAttributes = await footerGapAtScreenBottom("Attributes", next("Build it"));
    await cardGapAtPageEnd("Attributes");
    expect(Math.abs(onAttributes.footer - onFetch.footer), "the footer's bottom, Attributes vs Fetch").toBeLessThanOrEqual(1);
    expect(Math.abs(onAttributes.button - onFetch.button), "the primary button's bottom, Attributes vs Fetch").toBeLessThanOrEqual(1);
    // The rail: on a phone it is behind a disclosure naming the step.
    const rail = page.getByRole("navigation", { name: "Set up steps" });
    const railStep = (label: string) => rail.getByRole("link", { name: new RegExp(`^${label}\\s*,`) });
    if (isMobile) {
      const disclosure = page.getByRole("button", { name: /^Attributes · \d of 8$/ });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    }
    await expect(railStep("Map Base")).toHaveAccessibleName(/^Map Base\s*, done$/);
    await expect(railStep("Fetch from marketplaces")).toHaveAccessibleName(/^Fetch from marketplaces\s*, done$/);
    await expect(railStep("Attributes")).toHaveAccessibleName(/^Attributes\s*, not done$/);

    // ══ 3 again. MAP BASE, REVISITED BY BACK: never saves by itself (NEO-724), and shows what it holds
    // (NEO-708): the footer's Back (past the skipped steps) reopens the mapping form itself, never a bare
    // "Base is mapped." summary, with the section the Base now links ticked. A checklist-only Base has
    // no marketplace id on any side, so the form is in its first-map mode; in the wizard its button reads
    // "Next" all the same (NEO-724: "Confirm Base Set" / "Re-map Base Set" are the Set Builder popup's).
    // The step stays put while the operator looks: the URL is still step=base after the picker has
    // loaded its pick and the page has been checked. The pick is the operator's to work: untick the one
    // section and Next is held, tick it back and it is usable; Next with the pick unchanged writes
    // nothing and goes on to Attributes again. The checklist has one section, all base-like, so there is
    // no "Show all checklist sections" box to show.
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    const baseSection = mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS" });
    await footer.getByRole("button", { name: "Back", exact: true }).click();
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    // Back says nothing: the note is cleared (paired with the heading above).
    await expect(skipNote).toHaveCount(0);
    // Inline in the step the picker is a group named for the step (the popup keeps "Select Base Set").
    await expect(page.getByRole("dialog", { name: "Select Base Set" })).toHaveCount(0);
    await expect(baseSection).toHaveAttribute("aria-selected", "true");
    // Neither marketplace is asked: the set has no link to either.
    await expect(page.getByText(`BSC wasn't asked: ${SET} has no BSC link.`)).toBeVisible();
    await expect(page.getByText("Base is mapped.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Re-map Base", exact: true })).toHaveCount(0);
    await expect(mapBase.getByRole("checkbox", { name: /^Show all checklist sections/ })).toHaveCount(0);
    await expect(next("Next")).not.toHaveAttribute("aria-disabled", "true");
    await expect(next("Confirm Base Set")).toHaveCount(0);
    await expect(next("Re-map Base Set")).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: Map Base, revisited" });
    // Still here: arriving by Back saved nothing and moved nowhere.
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await baseSection.click();
    await expect(baseSection).toHaveAttribute("aria-selected", "false");
    await expect(next("Next")).toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByText("Pick a set to go on.", { exact: true })).toBeVisible();
    await baseSection.click();
    await expect(baseSection).toHaveAttribute("aria-selected", "true");
    await expect(next("Next")).not.toHaveAttribute("aria-disabled", "true");
    await next("Next").click();
    await expect(attributes).toBeVisible();
    await expect(attributes).toBeFocused();
    // An ordinary Next (one step, no save of its own) says nothing.
    await expect(skipNote).toHaveCount(0);

    // ══ NEXT GOES PAST A CHECKED STEP (NEO-724, Jason: "if the step has a green checkmark in the left
    // panel then it would be skipped"): Back one rail step at a time to Checklist, then Next lands on
    // Attributes again, past Fetch and Map Base, both checked. (Fetch is the proof: it never moves on by
    // itself, so a Next that stopped at the first following step would leave Fetch on screen.) ══
    await footer.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await footer.getByRole("button", { name: "Back", exact: true }).click();
    await expect(stepHeading("Fetch from marketplaces")).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=fetch(&|$)/);
    await footer.getByRole("button", { name: "Back", exact: true }).click();
    await expect(stepHeading("Checklist")).toBeVisible();
    await expect(next()).not.toHaveAttribute("aria-disabled", "true");
    await next().click();
    await expect(attributes).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=attributes(&|$)/);
    await expect(stepHeading("Fetch from marketplaces")).toHaveCount(0);
    // Said to a screen reader (NEO-724): the checked steps Next went past, by name.
    await expect(skipNote).toHaveText("Skipped Fetch from marketplaces and Map Base, already done.");

    // NEO-710 (Jason): Release Date, Total Cards and Card prefix are not useful in the grid's body; they
    // live in the drawer only, and Print run (the default for new cards) takes their place. A cell is
    // named "<column> for <row>" on both layouts (the desktop table and the phone's list), so the
    // cells' names are the columns' proof. Print run hangs on the rows cards hang from: the Base has
    // one, the whole set has none.
    const printRun = page.getByRole("textbox", { name: "Print run for Base", exact: true });
    await expect(printRun).toBeVisible();
    await expect(page.getByLabel("Print run for the whole set", { exact: true })).toHaveCount(0);
    for (const gone of ["Release Date", "Total Cards", "Card prefix"]) {
      for (const row of ["Base", "the whole set"]) {
        await expect(page.getByLabel(`${gone} for ${row}`, { exact: true }), `no ${gone} cell on ${row}`).toHaveCount(0);
      }
    }
    // Typed and left (the step's heading takes focus), the cell saves. It then reads the STORED value
    // again (the draft is dropped on commit), so 25 here is the server's read-back.
    await printRun.fill("25");
    await attributes.click();
    await expect(printRun).toHaveValue("25");
    // An empty "Set name in titles" fills its suggestion in as editable text on focus; left untouched it
    // is a suggestion, not a save, so leaving the cell empties it again.
    const titlesName = page.getByRole("textbox", { name: "Set name in titles for the whole set", exact: true });
    // The suggestion is the set's title description: its year, brand and name.
    const suggestion = `${target.year} ${target.manufacturer} ${SET}`;
    await expect(titlesName).toHaveValue("");
    await expect(titlesName).toHaveAttribute("placeholder", suggestion);
    await titlesName.focus();
    await expect(titlesName).toHaveValue(suggestion);
    await attributes.click();
    await expect(titlesName).toHaveValue("");
    await expect(next("Build it")).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Attributes" });
    await next("Build it").click();

    // ══ 8. BUILD: Build it opens the step at once, and its ledger shows the server's build of the Base ══
    await expect(stepHeading("Build")).toBeVisible();
    const results = page.getByRole("list", { name: "Build results" });
    await expect(results.getByRole("listitem").filter({ hasText: /^Base: / })).toHaveText("Base: Built 2 cards");
    await expect(page.getByText("Built 1 of 1", { exact: true }).first()).toBeVisible();
    // NEO-779: a finished run whose set still has cards a marketplace could link offers the link run
    // instead of Done. Paused SportLots and no BuySportsCards set id leave nothing to link.
    const stillNeedLinking = page.getByText("Some cards still need linking.", { exact: true });
    const linkRemaining = "Link remaining cards";
    if (env.SL_PAUSED) {
      await expect(next("Done")).not.toHaveAttribute("aria-disabled", "true");
      await expect(stillNeedLinking).toHaveCount(0);
      await expect(next(linkRemaining)).toHaveCount(0);
    } else {
      await expect(stillNeedLinking).toBeVisible();
      await expect(next(linkRemaining)).not.toHaveAttribute("aria-disabled", "true");
      await expect(next("Done")).toHaveCount(0);
    }
    await expectAccessible(page, { label: "Set Up wizard: Build, built" });
    await expect(page).toHaveURL(/[?&]step=build(&|$)/);
    await expect(page).toHaveURL(keepsTheReturn);
    if (env.SL_PAUSED) {
      // ══ NEO-872: DONE RETURNS TO SETS TO BUILD, WITH THE SAME SPORT FILTER ══ (the page's look,
      // filtered to one sport, is admin-sets-to-build.spec.ts's axe check)
      // Paused-only: with SportLots live this run ends with cards left to link, so Done never
      // shows. When SportLots returns, move this proof to a spec whose run finishes fully linked.
      await next("Done").click();
      await expect(page).toHaveURL(new RegExp(`/catalog/sets-to-build\\?sport=${escapeRe(sportId)}$`));
      const setsToBuild = page.getByRole("region", { name: /^Sets to Build\b/ });
      await expect(setsToBuild.getByRole("heading", { name: /^Sets to Build\b/, level: 2 })).toBeVisible();
      await expect(
        setsToBuild.getByRole("combobox", { name: /^Sport\b/ }).getByRole("option", { selected: true }),
      ).toHaveText(target.sport);
      // The list is read for that sport: its one polite line names it (rows or none).
      await expect(
        setsToBuild.getByRole("status").filter({ hasText: /^(Showing \d|Nothing to build)/ }),
      ).toHaveText(new RegExp(`^(Showing \\d+ sets? in ${target.sport}|Nothing to build in ${target.sport}\\. Totally caught up\\.)$`));
      // Navigation lives in the URL: Back reopens the Build step, still finished.
      await page.goBack();
      await expect(stepHeading("Build")).toBeVisible();
      await expect(page).toHaveURL(keepsTheReturn);
      await expect(next("Done")).not.toHaveAttribute("aria-disabled", "true");
    }
    await backToBuilder.click();

    // ══ BACK IN THE SET BUILDER, ON THE SET'S OWN ROW: the cards are on the Base, and a finished run
    // has no door (SportLots paused; live, its door is "Link remaining cards") ══
    await expect(setBuilderReady(page)).toBeVisible();
    // The link opens the set's drill path, not the Set Builder's root: the set's Base is listed with no drill.
    await expect(page).toHaveURL(/\/catalog\/set-builder\?.*set=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    // Every job built: nothing to continue, and (SportLots paused) nothing any marketplace could link.
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: linkRemaining, exact: true })).toHaveCount(env.SL_PAUSED ? 0 : 1);
    // NEO-739: nothing built is pink (the ledger read "Built 2 cards", no Tidy Up), so no Tidy Up All.
    await expect(page.getByRole("button", { name: "Tidy Up All", exact: true })).toHaveCount(0);
    await columnOption(page, "Variant Types", "Base").click();
    // Production's Set Builder offers Map Base on a Base no marketplace links (main's behaviour, not
    // the wizard's): Cancel writes nothing.
    const picker = page.getByRole("dialog", { name: "Select Base Set" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(picker).toBeHidden();
    for (const card of CARDS) {
      await expect(editCardButton(page, card.number)).toBeVisible();
      // NEO-710: the checklist brought no print run, so each built card took the Base's default. A
      // row is one run of text ("#<n> <name> · No Team · /25"), matched up to the next row's "#".
      await expect(page.getByText(new RegExp(`#${card.number}[^#]*/25`))).toBeVisible();
    }
    // Read back from one card's drawer: the stored run is 25.
    await editCardButton(page, CARDS[0].number).click();
    const drawer = page.getByRole("dialog", { name: /^Card #/ });
    await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue("25");
    await drawer.getByRole("button", { name: "Done editing card" }).click();
    await expect(drawer).toBeHidden();

    // Tidy: the cards name catalogue players, so they go (the set and its run stand).
    for (const card of CARDS) {
      await deleteCardButton(page, card.number).click();
      await confirmDeleteCardButton(page, card.number).click();
      await expect(editCardButton(page, card.number)).toHaveCount(0);
    }
  },
);
