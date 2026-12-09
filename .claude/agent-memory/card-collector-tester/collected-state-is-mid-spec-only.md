---
name: collected-state-is-mid-spec-only
description: Registry fixtures are "collected" only while a spec runs; to walk a collected-only UI, add your own Have copy, then remove it through the card drawer
metadata:
  type: feedback
---

A state that depends on a collector owning a copy (add-only parallels, the "blocked" or "in your collection" lines) is usually gone at rest. The spec that writes it empties its box or removes its copy in its own cleanup. A brief that says "X shows Y" from an E2E run may describe the middle of that run.

**Why:** in the NEO-752 pass, 2026 Bowman Chrome showed Rebuild, not "Check for new cards", until a copy existed. The check is any user's `collectionCopies` row.

**How to apply:** check the state first. If it is missing, mark one card Have in Main through /collection, the same way the spec does. Walk the flow, then Remove the copy from the card drawer. Confirm "None yet" and say so in the report. Also see [[exploratory-pass-driver-quirks]].
