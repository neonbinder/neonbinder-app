---
name: dialog-returns-focus-via-the-opener-ref
description: A dialog restores focus to its opener's ref, not to document.activeElement captured on mount - a click does not focus a button in Safari, and fireEvent.click never does
metadata:
  type: reference
---

A dialog that captures `document.activeElement` on open to restore focus on close
restores to `<body>` whenever the opening click left focus elsewhere: Safari does not focus a
clicked button, and `fireEvent.click` in a component test never does, so the
"focus returns to the button" assertion goes red for the wrong reason.

Pass the opener's ref into the dialog (`opener: RefObject<HTMLButtonElement | null>`), copy
`opener.current` into a local inside the effect (react-hooks/exhaustive-deps warns on a
ref read in cleanup), release `inertBackground` first, then `back.focus()` if `isConnected`.
Seen on the NEO-831 price-sticker dialog (`PrintPriceStickers.tsx`).

A dialog that must know what it can do before the seller presses Print (what is left out, and
why) calls its idempotent mint mutation as it opens: guard the effect with a `live` flag so a
StrictMode double run only sets state once.
