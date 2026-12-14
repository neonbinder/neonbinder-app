---
name: patterns-neo810-order-bearer-token
description: Second bearer kind on an existing public read (per-order token beside the label token) - what held, and the pins/fields that slipped
metadata:
  type: project
---

NEO-810 added `marketplaceSales.trackPageToken` as a second token kind answered
by the same public `publicTracking.scanPage` (label table first, sale table on
a miss). What held, and is the shape to ask for next time:

- One shape check (`SCAN_PAGE_TOKEN_RE`) before either index read; the sale
  index is never queried with an absent value; one `null` for every miss.
- The linked label is re-checked for the same owner before its scans join the
  order answer; the label's token never appears; the order page reads only its
  own sale, never the label's other orders.
- The owner mutation that mints the token (lazily, never rewritten) throws the
  same error for missing and foreign rows.
- Print-iframe logo: `https:` or raster `data:image/(png|jpeg|webp|gif)` only
  (svg+xml refused), attribute-escaped, constant `onerror`.

What slipped:

- **A returns field the page never reads.** `order.platform` went out on the
  public answer while no client code read it, and the test titled "no
  marketplace value reaches the answer" asserted the key list that included
  it. Grep the client for each new public field; unused = drop it.
- **Testing actions pinned outside the registry.** New fake-control actions
  were pinned in their feature test with bare `.rejects.toThrow()` (any throw
  passes, e.g. arg validation) and only one of three got the
  `TESTING_RESET_SECRET`-unset case. Ask for registry entries with the three
  message-matched cases. [[patterns-public-function-auth-registry]]
- **Guards-file pin not extended for the new answer branch.**
  [[patterns-public-surface-prs-skip-the-guards-file-pins]]
- **A per-item upstream read that holds the poll cursor on ANY failure** turns
  one permanently refusing item into a cursor that never advances. Treat a
  definite 4xx (not 429) as terminal for that item.

Related: [[patterns-neo764-public-bearer-scan-page]].
