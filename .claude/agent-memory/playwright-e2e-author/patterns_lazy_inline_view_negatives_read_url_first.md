---
name: patterns-lazy-inline-view-negatives-read-url-first
description: A view drawn from a URL param inside a lazy chunk (public profile ?open=) makes "it closed" counts pass vacuously after Back; assert the URL and the tile's expanded state first
metadata:
  type: feedback
---

When a view is driven by a search param and mounts through `lazy()` + Suspense
(the NEO-829 public profile: `?open=binder.<slug>|box.<slug>|up-for-trade|want-list`,
the view's h3 arrives with the chunk), a `toHaveCount(0)` on the view's heading
right after `page.goBack()` can pass before the previous entry's view has drawn.
A planted break (switching tiles pushed instead of replaced, so Back reopened the
binder) left `inlineBinder.toHaveCount(0)` GREEN and was caught only by the URL
check after it.

**Why:** the negative is read in the gap between the history pop and the lazy
render. The URL and `aria-expanded` change synchronously with the route; the
heading does not.

**How to apply:** after a Back or a toggle that should close such a view, assert in
this order: `expect(page).not.toHaveURL(/[?&]open=/)` (or `toHaveURL` of the
expected value), then the tile by role with `expanded: false` (the `getByRole`
option, not an attribute read), then the heading counts. To show the view open,
wait on its h3, which is the sign the chunk has drawn. Same idea as
[[patterns-bulk-walk-busy-label-toBeHidden-is-vacuous]].
