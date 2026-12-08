---
name: reference_overlay_focus_home_is_an_article_named_by_its_heading
description: Overlay's close-time fallback (focusHomes) walks up from the opener to a data-focus-home, or a SECTION/ARTICLE with aria-labelledby, then h1 — make a list item an article named by its own heading to give it a home without adding landmarks
metadata:
  type: reference
---

When a card panel (Overlay) closes and the control that opened it is gone (the error it sat on was
fixed live), `focusHomes(opener)` resolves, nearest first: an ancestor with `data-focus-home`, the
heading named by an ancestor `section`/`article`'s `aria-labelledby` (looked up by id at close), then
the page's `h1`. A per-set row drawn as `<section>` with no label skips to the page-level section's
heading, far from where the user was.

**How to apply:** draw a repeated row as `<article aria-labelledby={useId()}>` with its `h3`
`id`/`tabIndex={-1}`. An `article` with a name is not a landmark (a named `section` is a `region`, and a
long list of them is landmark noise and a `landmark-unique` risk). Pin it with
`focusHomes(button)[0]()` in a component test. The Overlay waits a frame and only steps in if focus is
still on the body, so the page parking focus itself still wins.

Related: [[ref-cleanup-sees-focus-before-removal]].
