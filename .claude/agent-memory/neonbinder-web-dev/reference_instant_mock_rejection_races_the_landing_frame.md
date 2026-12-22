---
name: instant-mock-rejection-races-the-landing-frame
description: A component test whose mocked mutation rejects instantly races the click's landing rAF (focus to the lane heading) against React's commit of the refusal UI; extra render work in the component flips the winner and the test flakes. Model the round trip with a delayed rejection. Also: a read-once cache's forget must bump a round.
metadata:
  type: reference
---

**The race.** In RealAddCardsTab a Save click queues a landing `requestAnimationFrame`
(focus the next tile, or the "Needs you" heading). A refused save mounts a note
that takes focus in an effect. With `mockRejectedValueOnce` the refusal lands in
a microtask right after the click, so whether React commits the note before or
after the rAF depends on whether a React task was already queued at click time.
Adding hooks to the component (NEO-925) turned a stable NEO-844 test into a
1-in-6 flake in the whole-file run while it passed alone every time. Even
`.then().catch()` in place of `.catch()` shifts it by one microtask.

**How to apply:** a test about what happens after a server refusal should make
the refusal arrive the way it does for a collector, after the frame:
`save().mockImplementationOnce(() => new Promise((_, reject) => setTimeout(() => reject(err), 50)))`.
Prove a suspected flake by swapping in the HEAD versions of your files
(`git show HEAD:<path> > <path>`, copies kept in your scratchpad, then restored)
and running the whole file 6 times each way; never stash.

**Read-once caches.** A per-key cache fed by an effect keyed on "missing keys"
(`binderFits.ts`) must bump a round counter in `forget`: a key forgotten while
its read is out is already missing, so the missing-key string does not change
and the effect never asks again. Put the counter in the effect's deps.

Related: [[reference_walk_placed_focus_is_not_an_operator_touch]] (findBy inside
`act(async)` never progresses: find first, then act the click),
[[convex-websocket-transition-holds-every-query]].
