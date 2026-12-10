---
name: myslabs-api-has-no-attribute-fields
description: MySlabs API v2 spec (public, /static/swagger/v2-api.yaml) has no card-attribute checkbox fields; find form names + probe read-back before planning a wire
metadata:
  type: reference
---

The MySlabs API v2 OpenAPI spec is public at `https://www.myslabs.com/static/swagger/v2-api.yaml`
(docs page `/api/v2/docs`); re-fetch it rather than hunting a lost scratchpad copy. As of
2026-12-09 its `SlabObject` has no attribute field (Auto, RC, Relic, Serial Numbered...),
and real captures carry none. Public slab pages 404 to curl (bot block).

**Why:** NEO-774 needed the attribute checkboxes; DRF silently ignores unknown keys, so a
201 on a guessed key proves nothing.

**How to apply:** for any MySlabs field the spec lacks, plan (a) the operator reads the
web form's input names, (b) a `fake-bsc.sh myslabs-probe` read-back (GET + edit form,
PUT-omits-key semantics), and a branch for "the API cannot set it". Fake changes ship as
their own PR first. Related: [[fake-service-code-deploys-only-from-main]].
