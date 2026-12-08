---
name: reference_new_myslabs_capture_variant_touch_list
description: A new fake-bsc MySlabs capture variant (e.g. `#refused`) needs the variant constant, a sample answer and the endpoint list; two existing tests iterate every name
metadata:
  type: reference
---

A new MySlabs capture name (`<METHOD> <template> #variant`) is accepted by the fake only if it is in `MYSLABS_CAPTURE_ENDPOINTS` (`src/myslabs/captures.ts`), and the server test "each capture name accepts the fake's own answer" fails until `sampleAnswers()` (`sample.ts`) also holds an answer for it (it asserts the two key sets are equal). The recorder's `--out` test iterates every name and expects a file, so a variant only a failing run produces must be filtered there.

Capture shapes come from the sanitised body, so a refusal's error TEXT never goes in a capture; it goes in the findings, built by a describe helper that drops PII keys first and is never called on the sold list.

Recorder tests: stub a PUT by body variant (`card_type` absent / "" / null) with a handler that reads the stub's slab map lazily (`made.stub` inside the closure); `out.writes` counts every variant sent.

Fake answers: the real MySlabs API returns `price`/`shipping_cost` as numbers and no `payment` key while unpaid; the webhook slab keeps the spec's strings and a null payment. One `slabWire(form)` switch carries both.
