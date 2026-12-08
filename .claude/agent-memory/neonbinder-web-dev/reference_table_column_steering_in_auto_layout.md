---
name: table-column-steering-in-auto-layout
description: How to steer an auto-layout table's columns in Chrome (th width hints, min-width ignored on cells, container-query hints, zsh arg splitting in probes)
metadata:
  type: reference
---

In an auto-layout table, `min-width` on a th/td does nothing in Chrome; `width` on a th acts as that column's max-content (w-1 = min-content), and the spare room is shared by (max - min) per column, so a column holding one long cell (a problem note) grabs most of it. Steer with `width` hints on headers, gated by container queries (`@max-[90rem]:w-1`, `@min-[62rem]:w-[10.5rem]`) so wide screens keep content widths. Tailwind needs the literal class string (no `${const}:class` interpolation). Probe by setting `th.style.width` in a scratch Playwright script and reading row height / line-height; in zsh pass args as `${=var}` or the script gets one argument and the probe silently measures the baseline.
