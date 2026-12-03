// ONE FEATURE (NEO-726): a duplicate player is merged into the player to keep
// from his panel's "Merge into…". The dialog picks the player to keep (each
// option told apart by its birth year), previews both rows side by side (who
// stays, what moves: his card, his stint, his alias; where they differ,
// which one wins), Escape changes nothing, and "Yes, merge" moves it all onto
// the kept player and says so, with the duplicate gone from the list.
//
// Fixtures (GUIDE "Fixtures come from the UI"): everything is made by hand in
// the worker's custom sport (`customSport(env)`: no lookup on create, so the
// spec re-runs on the same seed), every name carrying the attempt token. D, the
// duplicate, is born 2002, with a stint on Xtm<token> and an alias; ONE card is
// added through the add-card form with D as its player BEFORE P exists, so the
// form's picker has one answer. P has the same name and is born 2001 (the
// "Create anyway" route of admin-players-same-name-birth-year). The card sits in
// a per-attempt hand-made set (`pmg<token>`, SET-REGISTRY "Custom sets", R7a)
// and is deleted at the end (R7); players have no delete affordance, and both
// are this attempt's alone.
//
// Back (house rule): Players is a real navigation from the Set Builder;
// choosing a player replaces the URL by design (the merge's hand-over too), so
// Back leaves Player Management for the Set Builder.
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addCareerStint,
  createTeamInCareerEditor,
  emptyListAndPickSport,
  expectPlayersLoaded,
  playersCounter,
} from "../../support/players";
import { addCardViaForm, confirmDeleteCardButton, deleteCardButton, editCardButton } from "../../support/cards";
import { customSport, drillToCustom, drillToCustomSet, escapeRe, setBuilderReady } from "../../support/set-builder";

