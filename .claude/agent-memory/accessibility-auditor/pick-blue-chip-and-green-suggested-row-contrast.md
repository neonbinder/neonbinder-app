---
name: pick-blue-chip-and-green-suggested-row-contrast
description: Measured pairs for the pressed pick-blue chip (SetUp/ui.tsx chipClass) and ink-2/ink-3 on the green suggested-row tint, both themes; plus render-phase live-line vs focus-rAF race
metadata:
  type: reference
---

Measured NEO-681 (2026-11-28), tokens from src/theme/tokens.ts:
- pressed chip `bg-pick-blue text-pick-blue-ink`: ink/fill 5.74 dark, 7.25 light; `neon-blue-text` edge on the fill 5.03 dark, 4.61 light. Edge on grounds: raised-deep 8.59/5.62, row-hover 3.66/5.02, chip 4.99/4.68 (dark/light). The fill itself is ~1.0-1.7 against every ground, so the edge + ink hue carry the pressed state.
- unpressed `border-control` is pre-existing weak on hovered grounds: 1.59 on dark row-hover, 2.16 on dark chip (1.4.11, shared token, not a call-site patch).
- green suggested row `bg-neon-green/20` (/30 hover) over raised-deep dark: ink-2 8.10 / 6.33, ink-3 4.58 / 3.58 (ink-3 fails on hover); over raised dark: ink-2 6.65 / 5.31, ink-3 3.76 / 3.00. Light: ink-2 >=10, ink-3 >=5.6 (passes).
- `chipClass` in components/SetUp/ui.tsx is module-private; only ChoiceChip and ChoiceRadioGroup (AttributesGrid) use it. Other files' `chipClass` (collection prototypes, card-requests) are unrelated local functions; grep before assuming a "shared" change spreads.

Pattern: a polite sr-only status set in the render that reaches a card is ~1 frame BEFORE the focus-placing rAF, so the focus announcement can cut it off; set it from/after the focus-placing rAF. A later async onLinked message replaces (not appends) the same line.
