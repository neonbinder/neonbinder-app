---
name: manager-stints-count-in-career-rules
description: players.teamYears role "manager" stints now count in EVERY career rule (NEO-738 reversed NEO-678's playingStints filter); role stays only as identity and a label
metadata:
  type: project
---

`players.teamYears[].role` ("manager", NEO-676) marks a managing stint in the same array as playing
stints. NEO-678 hid them from every rule behind a `playingStints()` helper plus a text-scan pin test;
NEO-738 (Jason, 2026-12-05: "They should be treated the same as player") removed both. Every rule
(team fill, coverage, same-name narrowing, binder "played for", default spine team, descriptions,
Tidy Up swap pills) reads the whole array. The Tidy Up card context's `stints` carries every stint
with an optional `role`.

**Why:** a rule that ignored a manager stint contradicted the screen: the Career tile said "No
Phillies in the career" beside a "Phillies - Manager" chip.

**How to apply:** `role` is only the stint's identity (teamId, fromYear, role: dedupe keys, React keys,
aria-labels built from team + years need it) and a "Manager" label. Do not add a filter on `role` to a
career rule. The one deliberate exception is display, not a rule: the `players.search` picker chips
("who is this now") leave the managing stint out. MLB sync still classifies source data by role; that is not a career rule.
