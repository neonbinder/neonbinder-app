---
name: fill-races-a-late-hydrating-form
description: Playwright fill = in-page select, then a separate insertText round trip; a controlled input hydrated in between appends the typed text to the loaded value
metadata:
  type: project
---

A red where a field's saved value ends up PREFIXED to what the spec typed
(e.g. a share link reading `/u/<old-username><typed-username>/...`) is not a
product merge and not timing: it is `locator.fill` landing on a form whose
saved values had not loaded yet.

Mechanism (playwright-core 1.63, `coreBundle.js` fill): the injected script
checks visible/enabled/editable and calls `selectText`, returns
`"needsinput"`, then the server sends `keyboard.insertText(value)` as a
second protocol call. If React re-renders a controlled input with the loaded
value between the two, the selection collapses to the end and insertText
appends. A dirty-flag hydration guard (set on onChange) cannot stop it: the
input event comes only after insertText.

Trace proof: the fill's log line "locator resolved to <input value="" ...>"
shows the field empty at fill start on an account that has a saved value.

Only bites when the account already has the saved row; on a fresh seed the
query returns null and nothing hydrates. A seed hop that creates the row
(e.g. a fixture profile) makes it show up for the next spec on the worker.

**Why:** NEO-764's scan fixture gave workers a public profile, and
public-share-link (enters /profile/public, gates only on the layout's
"Profile Settings" heading) went red with the username concatenated.

**How to apply:** a heading in a layout shell synchronises nothing with a
panel's own query (hard rule 4). Wait for the panel's loaded state before the
first fill. If the panel has no perceivable loaded state for the empty case
(PublicProfileEditor renders editable empty fields while its query is
undefined), that is a product gap: report it (fix = loading status or
disabled fields until hydrated, which `fill`'s editable check then waits on);
never work around it with a throwaway keystroke or a toPass retry.
Related: [[strictmode-masks-single-invocation-effect-bugs]].

**Resolution pattern (NEO-764):** the product fix is a perceivable loading
state (`role="status"` "Loading your profile…") with the form mounted only once
the query answers, each field's initial state seeded from it. Then no spec wait
is needed: `fill`'s auto-wait on the labelled field holds until the form exists,
and the first paint is already the saved value. A plant that reverts such a fix
proves little: the race needs the query to land inside fill's select→insertText
gap, so the planted run stayed green (once) and reded elsewhere (once). Report
it as "race not reproduced", don't loop plants on it.
