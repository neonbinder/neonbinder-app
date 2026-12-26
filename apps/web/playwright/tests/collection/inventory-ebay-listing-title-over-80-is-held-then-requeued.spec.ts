// NEO-535 (R1): an eBay listing whose title is over 80 characters is never
// chopped. NeonBinder holds the card back whole, says why, and, once the title
// is shortened in the set builder, queues the card for the next sync by itself.
// The flow is `ebay-over-80-title-fixture.ts`'s steps 1-4, on the stand-in eBay
// (NEO-555: the worker's own fake seller):
//   1. A hand-made card whose title is stored at 99 characters (no cut the
//      generator makes brings it under 80), in a box, with a photo and a price,
//      eBay connected and its setup finished.
//   2. Sync. Sync status (NEO-759, by set) reads the set's eBay line "0 listed,
//      1 error" in pink: a title over the limit is an error only our crew can
//      fix (`titleTooLong`, reportable). Under it the card, a button named
//      "#C1 George Brett" that opens the card's panel over the tab (`detail=`;
//      Back closes it, focus back on the button), the title's reason in a
//      collector's words: "Its title is over the 80-character limit for
//      listings, and we won't chop it. Once we shorten it on our end, it goes up
//      on the next sync.", and "Report to our crew". Admin -> Sync Status shows
//      the run itself: "0 listed, 1 skipped", the card held back, and a ledger
//      with no List the cards / Set prices / Go live step. That is the whole of
//      what can be seen of eBay (the app shows no eBay listing of its own), so
//      "nothing was listed, nothing chopped" is read from the count, the card
//      in error and the ledger together. Axe runs on the error state, light and
//      dark.
//   3. In the set builder they retype the title at 61 characters and save
//      (Enter). Sync status then lists the card under "Queued for the next
//      sync" with no Sync pressed: the save re-queued it (the set's line still
//      reads the last run's error). Axe runs there too.
//   4. They tidy up and Disconnect eBay (the afterEach does the same on a failure).
// That the card then LISTS on the next sync is the sibling
// `inventory-ebay-listing-title-over-80-lists-once-shortened` (steps 1-6).
//
// What would turn this red: the drain cutting the title to 80 and listing it
// ("Synced, 1 listed" instead of "0 listed, 1 error", no card in error); a hold for
// another reason (a missing detail, no photo, eBay turning the card down); a
// shortened title that does not queue the card; a card still held after it fits.
//
// R7/R7a, waits, the fake seller and the fixture arithmetic: see
// `ebay-over-80-title-fixture.ts`. This spec writes no real set; its eBay writes
// land on the worker's own fake seller, so it runs in any shard and retries like
// any other spec (NEO-555 retired the shared-seller tag).
import { test, expect } from "../../support/fixtures";
import { installHeldCardCleanup, runOver80Flow } from "./ebay-over-80-title-fixture";

installHeldCardCleanup();

test(
  "Inventory: an eBay card whose title is over 80 characters is held back whole with its reason, never chopped, and is queued again when the title is shortened in the set builder",
  { tag: ["@collection"] },
  async ({ page, signIn, env, isMobile, ebayFake }) => {
    await runOver80Flow({ page, signIn, env, isMobile, ebayFake }, "requeued");
    // Whichever branch ran (eBay live or paused), the account ends on Profile with eBay NOT connected.
    await expect(page.getByRole("heading", { name: "Profile Settings" })).toBeVisible();
    await expect(page.getByText(/^Rockin' on eBay as /)).toBeHidden();
  },
);
