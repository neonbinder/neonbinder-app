---
name: hinted-server-call-after-production-call-pattern
description: Adding an expensive hinted server action beside a production mutation in a walk hook - order, allow-list, trailing mutation, in-flight claims
metadata:
  type: reference
---

When a feature adds an expensive, hint-gated action (a set scan) next to a production link mutation:

- Production call first, unchanged; the action only for names that call left waiting. Send an allow-list of names per card (not a deny-list `skip`): a name re-opened with Edit after the send is then out of reach. Build any `skip` at the moment each call is sent, including later rounds of a loop.
- An action resolves before the client has the writes, a mutation after. After an action that reports `wrote: true`, send the production mutation once more (fresh skip) before releasing the hold; skip it when `wrote` is false. Return `wrote` from the action; a page loop that fails after a committed page must return the earlier pages' notes, not throw.
- Two callers (the open card's hook and the bulk pass) can fire the same scan at once. Claim `cardId|nameKey` in the memory object before sending, give the claim back on settle; whoever claims second sends nothing. Remember nothing about a declined name, because a partial page failure looks like a decline; bound repeats by one ask per open and skip names the leaf links to two or more players.
- Release the cards with no hint before the scan and queue their lookups first; only hinted cards wait for it.
