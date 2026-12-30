---
name: pattern-conditional-dialog-button-stays-while-open
description: A button that owns its dialog and is shown only on a live-data condition must stay mounted while the dialog is open, and hand focus on when it goes
metadata:
  type: project
---

When a button owns its dialog's open state (as `PrintPriceStickers` does) and
the host draws it only while live data says so, the data can flip while the
dialog is up and unmount the dialog with it.

**Why:** a Convex query answering mid-dialog is normal (a run ending, another
device), and after the dialog's own action the condition often goes false a
moment after focus has returned to the button.

**How to apply:** have the control report open and close (`onOpenChange`) and
OR that into the host's condition; wrap the control in a `display: contents`
span whose ref cleanup checks `el.contains(document.activeElement)`, and move
focus to a sibling control on the next frame if it fell.
