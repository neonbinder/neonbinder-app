// R1, NEO-856: a word added on Catalog -> Caption Words, and a short caption name saved on a player's
// own record, shorten the sticker caption of every card made after them; a saved caption is left alone.
//   1. Before any word, one card is added by hand to each of two inserts, and the Tidy Up walk's
//      Caption tile reads (convex/lib/stickerCaption.ts; `Q<token>` is 8 to 13 characters):
//        `Q<token>` #512-AB `Pikeman`: the name doesn't fit 20 beside the insert and number, so it
//             goes first (NEO-1056), "Q<token> 512-AB" (15 to 20).
//        `Showstopper D<token>` #514, linked to `Bo Montgomeryshire<token>`: the insert and number
//             are over 20 and so are the number and his last name, so it is the number, and the year
//             comes back beside it, "2026 #514" (NEO-1056).
//   2. On Bo's record (Catalog -> Players), "Short caption name": 16 characters is refused in the
//      rule's own words under the field, which is marked invalid, keeps what was typed and takes
//      focus; typing clears the refusal, and nothing was stored. BoM saves ("Saved <name>.") and is
//      still there when the record is loaded again. Then, on Caption Words: `Q<token>` -> QX and
//      the droppable word `D<token>`.
//   3. Back to the set (the drill is in the URL), the twins of the first two:
//        `Showstopper D<token>` #515, the same player: "Showstopper #515 BoM" (20), his short name
//             because his last name is too long, and the insert back without the droppable word.
//        `Q<token>` #513-AB `Pikeman`: "QX #513-AB Pikeman" (18). The abbreviation comes BEFORE the
//             drops (Jason, 2026-12-18), so the name #512-AB lost stays.
//      And #514 and #512-AB still read exactly what they read in step 1 (Jason, 2026-12-18: saved
//      captions are left alone).
//   4. Beside #515, #516 whose card name is over 20: "Showstopper #516", without the droppable
//      word (the year and number before NEO-856's word).
//   5. Bo's field emptied and saved: the record, loaded again, has no short caption name.
//
// R2: the twins differ only in number and in being made after the words, so a new caption can only
// come from the words; every caption is matched whole. No card has a team, which is what puts each
// in the walk; the walk is only read (Skip, Save for later), because any answer there rebuilds that
// card's caption.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `cwc`): ONE hand-made set per attempt, `cwc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), no marketplace id beneath it.
// PARALLEL SAFETY (SET-REGISTRY.md "Caption words"): the table is global, so both words hold
// the attempt token and can shorten no other worker's caption. Bo is this attempt's own player, made
// on card #514. The rows, and his short name when the body did not clear it, go in a finally.
//
// NOT PROVED HERE (unit tests are the proof): plurals, longest name first, a level that only holds
// the word, the other fallbacks and their order (convex/lib/stickerCaption.test.ts); the other
// writers that read the table, such as a walk answer, a fetch and the parallel build
// (convex/lib/captionWordStore.test.ts, convex/cardRowCreate.test.ts, convex/saleStickers.test.ts);
// the short name's other refusals (convex/players.shortCaptionName.test.ts); a merge moving a short
// name (convex/playerMerge.test.ts).
import { test, expect, expectAccessible, LAUNCH_GATE } from "../../support/fixtures";
import {
  addAbbreviation,
  addDroppableWord,
  openCaptionWordsTab,
  openPlayerRecord,
  saveShortCaptionName,
  shortCaptionNameField,
  withCaptionWordCleanup,
} from "../../support/caption-words";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import { needsYouPill, openTidyWalk, saveForLater, skipCard, tidyTile, tidyUpName, tidyWalk } from "../../support/tidy-walk";

const TOO_LONG = "The short text is at most 15 characters.";
/** One over the 15 a short caption name may hold. */
const SIXTEEN = "ABCDEFGHIJKLMNOP";

