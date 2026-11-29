---
name: wizard-footer-one-slot-portal
description: Pattern for one shared Back/Next footer across wizard steps that host real dialogs via renderFooter
metadata:
  type: reference
---

`components/SetSelector/WizardFooter.tsx` is the shared footer (Back outline left, one primary right, `aria-disabled` when held with a one-line reason, pinned on phones) plus `useWizardEnter` (Enter = Next, except in editable targets, on controls that answer Enter, during a dnd-kit drag, or while any `aria-modal` dialog is open).

- The page owns ONE slot element at the bottom of the card. Each step (and each hosted `presentation="embedded"` dialog, through `renderFooter(actions)`) draws a `<StepFooter>` that portals into the slot and registers what Enter does, so Back and Next never move between steps.
- A hosted dialog's `actions.cancel` is its discard guard: pass it as Back, and remember which button asked (a ref) when the dialog closes itself, so a close from Save goes forward and a close from Back goes back.
- Phone: the step list collapses to one line with a disclosure; key its open state to the step (`railOpenFor === current`) instead of an effect that resets it (react-hooks/set-state-in-effect).
- Draft inputs that follow a stored value: hold `edit: string | null` and show `edit ?? value`, not an effect that copies the prop into state.
