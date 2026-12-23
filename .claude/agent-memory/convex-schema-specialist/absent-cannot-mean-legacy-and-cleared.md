---
name: absent-cannot-mean-legacy-and-cleared
description: An optional field with a "legacy row → fall back to X" reading cannot also be cleared to absent on a refusal; the fallback silently re-grants. Add a tombstone literal.
metadata:
  type: feedback
---

If a plan says both "a row with no `actorUserId` (written before deploy) acts as
`startedByUserId`" and "on refusal, clear the actor", the clear turns into the legacy
fallback: the next pump acts as the ORIGINAL starter, an identity switch nobody chose.

**Why:** "absent" is carrying two meanings (never stamped vs. deliberately revoked).
Same family as [[gate-flags-need-a-full-union]]: absence must have exactly one reading.

**How to apply:** when a field is cleared to stop something AND absence has a fallback,
add a tombstone (`actorCleared: v.optional(v.literal(true))`, set with the clear,
removed by the next stamp) and have the one reader check: value → use; tombstone →
refuse; neither → legacy fallback. Or stamp the field at insert so only pre-deploy
rows are ever absent, and still keep the tombstone for the clear.
