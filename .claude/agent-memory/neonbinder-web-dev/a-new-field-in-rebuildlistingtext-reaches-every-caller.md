---
name: a-new-field-in-rebuildlistingtext-reaches-every-caller
description: Adding a derived field to rebuildListingText's patch also changes background jobs that call it (attributeTags retitle); they must delete the key to stay unchanged
metadata:
  type: project
---

`tidyListingText.rebuildListingText` fills a `patch` for the walk's writers AND for `attributeTags.retitleCardForTag`
(a bulk job that keeps only the text the generator owns). A new derived key (NEO-831 `stickerCaption`) lands in every
caller's patch; the bulk job needs `delete patch.<key>` or it rewrites hand edits and bumps `lastUpdated`.

Also: a pure generator that now makes a card pink (a caption over 20) turns `deriveCardAttention(...).level` from
"none" to "fix" in older fixtures that run the walk's rebuild with multi-player or alias names; filter that kind in the
stale assertion rather than weakening the fixture. A tracked `convex/_generated/api.d.ts` needs a hand-added entry for a
new module or `npm run typecheck` fails (codegen does not run offline).
