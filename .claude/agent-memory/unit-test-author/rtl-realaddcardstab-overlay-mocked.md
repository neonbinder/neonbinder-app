---
name: rtl-realaddcardstab-overlay-mocked
description: RealAddCardsTab.test.tsx mocks Overlay (no Escape/focus trap); test those in the dialog's own test file
metadata:
  type: feedback
---

`app/collection/final/intake/RealAddCardsTab.test.tsx` replaces `prototypes/p1/Overlay` with a plain `role="dialog"` div, so Escape and the focus trap cannot be exercised there. Test Escape in the dialog component's own test file (real Overlay), and cover Cancel by click in the tab test.

The NEO-781 live-settle tests use fake timers for setTimeout only; a mutation's `.then` needs `await act(async () => {})` after advancing timers before asserting on text that waits for the server's answer.

**Why:** an Escape test in the tab file fails silently-looking (dialog stays) because onClose is never wired.
**How to apply:** any new overlay-based dialog on that tab.
