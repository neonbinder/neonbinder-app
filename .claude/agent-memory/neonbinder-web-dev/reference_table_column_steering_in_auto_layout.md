---
name: table-column-steering-in-auto-layout
description: How to steer an auto-layout table's columns in Chrome (th width hints, min-width ignored on cells, container-query hints, zsh arg splitting in probes)
metadata:
  type: reference
---

In an auto-layout table, `min-width` on a th/td does nothing in Chrome; `width` on a th acts as that column's max-content (w-1 = min-content), and the spare room is shared by (max - min) per column, so a column holding one long cell (a problem note) grabs most of it. Steer with `width` hints on headers, gated by container queries (`@max-[90rem]:w-1`, `@min-[62rem]:w-[10.5rem]`) so wide screens keep content widths. Tailwind needs the literal class string (no `${const}:class` interpolation). Probe by setting `th.style.width` in a scratch Playwright script and reading row height / line-height; in zsh pass args as `${=var}` or the script gets one argument and the probe silently measures the baseline.

Tuning a width hint: do not guess, sweep it. In a probe set `th.style.width` to each candidate (none, 1px, 8/9/10.5rem, auto) at 1024/1100/1200/1240/1280/1440/1700 and count rows taller than one line plus the named must-be-one-line rows per width; the best value is rarely the first one tried (NEO-753: 10.5rem to 8rem fixed a wrapped row at 1240 and 1280 once the chip left the column). A fixed hint that helps at one width can hurt at another, so keep the breakpoints that win and drop only values that lose everywhere.
