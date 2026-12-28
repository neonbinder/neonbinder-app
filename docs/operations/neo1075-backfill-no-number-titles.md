# NEO-1075 — take "NNO" out of saved listing titles

## What it does

A listing title no longer says "NNO" for a card with no number. This backfill
repairs the titles saved before that. It looks only at cards with no number
(blank or "NNO") whose stored title says NNO, or whose stored "cut short" facts
were made by counting "#NNO" as a piece that did not fit.

| Kind | Card | What is written |
|---|---|---|
| `rebuilt` | the title is the builder's own | today's title and its cut facts |
| `wordRemoved` | any other title that says NNO (typed, or an id no longer resolves) | the same title without the NNO words |
| `wordRemoved` + `forCopyTitle` | a copy lists under its own title with a Title add-on, and only the word-removed title keeps it within eBay's 80 | the same title without the NNO words |
| `flagOnly` | the title is already today's | the cut facts only; nothing is queued |

`forCopyTitle` cards are counted as `wordRemovedForCopyTitle`, not in
`wordRemoved`. A result that would be blank is skipped (`skippedBlank`), and so
is a card with more than 100 copies (`skippedTooManyCopies`). Number,
description, caption and `lastUpdated` are never written.

A changed title is queued for eBay for the owners who list the card, like any
other retitle. MySlabs has no retitle queue: a live slab takes the new title
when its set is next synced in full (a Sync press).

## Arming

Two arms: `"confirm":"BACKFILL"` on the call and
`ALLOW_NO_NUMBER_TITLES_BACKFILL=1` on the deployment. Without both, a call
writes nothing. An armed call on an unarmed deployment is refused (reported,
not thrown). Each mutation re-checks both arms itself.

Internal functions: **no `--identity`**. Run from `apps/web`.

**Unset `CONVEX_DEPLOY_KEY` first, in the shell and in `apps/web/.env.local`.**
A deploy key picks the deployment the CLI talks to and overrides `--prod`.

    unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT_TOKEN
    grep -nE '^CONVEX_(DEPLOY_KEY|DEPLOYMENT_TOKEN)=' .env.local   # prints nothing when clear

**Keep the reports private.** They carry owners' Title add-on words. Write them
outside the checkout and paste only the counts anywhere others read.

## 1. Dry run

    mkdir -p ~/neo1075
    npx convex run --prod backfillNoNumberTitles:run '{}' > ~/neo1075/dry-1.json
    # while the file says "isDone": false, pass its continueCursor on
    npx convex run --prod backfillNoNumberTitles:run '{"cursor":"<continueCursor>"}' > ~/neo1075/dry-2.json

A call stops after about 150 s or once it holds 500 rows; no row is dropped.
A page that fails on a transaction limit can be re-run from the last cursor
with fewer cards a page: `'{"cursor":"<continueCursor>","numItems":20}'`.

Read it:

    # total counts
    jq -s 'map(.counts) | reduce .[] as $c ({}; reduce ($c | keys[]) as $k (.; .[$k] += $c[$k]))' ~/neo1075/dry-*.json
    # every card that is live on eBay or MySlabs
    jq -s '[.[].rows[] | select(.live | length > 0)]' ~/neo1075/dry-*.json
    # every card that only has the word removed
    jq -s '[.[].rows[] | select(.kind == "wordRemoved")]' ~/neo1075/dry-*.json

- `rows` holds every live card, every `wordRemoved` card, and up to 10 others
  a call as samples.
- `before` / `after` are the card's title. `copies` shows the title of each
  copy that lists on its own, before and after.
- `live` names the platforms with a listing up (a draft or a posting one
  included), read for the owners who hold a copy of the card.

## 2. Arm

    npx convex env set --prod ALLOW_NO_NUMBER_TITLES_BACKFILL 1
    npx convex env get --prod ALLOW_NO_NUMBER_TITLES_BACKFILL

## 3. Apply the approved live cards

A live card is only ever written from a list of `{cardId, before, after}`.
Build it from the dry run, then delete any row that is not approved:

    jq -s '[.[].rows[] | select(.live | length > 0) | {cardId, before, after}]' ~/neo1075/dry-*.json > ~/neo1075/approved.json

Send it, at most 100 rows a call:

    jq -c 'range(0; length; 100) as $i | {confirm: "BACKFILL", rows: .[$i:$i+100]}' ~/neo1075/approved.json |
      while IFS= read -r args; do
        npx convex run --prod backfillNoNumberTitles:applyApproved "$args" < /dev/null
      done

Each card is planned again and written only when it still comes to the same
`before` and `after`. The rest are listed in `changedSince` with the title the
card has now and what it would get now: look at them and approve again.
`alreadyDone` counts rows a previous call wrote.

## 4. Apply everything that is not live

    npx convex run --prod backfillNoNumberTitles:run '{"confirm":"BACKFILL"}'
    # while "isDone": false
    npx convex run --prod backfillNoNumberTitles:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'

It writes only cards with no listing up and counts the others in `skippedLive`.

## 5. Disarm and verify

    npx convex env remove --prod ALLOW_NO_NUMBER_TITLES_BACKFILL
    npx convex env get --prod ALLOW_NO_NUMBER_TITLES_BACKFILL
    npx convex run --prod backfillNoNumberTitles:run '{}'

The dry run reports 0 `rebuilt`, `wordRemoved`, `wordRemovedForCopyTitle` and
`flagOnly`, apart from live cards that were not approved. `skippedBlank` and
`skippedTooManyCopies` stay until those cards are fixed by hand.

Idempotent: a repaired card no longer matches.
