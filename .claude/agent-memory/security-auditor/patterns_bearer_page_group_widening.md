---
name: patterns-bearer-page-group-widening
description: A public bearer-token page that folds sibling rows by a derived key (shared tracking number) widens what one token opens; check scoping, self-membership, cap and the key's uniqueness over time
metadata:
  type: project
---

When a public token page (e.g. the buyer track page) starts showing rows that share a derived key with the token's row, the token now opens every row in the group.

- Scope the sibling read by index eq on owner AND platform AND key, never by the key alone; require the token's own row to be among the results.
- Cap the read (take cap+1, fall back to the row alone above cap) so the page's reads stay bounded.
- The real question is the key's uniqueness promise: a tracking number is unique per buyer only if the platform enforces it, and carriers recycle numbers over years. Without a buyer field (NB stores none) a time window around the token row's order date is the cheap guard; adding one is a rule change, so it goes to Jason as a question.
- The key itself (a tracking number) must never be in a returns validator; grep the guard test for the field name.

**Why:** NEO-903 widened the order track token from one order to a same-tracking group; the scoping was right, the residual risk was recycled or mistyped numbers exposing another buyer's cards.
**How to apply:** any diff that makes a bearer token resolve more than the row it was minted for.

Follow-up (window as built): single-linkage clustering (consecutive gaps within the window) is symmetric when every member reads the same capped index set and the sort is deterministic, so every sticker sees the same group. Two residuals worth stating, neither a blocker: a chain can span (cap - 1) x window, and a later order on the same number can bridge two existing clusters, so a long-lived token opens more after it was printed. Partitioning greedily from the oldest with "within the window of the cluster's first order" closes both and stays symmetric. Counting the cap over the whole key, not the cluster, fails closed.
