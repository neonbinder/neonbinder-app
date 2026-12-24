---
name: injected-loader-must-stay-inside-the-callees-catch
description: Parity-audit pattern: when a refactor injects a dependency the callee used to load itself, the load moves outside the callee's try/timeout and its "never throws" contract breaks
metadata:
  type: feedback
---

When a port splits a lazy loader out of a function so the caller injects the loaded module (e.g. NEO-941's pdf.js split: `readPdfLines` used to `await loadPdfjs()` inside its timed, caught `readAll`), the caller now awaits the load before the call. A load failure (chunk 404 after a deploy, offline) then escapes the "never throws" reader, and the load time is no longer inside the read timeout. On screen this reads as a stuck "Reading…" state instead of the old refusal sentence.

**Why:** these are behaviour changes the builder did not list, because the moved lines are verbatim; only the await's position moved.
**How to apply:** in a parity audit of any injection refactor, check where the injected thing is awaited relative to the callee's try/catch and timer. The smallest revert is to inject the loader function (awaited inside the callee), not the loaded module. Related: [[set-up-stage-rules-live-in-components]].
