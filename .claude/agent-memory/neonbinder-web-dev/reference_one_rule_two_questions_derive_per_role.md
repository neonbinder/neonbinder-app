---
name: one-rule-two-questions-derive-per-role
description: When a card kind asks a different career question than the rest, call the one shared pair derivation twice with existingIndexes as a skip set, instead of adding a branch inside it
metadata:
  type: reference
---

`deriveCareerPairs` (convex/lib/careerCoverage.ts) takes `existingIndexes`, the cards it SKIPS. To give MANAGER checklist cards (or any card kind with its own coverage question) a role without touching the rule: derive over the non-manager cards, derive again over the manager cards (skip set swapped), tag the second set's pairs `role: "manager"`, and send both to `coverageForPairs`. With no manager card the first call gets no skip set, so the old output is byte-identical.

The client no longer reads `careerContext` (NEO-656 removed the wizard's career step): the only career write surface is Tidy Up, so a "wizard career add" for the set build does not exist. The review gate's `careerContext.gaps` is server-only.

Also: Tidy keys the tile subtree on `row._id` (`TidyUpWalk`), so a per-card component never needs a changing load token for a card-scoped prefill; MGR is a read-only chip, so role cannot change within a card.