test(
  "Player Management — Merge into… folds a duplicate into the player to keep: the preview shows who stays and what moves, Escape changes nothing, and Yes, merge moves his card, stint and alias across and removes him",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const sport = customSport(env);
    // D (born 2002) and P (born 2001) share one name; the token alone filters to them.
    const token = `Mrg${T}`;
    const name = `Dee ${token}`;
    const alias = `Deedee ${token}`;
    const X = `Xtm${T}`;
    const set = `pmg${T}`;
    const cardNumber = "726";
    const cardName = `Mrgcard${T}`;

    const heading = page.getByRole("heading", { name, exact: true });
    const birthYear = page.getByRole("spinbutton", { name: "Birth year", exact: true });
    const stintOnX = page
      .getByRole("list", { name: "Career history" })
      .getByRole("listitem")
      .filter({ hasText: `${X} · 2020–2021` });
    const cardsOfHim = page.getByRole("list", { name: `Cards for ${name}` });
    // His rows read "<name> <sport> b. <year> ..."; the birth year tells them apart.
    const rowsOfHim = page
      .getByRole("main")
      .getByRole("button", { name: new RegExp(`^${escapeRe(name)}\\s*${escapeRe(sport)}`) });

    await signIn("/set-selector");
    await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });
    // The worker's custom sport, so the Players sport picker offers it.
    await drillToCustom(page, { sport });
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);

    // ── Fixture D: born 2002, a stint on X, an alias ──
    const addForm = async (year: string) => {
      await emptyListAndPickSport(page, sport);
      await page.getByRole("button", { name: "Add player" }).click();
      await expect(page.getByRole("heading", { name: "Add a player" })).toBeVisible();
      await page.getByRole("textbox", { name: "New player name" }).fill(name);
      await page.getByLabel(/^Birth year \(optional\)/).fill(year);
    };
    await addForm("2002");
    await page.getByRole("button", { name: `Create player ${name}`, exact: true }).click();
    await expect(heading).toBeVisible();
    await expect(page.getByText(`Added ${name}`)).toBeVisible();
    await expect(birthYear).toHaveValue("2002");
    await createTeamInCareerEditor(page, { search: X });
    await addCareerStint(page, { search: X, full: X, from: "2020", to: "2021" });
    await page.getByRole("textbox", { name: "Aliases", exact: true }).fill(alias);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(`Saved ${name}.`)).toBeVisible();

    // ── Fixture card: D on one card, picked while he is the only player of that name ──
    await drillToCustomSet(page, env, { set, variantType: "Insert", variant: "Base" });
    await addCardViaForm(page, {
      cardNumber,
      playerName: name,
      cardName,
      beforeSubmit: async () => {
        await page.getByRole("button", { name: "Add a player to the new card" }).click();
        await page.getByRole("textbox", { name: "Find a player for the new card" }).fill(name);
        const addHim = page.getByRole("option", { name: `Add ${name}` });
        await expect(addHim).toHaveCount(1);
        await addHim.click();
        await expect(page.getByRole("button", { name: `Remove player ${name}` })).toBeVisible();
        // A click on "Card name" (above the picker) closes the popover.
        await page.getByRole("textbox", { name: "Card name", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "Find a player for the new card" })).toBeHidden();
      },
    });

    // ── Fixture P: the same name, born 2001 ("Create anyway" with a year nobody carries) ──
    await page.getByRole("link", { name: "Players", exact: true }).click();
    await expectPlayersLoaded(page);
    await addForm("2001");
    await page.getByRole("button", { name: `Create player ${name} anyway`, exact: true }).click();
    await expect(heading).toBeVisible();
    await expect(page.getByText(`Added ${name}`)).toBeVisible();
    await expect(birthYear).toHaveValue("2001");

    // ── 1. Open D: two of him listed, D holds the card, the stint and the alias ──
    const filter = page.getByRole("textbox", { name: "Filter players" });
    await filter.fill(token);
    await expect(playersCounter(page, "2 matches")).toBeVisible();
    await expect(rowsOfHim).toHaveCount(2);
    await rowsOfHim.filter({ hasText: "b. 2002" }).click();
    await expect(heading).toBeVisible();
    await expect(birthYear).toHaveValue("2002");
    await expect(cardsOfHim.getByText(`#${cardNumber}`, { exact: true })).toBeVisible();
    await expect(stintOnX).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(alias);

    // ── 2. Merge into…: pick the player to keep; the options are told apart by birth year ──
    const mergeInto = page.getByRole("button", { name: "Merge into…", exact: true });
    const pickKeeper = async () => {
      await mergeInto.click();
      const pickDialog = page.getByRole("dialog", { name: `Merge ${name} into another player` });
      await expect(pickDialog).toBeVisible();
      const picker = pickDialog.getByRole("combobox", { name: "Player to keep" });
      await expect(picker).toBeFocused();
      await expect(pickDialog.getByPlaceholder("Search players…")).toBeVisible();
      await picker.fill(name);
      const options = page
        .getByRole("listbox", { name: "Player to keep suggestions" })
        .getByRole("option", { name: new RegExp(`^${escapeRe(name)}`) });
      // D himself is never offered: P is the one option of that name.
      await expect(options).toHaveCount(1);
      await expect(options).toContainText(`${sport} · b. 2001`);
      await options.click();
    };
    await pickKeeper();

    // ── 3. The preview: P keeps, D goes; what moves; which birth year wins ──
    const dialog = page.getByRole("dialog", { name: `Merge ${name} (b. 2002) into ${name} (b. 2001)?` });
    await expect(dialog).toBeVisible();
    // The title takes focus, so the question is what is read out first.
    await expect(dialog.getByRole("heading", { name: `Merge ${name} (b. 2002) into ${name} (b. 2001)?`, level: 2 })).toBeFocused();
    const preview = dialog.getByRole("group", { name: "Merge preview" });
    const kept = preview.getByRole("group", { name: `Kept player: ${name}` });
    const gone = preview.getByRole("group", { name: `Merged-away player: ${name}` });
    await expect(kept.getByText("Keeps", { exact: true })).toBeVisible();
    await expect(kept.getByText("Born: 2001", { exact: true })).toBeVisible();
    await expect(kept.getByText("0 cards", { exact: true })).toBeVisible();
    await expect(gone.getByText("Goes away", { exact: true })).toBeVisible();
    await expect(gone.getByText("Born: 2002", { exact: true })).toBeVisible();
    await expect(gone.getByText(`${X} · 2020–2021`, { exact: true })).toBeVisible();
    await expect(gone.getByText(`Also known as: ${alias}`, { exact: true })).toBeVisible();
    await expect(gone.getByText("1 card", { exact: true })).toBeVisible();
    const moves = [`1 card`, `Stint: ${X} · 2020–2021`, `Alias: ${alias}`];
    await expect(preview.getByRole("region", { name: "What moves" }).getByRole("listitem")).toHaveText(moves);
    await expect(preview.getByRole("region", { name: "Where they differ" }).getByRole("listitem")).toHaveText([
      "Birth year: 2001 (kept), 2002 (dropped)",
    ]);
    await expect(dialog.getByRole("button", { name: `Keep ${name}, b. 2002 instead`, exact: true })).toBeVisible();
    await expect(dialog.getByText(`${name} (b. 2002) is deleted once everything has moved. There is no undo.`)).toBeVisible();
    // Same name, same sport: nothing warns that these may be two different players.
    await expect(dialog.getByText(/Different (names|sports)/)).toHaveCount(0);
    const yesMerge = dialog.getByRole("button", { name: "Yes, merge", exact: true });
    await expect(yesMerge).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await expectAccessible(page, { within: dialog, label: "Player Management, merge preview" });

    // ── 4. Escape: nothing changes ──
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(mergeInto).toBeFocused();
    await expect(heading).toBeVisible();
    await expect(birthYear).toHaveValue("2002");
    await expect(rowsOfHim).toHaveCount(2);
    await expect(rowsOfHim.filter({ hasText: "b. 2002" })).toHaveCount(1);
    await expect(cardsOfHim.getByText(`#${cardNumber}`, { exact: true })).toBeVisible();
    await expect(stintOnX).toHaveCount(1);

    // ── 5. Reopen, pick P again, Yes, merge ──
    await pickKeeper();
    await expect(dialog).toBeVisible();
    await expect(preview.getByRole("region", { name: "What moves" }).getByRole("listitem")).toHaveText(moves);
    await yesMerge.click();

    // ── 6. The result: P's panel, with D's card, stint and alias; D is gone ──
    const merged = page.getByRole("status").filter({ hasText: `Merged into ${name} (b. 2001).` });
    await expect(merged).toBeVisible();
    await expect(merged).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(heading).toBeVisible();
    await expect(birthYear).toHaveValue("2001");
    await expect(cardsOfHim.getByText(`#${cardNumber}`, { exact: true })).toBeVisible();
    await expect(cardsOfHim.getByText(cardName, { exact: true })).toBeVisible();
    await expect(stintOnX).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Aliases", exact: true })).toHaveValue(alias);
    await expect(playersCounter(page, "1 match")).toBeVisible();
    await expect(rowsOfHim).toHaveCount(1);
    await expect(rowsOfHim.filter({ hasText: "b. 2001" })).toHaveCount(1);
    await expect(rowsOfHim.filter({ hasText: "b. 2002" })).toHaveCount(0);
    await expectAccessible(page, { label: "Player Management, kept player after a merge" });

    // Back leaves Player Management for the Set Builder (selection replaces the URL).
    await page.goBack();
    await expect(setBuilderReady(page)).toBeVisible();

    // ── Cleanup: delete this attempt's card ──
    await drillToCustomSet(page, env, { set, variantType: "Insert", variant: "Base" });
    await deleteCardButton(page, cardNumber).click();
    await expect(page.getByText("Confirm?")).toBeVisible();
    await confirmDeleteCardButton(page, cardNumber).click();
    await expect(editCardButton(page, cardNumber)).toBeHidden();
    await expect(page.getByRole("button", { name: "Open add card form" })).toBeVisible();
  },
);
