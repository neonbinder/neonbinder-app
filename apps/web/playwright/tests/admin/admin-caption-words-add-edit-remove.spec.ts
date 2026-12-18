// R1, NEO-856: Admin -> Caption Words is where the words that shorten a sticker caption are kept:
// abbreviations, player short names and droppable words are each added, edited and removed there,
// and a word the rules refuse says why and changes nothing.
//   1. The admin hub's tile opens the screen, with the "Caption Words" tab current; Back returns to
//      the hub. The tab opens it from another admin screen.
//   2. Abbreviations: a blank name, a 16-character short text and a name already in the list are
//      refused, each in its own words under the fields, which keep what was typed. Two are added.
//      One is edited: 16 characters refused in the row, Escape puts the old text back, then a good
//      one saves on Enter.
//   3. Player Short Names: adding with nobody picked says "Pick a player first." and goes to the
//      search; a player is picked, a blank short name refused, then added and edited.
//   4. Droppable Words: two words are refused; one is added and renamed.
//   5. Each is removed. Removing the first of two neighbours puts focus on the one that takes its place.
//
// R2: each refusal is read from the alert AND from the field it describes; "nothing changed" is the
// row still reading its old text. axe (light and dark) on the screen on arrival, on a refused Add
// form, an open row, a refused row, the missing-player refusal and the three lists filled.
//
// PARALLEL SAFETY (SET-REGISTRY.md "Caption words"): the table is global, so every name here holds
// the attempt token, no list is ever said to be empty (arrival is whatever it is: empty in CI
// unless another worker's words are in it), and the rows go in a finally. The two abbreviations
// share the prefix `Aa<token>`, so nothing sorts between them and nothing another spec adds sorts
// before them: the focus step needs both.
// FIXTURE: one player, `Aab Aq<token>`, made by hand in the worker's custom sport (no lookup). He
// stands (players have no delete).
//
// NOT PROVED HERE (unit tests are the proof): the empty-list sentences and focus going to the Add
// field when a list empties, the 200-row cap, the other refusals (60-character name, a short text
// no shorter, hidden characters, a word or player that has gone), namesakes told apart
// (components/admin/CaptionWordManagement.test.tsx, convex/captionWords.test.ts).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addAbbreviation,
  addDroppableWord,
  captionRefusal,
  captionRow,
  captionSection,
  openCaptionWordsTab,
  pickCaptionPlayer,
  withCaptionWordCleanup,
} from "../../support/caption-words";
import { addPlayerByHand, expectPlayersLoaded } from "../../support/players";
import { customSport, drillToCustom } from "../../support/set-builder";

const TOO_LONG = "The short text is at most 15 characters.";
/** One over the 15 a short text may hold. */
const SIXTEEN = "ABCDEFGHIJKLMNOP";

