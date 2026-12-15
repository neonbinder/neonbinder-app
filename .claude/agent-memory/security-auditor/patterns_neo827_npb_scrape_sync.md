---
name: patterns-neo827-npb-scrape-sync
description: HTML-scrape nightly (npb.jp, NEO-827) — what held (fixed origin + id regex before URL, streamed byte cap, plan-only reads, per-mutation flag) and what to look for (lazy-regex quadratic, redirect follow, real names/ids in tests)
metadata:
  type: project
---

Audit of the first HTML-scraping nightly (NEO-827, 2026-12-14). Held:

- URL built only from a fixed origin + regex-checked ids (`^\d{8}$`, `^\d{7}$`,
  `^[a-z]{1,2}$`); a bad id returns `{ok:false}` before any fetch.
- Bounded reader: declared Content-Length refusal, then a running byte count on
  the (decompressed) stream, under `AbortSignal.timeout`. Retry-After honoured
  only as digits and only up to a ceiling; longer = stop, not wait.
- Reads happen in the plan phase only; the apply consumes the carried rows, so
  an upstream that stalls a step past the action limit kills a step that has
  written nothing (lease expiry is the recovery).
- Same shape as [[patterns-neo677-nightly-external-sync]]: every apply
  mutation and the sweep assert the env flag; nothing new is public; the
  suggestion view keeps `sourceId` server-side.

Look for in the next scraper:

- **Global regex with a lazy `[\s\S]*?` up to a closing tag**: on a page with
  many openers and no closer each match scans to the end, O(n^2) on a
  ~1.5M-char cap. Bound the window (`[\s\S]{0,N}?`) or slice per chunk, as the
  per-row `slice(0, 2000)` does.
- **`fetch` follows redirects by default**: a fixed origin is only fixed until
  the host redirects. `redirect: "error"` (or check `response.url`'s origin).
- **Tests with real people**: a real name + birth year + the source's real id in
  a public test is real data even if facts; fixture ranges ("99…") exist for this.
- Testing seeds: the fixture-range guard must cover every new slot on BOTH the
  arg and the already-held value (seed suggestion + seed links); checked here.
- The team doc validator returns `externalIds` to signed-in readers, so every
  new team slot is client-visible (precedent: mlbamId, cfbdTeamId); the client
  pin (`SOURCE_ID_NAMES`) only stops client code from reading it.
