# NEO-831 — backfill the sticker caption on existing cards

## What it does

Every catalog card now has a `stickerCaption`: the short line under the QR code
on a price sticker, generated like the listing title
(`stickerCaptionFor`, `convex/lib/stickerCaption.ts`). New cards are born with
one and every Tidy Up write rebuilds it. This backfill gives the cards built
before the field existed a caption too.

NEO-1056 changed the drop order (the last name now goes first, then the variant
levels, then the card number) and then puts dropped pieces back where they fit
(the year and set up to 15 characters and only when the number keeps its "#",
the rest up to 20). The serial number always stays: a card number too long to
sit beside it is left out, and the year and set do not take its place. A card
number too long to fit 20 characters on its own is left out too, print run or
not, when at least two of the other pieces (the year and set aside) then fit;
otherwise the caption stays pink. So the
same backfill also rebuilds the stored captions the old order made. Each card is one of:

- `filled`: it had no caption and gets the generator's;
- `current`: it already holds the generator's caption;
- `rebuilt`: it held exactly the old order's caption, or either order's caption
  for the card without its print run (a run typed in the card drawer does not
  rebuild the stored caption), and gets today's;
- `kept`: it holds anything else, so it is left alone. That is a typed caption,
  or a generated one that no longer matches either order (the card or the
  caption words changed since it was written, or an earlier generator wrote it);
- `empty`: it had no caption and the generator has no piece for it.

It writes `stickerCaption` and nothing else: never `lastUpdated`, the title or
description, a dealer's own caption, or the listing outbox. A caption is never a
retitle.

## Reading the dry run

`clean`, `blue` and `pink` count the captions the run writes, `filled` and
`rebuilt` (on a dry run, would write):

- **clean**: 15 characters or fewer.
- **blue**: 16 to 20 characters, or a shorter caption (number and name, say)
  standing in because the full one didn't fit. A note on the Caption field only; the card is not in the
  Tidy Up walk.
- **pink**: over 20 characters. These join the Tidy Up walk once stored, hold
  parallel builds and count in BuildDialogs like any pink. **The pink count is
  how many of the written captions are on that walk**; read it before the apply.

`samples` shows up to five of the captions the run would write, with
`oldCaption` beside each one it would replace.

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

    # 3. verify: the dry run reports filled 0 and rebuilt 0
    npx convex run backfillStickerCaptions:run

Idempotent: a second run fills and rebuilds nothing.
