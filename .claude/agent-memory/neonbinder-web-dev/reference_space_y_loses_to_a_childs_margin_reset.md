---
name: space-y-loses-to-a-childs-margin-reset
description: Tailwind v4 `space-y-*` is a zero-specificity `:where()` margin, so a child's own `m-0` (common on h2/p in dialogs) removes the gap silently; use flex + gap
metadata:
  type: reference
---

`space-y-4` compiles to `:where(.space-y-4 > :not(:last-child)) { margin-block-end }`.
A child carrying `m-0` (used on headings and paragraphs to reset browser
margins) wins, and the gap is gone with no warning. It only shows in a real
browser; happy-dom has no layout.

**How to apply:** where children reset their own margins, use
`flex flex-col gap-*` on the parent. NEO-976's sharing question shipped with
heading, lines and buttons flush until a screenshot showed it.
