---
name: server-grouped-rows-under-a-typed-field
description: When a live query groups rows (one tile per card), the client must keep the drawn lead and a typed value's members, or a regroup remounts the focused field
metadata:
  type: reference
---

A server query that groups rows and names one "lead" can move the lead, or add a
member, while the operator is typing in that group's field.

- React keys follow the lead id, so re-home the server's group onto the row
  already drawn (prefer the open or focused one) before building the lanes.
- While a value is typed, hold the member ids it was typed over; newcomers form
  their own group. A save sends the ids from the same render as the number.
- An uncontrolled-looking default (no draft) should reselect the text and speak
  in an sr-only live region when it changes under focus.
- Component tests hand-build the api mock, so give it a helper that adds the
  server's derived field to plain fixture rows (tile of one by default), or every
  older test renders nothing. See [[component-tests-hand-build-the-api-mock]] and
  [[button-beside-a-blur-saving-field]].

**How to apply:** any live list where the server derives grouping and a tile has
an input. Real example: `drawnTiles` in the Add Cards lanes (NEO-1073).
