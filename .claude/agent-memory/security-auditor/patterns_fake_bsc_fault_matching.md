---
name: fake-bsc-fault-matching
description: How the fake BSC picks and spends fault rules, and why the Convex hop cannot produce cross-site wildcards
metadata:
  type: reference
---

- The fake's fault middleware (`services/fake-bsc/src/app.ts`, `faults(area)`) takes the FIRST rule that `ruleMatches`, then decrements `timesLeft` and applies it. Any kind that decides "not here" after the find (`next()` without applying) shadows later matching rules in the same namespace; the clean fix is to put the area condition inside the `find` predicate.
- `ruleMatches` already skips spent (`timesLeft <= 0`) and expired rules, so a counted rule must be decremented exactly once, at apply time.
- The Convex hop (`checkFakeBscFaultRules` in `convex/testing.ts`) only allows a trailing `/*` with a non-empty literal before it, so a Convex-sourced rule cannot be a one-letter wildcard (`i*`, `e*`) that crosses sites. Cross-site wildcards only arrive via the fake's admin-gated `/__fake/faults` directly; judge pass-through bugs with that reach in mind.
- `setMyBscFaults` is a public action, gated on the testing secret's presence and namespaced to the caller; adding a fault kind widens its args validator but adds no public function.
