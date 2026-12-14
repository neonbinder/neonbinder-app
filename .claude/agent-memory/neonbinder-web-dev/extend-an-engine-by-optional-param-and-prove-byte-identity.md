---
name: extend-an-engine-by-optional-param-and-prove-byte-identity
description: Reusing a print/render engine for a second product (NEO-831 price sticker): add optional defaulted params + exports, then prove old output unchanged with a throwaway old-vs-new test
metadata:
  type: feedback
---

When a second sheet must reuse an existing print engine (order sticker -> price sticker), extend it with optional defaulted params and exports (`ec = "Q"`, an `own?` override) rather than copying pieces. Extract shared markup (page html, css) into exported helpers the old builder also calls.

**Why:** Jason asked "are you using the existing code?" (2026-12-14); copies drift. The old output must stay byte-identical.

**How to apply:** prove identity with a throwaway test: `git show HEAD:<file> > zz-old.ts`, `toEqual` old vs new builder outputs across URLs/captions/logo, run, delete both files. The existing suite passing is not proof of byte identity.

Also: `QrCodeSvg` `centerText` draws its own "$" for <=3 digits (not 4), so pass bare digits; Lexend must be embedded via `embeddedQrFontCss()` (fetch, async) and passed into the pure builder as a string, so tests never hit the network guard. `.ts` files are not eslint-configured (baseline warning).
