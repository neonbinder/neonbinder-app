---
name: unlinked-on-a-side-is-a-row-question-not-a-card-scan
description: "Does this part of a set lack links to marketplace X" is answerable from leaf rows alone; any NB-side unlinked predicate stays true for parts X never lists
metadata:
  type: project
---

A card's `platformData.<side>.src` always names a slot on its own parent row, so a leaf (Base variantType, insert, parallel) whose checklist-fetch gate skips a side (`resolvableSides(chain, {bscScope:"checklist", leafGate:true})`) has no card linked on that side. A per-set "anything unlinked?" check walks leaf rows, never cards. A card-level check needs an index on `cardChecklist.platformData.<side>.ref`, and new indexes on that table block the prod deploy.

Whichever level you pick, NB data cannot tell "X hasn't been linked yet" from "X never lists this part". An "unlinked" door or badge therefore stays on for parts X doesn't carry (publisher-checklist-only inserts are common). Planned for NEO-779's Set Up door; Jason ruled on the level as Q1.

**Why:** a plan that scans cards for link state pays a full-set read on every reactive subscription, and a door keyed on "unlinked" never goes away by itself.
**How to apply:** use the row-level gate for doors and eligibility. Require set-level resolvability (rule 6) so never-listed sets stay out, and name the persistence consequence to Jason up front. See [[set-subtree-shape-is-not-fixed]].
