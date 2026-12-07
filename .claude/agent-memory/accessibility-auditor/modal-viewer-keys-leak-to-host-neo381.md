---
name: modal-viewer-keys-leak-to-host-neo381
description: CardPhotoViewer (Overlay) mounted inside CardDetailPanel or the Tidy Up walk leaks Enter/arrow keys to the host's document listener or React-tree walk keys; check every new host of a portalled viewer
metadata:
  type: project
---

A portalled modal (Overlay, CardPhotoViewer) mounted as a React child of another
surface sends its keydowns two ways the host can still hear:

- **React tree:** TidyUpWalk's DialogFrame scrim `onKeyDown` runs `useTidyKeys`.
  Enter on a target that is not editable and not in `OWNS_ENTER` means Save & next.
  The crop box is `role="application"` and the viewer heading is a parked
  `tabIndex=-1` h2, and neither is in that list, so Enter on either saves the card
  and advances the walk behind the open viewer. `trapTab` there is harmless
  (it only acts when active is first/last/parked in its own panel).
- **Native document listener:** CardDetailPanel listens on `document` for
  Escape and ArrowUp/ArrowDown (next or previous card), and skips only editable
  targets. The viewer stops propagation on Escape, the side radios and the crop
  box, but not on its other buttons. ArrowDown on Turn, Save or a nudge button
  moves the drawer, which is keyed per card, so the viewer unmounts.

**Why:** an Overlay is only safe inside another Overlay, which checks
`panel.contains(e.target)`. Other hosts (DialogFrame + walk keys, document
listeners) do not check that.

**How to apply:** when a diff mounts a viewer or modal under a new host, grep the
host's ancestors for `onKeyDown`/`scrimProps` and `document.addEventListener("keydown"`.
The fix at the mount site is a wrapper `<div onKeyDown={(e) => e.stopPropagation()}>`
around the modal element. React's stopPropagation also stops the native event at
the portal container, so document listeners are covered as well.

Done right in the same diff: SuggestForCatalog captured "had focus" in the button's
React 19 ref cleanup (it runs before DOM removal) and focused the replacement note
only then. See [[park-on-unmount-needs-had-focus-neo581]] and
[[nested-overlay-portal-tab-bubbling]].
