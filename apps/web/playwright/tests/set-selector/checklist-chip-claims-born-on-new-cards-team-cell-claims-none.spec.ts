// NEO-743 (R1): a card-type chip token a checklist prints in a row's NAME cell ("Team Leaders LL",
// "Checklist 1-10 CL") is the checklist's claim about the card: the card the commit makes from the
// row is born with that chip pressed, and its description, rebuilt, says the chip's long form
// ("League Leaders (LL)."). The letters come out of the card's name like RC does (Jason,
// 2026-12-06): the cards are "Team Leaders" and "Checklist 1-10"; the chip closes the title instead
// (NEO-915, Jason: "All Chips get added to the title of the card"). A token in the TEAM cell is no
// claim: "AS Roma" is a club, so that row's card is born with no AS chip.
// NEO-915: the same for the tags on Catalog -> Tags. A run of them closing a player's name ("... HC /
// TA / MGR") comes off it whole: HC and TA are stored on the card, left out of its listing text, and MGR
// presses the Manager chip.
// NEO-923: a row whose name cell is its own team cell ("Cct<token>", team "Cct<token>") is a team
// card: the name reads as a person nobody has yet (a pending name), so the shape rule (a team and
// no player) says no, and the name rule (`autoCardChips`) gives the card TC at birth, in its
// stored title and its description. Jason, 2026-12-21: "yes lets automate what we can there".
// NEO-1109: a tag is read wherever it stands as its own word, not only at the end of a name. Jason,
// 2026-12-31: "we should just look for all tags/chips/attributes, whatever we called them,
// everywhere in the title. if they are there as a standalone word then we should treat them as
// such". So "<name>, SP, VAR" is one player with the SP and VAR chips, never players called SP and
// VAR; "<name> PR847, ERR" is one player with a print run of 847 and the ERR chip (the comma used to
// hide the run); and a tag that is the first word of a person's name stays ("CM Punk"; Jason: "yes,
// if we can identify that is the persons name we should keep it").
// A stadium row is not here: the checklist parser reads "<word> Stadium" as a person (a pending
// player name), and STAD is born only with no pending name, so no pasted row can carry it.
//
// Jason (NEO-743): a card gets a chip "when the checklist or marketplace data says so (the same
// way MGR and Prospect are set today)"; "Nothing is guessed from the card's name."
//
// R2: each claim is read off the stored card in its drawer (aria-pressed reads the stored row);
// each pressed chip is paired with the other card's chip off, and the team-cell card's AS off is
// paired with the drawer's own positives (its card name, the AS toggle offered). The description
// line is anchored (`^League Leaders \(LL\)\.$`, multiline), which the card's name ("Team Leaders")
// cannot satisfy. #5's TC is paired with its STAD pill absent. #6-#8 are read three times: in the
// paste preview (the Players cell, whole), on the walk (the Player tile's only row) and in the
// drawer; each chip on is paired with chips the row never printed, off.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `ccl`): ONE hand-made set per attempt, `ccl<token>`, under
// the REAL `Baseball` › 2024 › `Topps` (card #3 names a catalogue player), `Insert` › `Base`, no
// marketplace id anywhere beneath it: a pasted eight-row checklist is the one source (no Match
// Cards, no BSC). The rows are synthetic (nothing a publisher made):
//   1 "Team Leaders LL"     No Team   a card with no player, named by the row; claims LL
//   2 "Checklist 1-10 CL"   No Team   the same, claims CL
//   3 "Gunnar Henderson"    AS Roma   the catalogue's player (read only); the team cell's "AS"
//                                     claims nothing
//   4 "Ana Ccl<token> HC / TA / MGR"  No Team   a name no player has (none is made, so nothing is
//                                     looked up); claims the tags HC and TA, and MGR
//   5 "Cct<token>"          Cct<token>  a name that is its own team's; no such team or player
//                                     exists, so both stay pending names (NEO-923: born TC)
//   6 "Eva Csp<token>, SP, VAR"    No Team   names no player has (#6-#8, none is made): one name,
//                                     two tags after commas
//   7 "Uma Cpr<token> PR847, ERR"  No Team   a print run with a comma after it, and a tag
//   8 "CM Cpk<token>"              No Team   CM is a starting tag and here a first name:
//                                     one ordinary word is left without it, so it stays
// The checklist-only Sync COMMITS the eight cards; "AS Roma" is no Baseball team, so the Tidy Up
// walk opens (on #3, and on the names of #4 to #8), is Skipped along to #6, #7 and #8 and is left
// with "Save for later" (neither writes anything). All eight cards are
// DELETED at the end; the set and its Base stand (per attempt, read by no other spec).
// Re-runnable without a re-seed.
//
// R3: `drillToCustom` (R9), `usePastedChecklist`, `settleWalkAfterCommit`/`saveForLater`,
// `openCardDrawer`/`closeCardDrawer`/`cardDescription`; the drawer chip handles are the NEO-743
// card-type chip spec's (`card-type-chips-team-card-born-tc-and-in-the-title-and-description`).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import { cardDescription, cardTitle, closeCardDrawer, openCardDrawer } from "../../support/also-pictured";
import { confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { usePastedChecklist } from "../../support/published-checklist";
import { drillToCustom, escapeRe, setBuilderReady, syncChecklistButton } from "../../support/set-builder";
import { cardTagPill, subsetChip as chip } from "../../support/tags";
import { saveForLater, settleWalkAfterCommit, skipUntil, tidyTile, tidyWalk } from "../../support/tidy-walk";

test(
  "Set checklist — a chip token printed in a checklist row's name cell (LL, CL) is born pressed on the new card, in its title and named in its description; a team cell's AS Roma claims no AS (NEO-743); a name's closing HC / TA / MGR is stored as the tags HC and TA and the Manager chip (NEO-915); a row named after its own team is born TC (NEO-923); tags after commas (SP, VAR, ERR) and a print run before one become chips and a run, never players, and a first name that is a tag stays (NEO-1109)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const SET = `ccl${env.ATTEMPT_TOKEN}`;
    const STAFF = `Ana Ccl${env.ATTEMPT_TOKEN}`;
    // NEO-923: a row whose name cell is its own team cell.
    const TEAM = `Cct${env.ATTEMPT_TOKEN}`;
    const SHORT_PRINT = `Eva Csp${env.ATTEMPT_TOKEN}`;
    const ERROR_CARD = `Uma Cpr${env.ATTEMPT_TOKEN}`;
    const RUN = "847";
    // Shaped like "CM Punk": a starting tag, then exactly one ordinary word.
    const CM_NAME = `CM Cpk${env.ATTEMPT_TOKEN}`;
    const ROWS = [
      { number: "1", name: "Team Leaders LL", team: "No Team" },
      { number: "2", name: "Checklist 1-10 CL", team: "No Team" },
      { number: "3", name: "Gunnar Henderson", team: "AS Roma" },
      { number: "4", name: `${STAFF} HC / TA / MGR`, team: "No Team" },
      { number: "5", name: TEAM, team: TEAM },
      // Quoted: the commas are inside the name cell.
      { number: "6", name: `"${SHORT_PRINT}, SP, VAR"`, team: "No Team" },
      { number: "7", name: `"${ERROR_CARD} PR${RUN}, ERR"`, team: "No Team" },
      { number: "8", name: CM_NAME, team: "No Team" },
    ];
    // NEO-1109: what each of #6 to #8 is, once its tags and its print run are off the name.
    const CLEAN = [
      { number: "6", name: SHORT_PRINT, on: ["SP", "VAR"], off: ["SSP", "ERR"], run: "" },
      { number: "7", name: ERROR_CARD, on: ["ERR"], off: ["SP", "VAR"], run: RUN },
      { number: "8", name: CM_NAME, on: [], off: ["SP", "VAR", "ERR"], run: "" },
    ];

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

    // ══ THE SET AND ITS CHECKLIST: a hand-made leaf, eight pasted rows, a checklist-only Sync ══
    await drillToCustom(page, { sport: "Baseball", year: "2024", manufacturer: "Topps", set: SET, variantType: "Insert", variant: "Base" });
    await expect(page.getByText("No cards in this checklist yet.")).toBeVisible();
    const csv = ["number,player,team", ...ROWS.map((r) => `${r.number},${r.name},${r.team}`)].join("\n");
    await usePastedChecklist(page, `${csv}\n`, ROWS.length, {
      // NEO-1109: the preview already names one player a row, the tags and the run off the name.
      beforeUse: async (dialog) => {
        const table = dialog.getByRole("table");
        for (const { number, name, run } of CLEAN) {
          // Heard: the run follows the name in words (an sr-only span; see the NEO-714 spec).
          const cell = new RegExp(`^${escapeRe(name)}${run ? ` ?, print run ${run}` : ""}$`);
          await expect(table.getByRole("cell", { name: cell }), `#${number}'s Players cell is one clean name`).toBeVisible();
        }
        await expectAccessible(page, { within: dialog, label: "Official checklist preview, tags after commas off the names" });
      },
    });
    await syncChecklistButton(page).click();
    const saved = page.getByText(/^Saved 8 cards\./).first();
    // Our own commit, no marketplace: the standard 7 s. The cards are saved before the walk
    // opens (NEO-645); "AS Roma" is no team NB knows, so #3 needs a person and the walk opens.
    expect(await settleWalkAfterCommit(page, saved, { opens: true }), "card #3's team needs a person").toBe(true);

    // ══ THE WALK, #6 to #8: each asks about ONE player, by the clean name (NEO-1109) ══
    // Every row the tile has, whatever it is named: a tag read as a person would be a second one.
    const playerRows = tidyTile(page, "Player").getByRole("group", { name: /^Player / });
    for (const { number, name } of CLEAN) {
      await skipUntil(page, tidyTile(page, "Player").getByRole("group", { name: `Player ${name}`, exact: true }));
      await expect(
        tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${number}, ${escapeRe(name)}(,|$)`) }),
        `the open card is #${number}`,
      ).toBeVisible();
      await expect(playerRows, `#${number} names one player and no tag`).toHaveCount(1);
      if (number === "6") {
        await expectAccessible(page, { within: tidyWalk(page), label: "Tidy Up walk, a card whose SP and VAR came off its name" });
      }
    }
    await saveForLater(page);

    // ══ #1: the name cell's LL is born pressed; Regenerate names it in the description ══
    let drawer = await openCardDrawer(page, "1");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true }), "the LL came out of the name").toHaveValue("Team Leaders");
    await expect(chip(drawer, "LL"), "#1 is born with the checklist's LL").toHaveAttribute("aria-pressed", "true");
    // Paired (R2): only the chip the row printed; no team and no player, so not a team card either.
    await expect(chip(drawer, "CL")).toHaveAttribute("aria-pressed", "false");
    await expect(chip(drawer, "TC")).toHaveAttribute("aria-pressed", "false");
    await drawer.getByRole("button", { name: "Regenerate card title", exact: true, disabled: false }).click();
    await expect(cardDescription(drawer), "the description says the chip's long form").toHaveValue(/^League Leaders \(LL\)\.$/m);
    await expect(cardDescription(drawer)).not.toHaveValue(/^Checklist \(CL\)\.$/m);
    await expect(cardTitle(drawer), "the chip closes the title").toHaveValue(/^2024 Topps .* Team Leaders #1 Baseball LL$/);
    await expectAccessible(page, { within: drawer, label: "Card drawer, a card born with the checklist's LL chip, description rebuilt" });
    await closeCardDrawer(drawer);

    // ══ #2: the same for CL ══
    drawer = await openCardDrawer(page, "2");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue("Checklist 1-10");
    await expect(chip(drawer, "CL"), "#2 is born with the checklist's CL").toHaveAttribute("aria-pressed", "true");
    await expect(chip(drawer, "LL")).toHaveAttribute("aria-pressed", "false");
    await closeCardDrawer(drawer);

    // ══ #3: "AS Roma" in the team cell claims nothing ══
    drawer = await openCardDrawer(page, "3");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue("Gunnar Henderson");
    await expect(chip(drawer, "AS"), "a team cell's AS is a club, not an All-Star").toHaveAttribute("aria-pressed", "false");
    await expect(chip(drawer, "LL")).toHaveAttribute("aria-pressed", "false");
    // expectAccessible runs axe in light AND dark, ending dark (GUIDE "Accessibility checks").
    await expectAccessible(page, { within: drawer, label: "Card drawer, a player card whose team cell's AS claims no chip" });
    await closeCardDrawer(drawer);

    // ══ #4: the closing run of tags is off the name and on the card (NEO-915) ══
    drawer = await openCardDrawer(page, "4");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true }), "the whole run came off the name").toHaveValue(STAFF);
    for (const tag of ["HC", "TA"]) {
      await expect(cardTagPill(drawer, tag), `#4 carries ${tag}`).toHaveText(`${tag} (dropped from listings)`);
    }
    await expect(chip(drawer, "MGR"), "#4 is born with the checklist's MGR").toHaveAttribute("aria-pressed", "true");
    await expect(cardTagPill(drawer, "MGR"), "MGR is the chip, not a tag beside it").toHaveCount(0);
    await expect(cardTitle(drawer)).toHaveValue(new RegExp(`\\b${STAFF}\\b`));
    await expect(cardTitle(drawer), "a starting tag is left out of the title").not.toHaveValue(/\b(HC|TA)\b/);
    // Paired (R2): the description is written and says the one claim that is a chip.
    await expect(cardDescription(drawer)).toHaveValue(/^Attribute: MGR\.$/m);
    await expect(cardDescription(drawer), "and out of the description").not.toHaveValue(/\b(HC|TA)\b/);
    await closeCardDrawer(drawer);

    // ══ #5: a row whose name is its own team is born TC (NEO-923) ══
    // The name cell reads as a person nobody has yet (a pending name), so the shape rule
    // (team, no player) says no; the name rule says the card is its team's.
    drawer = await openCardDrawer(page, "5");
    await expect(drawer.getByRole("textbox", { name: "Card name", exact: true })).toHaveValue(TEAM);
    await expect(chip(drawer, "TC"), "a card named after its team is born TC").toHaveAttribute("aria-pressed", "true");
    await expect(cardDescription(drawer), "the born description says it is a team card").toHaveValue(/^Team Card \(TC\)\.$/m);
    // Paired (R2): not a stadium.
    await expect(cardTagPill(drawer, "STAD")).toHaveCount(0);
    await expect(cardTitle(drawer), "the stored title, written at birth, closes with TC").toHaveValue(
      new RegExp(`\\b${TEAM} #5\\b.* TC$`),
    );
    await expectAccessible(page, { within: drawer, label: "Card drawer, a team-named card born TC from a checklist row" });
    await closeCardDrawer(drawer);

    // ══ #6 to #8: tags anywhere, a run before a comma, and a name that starts with a tag (NEO-1109) ══
    // SP, VAR and ERR are Card attributes: toggles, pressed when the stored card holds the letters.
    const cardChip = (code: string) =>
      drawer.getByRole("group", { name: "Card attributes", exact: true }).getByRole("button", { name: `Toggle ${code}`, exact: true });
    for (const { number, name, on, off, run } of CLEAN) {
      drawer = await openCardDrawer(page, number);
      await expect(drawer.getByRole("textbox", { name: "Card name", exact: true }), `#${number}'s name is the person's alone`).toHaveValue(name);
      for (const code of on) await expect(cardChip(code), `#${number} is born with ${code}`).toHaveAttribute("aria-pressed", "true");
      for (const code of off) await expect(cardChip(code), `#${number} printed no ${code}`).toHaveAttribute("aria-pressed", "false");
      await expect(drawer.getByRole("spinbutton", { name: "Print run (not numbered)", exact: true })).toHaveValue(run);
      // Never a serial run ("/847").
      await expect(drawer.getByRole("spinbutton", { name: "Print run", exact: true })).toHaveValue("");
      await expect(cardTagPill(drawer, "CM"), "CM is the first name here, not a tag").toHaveCount(0);
      await expect(cardTitle(drawer)).toHaveValue(new RegExp(`(^| )${escapeRe(name)}( |$)`));
      if (number !== "8") {
        await expectAccessible(page, { within: drawer, label: `Card drawer, #${number} born with the tags its name printed` });
      }
      await closeCardDrawer(drawer);
    }

    // ══ TIDY: #3 names a catalogue player, so every card goes (the set and its Base stand) ══
    await page.getByRole("searchbox", { name: "Search cards" }).fill("");
    for (const row of ROWS) {
      await deleteCardButton(page, row.number).click();
      await confirmDeleteCardButton(page, row.number).click();
      await expect(editCardButton(page, row.number)).toHaveCount(0);
    }
  },
);
