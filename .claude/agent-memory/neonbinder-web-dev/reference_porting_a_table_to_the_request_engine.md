---
name: porting-a-table-to-the-request-engine
description: Patterns from moving syncReports/cardRequests readers onto the union `requests` table — status mapping, decide-on-closed, read vs write id resolution, test fixture shape
metadata:
  type: reference
---

- A legacy status that a reopen can disturb is derived, not stored: `added` if `resolution === "added"` (survives a reopen), else `waiting` while `state === "open"`, else `declined`. Keep that one helper (`statusOf`) in the kind module so queue, mine, caps and review agree.
- A decision on an already-closed request (decline then approve, or one the collector closed) cannot go through `closeRequest` (it refuses already-closed). Call `postMessage({event: "closed", resolution, body})` directly; open ones use `closeRequest`.
- Reads of a `privateCards.requestId` / `privateSets.requestId` must never throw (the collection screen hydrates them): resolve current id, else the legacy row's `migratedTo`, else null. Only writes use the refusing `resolveRequestId`.
- A kind module cannot import display copy from `app/` (no `@/` alias under the convex tsconfig): hand-copy into `lib/` with a keep-in-step comment and pin it with a test that imports the app file (a `.test.ts` under `lib/` can).
- A client-visible id arg that may still be a legacy id: `v.union(v.id("requests"), v.id("cardRequests"))` then `resolveRequestId`.
- Raw `ctx.db.insert("requests", ...)` in tests needs every common field (`openedAt`, `activityAt`, `messageCount`, both unread flags, `lastUpdated`); use a strictly increasing `openedAt` counter so "oldest first" is write order.
- A `crewClose` on a sync request sets `awaitingSync`; `postMessage` clears it on any reopen, so a re-report that reopens needs no extra patch.
