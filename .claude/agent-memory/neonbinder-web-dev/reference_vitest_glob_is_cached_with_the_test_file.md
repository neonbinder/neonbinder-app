---
name: reference_vitest_glob_is_cached_with_the_test_file
description: A new convex module added after a test file was last transformed is "Could not find module for" in that UNCHANGED test - the import.meta.glob result is cached with the test's transform; touch the test file
metadata:
  type: reference
---

After adding `convex/executorSessions.ts`, `setUpExecutor.work.test.ts` (unchanged, `glob("./**/*.*s")`) failed every job with `Could not find module for: "executorSessions"` while the edited test files passed. Vitest caches the transformed test file, glob result included, so a module added later is missing until the test file's content changes (edit a comment). If one test file fails with that message and its siblings pass, touch it before suspecting the code.

Also: `convex/_generated/api.d.ts` is tracked, and a new module (`executorSessions`, `lib/clerkWait`) must be added to it by hand (import line + `typeof` entry, alphabetical) before the convex typecheck passes; `agent-convex.sh` / `convex dev` regenerates it.
