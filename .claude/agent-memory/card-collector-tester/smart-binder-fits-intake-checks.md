---
name: smart-binder-fits-intake-checks
description: Checks and data recipe for smart-binder "Fits" buttons on Add cards, binder copy/parallel settings and dashboard Could fit (NEO-925 pass)
metadata:
  type: project
---

Patterns from the NEO-925 pass (Add cards offers "Fits: <binder>" per smart binder a scan fits).

**Data recipe for 1 / 3 / many fits:** intake fixture scans are 2014 Score football; run them against
2024 Topps Chrome Base and the number match lands #160 Yoendrys Gomez (Yankees RC), #174 Alexander
Canario (Cubs RC); a No-match tile can be re-pointed with "Wrong card? Find it" (Freeman #4, Keith #2).
Make "many" with AND-lines on the RC Yankee (team+RC, team+year, brand+team, set+RC...), keep
year/brand/sport-only binders out or every card fits them. Binders scripted headless (RuleBuilder:
rule lines are `ol[aria-label="Rule lines"] > li`; nested chip lists break `getByRole("listitem")`).

**Checks worth repeating:**
- Fits arrive seconds after the tile renders (one-off read): a fast Enter saves to the run home first.
- Button order is binder creation order, not specificity; nine "Fits:" prefixes read as noise.
- Tile buttons are ~24px tall on phone; the drawer's are sized for touch.
- "Anyone who played for" and sport-wide rules are `supported:false` (no stored fits) yet still
  appear as Fits buttons (live read) — Find cards / Could fit won't list them.
- Dashboard Could fit reads only the first 8 smart binders on the shelf (SMART_CHECKLISTS cap).
- "In a box" doesn't name the box; the card drawer and Find cards do ("For sale in <box>").
- Closing a headless uploader before uploads finish leaves a permanent "Uploading" ghost in the run.

**Why:** these are the spots a dealer running hundreds of scans hits first.
**How to apply:** reuse the recipe for any smart-binder or intake pass; re-check the timing and order items.
