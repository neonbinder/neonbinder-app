# NEO-1075 — take "NNO" out of saved listing titles

## What it does

A listing title no longer says "NNO" for a card with no number. This backfill
repairs the titles saved before that. It changes only cards with no number
(blank or "NNO") whose stored title says NNO, or whose stored "cut short" facts
were made by counting "#NNO" as a piece that did not fit.

It does that job only. A title that says NNO loses those words and keeps every
other one. NEO-1099 changed the title rules (cut order, initials and more), so
the pass builds with the rules as they read before it: no NEO-1099 rule reaches
a saved title through this pass.

| Kind | Card | What is written |
|---|---|---|
| `rebuilt` | the title is what the builder wrote just before this change, and rebuilding it only takes the word out | the title without NNO, and fresh cut facts |
| `rebuiltOlderRule` | the same, for the builder's own title under an earlier rule | the title without NNO, and fresh cut facts |
| `wordRemoved` | any other title that says NNO (typed, an id no longer resolves, or a rebuild would change other words too) | the same title without the NNO words; its cut facts stay |
| `rebuiltNoWord` | the builder's own title that never said NNO, with cut facts that counted the number | the rebuilt title and its cut facts. There is no word to take out, so this is the one kind that may change other words |
| `flagOnly` | the title is already what the rebuild writes | the cut facts only; nothing is queued |

A `rebuiltNoWord` card is left alone, and not listed, when a copy lists under
its own title and the rebuilt title would take it over eBay's 80 with its Title
add-on or lose its serial number.

A title that only today's rules write (written since NEO-1099) is judged by
today's rules. A rebuild never brings back a "cut short" flag an operator had
cleared.

Skipped and counted, never written:

- `skippedBlank`: the result would be blank.
- `skippedTooManyCopies`: the card has more than 100 copies.
- `skippedNumbered`: the card has a number now but its title still says NNO.

Number, description, caption and `lastUpdated` are never written.

A changed title is queued for eBay for the owners who list the card, like any
other retitle. MySlabs has no retitle queue: a live slab takes the new title on
the next MySlabs run that reaches its variant, whatever queued it, not only a
Sync press.

## Before you start

- Run the dry run right after the merge. A dry run or an approved list made
  before NEO-1099 was deployed is stale: make it again.
- Until the live rows are approved, hold these on sets that have live NNO cards:
  tag edits, set-name edits, Tidy Up saves, an admin's agent answering set
  questions, and Update Cards. Each can rebuild a generated title with today's
  rules, NEO-1099's included, so a live listing would change with no approved
  row.
- Arm the pass for cards that are not live only when no eBay sync is running and
  nothing is queued. A listing going up at that moment has no link yet, so its
  card reads as not live.

## Arming

Two arms: `"confirm":"BACKFILL"` on the call and
`ALLOW_NO_NUMBER_TITLES_BACKFILL=1` on the deployment. Without both, a call
writes nothing. An armed call on an unarmed deployment is refused (reported,
not thrown). Each mutation re-checks both arms itself.

Internal functions: **no `--identity`**. Run from `apps/web`.

**Unset `CONVEX_DEPLOY_KEY` first, in the shell and in `apps/web/.env.local`.**
A deploy key picks the deployment the CLI talks to and overrides `--prod`.

    unset CONVEX_DEPLOY_KEY CONVEX_DEPLOYMENT_TOKEN
    grep -cE '^CONVEX_(DEPLOY_KEY|DEPLOYMENT_TOKEN)=' .env.local   # prints 0 when clear

**Keep the reports private.** They carry owners' Title add-on words and serial
numbers. Write them outside the checkout, paste only the counts anywhere others
read, and delete them when you are done (step 6).

## 1. Dry run

    mkdir -m 700 ~/neo1075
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
    # every card whose title may change by more than the NNO words
    jq -s '[.[].rows[] | select(.kind == "rebuiltNoWord")]' ~/neo1075/dry-*.json

- `rows` holds every live card, every `wordRemoved`, `rebuiltOlderRule` and
  `rebuiltNoWord` card, and up to 10 others a call as samples.
- `before` / `after` are the card's title. `copies` shows the title of each
  copy that lists on its own, before and after.
- `live` names the platforms with a listing up (a draft or a posting one
  included): any link filed under the card, whether or not anyone holds a copy,
  and a distinct copy's own eBay link, which stays filed under the old card for
  a while after Change version.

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

If a call errors, send the same rows again, fewer than 25 at a time (make the `100` in
the `jq` smaller). A call that failed part way reports the totals for the rows
it got through; sending those again counts them as `alreadyDone`.

## 4. Apply everything that is not live

    npx convex run --prod backfillNoNumberTitles:run '{"confirm":"BACKFILL"}'
    # while "isDone": false
    npx convex run --prod backfillNoNumberTitles:run '{"confirm":"BACKFILL","cursor":"<continueCursor>"}'

It writes only cards with no listing up and counts the others in `skippedLive`.

**This pass can publish a new listing.** A card eBay was holding back only
because its title was over 80 characters has no listing up, so it is not live.
If the new title fits, the retitle queues it and the next drain publishes it.

## 5. Disarm and verify

    npx convex env remove --prod ALLOW_NO_NUMBER_TITLES_BACKFILL
    npx convex env get --prod ALLOW_NO_NUMBER_TITLES_BACKFILL
    npx convex run --prod backfillNoNumberTitles:run '{}'

The dry run reports 0 `rebuilt`, `rebuiltOlderRule`, `rebuiltNoWord`,
`wordRemoved` and `flagOnly`, apart from live cards that were not approved.
`skippedBlank`, `skippedTooManyCopies` and `skippedNumbered` stay until those
cards are fixed by hand.

Idempotent: a repaired card no longer matches.

## 6. Delete the reports

    rm -rf ~/neo1075
