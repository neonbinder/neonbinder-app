---
name: mirror-backdrop-textarea-highlight
description: Colouring part of a textarea's text (e.g. the characters past a cap) — transparent textarea over an aria-hidden mirror; keep the head as CSS content so page text isn't doubled
metadata:
  type: reference
---

A textarea cannot style a slice of its own text. Pattern (components/primitives/OverflowTextarea.tsx):
wrapper `relative` carries the field well (`bg-field`; move the `aria-disabled`/`disabled` grey
to the wrapper with `has-[textarea[aria-disabled=true]]:`), an `absolute inset-0 aria-hidden
pointer-events-none text-transparent` mirror behind it with the SAME `border` (transparent),
`p-1.5 text-sm`, `whitespace-pre-wrap break-words`, and the textarea itself `bg-transparent!`
(Tailwind v4 important suffix; `bg-field` from the primitive would otherwise tie on order).

- Put the un-highlighted head in `before:content-[attr(data-head)]`, not DOM text, and only the
  highlighted tail in a `<mark>`: Playwright `getByText(title)` would otherwise match the mirror
  too (the Tidy specs read the title by text all over).
- Scroll: copy `scrollTop` in the textarea's `onScroll`; give the mirror `overflow-y-auto` with a
  clear `scrollbar-color` so a classic scrollbar costs the same width on both.
- happy-dom has no layout: pin alignment by asserting both carry the same geometry classes, and
  check by eye with [[static-markup-visual-check]] (renderToStaticMarkup of the real component +
  built CSS + headless Chrome) — it rendered aligned in light and dark.
