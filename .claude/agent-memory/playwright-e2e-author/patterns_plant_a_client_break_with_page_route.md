---
name: plant-a-client-break-with-page-route
description: Prove a spec can fail without touching app files - rewrite the Vite-served module in the test browser with page.route; for a tree another agent is working in
metadata:
  type: pattern
---

Against a local Vite, a client-side planted break needs no file edit: in a throwaway copy
of the spec, before `signIn`, route the component's module and replace one string in the
served body.

```ts
await page.route(/ChangeVersionDialog\.tsx/, async (route) => {
  const res = await route.fetch();
  const body = await res.text();
  if (body.split(FIND).length !== 2) throw new Error("plant not found once");
  await route.fulfill({ response: res, body: body.replace(FIND, REPLACE) });
});
```

**Why:** the brief said no app edits and another agent was editing the same tree, so
`e2e-run.mjs plant` (which edits the file under the shared Vite and the other agent's
unit run) was out. Only the test's own browser saw the break.

**How to apply:** read the served text first (`curl http://localhost:<port>/app/...tsx`),
because the find string must match the transformed code (tabs, double quotes). Client only:
a `convex/` rule still needs a real plant. Delete the copies, and clean the account through
the UI after the reds: a leftover copy reds the next "None yet" / "0 cards" spec.

Same ticket (NEO-946): SET-REGISTRY.md forbids collecting any 2024 Topps Chrome PARALLEL
card, even when a brief names that set (the base-parallel build reads every collector's
copies). Grep the registry for the set before choosing a row; make a per-attempt set
(`makeTwoVersionSet` in `support/change-version.ts`) for a "same card, other version" pair.
Related: [[patterns_blocked_parallel_via_a_collector_copy]].
