---
name: patterns-projecting-profile-fields-into-bearer-pages
description: Adding publicProfiles fields (name, photoUrl) to a bearer-token public query; what to check and what is already-public baseline
metadata:
  type: project
---

When a bearer-token public query (e.g. the buyer scan page) starts returning
fields from the seller's `publicProfiles` row:

- Baseline: `getPublicProfileByUsername` already returns every profile field
  except userId and shelf switches, unauthenticated. A field copied from there
  is not a new exposure; judge only the delta (new caller population, live
  re-send on every row patch, a new link between token and profile).
- `photoUrl` is an unvalidated, unbounded string at `upsertPublicProfile`
  (the editor falls back to a raw data: URL when blob upload is unconfigured).
  A scheme allowlist at the read (`https://` or `data:image/`) is right; SVG in
  `<img src>` is inert. A size cap belongs at the writer, not each reader.
- A seller-chosen https logo is a seller-run pixel on the buyer's page (IP,
  UA, open time). Check the route's Referrer-Policy so the token path never
  goes cross-origin; note `index.html` has its own meta referrer, which can
  override the vercel.json header once parsed.
- Forbidden-key lists in the guard test lose a key ("name") once a legit
  nested key shares it; the recipient leak stays pinned only if the seeded
  VALUE is in the forbidden-values list. Prefer an exact Object.keys pin on
  each nested object too, since timestamps seeded with one shared NOW cannot
  be told apart by value.
- Test seeds that create a profile: username derived from userId publishes a
  userId fragment and skips the by_username uniqueness check that
  getPublicProfileByUsername's `.unique()` relies on.

Related: [[patterns-testing-endpoint-gate]], [[patterns-public-function-auth-registry]]
