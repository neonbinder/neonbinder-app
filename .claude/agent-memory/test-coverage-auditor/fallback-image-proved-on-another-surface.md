---
name: fallback-image-proved-on-another-surface
description: A "show X else fallback" image feature with several read paths (in-app query, public projection, demo store, admin tool) is often proved live on only one; map each path to its own assert
metadata:
  type: feedback
---

When a PR adds a display fallback (own photo, else catalog/stock photo, else
drawn face), each surface usually reads it through a DIFFERENT path: the
signed-in app's per-card query + provider, the public page's server
projection, the logged-out demo store, and an admin tool's own hook. Specs
tend to prove the one surface with a distinct accessible name (the public
tile "Stock photo of ...") and say "the in-app face has no perceivable
difference" — that leaves the in-app query untested live.

**Why:** a green public-page assert says nothing about the in-app query or
the demo store; on NEO-381 four surfaces had no live proof and two reset/sweep
helpers the specs relied on had no unit test.

**How to apply:**
- List every read path in the diff (grep the new `source` field / type) and
  demand one live assert per path, in both projects.
- If the in-app face is indistinguishable, the fix is an accessible
  description on the face, then an assert; not a proof moved to another page.
- Check unit tests that mock the new hook to `undefined` everywhere (e.g. a
  face component's test mocking `useStockPhotos`): the precedence branch is
  then untested.
- Per-user test-reset drains and "keep this upload, a render still reads it"
  sweep exemptions are easy to leave untested; specs silently depend on them.

Related: [[websocket-faked-query-masks-transitions]], [[empty-state-belongs-on-the-isolated-account]].
