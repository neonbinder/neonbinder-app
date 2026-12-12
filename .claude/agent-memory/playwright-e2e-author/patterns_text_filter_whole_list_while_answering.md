---
name: patterns-text-filter-whole-list-while-answering
description: A collection text filter (Inventory list, My Cards shelf) shows the whole list until its search answers, so "the card is listed" passes vacuously on a broken filter; how to make it bite
metadata:
  type: feedback
---

The collection's text filters (Inventory list "Filter these cards", My Cards
shelf "Filter these cards") keep the WHOLE list on screen while the filter's
search is still answering (a 300 ms debounce, then the query). With one owned
card, the whole list and the correct filtered list look identical, so
`expect(cardLine).toBeVisible()` right after `fill()` passes even when the
filter is broken (it would hide the card a moment later).

**Why:** NEO-794: the red-on-main proof for "an owned card past the catalog's
first 50 is still listed" would have been green on main through that window.

**How to apply:**
- Gate on the filter having answered before the positive assert: the tally
  (`role="status"` beside the title) reads "Searching…" while settling; wait for
  a count (`/^\d+ cards?$/`) first.
- To make an old catalog-page filter answer at once (so it cannot pass in the
  window), put the same catalog question on the page first: on My Cards, type
  the word into "Find a card" and wait for its status; the shelf's catalog search
  shares the subscription and answers immediately.
- Where nothing shares the question (Inventory list), re-assert the line after
  a slow step (the axe check) so the answer has landed.
- Best of all, own a second card the word does NOT match and assert it vanishes;
  every seeded collector set contains "chrome"/"topps", so pick the word to fit.

Hunt trays ("Hunt for one of your cards") don't have the window: they say
"Hunting…" and list nothing until both sides answer.
