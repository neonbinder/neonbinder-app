---
name: patterns_second_press_throttle_on_a_per_attempt_set
description: Why a second Sync press within a minute still runs on a per-attempt set (first press never stamps the throttle), the one poll race that breaks it, and how a real noLeague eBay hold is staged
metadata:
  type: pattern
---

**Second press inside a minute.** `listingSync.syncOnePlatform` refuses a press
("<title> is already in the works") only when the set's sync record carries a
`resyncRequestedAt` under 60 s old and nothing new is queued. That stamp is
written only `if (record)`: a press on a set with no sync record yet never
stamps. So on a per-attempt set, press 1 (first run, makes the record) stamps
nothing and press 2 (any time later) re-queues every boxed line and runs. A
card edit that does not re-queue (a card league pick) is then picked up by
press 2. The one way round: the 15-minute sales poll drains the box write
before press 1, so press 1 finds a record and stamps the minute. Assert
`pressSync(...) === "ran"` with a message naming that mechanism, never a wait.

**Real noLeague hold on the fake eBay.** Card with a catalogue player and a
team minted by `createTeamInCardForm` (no league answered): the team has no
league, so the card has none (drawer "Card league" blank, helper "One of its
teams has no league. Pick one..."). Hold order in the drain is photo, then
noLeague, then required aspects, so the copy needs a photo. An admin pick in
the set-builder drawer's "Card league" ("Saved League") holds until the
card's teams change. A league change does NOT re-queue the card (only a title
change does).

**Thread Sync (NEO-720).** `/requests` thread's Sync button is
`Sync <request label>` (the brand-inclusive label the dashboard Report button
names), toasts on the Requests page's status line, and "See what's syncing"
sits under it: follow the run on Inventory Sync status at 7 s per step, then
goBack to the thread for "Listed" / "The reported card is listed.".

Related: [[listing-specs-race-the-sales-poll]], [[patterns_ebay_hold_spec_on_a_handmade_set]].
