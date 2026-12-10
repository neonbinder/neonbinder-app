---
name: edit-follow-down-walk
description: Auditing an edit-time walk that patches a selector row's subtree inside a public mutation (seen NEO-773 setSelectorOptionFeature follow)
metadata:
  type: project
---

What held, and what to check, when a public set-builder mutation starts
patching the rows beneath the edited one in the same transaction:

- Scope: follow `children` only when `child.parentId === row._id`; a stale
  `children` entry is skipped with its subtree. Single `parentId` means no
  diamonds, so each row is pushed at most once.
- Cycles: the "already at the new value ends the branch" check breaks a
  parentId cycle on its own (Convex reads its own writes); the depth cap is
  the backstop. Confirm both, plus a test for the stale-children case.
- Cost: a depth cap is not a count cap. Width is unbounded; compare with the
  sibling walk's read cap (Update Cards caps at 500 rows). Failure is atomic
  (edit and follow roll back together), so it is availability for the admin,
  not partial state; prefer a counted cap that throws over silent truncation.
- Registry: widening an existing public mutation from one-row to subtree
  writes puts it in the blast radius of [[public-function-auth-registry]]; the
  NEO-773 one had no anon/non-admin pin at all.
- Log line: key is client text, so check it is logged only after an allowlist
  test; never the value.
