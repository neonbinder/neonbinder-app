---
name: reference-form-emptying-after-commit-is-not-a-clear
description: A form's own submit empties it; an "emptied" signal to the host must skip that (ref set in commit, consumed by the empty-change effect), and a host flag set only true by emptying, false by an addable draft
metadata:
  type: reference
---

CareerTeamEntry's `commit()` blanks the form, so an `onEmptyChange(true)` effect reads every + Add as a Clear. A ref set in `commit()` and consumed by the empty-change effect (reset by a no-deps effect after it, for a refill in the same render) keeps the add out of the host's "cleared" memory, so an add in flight or refused still names the gap at Save & next. A host flag fed by "emptied" must also only ever be SET by emptying; it is cleared by the form becoming addable, a written stint, or the button that reopens it, never by a part-typed refill. A form that mounts empty (opened before its prefill existed) reports empty on mount: ignore that first true or an untouched form reads as cleared.
