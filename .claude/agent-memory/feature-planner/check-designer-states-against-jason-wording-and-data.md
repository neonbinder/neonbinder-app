---
name: check-designer-states-against-jason-wording-and-data
description: Before planning a designer/collector-suggested UI state, check it against Jason's decision wording and against what data the flow actually carries (e.g. a scanned link holds only its token)
metadata:
  type: feedback
---

Designer directions are accepted as a starting point, but they add states Jason's
decisions already word differently, or that the data can't support. NEO-831: the
designer's "Already sold" row vs Jason's single "No longer for sale"; a struck
"was $5" sticker price when the QR link carries only a token (the printed price is
nowhere); a schema plan refusing an offer above list when Jason said "or higher".

**Why:** workspace "Running a ticket" rules: new behaviour is built exactly as Jason
stated; agent input changes layout and copy, a rule change becomes a question.

**How to apply:** for every state/condition in a design or data-model input, find the
Jason quote it rests on and the field that feeds it. No quote → layout only or a
question; no field → a question with options (drop it, encode it, or store it — and
storing answers is usually out, product rule 9).
