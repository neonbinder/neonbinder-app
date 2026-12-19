---
name: reference-capture-main-generator-output-with-esbuild-bundle
description: To pin "production wrote this text" in a test, bundle origin/main's generator with esbuild and dump its output to a JSON fixture; never retype or derive expected strings from the new builder
metadata:
  type: reference
---

`git archive origin/main apps/web/convex apps/web/lib | tar -x -C <scratch>`, then
`node_modules/.bin/esbuild entry.ts --bundle --platform=node --format=cjs --packages=external` (entry re-exports
`generateListing`, `listingInputsForCard`, `buildEbayAspects`) and `NODE_PATH=apps/web/node_modules node script.cjs`.
The script feeds main's own `listingInputsForCard` + `earlierBuildInputs` and writes every title/description it
would have written to a JSON beside the test (with a `source` commit key). The test then asserts the NEW
`generatedTextForms(newInputs)` contains every one. For a convex-test world, dump the stored card's inputs from a
scratch vitest (appendFileSync), strip the new-only keys, and feed those to main's bundle.

A recognition test that passes with the new generation disabled proves nothing: mutate (return `[]` from the new
generation) and confirm reds. Older-generation forms that drop the chips (NEO-693) coincide with a card-type-chip
title, so only staff-code (unknown raw) and alias scenarios actually exercise the new form.
