// NEO-978 (R1): a signed card (the AU chip on) that nobody has said is on card or
// sticker is held back from the marketplaces, and lists on the next sync once the
// type is picked. The flow is `ebay-over-80-title-fixture.ts`'s, with this file's
// hold, on the stand-in eBay (NEO-555: the worker's own fake seller):
//   1. A hand-made insert with one card for George Brett (a minted team that
//      plays in Major League Baseball gives it a league, NEO-569). In its drawer
//      AU is pressed: the format choices appear with neither picked, and the card
//      is closed like that. Its title fits eBay's 80, so nothing else holds it.
//   2. It goes in a box of its own with a price and a photo, eBay connected and
//      its setup finished.
//   3. Sync. Sync status reads the set's eBay line "0 listed, 1 error" and names
//      the card with the reason in a collector's words: "We don't know yet if
//      this is an on-card auto or a sticker auto, so it's held back. Once we set
//      it on our end, it goes up on the next sync.", and offers "Report to our
//      crew" (only the crew can pick a type). The signed-in user is reading their
//      own Sync status there, so that is the sentence they see although the test
//      account is an admin; Admin -> Sync Status, read next for the run's ledger
//      (no List the cards / Set prices / Go live step), says it read-only. Axe
//      runs on the error state, light and dark. The card's name opens its panel;
//      Back closes it.
//   4. In the set builder On card is picked in the card's drawer. Sync status then
//      queues the card with no Sync pressed.
//   5. The next Sync lists it: "Synced, 1 listed", no error, no card named.
//   6. They tidy up and Disconnect eBay (the afterEach does the same on a failure).
// One spec carries hold and listing: the hold is steps 1-4 of the same run (the
// over-80 pair is two only because the old sandbox refused every publish).
//
// What would turn this red: a drain that lists a signed card of unknown type
// ("Synced, 1 listed" at step 3); a hold that names another reason; AU guessing a
// type when it goes on; picking a type that does not queue the card, or a card
// still held once it has one.
//
// R7/R7a, waits, the fake seller: see `ebay-over-80-title-fixture.ts`. The set is
// this attempt's own, `agt<token>` (SET-REGISTRY.md); no real set is written. The
// steps are the same on desktop and mobile.
import { test, expect } from "../../support/fixtures";
import type { FlowEnv } from "../../support/env";
import { installHeldCardCleanup, runHeldCardFlow, type Hold, type HeldCardDrawer } from "./ebay-over-80-title-fixture";

/** The drawer's AU chip and the two format choices that show only while it is on. */
const autograph = ({ drawer }: HeldCardDrawer) => ({
  au: drawer
    .getByRole("group", { name: "Card attributes", exact: true })
    .getByRole("button", { name: "Toggle AU", exact: true }),
  onCard: drawer.getByRole("button", { name: "Value for Autographed: On card", exact: true }),
  sticker: drawer.getByRole("button", { name: "Value for Autographed: Sticker", exact: true }),
  saved: (text: string) => drawer.getByRole("status").getByText(text, { exact: true }),
});

/** AU on with no type: the words the screens say, how the card gets there, and the answer that ends it. */
function noAutographTypeHold(env: FlowEnv): Hold {
  return {
    set: `agt${env.ATTEMPT_TOKEN}`,
    // Nothing in it reads as an autograph: the signed fact is the chip's alone.
    insert: "Prairie Skies",
    team: `AGT${env.ATTEMPT_TOKEN}`,
    box: `Agt${env.ATTEMPT_TOKEN}`,
    sentence:
      "We don't know yet if this is an on-card auto or a sticker auto, so it's held back. Once we set it on our end, it goes up on the next sync.",
    adminSentence: "No autograph type on this card yet, so it's held back. Pick on card or sticker in the card's panel.",
    held: "for a signed card with no autograph type",
    fixed: "its autograph type was picked",
    makeHeld: async (card) => {
      const { au, onCard, sticker, saved } = autograph(card);
      // R2 precondition: an unsigned card whose title eBay takes, so the title never holds it.
      await expect(card.cardTitle).not.toHaveValue("");
      await expect(card.overCap).toHaveCount(0);
      await expect(au).toHaveAttribute("aria-pressed", "false");
      await expect(onCard).toHaveCount(0);
      await au.click();
      await expect(au).toHaveAttribute("aria-pressed", "true");
      await expect(saved("Saved Attributes. Autograph format choices added")).toBeVisible();
      await expect(onCard).toHaveAttribute("aria-pressed", "false");
      await expect(sticker).toHaveAttribute("aria-pressed", "false");
    },
    endHold: async (card) => {
      const { au, onCard, sticker, saved } = autograph(card);
      // Still signed with no type: the sync answered nothing on the card's behalf.
      await expect(au).toHaveAttribute("aria-pressed", "true");
      await expect(onCard).toHaveAttribute("aria-pressed", "false");
      await expect(sticker).toHaveAttribute("aria-pressed", "false");
      await onCard.click();
      await expect(onCard).toHaveAttribute("aria-pressed", "true");
      await expect(sticker).toHaveAttribute("aria-pressed", "false");
      await expect(saved("Saved Autographed")).toBeVisible();
    },
  };
}

installHeldCardCleanup();

test(
  "Inventory: a signed card with no autograph type is held back from eBay with its reason, and lists on the next sync once On card is picked in the set builder",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    await runHeldCardFlow({ page, signIn, env, isMobile, ebayFake }, "listed", noAutographTypeHold(env));
    // Whichever branch ran (eBay live or paused), the account ends on Profile with eBay NOT connected.
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible();
    await expect(page.getByText(/^Rockin' on eBay as /)).toBeHidden();
  },
);