test(
  "Caption Words — abbreviations, player short names and droppable words are added, edited and removed, and a refused word says why (NEO-856)",
  { tag: ["@admin"] },
  async ({ page, signIn, env }) => {
    expect(SIXTEEN).toHaveLength(16);
    const T = env.ATTEMPT_TOKEN;
    const FIRST = `Aa${T} Crown`;
    const SECOND = `Aa${T} Tide`;
    const PLAYER = `Aab Aq${T}`;
    const WORD = `Aa${T}d`;
    const RENAMED = `Aa${T}e`;

    const tile = page.getByRole("link", { name: /abbreviations, player short names and droppable words/ });
    const tab = page
      .getByRole("navigation", { name: "Admin sections" })
      .getByRole("link", { name: "Caption Words", exact: true });
    const said = (text: string) => page.getByRole("status").filter({ hasText: text });

    await withCaptionWordCleanup(page, T, async () => {
      // ── 1. THE HUB'S TILE, BACK, AND THE TAB ──
      await signIn("/admin");
      await expect(tile).toBeVisible({ timeout: LAUNCH_GATE });
      await tile.click();
      await expect(tab).toHaveAttribute("aria-current", "page");
      const abbreviations = captionSection(page, "Abbreviations");
      const players = captionSection(page, "Player Short Names");
      const droppable = captionSection(page, "Droppable Words");
      await expect(abbreviations).toBeVisible();
      await expect(players).toBeVisible();
      await expect(droppable).toBeVisible();
      await expectAccessible(page, { label: "Caption Words on arrival" });
      await page.goBack();
      await expect(tile).toBeVisible();
      // The regions, not the heading: the hub's tile is headed "Caption Words" too.
      await expect(abbreviations).toBeHidden();

      // The player: made in the worker's custom sport, which the drill makes first.
      await drillToCustom(page, { sport: customSport(env) });
      await page.getByRole("link", { name: "Players", exact: true }).click();
      await expectPlayersLoaded(page);
      await addPlayerByHand(page, PLAYER, customSport(env));
      await openCaptionWordsTab(page);

      // ── 2. ABBREVIATIONS ──
      const word = abbreviations.getByRole("textbox", { name: "Word to shorten", exact: true });
      const short = abbreviations.getByRole("textbox", { name: "Shortened to", exact: true });
      const add = abbreviations.getByRole("button", { name: "Add abbreviation", exact: true });
      await add.click();
      await expect(captionRefusal(page, "Abbreviations", "The name can't be blank.")).toBeVisible();
      await expect(word).toHaveAccessibleDescription("The name can't be blank.");
      await expect(word, "a refused add goes back to its first field").toBeFocused();

      await word.fill(FIRST);
      await expect(captionRefusal(page, "Abbreviations", "The name can't be blank."), "typing clears the refusal").toHaveCount(0);
      await short.fill(SIXTEEN);
      await add.click();
      await expect(captionRefusal(page, "Abbreviations", TOO_LONG)).toBeVisible();
      await expect(short).toHaveAccessibleDescription(TOO_LONG);
      await expect(word, "what was typed is kept").toHaveValue(FIRST);
      await expect(short).toHaveValue(SIXTEEN);
      await expect(captionRow(page, "Abbreviations", FIRST)).toHaveCount(0);
      await expectAccessible(page, { within: abbreviations, label: "Abbreviations, a refused add" });

      await addAbbreviation(page, FIRST, "AC");
      await expect(said(`Added ${FIRST}.`)).toBeAttached();
      await expect(word).toHaveValue("");
      await expect(short).toHaveValue("");
      await expect(word, "ready for the next one").toBeFocused();

      const held = `There is already an abbreviation for "${FIRST}".`;
      await word.fill(FIRST);
      await short.fill("AD");
      await add.click();
      await expect(captionRefusal(page, "Abbreviations", held)).toBeVisible();
      await expect(captionRow(page, "Abbreviations", FIRST)).toHaveCount(1);
      await expect(captionRow(page, "Abbreviations", FIRST).getByText("AC", { exact: true })).toBeVisible();
      await addAbbreviation(page, SECOND, "AT");

      // Edit: refused in the row, put back by Escape, then saved by Enter.
      const editFirst = abbreviations.getByRole("button", { name: `Edit ${FIRST}`, exact: true });
      const rename = abbreviations.getByRole("textbox", { name: `Rename ${FIRST}`, exact: true });
      const shortForm = abbreviations.getByRole("textbox", { name: `Short form of ${FIRST}`, exact: true });
      await editFirst.click();
      await expect(rename).toBeFocused();
      await expect(rename).toHaveValue(FIRST);
      await expect(shortForm).toHaveValue("AC");
      await expectAccessible(page, { within: abbreviations, label: "Abbreviations, a row open for editing" });
      await shortForm.fill(SIXTEEN);
      await abbreviations.getByRole("button", { name: `Save ${FIRST}`, exact: true }).click();
      await expect(captionRefusal(page, "Abbreviations", TOO_LONG)).toBeVisible();
      await expect(shortForm).toHaveAccessibleDescription(TOO_LONG);
      await expect(shortForm).toHaveValue(SIXTEEN);
      await expectAccessible(page, { within: abbreviations, label: "Abbreviations, a refused edit" });
      await shortForm.press("Escape");
      await expect(captionRow(page, "Abbreviations", FIRST).getByText("AC", { exact: true })).toBeVisible();
      await expect(editFirst).toBeFocused();

      await editFirst.click();
      await shortForm.fill("ACR");
      await shortForm.press("Enter");
      await expect(captionRow(page, "Abbreviations", FIRST).getByText("ACR", { exact: true })).toBeVisible();
      await expect(said(`Saved ${FIRST}.`)).toBeAttached();
      await expect(editFirst).toBeFocused();

      // ── 3. PLAYER SHORT NAMES ──
      const find = players.getByRole("combobox", { name: "Find a player", exact: true });
      const addShort = players.getByRole("button", { name: "Add short name", exact: true });
      await addShort.click();
      await expect(captionRefusal(page, "Player Short Names", "Pick a player first.")).toBeVisible();
      await expect(find).toHaveAccessibleDescription(/Pick a player first\./);
      await expect(find).toBeFocused();
      await expectAccessible(page, { within: players, label: "Player Short Names, no player picked" });

      const nameFor = await pickCaptionPlayer(page, PLAYER);
      await expect(captionRefusal(page, "Player Short Names", "Pick a player first."), "a pick answers it").toHaveCount(0);
      await addShort.click();
      await expect(captionRefusal(page, "Player Short Names", "The short text can't be blank.")).toBeVisible();
      await expect(nameFor).toHaveAccessibleDescription("The short text can't be blank.");
      await nameFor.fill("AQ");
      await nameFor.press("Enter");
      await expect(captionRow(page, "Player Short Names", PLAYER).getByText("AQ", { exact: true })).toBeVisible();
      await expect(said(`Added short name for ${PLAYER}.`)).toBeAttached();
      await expect(find, "the search is back, empty").toHaveValue("");

      await players.getByRole("button", { name: `Edit ${PLAYER}`, exact: true }).click();
      const shortOf = players.getByRole("textbox", { name: `Short name of ${PLAYER}`, exact: true });
      await expect(shortOf).toHaveValue("AQ");
      await shortOf.fill("AQX");
      await players.getByRole("button", { name: `Save ${PLAYER}`, exact: true }).click();
      await expect(captionRow(page, "Player Short Names", PLAYER).getByText("AQX", { exact: true })).toBeVisible();

      // ── 4. DROPPABLE WORDS ──
      const oneWord = "A droppable word is one word, with no spaces.";
      const drop = droppable.getByRole("textbox", { name: "Word to drop", exact: true });
      await drop.fill(`${WORD} two`);
      await droppable.getByRole("button", { name: "Add droppable word", exact: true }).click();
      await expect(captionRefusal(page, "Droppable Words", oneWord)).toBeVisible();
      await expect(drop).toHaveAccessibleDescription(oneWord);
      await expect(captionRow(page, "Droppable Words", `droppable ${WORD} two`)).toHaveCount(0);
      await addDroppableWord(page, WORD);

      await droppable.getByRole("button", { name: `Edit droppable ${WORD}`, exact: true }).click();
      const renameWord = droppable.getByRole("textbox", { name: `Rename droppable ${WORD}`, exact: true });
      await renameWord.fill(RENAMED);
      await renameWord.press("Enter");
      await expect(captionRow(page, "Droppable Words", `droppable ${RENAMED}`)).toBeVisible();
      await expect(captionRow(page, "Droppable Words", `droppable ${WORD}`)).toHaveCount(0);
      await expectAccessible(page, { label: "Caption Words, all three lists filled" });

      // ── 5. REMOVE ──
      await abbreviations.getByRole("button", { name: `Remove ${FIRST}`, exact: true }).click();
      await expect(captionRow(page, "Abbreviations", FIRST)).toHaveCount(0);
      await expect(said(`Removed ${FIRST}.`)).toBeAttached();
      await expect(
        abbreviations.getByRole("button", { name: `Edit ${SECOND}`, exact: true }),
        "focus goes to the row that took the removed one's place",
      ).toBeFocused();
      await abbreviations.getByRole("button", { name: `Remove ${SECOND}`, exact: true }).click();
      await expect(said(`Removed ${SECOND}.`)).toBeAttached();
      await expect(captionRow(page, "Abbreviations", SECOND)).toHaveCount(0);
      await players.getByRole("button", { name: `Remove ${PLAYER}`, exact: true }).click();
      await expect(said(`Removed short name for ${PLAYER}.`)).toBeAttached();
      await expect(captionRow(page, "Player Short Names", PLAYER)).toHaveCount(0);
      await droppable.getByRole("button", { name: `Remove droppable ${RENAMED}`, exact: true }).click();
      await expect(said(`Removed ${RENAMED}.`)).toBeAttached();
      await expect(captionRow(page, "Droppable Words", `droppable ${RENAMED}`)).toHaveCount(0);
    });
  },
);
