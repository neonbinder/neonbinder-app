---
name: seed-relative-hours-span-variable-days
description: Seed fixtures stamped "now - N hours" land on a clock-dependent number of calendar days; a day-grouped view must be asserted from the items' own dates, never a fixed day count
metadata:
  type: feedback
---

A seed that stamps rows `now - 72h, -61h, -30h, -6h` (the label-scans fixture) does not give "four scans on four days": by the browser's local clock, scans 11 h apart share a day when the seed runs before 13:00, so the view shows 3 or 4 day groups depending on when the spec runs.

**Why:** a brief asked for "4 day headers"; the run at 10:17 local would have shown 3, so a fixed count is a spec that goes red by time of day (and a "flake" with a real mechanism).

**How to apply:** for any day-grouped list (per-day `ol` named "<thing>, <Mon D, YYYY>" plus an h3), read each item's full date off its own perceivable text (an sr-only formatted time), derive the distinct days, then assert list count = heading count = distinct days, each named list holds that day's items, and a lower bound on the day count. Locate each day's list by its exact name rather than `.nth()` (QUICK hard rule 2). See [[never-diagnose-timing-first]].
