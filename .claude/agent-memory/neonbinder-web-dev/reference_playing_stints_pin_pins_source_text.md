---
name: playing-stints-pin-pins-source-text
description: lib/players/playing-stints-pin.test.ts matches the literal text of every players.teamYears read and of the playingStints() call inside stintsWithKeys; changing a call's args or that loop's form fails it
metadata:
  type: reference
---

`lib/players/playing-stints-pin.test.ts` is a text scan: every `.teamYears` read must either call `playingStints(` on its line or be listed in `CLASSIFIED` with the exact line text and count. A third test also regexes the body of `stintsWithKeys` (`convex/lib/careerCoverageFacts.ts`).

**Why:** it surfaced only in the full `npm run test:unit` (3 failures) after adding a `role` argument to a classified call line and changing the loop; `vitest related` on the touched code files does not select it.

**How to apply:** when you add an argument to a classified call (`stintsWithKeys(ctx, player.teamYears, memo, role)`) or reshape the filtering loop, update the CLASSIFIED line and the callee regex in the same change, and say why (a manager-card question reads the whole career on purpose, NEO-715).
