---
name: logging-remote-error-bodies
description: Logging a sanitised excerpt of an upstream error page (NEO-926 Wikidata) — quadratic tag-strip regex, control chars, request echo, 403-as-retryable vs Retry-After
metadata:
  type: project
---

When an adapter logs an excerpt of a non-OK upstream body, check four things.

- **Cap before regex, not after.** `/<[^>]*>/g` is quadratic on a run of unclosed `<`
  (measured: 40 KB of `<` = 3.4 s, 80 KB = 13.7 s of synchronous CPU in V8; the
  fetch AbortSignal cannot interrupt it). `<(style|script)\b[^>]*>[\s\S]*?<\/\1>` is
  quadratic on repeated unclosed openers. A 200-char cap applied at the END protects
  nothing. Fix: slice the raw body to a few KB first, and read a bounded prefix
  (stream reader with a byte cap) instead of `response.text()`.
- **`\s+` collapse is not control-char stripping.** ESC (ANSI/OSC sequences reach an
  operator's terminal via `npx convex logs`), NUL, U+0085, bidi overrides (U+202E) all
  survive. Strip `\p{Cc}\p{Cf}` (same rule as [[listing-text-trust-path]]).
- **The upstream may echo the request.** Query engines (Blazegraph/WDQS style
  `queryStr=`) put the query text, with operator-typed names, in 400/500 bodies. If the
  sanitiser falls back to "first N chars" when its marker line is absent, the query is
  logged. Fix: log detail only when the expected marker line is found, else status only.
- **Making 403 retryable.** Check the in-call retry honours `Retry-After`, and count
  amplification: (in-call attempts) x (pool ladder attempts) per item, times pool
  parallelism with a backlog. A ban-style 403 retried at a fixed 1.5 s is the
  "ignores throttling" pattern providers escalate on.

Verifying the fix (delta round):

- `Promise.race(read(), timer)` with `reader.cancel().catch(() => {})` in `finally`
  is clean: race subscribes to `read()` (no unhandled reject), cancel resolves a
  pending `read()` as done, an underlying `cancel` that throws arrives as a
  rejection. Prove the cap and the cancel against a raw `net` server streaming an
  endless chunked body; the socket closes.
- Node's undici rejects a response whose header value holds a control char (ESC,
  DEL), so a header logged verbatim cannot carry terminal escapes; body text can.
- A case-insensitive `Error:` marker also matches lower-case "error:" in echoed
  text; prefer the upstream's exact shape.
- Statuses whose body is no longer read leave it unconsumed (undici holds the
  connection until GC): hygiene, `body?.cancel()`.
- Measure "fast failure" at header arrival, before the body read.
