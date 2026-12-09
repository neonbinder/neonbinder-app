---
name: text-filter-denylists-are-partial
description: How to audit regex filters on attacker-controlled text shown publicly (domain/TLD denylists, NFKC, allowed punctuation); probe empirically, not by reading
metadata:
  type: feedback
---

A filter that refuses "spaced-out domains" by listing TLDs after a dot (`\.\s*(?:com|net|...)\b`) is a denylist: every unlisted TLD ("x. live", "x. store", "x. tv") still passes, and obfuscations the character allowlist permits ("x(.)com", "x (dot) com", "e.v.i.l.live", "x'.live", "x.-com") pass regardless. Widening the list cannot close the class; adding short English-word TLDs (to, me, in, it, co, de) refuses real sentence text after a period.

**Why:** a dot-then-space-then-word is also how legitimate carrier text reads ("ST. LOUIS", "Hub. Departed"), so no regex separates the two cleanly. The safe property is the fail-closed fallback (status label), the closed character set, no "://"/www, and the text never being linkified.

**How to apply:** when auditing such a filter, run a quick node probe (copy the regexes into a scratchpad script, NFKC-normalise first) with unlisted TLDs, full-width and NBSP/ideographic-space variants, mixed case, and each punctuation mark in the allowlist. Report the residual as a note with an explicit accepted-risk comment in code rather than demanding an ever-longer list; flag new list entries that are common English words as false-positive cost. Check that test rows actually exercise the new branch (a "x .tld" row is caught by the space-before-dot branch, not the TLD list). See [[public-surface-text-from-webhooks]].
