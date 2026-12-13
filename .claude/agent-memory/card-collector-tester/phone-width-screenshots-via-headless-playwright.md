---
name: phone-width-screenshots-via-headless-playwright
description: Chrome-extension resize_window may not shrink the window; take phone-width shots with a headless Playwright script instead
metadata:
  type: feedback
---

On an exploratory pass, `resize_window` to ~390 wide can report success while the
viewport stays desktop-sized (window tiled/maximised). Don't fight it.

**Why:** two resize attempts were silently ignored; a headless script got the shot in one run.

**How to apply:** write a small script in the worktree `scratchpad/` that imports
`apps/web/node_modules/playwright`, uses `devices["iPhone 13"]`, goes to
`/testing/sign-in?redirect=/admin/set-builder` (no worker param = same test user as the
interactive tab), drills the Set Builder columns with `getByText(label, {exact:true})`
(the column items are not role=button by that name), then screenshots. Headless renders
the light theme (system default), so say which theme each shot is in.

**Signed-out /demo pages, interactive at phone width (NEO-805):** serve a one-line
HTML page holding `<iframe src="http://localhost:<vite port>/demo/..." style="width:400px">`
from `python3 -I -m http.server <spare port> --bind 127.0.0.1` in the session scratchpad
(the extension refuses file:// URLs). The iframe gets its own partitioned storage, so the demo
starts fresh there and edits don't leak to the top-level tab. `find`/`read_page` can't see inside
the frame, so drive it by coordinates + `zoom`. Kill the server by its port when done.
