---
name: host-focus-fallback-beats-a-later-focus-effect
description: A shared dialog host's "park on a heading" focus fallback runs before the component's own after-write focus effect, which then sees focus is not lost and leaves it there
metadata:
  type: reference
---

A component that moves focus after a write ("only if the keyboard fell to
`<body>`") loses to a shared dialog host that parks a lost keyboard on the
nearest heading first: the take-down warning's `landed` / `restoreOrigin`
fallback runs before the write's promise resolves, so the component's effect
reads a focused heading and does nothing.

**How to apply:** when a write can now be interrupted by a confirm dialog,
count the host's parking spot (that list's own heading) as "fallen" in the
component's check, and test the confirmed path beside the unconfirmed one, with
the row removed both as the write is drawn and when the server answers.
