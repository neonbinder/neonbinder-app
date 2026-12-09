---
name: patterns-neo764-public-bearer-scan-page
description: Logged-out bearer-link page showing seller-forgeable carrier text, plus static per-route OG copies of index.html - where to filter, what Replay still records, what the copies must keep
metadata:
  type: project
---

NEO-764 plan: `/track/<token>` shows a label's scans to anyone holding the
link. The scan text arrives by webhook and a seller can forge it (they can read
their own webhook secret in the carrier dashboard).

- **Filter seller-forgeable text at the public read, not at ingest.** The read
  covers every write path (webhook, buy response, manual refresh) and rows
  stored before the rule existed. Text-only rendering stops XSS but not
  phishing on our domain. A phishing report can get the whole domain flagged by
  Safe Browsing. The rule that held: an ASCII allowlist, refuse URL, domain,
  `@` or 7+ digit runs, fall back to the fixed status word. City and state get
  shape checks. Status goes out as a literal union, never the raw string.
- **Replay residual is more than the Meta frame.** `replay_event.urls` and
  `request.url` carry `location.href`, and `replaysOnErrorSampleRate: 1.0`
  records every errored session. A bearer in the PATH cannot be taken off the
  address the way NEO-434's query params were. The fix is to leave Replay out
  at init when the path matches. Buyers arrive by cold load.
- **Same-origin proxy rewrites (`/ingest`, `/monitoring`) get the FULL
  Referer** under strict-origin-when-cross-origin, and the proxy forwards it to
  the vendor. A bearer-path page wants `no-referrer`.
- **Static OG copies of index.html:** generate them from `dist/index.html` in
  the build, never commit them. A test asserts that each copy equals index.html
  except the OG and title tags. That keeps the referrer meta, the hash-pinned
  inline script and the entry chunk. Static OG is also why an unfurler that
  fetches the link gets no data. Never add a function-rendered OG for a bearer
  route.
- The public-function registry needs both files: an "answers anonymous" entry,
  and a guards-file pin that seeds every forbidden field and searches the
  stringified result. [[patterns-public-surface-prs-skip-the-guards-file-pins]]

Related: [[patterns-postage-label-trust-boundary]], [[patterns-signed-url-scrub-coverage]].

Code-stage findings (NEO-764 diff review):

- **PostHog recording on a bearer-path page.** posthog-js (checked at 1.444)
  sends `$snapshot` through `capture()`, so `before_send` sees it. Only
  FullSnapshot, Mutation and StyleSheetRule events are gzipped to strings. The
  Meta event (`href`) stays plain JSON, so a URL scrub reaches it. An href
  inside a FullSnapshot cannot be scrubbed, so it needs `blockSelector`.
  Re-check both after a posthog-js bump. Turning recording off on the path is
  the sturdier fix.
- **PostHog cookie.** `$initial_person_info` (first URL, referrer) is one of
  the cookie-persisted keys. A bearer in the first-landed path is stored in a
  long-lived first-party cookie, possibly on the parent domain, and no
  `before_send` touches that. The exposure is on the device only.
- **OG origin.** `VERCEL_URL` on a preview build is harmless, because the page
  is already served from that host. The production risk is a staged
  `--skip-domain` build. Pin it with an explicit build env, not a fallback.

Delta-stage findings (spaced-domain hardening):

- **A new refusal added to one field must reach every sibling field on the
  same line.** The spaced-domain check (`evil .com`) went into the message
  filter only. The city allowlist takes letters, spaces and dots, so a forger
  moves the payload to the city, which the page renders right beside the
  message. Run the attack strings through each field's filter, not just the
  one named in the brief.
- **A spaced-dot regex also matches real abbreviations** (`ST. LOUIS`,
  `U.S. Postal`, `Hub. Departed`). In the message that only degrades to the
  status word. In a city it would drop real towns. A TLD word list after the
  dot is the narrower fix.
- **Case of a bearer path.** React Router routes match case-insensitively by
  default, and the PostHog bearer check does too. Whether Vercel's `source`
  header and rewrite rules do was not verified (path-to-regexp's own default
  ignores case). If they match case-sensitively, `/TRACK/<token>` renders the
  page without `no-referrer` or the static OG copy. Mark a bearer route
  `caseSensitive`, or check on a preview.
