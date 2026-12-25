---
name: fireevent-change-sends-no-native-input-event
description: fireEvent.change runs React's onChange but dispatches no native "input" event, so code with its own document "input" listener needs fireEvent.input in a test
metadata:
  type: reference
---

React's `onChange` answers both `change` and `input`, so `fireEvent.change`
drives a controlled field. A listener the code adds itself
(`document.addEventListener("input", ..., true)`, e.g. to know which field was
typed in since a write was sent) never hears it. Use `fireEvent.input` for
those tests, or the "typed in" case passes as "untouched".
