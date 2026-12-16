# NEO-831 — backfill the sticker caption on existing cards

## What it does

Every catalog card now has a `stickerCaption`: the short line under the QR code
on a price sticker, generated like the listing title
(`stickerCaptionFor`, `convex/lib/stickerCaption.ts`). New cards are born with
one and every Tidy Up write rebuilds it. This backfill gives the cards built
before the field existed a caption too.

It is **fill-only**. A card with a caption keeps it (`unchanged`); a card with
none gets the generator's caption (`filled`). A card the generator has no piece
for at all is left alone (`empty`). It writes `stickerCaption` and nothing
else: never `lastUpdated`, the title or description, and nothing in the listing
outbox. A caption is never a retitle.

## Reading the dry run

`clean`, `blue` and `pink` count the captions the run fills (on a dry run,
would fill):

- **clean**: 15 characters or fewer.
- **blue**: 16 to 20 characters, or a number-and-name caption standing in because
  the rest didn't fit. A note on the Caption field only; the card is not in the
  Tidy Up walk.
- **pink**: over 20 characters. These join the Tidy Up walk once stored, hold
  parallel builds and count in BuildDialogs like any pink. **The pink count is
  how much walk volume the captions add**; read it before the apply.

`samples` shows up to five of the captions the run would write.

## Arming

Two arms (the NEO-214 pair): `"confirm":"BACKFILL"` on the call and
`ALLOW_STICKER_CAPTION_BACKFILL=1` on the deployment. Without both it is a dry
run that writes nothing. An armed call on an unarmed deployment is refused
(reported, not thrown). The page mutation re-checks both arms itself.

Internal functions: **no `--identity`**. Run from `apps/web`; production takes
`--prod`.

## Running it

    # 1. dry run
    npx convex run backfillStickerCaptions:run

    # 2. arm, apply, disarm
    npx convex env set ALLOW_STICKER_CAPTION_BACKFILL 1
    npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL"}'
    # a run stops after ~150 s with `continueCursor`; resume with
    npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'
    # a page that fails on the transaction read limit wrote nothing; re-run from
    # the last cursor with fewer cards a page
    npx convex run backfillStickerCaptions:run '{"confirm":"BACKFILL","cursor":"<continueCursor>","numItems":50}'
    npx convex env remove ALLOW_STICKER_CAPTION_BACKFILL

    # 3. verify: the dry run reports filled 0
    npx convex run backfillStickerCaptions:run

Idempotent: a second run fills nothing.
