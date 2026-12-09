---
name: reference_sr_only_tail_names_and_role_status_counts
description: Two test gotchas when a button name gets an sr-only tail or a per-row LiveLine is added — happy-dom's name has a space before a comma-led tail, and role=status counts in older tests
metadata:
  type: reference
---

- A name built as visible text + `<span className="sr-only">, in X on Y</span>` reads "Label , in X on Y"
  in happy-dom/dom-accessibility-api (a space at the element boundary) and "Label, in X on Y" in Chrome.
  Match it in component tests with `/^Label ?, in X on Y$/`; a spec that uses a substring (the default) is
  unaffected either way. A tail with no punctuation (" in X on Y") is the same in both.
- Visible words first, hidden words after, no `aria-label` and no `aria-hidden` twin: that is what
  satisfies WCAG 2.5.3 and lets a state change (Show all / Show fewer) swap the visible words and the
  tail together. Put `aria-busy` on the list that loads, not on the button.
- Adding a `LiveLine` (always `role="status"`) per row breaks tests that count `role="status"` on the
  page (a host's line, a page-URL probe): filter those with `!el.closest("article")`.
