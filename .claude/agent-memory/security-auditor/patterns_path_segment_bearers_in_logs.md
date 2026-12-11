---
name: path-segment-bearers-in-logs
description: Stripping the query string is not enough to make a logged request path safe; apps/web has path-segment bearers (/track/:token)
metadata:
  type: project
---

A log line that prints a request path "without its query" still leaks a bearer
when the route carries the token in a path segment. apps/web's `/track/:token`
(buyer scan page) is one: Sentry replay blocks it, vercel.json sets no-referrer
on it, and E2E specs navigate to real minted tokens through the Playwright
bypass proxy. Seen on NEO-789, where the proxy began logging `METHOD path` on
every error and every client disconnect.

**Why:** Actions logs are public; "client gone" style logs fire on routine
navigation, not only on failures.

**How to apply:** when a diff logs a URL path (proxies, fetch wrappers, CI
scripts), grep `src/main.tsx` routes and Sentry's replay block list for
path-carried tokens, and ask for segment redaction (route template, or redact
long base64url segments) plus a test with a `/track/<token>` path.
Related: [[signed-url-scrub-coverage]], [[playwright-report-exposure]].
