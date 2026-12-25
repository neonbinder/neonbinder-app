---
name: patterns-clipboard-by-paste-and-vercel-only-request-specs
description: Prove a Copy button's clipboard by pasting into a labelled setContent field (no evaluate); request-level specs of vercel.json/build output pass only on the Vercel preview, and previews always carry X-Robots-Tag noindex
metadata:
  type: feedback
---

**Clipboard value without `page.evaluate` (NEO-764).** Grant `clipboard-read`/`clipboard-write`
on the context, press the Copy button, assert its own `role=status` text, then open a second page
in the SAME context, `setContent('<label>Message to the buyer <input type="text"></label>')`,
`getByLabel(...).focus()`, `keyboard.press("ControlOrMeta+V")`, `toHaveValue(origin + href)`.
Proven green on headless Chromium, desktop and mobile projects (NEO-972). Use a `<textarea>`, not an
input, when "exactly this text" matters: an input drops line breaks. A select-on-focus box is proven
the same way: `focus()`, `ControlOrMeta+C`, paste. Order the copies so the clipboard held another
text before each one, or a copy that did nothing stays green. Never `evaluate` a clipboard read.

**Why:** the perceivable-handles rule bans `evaluate`; a paste is what the user actually does.

**Request-level specs of the deployed build.** `request.get` against baseURL reaches the Vercel
preview in CI (localhost:3000 is the bypass proxy, which passes response headers through), but
local Vite dev has no build post-steps and no `vercel.json` headers/rewrites. GUIDE has no
"preview-only" mark (as of 2026-12-08): write it to run everywhere, put the reason in the first
assert's message, and let CI prove it. Never a skip.

**Vercel adds `X-Robots-Tag: noindex` to every preview deployment** (and to production's unique
deployment URLs). An "absent on /" negative is red on every preview; prove a path-scoped header
rule with a header Vercel does not add (e.g. `Referrer-Policy`) instead.

**`plant` cannot prove a new og assert locally** (NEO-804, `share-previews.spec.ts`): the spec is
red on Vite dev at the FIRST og:title ("/"), so any planted break reads "RED (--expect not
matched)". Don't spend a run on it. Local evidence instead: a scratchpad node script that imports
`applyPreview`/`PREVIEWS` from `scripts/og-previews.mjs` and runs the spec's own `meta()` regex on
the output (catches escaping such as `&#39;`); the rewrite order is pinned by
`scripts/og-previews.test.mjs`. Say in the report that CI on the preview is the live proof.

**How to apply:** Copy-button specs; og/meta/header specs (`scripts/og-previews.mjs`, `vercel.json`).
