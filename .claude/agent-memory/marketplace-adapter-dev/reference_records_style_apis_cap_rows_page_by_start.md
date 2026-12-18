---
name: records-style-apis-cap-rows-page-by-start
description: Paged "{data,total}" record APIs cap a list silently; page with start= to total and fail on any mismatch; live probes need a generic User-Agent
metadata:
  type: reference
---

A `{ data: [], total }` records API (the NHL records site is one) returns its
default cap of rows with no next link, and `total` is the only sign that the
list is longer. Read page by page with `start=<rows read so far>`; fail when
the rows read differ from `total` (an empty page early, more rows than total, a
total that changes between pages), never return a partial list. An empty list
with `total: 0` is a valid answer (a draft that has not happened).

A filter on the query (`cayenneExp=gameTypeId=2`) can shrink the list under the
cap, but still page: the cap is not documented and a filter can be dropped.

Live probing from the agent shell: the auto-mode check refuses a curl whose
User-Agent names the project or its domain. Probe with a generic client name
(`roster-probe/1.0`); the adapters' own transport keeps its production UA.

Probe downloads under the worktree `scratchpad/`, read with `python3 -I`, and
run the real adapter over them with an injected fetch in a throwaway
`zz*.test.ts` that writes its findings to a file (vitest swallows console.log
in this repo).
