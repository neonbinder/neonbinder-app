---
name: redaction-fixtures-never-reach-the-printer
description: "never prints a secret" tests are vacuous when private values sit only in fields the code never prints
metadata:
  type: feedback
---

A CLI/recorder that prints named response fields through a scrubber: the stub puts private values only in fields that are never read, so `assertPrivate(text)` passes even with the scrubber replaced by identity.

**Why:** seen on a recorder command whose whole contract is "prints no secret".

**How to apply:** ask for a case that puts an email / secret into a field the code DOES print and asserts the "not shown" placeholder. Same file: check version/choice pickers have a fixture that differs from the hard-coded default.
