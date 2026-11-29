---
name: wizard-footer-claims-fallback-yields-to-hosted
description: A wizard step that hosts a dialog needs two footers (its own for the dialog-less moments, the dialog's); the host's claim registry shows one, so Enter and cleanup never fight
metadata:
  type: reference
---

`components/SetUp/footer-host.tsx`: `StepFooter` claims the slot in a layout effect (`fallback` rank 0, a hosted dialog's rank 1); the provider renders only the highest claim and only that footer registers Enter. Two plain StepFooters mounted at once would both portal and the later unmount's `setEnter(null)` would kill the live one's Enter.

- A step hosting VariantForm/BaseMappingForm draws `<StepFooter fallback>` beside the dialog's `renderFooter` one: the form's messages (refusal, "nothing to reconcile", Stored N sets) show with Back and Next.
- A hosted form's `onDone` also fires when a sync ends with nothing to review, and from its own Close button. Tell them apart with an `onClickCapture` ref reset on `setTimeout(0)` (a press) plus an intent ref set by the footer buttons; advance only on intent "next" or a press.
- Tests that stand `api` up with a few refs break on any new always-mounted hook: read the ref optionally (`backend.setUp?.eligibility`) and pass "skip".
