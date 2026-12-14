---
name: render-phase-latch-and-window-hook
description: react-hooks set-state-in-effect lint pushes one-way latches and transition counters into render-phase setState; a ".ts" hook file escapes the lint but not the rule's intent
metadata:
  type: reference
---

A latch that must flip once (small box that turns out big) or a counter that ticks on a URL-param going non-null to null belongs in render-phase state adjustment (`if (x !== prev) { setPrev(x); setLatch(...) }`), not an effect: the `react-hooks/set-state-in-effect` rule fails the effect form in `.tsx`. A `.ts` hook file is not linted at all (see [[project_eslint_flat_config_skips_tsx]]), so keep the effect-free shape anyway.

A windowed reader hook (paged server cursor, generation counter so superseded async reads drop results) keeps the window in `useState` plus a ref mirror, and re-reads on the signature of the expected counts, not on every render.
