---
name: resume-by-row-id-cursor
description: Public paging cursor that resumes after a row id (instead of a private timestamp) - what the check-on-the-way-back must cover
metadata:
  type: project
---

Swapping a private sort key (creation time) in a public cursor for the id of the last row read (NEO-815 box pages):
the resume check must re-assert every equality field of the index the page reads (owner, home, null set/variant,
and the slot in row mode). Any mismatch, a wrong-table id, a non-string or "" restarts from zero, and must look the
same as a missing id, so it is no existence oracle.

**Why:** without that check a visitor can hand in a copy of their own as the resume point and probe the
collector's private timing. AES-sealing the time was overkill.

**How to apply:** check that lastId is only set from rows that passed the page's filter (or the index already
implies it). Check that the "Never public" contract in convex/publicCollection.ts (copy ids are opaqueKey'd) is
amended, since the cursor now carries a raw copy id. Copy-id public functions are owner-gated, so a raw id is a
contract and documentation point, not an escalation.
Related: [[coded-convex-error-oracle]], [[neo711-read-once-capped-id-query]].
