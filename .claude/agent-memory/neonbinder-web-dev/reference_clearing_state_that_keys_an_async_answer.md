---
name: reference-clearing-state-that-keys-an-async-answer
description: when a handler clears state (a cart, a stack) after an async answer lands, anything that answer or a live query keys on must be copied onto the holder first, or the late answer is dropped
metadata:
  type: reference
---

A buyer-stack page recorded a sale under `cartId`, then had to clear the stack and rotate the cart id so Back could not pay twice. The record's late answer and the receipt's live status query both matched on the stack's `cartId`, so rotating it silently dropped both.

Fix pattern: the receipt carries its own `cartId` (and the server's order code); the answer setter matches the receipt's key, and only a recorded answer (not a refusal) clears the live state, so a refused or failed answer still lets the buyer fix and retry.

Also: before `cat > x.test.tsx`, `ls` the folder. A co-located test file can already exist (a heredoc overwrote `app/s/[token]/page.test.tsx`; recovered from git). Append to an existing file instead.
