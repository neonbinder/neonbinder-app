---
name: college-basketball-stints-span-two-years
description: NB stores a college basketball season labelled L as {L-1, L}; the shared {S,S} stint path is wrong for it in classify, approve and undo
metadata:
  type: project
---

NB's college basketball stints run from the START year of the first season to the END year of the last. Only 3 of about 2,566
dated stints have from = to. Pro basketball and football use one year per season.

**Why:** `classifyStint`, the question approval and the undo all write or match `{S, S}`, so a new college source either never
extends or loses its first year. The loader also calls a touching stint "present".

**How to apply:** check the stored span distribution before planning a new roster source; plan the approve and undo paths with
the writer. ESPN also renumbered college players around 2014-16, so an ESPN college id slot holds many values. When men and
women share a school row, the team fit needs a gender guard. The pro pass needs the college slot as a bridge.
