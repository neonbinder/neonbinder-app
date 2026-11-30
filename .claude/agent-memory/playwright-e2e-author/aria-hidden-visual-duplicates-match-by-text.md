---
name: aria-hidden-visual-duplicates-match-by-text
description: A visual summary that repeats a sentence (aria-hidden dl, chips) is invisible to getByRole; assert it with exact getByText scoped to the group
metadata:
  type: feedback
---

A side panel that repeats for the eye what a lead sentence already says (e.g. the
MLB "Who is this?" summary `<dl>`: MLB name / Born / Roster) may be `aria-hidden`,
or become so in an a11y fix. `getByRole("term" | "definition")` then finds nothing.
Match each label and value with `scope.getByText(text, { exact: true })` inside the
perceivable container (the question's group): exact text tells the short `<dd>`
apart from the long sentence holding the same words.

**Why:** an a11y-audit fix landed `aria-hidden` on the summary mid-assignment
(NEO-701); a role-based assertion would have broken on a correct product change.

**How to apply:** for duplicated visual summaries, prefer exact visible text over
roles, and say in a comment why role is not used. Radios' extra detail via
`aria-describedby` is still asserted with `toHaveAccessibleDescription`.
