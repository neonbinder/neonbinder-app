---
name: patterns-take-down-warning-specs
description: NEO-973 "Take this off eBay?" warning in the listing specs - proving a No, body text by accessible description, one-plant-per-assertion list, active-run cap after reds
metadata:
  type: project
---

`takeDownWarning(page, "eBay")` (support/collection.ts) gives the dialog, `cancel` and `yes`. Body via `toHaveAccessibleDescription`; focus via `toBeFocused` on Cancel.

- **Prove a No by the settled state, not by the photo.** Right after the dialog closes the photo is still on screen even when the write WAS sent, so `frontPhoto` visible passes on a wrong yes (a plant showed it). Read the photo box's status `toHaveText("")` first: it says "Removing the front photo…" while a write is out.
- **eBay holds for no photo are on Admin only** ("2 held back:", "1 listed, 1 taken to 0, 2 skipped"); the seller's tab says nothing of them (NEO-759).
- **A taken-down slab leaves the fake MySlabs** (no status row left): assert the list empty beside a sold slab that stays in history.
- **Plants:** drop `refuseTakeDown` / the minimum refusal, let the drain keep held SKUs, skip `deleteSlab`, skip `ended` links (restore). On eBay the last one needs a fresh seed: ended links outlive a pass on the same account.
- **Repeated reds hit "You've got too many runs going"** when the afterEach leaves an Add cards run open: the hook must wait for "Done adding photos" or the closed line before it branches.

**Why:** each cost a plant round. **How to apply:** any spec whose change can take a listing down. Related: [[patterns_marketplace_listing_spec_shape]], [[patterns_add_cards_run_start_caps]].

**Axe cannot measure a ConfirmDialog's description.** Its contrast comes back `incomplete` ("partially overlaps other elements"), never a violation, in light and dark, so a contrast plant on that line stays green. Plant on the title, which axe does measure.

**About a dozen plants of the eBay listing spec within an hour spend the account's Add cards runs** ("You've started a lot of runs just now."), and the next plain run reds at the photo drop. `e2e-run.mjs seed` clears it: reseed before the final unplanted runs.

**Prove "nothing was saved" with a silent-save plant**: in `writeWithTakeDown`, send the write with `takeDown` on a no and still throw `TakeDownDeclined`. The form looks untouched, so only the read-back assertions (chip still "on", old minimum after a reload, slab still up after a whole Sync) go red. A plant that just drops the refusal reds earlier, at the dialog.

**A sale nobody confirms** is easiest as an in-person sale: `printPriceStickers` from the line, `scanSticker` + Paid cash as the buyer, Confirm on Sales. It starts the drain itself, so press no Sync. One sticker stands for every raw copy of the card and asks the HIGHEST price, common price included: keep the common price under the copy's own.

**After any eBay plant red, the next run's baseline is wrong** ("Listed now" keeps "2 listed" after a disconnect; only a finished run moves it). Run plants with `PW_FAILURE_RESET=1`, after a `seed`.

**Leave a page only once its save has answered.** Cancel then `page.reload()` passed on a silent save: the reload dropped the write on its way. Wait for the button to read "Save settings" again (it says "Saving…" while busy), then reload.

**A long-lived Vite can keep serving a client plant after the tool restored the file** (seen 2026-12-25: `git diff` clean, `curl :<port>/lib/...ts` still planted, so the next plant and the next plain run were both contaminated). After a batch of client plants, `touch` the planted files and curl one of them for the planted text before any unplanted run.
