---
name: set-up-demo-fake-client-must-answer-new-queries
description: The admin Set Up demo runs the real set builder and Tidy walk on a fake Convex client that throws on any query it has no answer for; a new useQuery in a shared set-builder component crashes the demo until demo-answers.ts answers it
metadata:
  type: reference
---

`app/admin/set-builder/set-up-demo/` mounts the real SetSelector / Tidy Up walk
on `demo-client.ts`, a fake Convex client. `run()` throws
`Set Up demo: no answer for query <module>:<fn>` for any function not
registered in `demo-answers.ts` (`answerQuery` / `answerMutation` /
`answerAction`). So adding a `useQuery` to anything the demo renders
(`TidyCardFace`, `CardDetailFields`, a Tidy tile) breaks the demo page and its
`page.test.tsx`, even though every other test is green.

**How to apply:** when a set-builder or Tidy component gains a Convex read,
grep `demo-answers.ts` and add an answer (an empty list or null is usually
right) in the same change. Seen on NEO-381 (`catalogPhotos.forCards` from
`TidyCardFace`). The component tests that hand-build the api mock break the
same way; stubbing the new module with `vi.mock` (default + every named export)
is the one-line fix there. Related: [[reference_component_tests_hand_build_the_api_mock]].
