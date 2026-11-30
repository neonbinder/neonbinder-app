---
name: mlb-suggestion-block-neo677
description: NEO-677 MlbSuggestionBlock/review toggle findings, focus on on-demand role=status, native disabled during busy, block above the focused heading, review-mode counter not fed to the sr-only live region
metadata:
  type: project
---

Patterns found auditing NEO-677 (admin MLB suggestion block, "Needs review" toggle/list):

- A `<p role="status" tabIndex=-1>` mounted on demand AND focused is two unreliable channels at once (late-inserted live region, and status has no name-from-content). Prefer one: an always-mounted wrapper, or a plain focused element carrying the text.
- Actions used native `disabled` while busy; a focused Approve/Dismiss/Use-year button blurs to body, and on the ERROR path nothing re-parks focus (success parks on the status). Use `aria-disabled` plus a guard, per the house pattern.
- A detail-panel block placed ABOVE the heading that takes focus on selection is skipped by Tab; review mode's whole point is the block. Put it after the heading (TeamDetail already does).
- A second list mode that swaps the counter text must also feed the separate always-mounted sr-only live region (TeamManagement's `announcement`), or screen readers hear nothing.
- Remounting panels (`key={selected._id}`) drop the block's notice state when an action navigates to another row (identity Link to a new player): the result is silent.
- Panel title level differs per screen (Team h4, Player/League h3); a new sub-heading must sit one level below that screen's title.

**Why:** recurring shape for any "question block + review list" on admin master-detail screens.
**How to apply:** check these six first on the next one.
