---
name: hosted-form-close-vs-saved-signal
description: In a wizard step hosting an embedded dialog form, a failed save and a successful one both resolve confirm(); tell them apart by whether the dialog footer unmounts, not by onDone
metadata:
  type: reference
---

`ReconciliationModal`'s `confirm` is `void`, and `VariantForm`'s `onDone` takes no argument and fires for success, a
"nothing to review" sync, and the modal's own cancel alike. A host that wants "advance only after a save" cannot read it
from `onDone`. The modal closes itself on success and stays open (with its error) on failure, so a tiny watcher rendered
inside `renderFooter` works: footer unmounts while the intent is "next" = saved; `busy` falls while still mounted after a
tick = failed, drop the intent so a later Escape cannot advance. Close/Cancel buttons the form draws itself then advance
only if `saved`. In a test the busy-fall tick needs two `act` settles before the next click.

Also: a ChoiceChip whose visible word flips (Yes/No) breaks label-in-name; keep the word constant and let `aria-pressed`
carry state. A one-of-N chip row is a roving radiogroup (`ChoiceRadioGroup` in `components/SetUp/ui.tsx`).
