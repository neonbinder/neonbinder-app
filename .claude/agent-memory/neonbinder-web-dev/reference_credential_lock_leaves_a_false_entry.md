---
name: reference-credential-lock-leaves-a-false-entry
description: A failed connect under withCredentialLock still leaves a siteCredentials entry with hasCredentials false, so "nothing stored" tests must not assert a null entry
metadata:
  type: reference
---

`withCredentialLock` writes the lock fields onto `userProfiles.siteCredentials` before the body runs, and the release clears the lock but not the entry. After any refused connect (bad key, 5xx, outdated service) the profile therefore holds `{ site, hasCredentials: false }`, never no entry.

How to apply: in a connect/disconnect test, assert `entry?.hasCredentials` is not `true` (and the settings table is empty) instead of `entry === null`. A locked-out call (`busy`) is tested by seeding an entry with `lockedAt`/`lockedOp`/`lockToken` and expecting zero fetches.
