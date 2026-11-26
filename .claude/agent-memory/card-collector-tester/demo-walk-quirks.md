---
name: demo-walk-quirks
description: How to walk a no-backend /demo/* wizard prototype without losing its in-memory state, and browser-window sharing gotchas
metadata:
  type: feedback
---

No-backend demo wizards (e.g. /demo/set-up?step=...) keep progress in React state only. Typing a `?step=` URL or refreshing resets everything, so gated buttons (disabled until an earlier step ran) look broken.

**Why:** lost a pass's worth of state by deep-linking to a step; buttons stayed disabled.
**How to apply:** start at the first step and move with the in-page sidebar/links (find refs, not coordinates); deep-link only to read a step's static copy. Report "refresh loses state" once as a demo note, not a finding, unless the brief is about the real build.

The Chrome MCP window can be shared with another live session: viewport size and extra tabs can change under you mid-pass. Re-screenshot before coordinate clicks; prefer `find` refs.
