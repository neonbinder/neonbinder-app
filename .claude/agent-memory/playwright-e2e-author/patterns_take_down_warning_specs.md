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

## The Change version warning and the photo hand-off (thick-card spec)

- **A target card eBay can't list, by the UI:** make a card like the others, then its drawer's `Card league` → option "No league" (status "Cleared League"). A hand-made set under the real Baseball gives every card Major League Baseball, team or not, so leaving the team off is not enough. The Change version pick can stay on the SAME version ("offers only its other cards"), so no second variant and no second common price.
- **After the yes, the Sync line reads "2 listed, 1 error"**, never "Synced": a missing league is reportable. `listed(n)` does not match it.
- **A binder copy on Inventory:** the drawer's Add form there offers boxes only. Box two, then "Take off sale" one of them (default home Main). The lines then read "Raw, Excellent, in Main" / ", in <box>", and the last one left is plain "Raw, Excellent".
- **"The listing has an image" is proved by it being live:** the fake refuses an item with no picture (25717). The item read shows no photo.
- **"Escape closes only the warning" over Change version has three guards** (`onKeyDown={stop}`, the dialog refusing to close while its save is out, and focus being back inside it before its document listener runs), so removing one or two stays green. Prove the assertion with a plant that closes the dialog on that Escape at once: `close` made unconditional plus a click on its Cancel at `setTimeout(…, 0)`. At 50 ms or more the spec has already pressed the confirm again.
- **The failure hook disconnects eBay first, then removes copies:** with nothing listed, no removal can be asked about.

## Surfaces, and a BSC listing's borrowed photo (Future Stars BSC spec, `mns`)

- **The row's quantity field can hardly raise the warning.** A priced copy and a plain one are two records, so the field is read-only ("Split across more than one record"), and lowering a card's one record to 0 asks nothing (all its stock left sale). Use Remove or Take off sale in the drawer.
- **Two lines in the drawer:** nothing opens editing by itself; pick the line by its home ("Edit <card>, Raw, Excellent, in Main") or by its own price.
- **A silent save of a move keeps two lines** (the copy is now in Main, its price cleared), so the line count stays green: the assertion that goes red is the priced line's own.
- **BSC takes a card with no photo, so "2 listed" proves nothing about one.** Queue the card by the lender's photo alone once everything is at rest: the only change is the photo, so Admin's steps (Gathering, Upload photos, Send) and "2 listed, 1 updated" are the proof. A quantity of 0 drops the fake's listing and its photo, so it re-runs on the same seed.
- **Wait for "<box> is off the shelf." after `deleteOpenBox` before leaving My Boxes:** the delete puts My Boxes' URL back when it lands, and a shell link pressed before that is undone (you end on Inventory).
