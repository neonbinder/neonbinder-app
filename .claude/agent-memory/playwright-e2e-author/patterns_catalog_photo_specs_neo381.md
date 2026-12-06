---
name: patterns-catalog-photo-specs-neo381
description: NEO-381 stock photo specs - face descriptions, playerless card names, crew desk unread-first, withdraw/close confirms on /requests
metadata:
  type: project
---

Handles and traps met extending the NEO-381 catalog photo specs (2026-12-05).

- **Card faces carry a description** ("Stock photo" / "Photo" / "Drawn card"), name unchanged. Use
  `getByRole("img", { name, description: /^Photo$/ })` with an ANCHORED regex: a plain string is a
  case-insensitive substring, so "Photo" also matches "Stock photo". Faces inside a button are not
  reachable as `img` (button children are presentational).
- **A playerless card's collector/public name omits its card name.** `cardLabel` uses players only, so a
  hand-added card whose "Card name" is `Sug<T>` reads "2024 cps<T> Base #1" on the drawer, its face, the
  public tile and the top loader. The REQUEST label (server `cardLabelOf`: players, else card name) does
  include it: queue rows, `/requests` rows, thread headings and the dashboard crew rows. Scope the
  collector/public side by the per-attempt set name plus `#<n>` with a not-alnum lookahead.
- **Dashboard "From collectors" is deployment-wide**: the 8 oldest open asks of every shard, unread
  first. A spec's own row is only reliably drawn when it is crew-unread: have the collector post a reply
  on that thread first (real user action), then assert the row and its "New message" tag.
- **/requests confirms**: a photo thread's close confirm is group "Close this request?" described "Close
  it? A reply won't reopen it." ("Keep it open" focused, focus returns to "Close request"). Withdraw is
  button "Withdraw photo suggestion" then group "Withdraw this photo suggestion?" ("Keep it" focused,
  focus returns to the ask; "Withdraw" deletes the request). After a withdraw the Thread region keeps a
  focused status "That request isn't here anymore." and the URL drops `request=`; on a phone the list
  stays hidden until "Back to requests".
- Admin review: "Stock photo now" still shows (with "Stock front now" link) after a DECLINE; only an
  approval hides it. PhotoReview focuses its heading on load, deep link from the dashboard included.

Related: [[patterns_responsive_duplicates_and_text_locators]], [[patterns_sr_only_counts_as_visible_and_caret_proof]].