test(
  "Caption Words — an added abbreviation and droppable word, and a player's short caption name, shorten a new card's sticker caption, and a saved caption stays as it was (NEO-856)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `cwc${T}`;
    const INSERT = `Q${T}`;
    const LONG_INSERT = `Showstopper D${T}`;
    const LONG_NAME = `Montgomeryshire${T}`;
    const PLAYER = `Bo ${LONG_NAME}`;
    // Why each caption below comes out as it does, whatever the token's length.
    expect(`${INSERT} 512-AB Pikeman`.length, "the name doesn't fit 20, so it is dropped").toBeGreaterThan(20);
    expect(`${INSERT} #512-AB`.length, "over 15 with the #, so the # goes").toBeGreaterThan(15);
    expect(`${INSERT} 512-AB`.length, "and what is left fits a sticker").toBeLessThanOrEqual(20);
    expect(LONG_NAME.length, "the last name fits beside nothing").toBeGreaterThan(20);
    expect(`${LONG_INSERT} 516`.length, "the insert fits only without its droppable word").toBeGreaterThan(20);

    const addPlayer = (option: string) => async () => {
      await page.getByRole("button", { name: "Add a player to the new card", exact: true }).click();
      const find = page.getByRole("textbox", { name: "Find a player for the new card", exact: true });
      await find.fill(PLAYER);
      await page.getByRole("option", { name: option, exact: true }).click();
      await expect(page.getByRole("button", { name: `Remove player ${PLAYER}`, exact: true })).toBeVisible();
      // The results hang over the form: leaving the picker closes them.
      await page.getByRole("textbox", { name: "Card name", exact: true }).click();
      await expect(find).toBeHidden();
    };
    /** Open the walk on `variant`, read each card's caption in turn, and leave without answering. */
    const expectCaptions = async (variant: string, cards: ReadonlyArray<[number: string, caption: string]>) => {
      await expect(needsYouPill(page)).toBeVisible();
      await openTidyWalk(page, { title: tidyUpName({ year: "2026", set: SET, variant }) });
      for (const [i, [number, caption]] of cards.entries()) {
        if (i > 0) await skipCard(page);
        await expect(tidyWalk(page).getByRole("img", { name: new RegExp(`^Card #${number}, `) })).toBeVisible();
        await expect(tidyTile(page, "Caption").getByText(caption, { exact: true }), `#${number}'s caption`).toBeVisible();
      }
      await saveForLater(page);
    };

    const body = async () => {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ── 1. TWO CARDS BEFORE THE WORDS ──
      await drillToCustomSet(page, env, { set: SET, variant: INSERT });
      await addCardViaForm(page, { cardNumber: "512-AB", playerName: "Pikeman" });
      const saved512 = `${INSERT} 512-AB`;
      await expectCaptions(INSERT, [["512-AB", saved512]]);
      await drillToCustomSet(page, env, { set: SET, variant: LONG_INSERT });
      await addCardViaForm(page, { cardNumber: "514", playerName: "", beforeSubmit: addPlayer(`Create player ${PLAYER}`) });
      await expectCaptions(LONG_INSERT, [["514", "2026 #514"]]);

      // ── 2. BO'S SHORT CAPTION NAME, ON HIS RECORD, AND THE WORDS ──
      const drill = page.url();
      const short = shortCaptionNameField(page);
      const refusal = page.getByText(TOO_LONG, { exact: true });
      await openPlayerRecord(page, PLAYER);
      await expect(short).toHaveValue("");
      await short.fill(SIXTEEN);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(refusal).toBeVisible();
      await expect(short).toHaveAccessibleDescription(TOO_LONG);
      await expect(short).toHaveAttribute("aria-invalid", "true");
      await expect(short, "the refused field takes focus").toBeFocused();
      await expect(short, "what was typed is kept").toHaveValue(SIXTEEN);
      await expectAccessible(page, { label: "Player panel, a refused short caption name" });
      await short.press("Backspace");
      await expect(short).toHaveValue(SIXTEEN.slice(0, -1));
      await expect(refusal, "typing clears the refusal").toHaveCount(0);
      await openPlayerRecord(page, PLAYER);
      await expect(short, "a refused save stores nothing").toHaveValue("");
      await saveShortCaptionName(page, PLAYER, "BoM");
      await openPlayerRecord(page, PLAYER);
      await expect(short, "still there on the record").toHaveValue("BoM");
      await expectAccessible(page, { label: "Player panel, short caption name saved" });

      await page.goto(drill);
      await expect(editCardButton(page, "514")).toBeVisible({ timeout: LAUNCH_GATE });
      await openCaptionWordsTab(page);
      await addAbbreviation(page, INSERT, "QX");
      await addDroppableWord(page, `D${T}`);

      // ── 3 + 4. THE TWINS, MADE AFTER: SHORTENED; THE FIRST TWO AS THEY WERE ──
      await page.goBack();
      await expect(editCardButton(page, "514"), "Back restores the drill").toBeVisible();
      await addCardViaForm(page, { cardNumber: "515", playerName: "", beforeSubmit: addPlayer(`Add ${PLAYER}`) });
      await addCardViaForm(page, { cardNumber: "516", playerName: LONG_NAME });
      await expectCaptions(LONG_INSERT, [
        ["514", "2026 #514"],
        ["515", "Showstopper #515 BoM"],
        ["516", "Showstopper #516"],
      ]);
      await drillToCustomSet(page, env, { set: SET, variant: INSERT });
      await addCardViaForm(page, { cardNumber: "513-AB", playerName: "Pikeman" });
      await expectCaptions(INSERT, [
        ["512-AB", saved512],
        ["513-AB", "QX #513-AB Pikeman"],
      ]);

      // ── 5. THE SHORT CAPTION NAME, CLEARED ──
      await openPlayerRecord(page, PLAYER);
      await expect(short).toHaveValue("BoM");
      await saveShortCaptionName(page, PLAYER, "");
      await openPlayerRecord(page, PLAYER);
      await expect(short, "an emptied field removes it").toHaveValue("");
    };
    await withCaptionWordCleanup(page, T, body, { player: PLAYER });
  },
);
