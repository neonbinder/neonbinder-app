---
name: request-thread-review-checks
description: Collector/dealer checks for any admin<->collector request/thread/ticket feature (NEO-720 consult) - clear conditions, fan-out notes, delete-vs-close, re-report after close, one inbox
metadata:
  type: project
---

Checks to run on any request/thread ("ticketing") plan or build:

- **Clear condition:** a dashboard row cleared by "sync ran after reply" must also check the reported cards actually listed; otherwise a sync that still holds cards clears the row and the dealer never notices. `listedCleanlySince` already computes this.
- **Fan-out notes:** a crew note sent to every reporter of a set must not name card numbers; each dealer reported different cards. The thread's own card panel carries the specifics.
- **Card rows:** a reported card is "#87 Player, parallel, reason", never a bare number (duplicate numbers, parallels).
- **Delete vs close:** a Withdraw that deletes the thread must not sit beside Close once the crew has answered; it wipes the crew's answer.
- **Re-report after close:** the Report button on a set with a recently closed report should land in that thread (reply reopens), not start a second history.
- **One inbox:** dealers expect one place for every crew conversation; splitting by kind across Collection/Inventory splits the unread count too. Future kinds (suggestions with no subject) need a home.
- **"Thanks!" reopens:** reply-reopens means courtesy replies ping the crew; acceptable, but crew re-close must be one click.

**Why:** NEO-720 consult (2026-12-02); dealers process hundreds of cards, so a missed "still held back" or a lost answer costs listings.
**How to apply:** any plan touching requests, sync reports, crew desk or notifications. Related: [[pull-sheet-dealer-checks]].
