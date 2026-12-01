// NEO-681 (R1): the Set Up wizard takes a brand-new set from its checklist to its built cards in
// one sitting. From the set's own row in the Set Builder, "Set up this set" opens the wizard on its
// first step; one Next in one fixed footer (or Enter, from anywhere Enter means nothing else) walks
// every step: Checklist (the set's official checklist, pasted here), Fetch from marketplaces (a set
// with no marketplace id has nothing to ask), Map Base (the checklist's BASE CARDS section
// preselected as the Base), the two Reconcile steps and Group Parallels skipped (the set has no
// Insert or Parallel type), Attributes (NEO-710: no Release Date, Total Cards or Card prefix column
// any more, those live in the drawer only; the Base's "Print run" set to 25, the default for its new
// cards, with no Print run cell on the whole set; an empty "Set name in titles" fills its
// placeholder in as text on focus, and leaving it untouched saves nothing), then "Build it", which
// opens the Build step at once. The Build step's ledger runs the Base's build in this tab and
// reaches "Built 1 of 1 · Base: Built 2 cards"; Done returns to the Set Builder opened on the set's
// own row (its drill path), where the two cards are on the Base, each born /25 (the checklist
// brings no run, so the Base's default reached the built cards), and the row has no door any more
// (a run whose every job is built has nothing to continue, and the set is no longer new).
//
// R2: each step is proved by its own heading as it opens (the shell focuses it, so Enter from there
// is the keyboard path), each held Next by its accessible state before the press, the skipped steps
// by the step that lands after Map Base, the build by the ledger's own headline and row, and the
// cards by the Set Builder's checklist rows. Browser Back walks the steps one at a time (the step is
// in the URL): Back from Fetch reopens Checklist, Forward returns.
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
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  columnOption,
  columnSelection,
  drillToCustom,
  selectOrCreate,
  setBuilderReady,
} from "../../support/set-builder";
import { setChecklistPanel } from "../../support/published-checklist";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";

const CARDS = [
  { number: "1", player: "Gunnar Henderson" },
  { number: "2", player: "Colt Keith" },
] as const;

test(
  "Set Up wizard — Next and Enter walk a brand-new hand-made set from its pasted checklist through every step to Build, and the build makes its cards (NEO-681)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `sua${env.ATTEMPT_TOKEN}`;
    const target = { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET } as const;
    const footer = page.getByRole("group", { name: "Wizard actions" });
    const next = (name = "Next") => footer.getByRole("button", { name, exact: true });
    const stepHeading = (name: string) => page.getByRole("heading", { name, exact: true, level: 2 });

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

    // ══ 1. CHECKLIST ══
    await door.click();
    await expect(stepHeading("Checklist")).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/set-builder\/set-up\?set=/);
    // Held until the set has a checklist, and says why.
    await expect(next()).toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByText("Add your checklist to go on.")).toBeVisible();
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

    // Enter presses Next from anywhere Enter means nothing else: the step's heading.
    await stepHeading("Checklist").click();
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
    await page.keyboard.press("Enter");

    // ══ 3. MAP BASE: the checklist's BASE CARDS preselected ══
    // Inline in the step the picker is a group named for the step, under the step's own h2 (the Set
    // Builder's popup keeps its dialog title "Select Base Set").
    const mapBase = page.getByRole("group", { name: "Map Base", exact: true });
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Select Base Set" })).toHaveCount(0);
    const baseSection = mapBase.getByRole("option", { name: "Checklist base section: BASE CARDS" });
    await expect(baseSection).toHaveAttribute("aria-selected", "true");
    // Neither marketplace is asked: the set has no link to either.
    await expect(page.getByText(`BSC wasn't asked: ${SET} has no BSC link.`)).toBeVisible();
    // The hosted picker's own confirm is the footer's one primary button.
    await expect(next("Confirm Base Set")).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Map Base" });
    await next("Confirm Base Set").click();

    // ══ 4-6 skipped: no Insert or Parallel type, so Confirm lands on Attributes ══
    const attributes = stepHeading("Attributes");
    await expect(attributes).toBeVisible();
    await expect(attributes).toBeFocused();

    // ══ 3 again. MAP BASE, REVISITED (NEO-708): the footer's Back (past the skipped steps) reopens
    // the mapping form itself, never a bare "Base is mapped." summary, with the section the Base now
    // links ticked. A checklist-only Base has no marketplace id on any side, so the wizard counts it
    // as not yet mapped: the form is in its first-map mode and its button still reads "Confirm Base
    // Set" (the re-map mode's "Next" / "Re-map Base Set" needs marketplace ids, which a hand-made
    // set never carries, R7a). The pick is the operator's to work: untick the one section and
    // Confirm is held, tick it back and it is usable; Confirm with the pick unchanged writes nothing
    // and goes on to Attributes again. The checklist has one section, all base-like, so there is no
    // "Show all checklist sections" box to show.
    await footer.getByRole("button", { name: "Back", exact: true }).click();
    await expect(mapBase.getByRole("heading", { name: "Map Base", exact: true, level: 2 })).toBeVisible();
    await expect(page).toHaveURL(/[?&]step=base(&|$)/);
    await expect(baseSection).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Base is mapped.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Re-map Base", exact: true })).toHaveCount(0);
    await expect(mapBase.getByRole("checkbox", { name: /^Show all checklist sections/ })).toHaveCount(0);
    await expect(next("Confirm Base Set")).not.toHaveAttribute("aria-disabled", "true");
    await expect(next("Next")).toHaveCount(0);
    await expect(next("Re-map Base Set")).toHaveCount(0);
    await expectAccessible(page, { label: "Set Up wizard: Map Base, revisited" });
    await baseSection.click();
    await expect(baseSection).toHaveAttribute("aria-selected", "false");
    await expect(next("Confirm Base Set")).toHaveAttribute("aria-disabled", "true");
    await expect(footer.getByText("Pick a set to go on.", { exact: true })).toBeVisible();
    await baseSection.click();
    await expect(baseSection).toHaveAttribute("aria-selected", "true");
    await expect(next("Confirm Base Set")).not.toHaveAttribute("aria-disabled", "true");
    await next("Confirm Base Set").click();
    await expect(attributes).toBeVisible();
    await expect(attributes).toBeFocused();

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

    // ══ 8. BUILD: Build it opens the step at once, and its ledger runs the Base in this tab ══
    await expect(stepHeading("Build")).toBeVisible();
    const results = page.getByRole("list", { name: "Build results" });
    await expect(results.getByRole("listitem").filter({ hasText: /^Base: / })).toHaveText("Base: Built 2 cards");
    await expect(page.getByText("Built 1 of 1", { exact: true }).first()).toBeVisible();
    await expect(next("Done")).not.toHaveAttribute("aria-disabled", "true");
    await expectAccessible(page, { label: "Set Up wizard: Build, built" });
    await next("Done").click();

    // ══ BACK IN THE SET BUILDER, ON THE SET'S OWN ROW: the cards are on the Base, and a finished run
    // has no door ══
    await expect(setBuilderReady(page)).toBeVisible();
    // Done opens the set's drill path, not the Set Builder's root: the set's Base is listed with no drill.
    await expect(page).toHaveURL(/\/admin\/set-builder\?.*set=/);
    await expect(columnOption(page, "Variant Types", "Base")).toBeVisible();
    // Every job built: nothing to continue, and the set is no longer new.
    await expect(page.getByRole("link", { name: "Continue set up", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Set up this set", exact: true })).toHaveCount(0);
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
