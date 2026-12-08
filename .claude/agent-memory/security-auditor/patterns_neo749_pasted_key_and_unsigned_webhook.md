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
