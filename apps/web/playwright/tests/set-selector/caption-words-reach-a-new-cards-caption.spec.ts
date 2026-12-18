// R1, NEO-856: a word added on Admin -> Caption Words shortens the sticker caption of every card
// made after it, and a caption already saved is left alone.
//   1. Before any word, two cards are added by hand to the insert `Q<token>`, and the Tidy Up walk's
//      Caption tile reads (convex/lib/stickerCaption.ts; `Q<token>` is 8 to 13 characters):
//        #512 `Pike`: over 15 however it is said, so year, set and number are dropped and the last
//             two pieces stand, "Q<token> Pike" (13 to 18).
//        #514, linked to `Bo Montgomeryshire<token>`: his last name is over 20 with the insert or
//             with the number, so it is the insert and the number, "Q<token> #514".
//   2. On Caption Words: `Q<token>` -> QX, Bo's short name BoM, and the droppable word `D<token>`.
//   3. Back to the set (the drill is in the URL), two more cards, the twins of the first two:
//        #513 `Pike`: "QX #513 Pike" (12). The abbreviation comes BEFORE the drops (Jason,
//             2026-12-18), so the number #512 lost stays.
//        #515, the same player: "QX #515 BoM", his short name because his last name is too long.
//      And #512 and #514 still read exactly what they read in step 1 (Jason, 2026-12-18: saved
//      captions are left alone).
//   4. An insert `Showstopper D<token>`, over 20 with a number, and #516 whose card name is over 20
//      too: "Showstopper #516", without the droppable word (the number alone before NEO-856's word).
//
// R2: the twins differ only in number and in being made after the words, so a new caption can only
// come from the table; every caption is matched whole. No card has a team, which is what puts each
// in the walk; the walk is only read (Skip, Save for later), because any answer there rebuilds that
// card's caption.
//
// FIXTURE (R7a, SET-REGISTRY.md prefix `cwc`): ONE hand-made set per attempt, `cwc<token>`, under
// `E2E Test Sport <worker>` › 2026 › `Topps` (drillToCustomSet), no marketplace id beneath it.
// PARALLEL SAFETY (SET-REGISTRY.md "Caption words"): the table is global, so all three words hold
// the attempt token and can shorten no other worker's caption; the rows go in a finally.
//
// NOT PROVED HERE (unit tests are the proof): plurals, longest name first, a level that only holds
// the word, the other fallbacks and their order (convex/lib/stickerCaption.test.ts); the other
// writers that read the table, such as a walk answer, a fetch and the parallel build
// (convex/lib/captionWordStore.test.ts, convex/cardRowCreate.test.ts, convex/saleStickers.test.ts);
// a merge moving a short name (convex/playerMerge.test.ts).
import { test, expect, LAUNCH_GATE } from "../../support/fixtures";
import {
  addAbbreviation,
  addDroppableWord,
  addPlayerShortName,
  openCaptionWordsTab,
  withCaptionWordCleanup,
} from "../../support/caption-words";
import { addCardViaForm, editCardButton } from "../../support/cards";
import { drillToCustomSet, setBuilderReady } from "../../support/set-builder";
import { needsYouPill, openTidyWalk, saveForLater, skipCard, tidyTile, tidyUpName, tidyWalk } from "../../support/tidy-walk";

test(
  "Caption Words — an added abbreviation, player short name and droppable word shorten a new card's sticker caption, and a saved caption stays as it was (NEO-856)",
  { tag: ["@set-selector"] },
  async ({ page, signIn, env }) => {
    const T = env.ATTEMPT_TOKEN;
    const SET = `cwc${T}`;
    const INSERT = `Q${T}`;
    const LONG_INSERT = `Showstopper D${T}`;
    const LONG_NAME = `Montgomeryshire${T}`;
    const PLAYER = `Bo ${LONG_NAME}`;
    // Why each caption below comes out as it does, whatever the token's length.
    expect(`${INSERT} 512 Pike`.length, "over 15 with the number, so the number is dropped").toBeGreaterThan(15);
    expect(`${INSERT} Pike`.length, "and what is left fits a sticker").toBeLessThanOrEqual(20);
    expect(LONG_NAME.length, "the last name fits beside nothing").toBeGreaterThan(20);
    expect(`${INSERT} #514`.length).toBeLessThanOrEqual(20);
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

    await withCaptionWordCleanup(page, T, async () => {
      await signIn("/set-selector");
      await expect(setBuilderReady(page)).toBeVisible({ timeout: LAUNCH_GATE });

      // ── 1. TWO CARDS BEFORE THE WORDS ──
      await drillToCustomSet(page, env, { set: SET, variant: INSERT });
      await addCardViaForm(page, { cardNumber: "512", playerName: "Pike" });
      await addCardViaForm(page, { cardNumber: "514", playerName: "", beforeSubmit: addPlayer(`Create player ${PLAYER}`) });
      const saved512 = `${INSERT} Pike`;
      const saved514 = `${INSERT} #514`;
      await expectCaptions(INSERT, [["512", saved512], ["514", saved514]]);

      // ── 2. THE WORDS ──
      await openCaptionWordsTab(page);
      await addAbbreviation(page, INSERT, "QX");
      await addPlayerShortName(page, PLAYER, "BoM");
      await addDroppableWord(page, `D${T}`);

      // ── 3. THEIR TWINS, MADE AFTER: SHORTENED; THE FIRST TWO AS THEY WERE ──
      await page.goBack();
      await expect(editCardButton(page, "512"), "Back restores the drill").toBeVisible();
      await addCardViaForm(page, { cardNumber: "513", playerName: "Pike" });
      await addCardViaForm(page, { cardNumber: "515", playerName: "", beforeSubmit: addPlayer(`Add ${PLAYER}`) });
      await expectCaptions(INSERT, [
        ["512", saved512],
        ["513", "QX #513 Pike"],
        ["514", saved514],
        ["515", "QX #515 BoM"],
      ]);

      // ── 4. THE DROPPABLE WORD ──
      await drillToCustomSet(page, env, { set: SET, variant: LONG_INSERT });
      await addCardViaForm(page, { cardNumber: "516", playerName: LONG_NAME });
      await expectCaptions(LONG_INSERT, [["516", "Showstopper #516"]]);
    });
  },
);
