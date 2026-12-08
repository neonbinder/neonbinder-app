---
name: patterns-neo749-pasted-key-and-unsigned-webhook
description: Audit shape for a marketplace connected by a pasted API key (client_credentials, no refresh token) plus an unsigned, never-retried sale webhook used only as a hint; what held and the traps that recur
metadata:
  type: project
---

MySlabs (NEO-749) connects by ONE pasted key (base64 `client_id:client_secret`),
not a password or OAuth consent. Shape that held on audit:

- Browser service proves the key with one token call BEFORE storing; stores
  `{username: sha256(client_id), myslabsKey, token, expiresAt}`; returns only
  `{accountKey, expiresAt}` on connect and the bearer on refresh. Fixed API host
  (never env/request), `redirect: "error"`, fetch cause dropped, closed
  `error_class` set, log lines built from named fields only.
- The `Credentials` read narrowing in secrets-manager is field-by-field: a new
  secret field must be added there or the next read-merge-write erases it.
- Fake-mode guard on BOTH sides: Convex refuses to send a MySlabs call unless
  `/health` says `myslabsFake: true`; the service lets a fake key present only
  the fake's public pair (so a real key pasted on a fake-wired deployment is
  never posted to the fake).
- Unsigned webhook as a HINT: token shape regex before any DB read, owner by
  token index (`take(2)`, exactly one), body cap, read only event + slab id,
  slab must be one of THAT owner's link rows, per-link debounce, then a
  scheduled re-read with the owner's own token. A forged post can only make NB
  re-read a slab the marketplace itself describes.

Traps to check on any similar surface:

- **Replace key with a DIFFERENT account** overwrites the stored secret and the
  profile's account key with no account-switch check, orphaning the old
  account's live listings (NB no longer holds a key that can withdraw them).
  eBay's fix shape: refuse before the overwrite when the account differs and
  live/posting/pending links exist (pass the expected account to the service,
  or compare before calling it). Also clear stale links when a disconnect left
  live ones and a different account connects.
- **Account identity derived from a credential id** (sha256 of client id) is
  per-key, not per-seller: if the marketplace issues several keys per account,
  the one-owner guard and owner-agnostic SKUs (`<prefix>-<cardId>-<key>`) can
  collide across NB owners. Ask whether the marketplace allows multiple keys.
- `getUserProfile` returns `marketplaceAccountIds` wholesale, so every new
  account field reaches the client even when the UI never reads it.
- `publicFunctionAuthGuards.test.ts` is skipped again (see
  [[patterns-public-surface-prs-skip-the-guards-file-pins]]).

Related: [[patterns-neo415-ebay-oauth-and-deletion-webhook]],
[[patterns-neo555-fake-ebay-cutover]], [[patterns-testing-endpoint-gate]].

Delta-round shape that held (fix commit for the traps above):

- Account-switch fix mirrors eBay's `connectGuard`: an internal query sends
  `expectAccountKey` only while held (live/posting/pending) links exist; the
  service checks it after the key proof and before the store write, 409 body
  is `{error_class}` only; the record mutation re-checks in its own txn.
  Residual shared with eBay: connect does not stand the drain down (Disconnect
  does), so a row turning held between guard and record lands in the fallback,
  which discards the NEW session after the service already overwrote the old
  one. Recoverable by re-pasting the old key; parity, not a new hole.
- Post-Disconnect different-account connect purges kept rows in an action loop
  AFTER the record commits: a capped or thrown loop leaves stale rows the next
  connect will not see (`known` is set by then).
- Projecting `getUserProfile` field-by-field with a closed `returns` object is
  the fix for "wholesale profile object leaks every new account field".
- Owner part in a SKU (short hash of owner id) is a routing separator, not a
  secret; check every parse call site takes the owner part.

Second delta (drain hold during connect; resumable purge):

- Hold = clear `listingStartedAt` (returns the stamp), release = restore it
  only while no stamp and not dormant. Check every exit: pre-store exits
  release in a `finally` keyed on a `serviceStored` flag; post-store exits
  leave it held on purpose. A post-store exit whose discard FAILS (DELETE
  non-404 / network) leaves hasCredentials true + no stamp + not dormant:
  connected in the UI, listing silently off until the next good connect.
- Clearing the stamp also drops the row out of `pushesCounts`, so
  `sellerAccountHolder` stops counting it: the one-owner-per-account hold is
  released for the whole connect window (up to the 60 s stand-down wait plus
  the service round trip). Same shape as Disconnect; a note, not a hole
  (the racer needs the account's own key).
- A "resumable" purge that returns a failure after the service stored the
  session should discard it, or the key sits at rest while the UI says not
  connected. Widening `staleLinks` to `known === accountKey` is safe only
  because the drain binds `platformAccountId` before its first link write
  (`run.boundAccount` starts null each run): verify that ordering on any port.

Third delta (failed discard -> needsReauth with `markStored`):

- A re-auth flag used as a hold is only as durable as its clearers. Grep every
  `setSiteReauthState(..., needsReauth: false)` for the site: a token refresh
  that succeeds with the very key that should have been discarded clears it.
  Here it held because every refresher (drain, order poll) is gated on the
  listing stamp the connect hold cleared (`pushesCounts`), so only a
  user-initiated Disconnect (stale bearer) can clear it. Re-check if a
  non-stamp-gated token reader for the site is ever added.
- A `v.literal(true)` opt-in arg on a shared internal mutation is fine when the
  only caller hard-codes the site and passes the identity-derived owner.

Fourth delta (refresh keeps a held re-auth flag; pulled-lines = shipped):

- Closing the "re-check if a token reader clears the hold" note: a clearer can
  take an opt-in `keepWhileHeld` arg that re-reads the listing state in the
  same mutation and returns early while it is held. Verify the opt-in is the
  only new caller (grep the arg) and that a missing state row falls through
  to clear (nothing held, nothing to protect).
- When a platform reports no shipped state and NB derives one from its own
  marks (`pulledAt` on sale lines), the security question is only "who
  writes the mark": confirm the single public writer refuses any sale whose
  `ownerId` is not the caller before any patch, and that every reader of the
  derived state scans by the caller's own owner index. Empty-items = shipped
  only hides an order; it can't surface another owner's.
