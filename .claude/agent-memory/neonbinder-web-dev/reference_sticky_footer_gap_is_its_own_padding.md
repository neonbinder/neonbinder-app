---
name: sticky-footer-gap-is-its-own-padding
description: A sticky footer inside an overflow-clip card that must float N px off the viewport bottom with page colour beneath - use bottom-0 + pb-N + -mb-N + page bg on the slot, not bottom-N; sticky pins the BORDER box, so bottom-N doubles the gap
metadata:
  type: reference
---

NEO-724: to leave the gap Jason asked for under the Set Up card, the footer slot
is `sticky bottom-0 z-10 -mb-3 bg-surface pb-3` inside the `overflow-clip` card.

- `pb-3` is the gap under the footer, painted in the page colour, so card content
  never shows below the floating footer.
- `-mb-3` takes that padding out of layout: at rest the footer ends flush with
  the card and the padding hangs below it, where the card clips it, so the
  light theme's 5px offset shadow stays whole (an opaque sibling strip below the
  card would have covered it).
- `bottom-3` is the trap: measured in headless Chrome, sticky pins the border
  box, so `bottom-3` + `pb-3` puts the footer 24px up, not 12.
- The slot's measured height (usePublishedHeight) now includes the gap, which is
  exactly what Reconcile's picks bar (`bottom-[var(--wizard-footer-h)]`) and the
  scroll padding need, so neither changes.
- Known cosmetic: the card's side borders (and light shadow) continue beside the
  page-colour strip, because overflow-clip cannot be painted over.
- Probe: m724-style script finding the slot by `sticky` + `bottom-0`, reading the
  `[role=group]` bottom, card bottom, `scrollHeight - innerHeight`. A real wizard
  needs a set with no cards yet; a bare `selectorOptions` dump has level `setName`.
