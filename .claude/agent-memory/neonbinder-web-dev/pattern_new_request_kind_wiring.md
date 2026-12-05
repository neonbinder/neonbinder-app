---
name: pattern_new_request_kind_wiring
description: Wiring a new `requests` kind (NEO-381 `photo`) in apps/web Convex — Extract not Exclude, where kinds are hand-listed, and where the reopen rule lives
metadata:
  type: project
---

When a request kind is added (schema literal + `requestValidator` member):

- Kind modules typed `Exclude<Doc<"requests">, { kind: "sync" }>` silently widen to the new kind and then break on its `subject`/`detail`. Use `Extract<…, { kind: "card" | "set" }>` plus a type-guard (`isCatalogRequest`) in place of `r.kind !== "sync"` filters.
- Hand-listed kind loops: `collectionRequests` (`checkCaps`, `mine`, `waitingRequests`, `queue`), `crewDesk` (`mine`, `waiting`); `requests.ts` (`NewRequest`, `createRequest` switch, `subjectValidator`, `collectorRequestValidator` + `collectorRequestOf`, `adminRequestValidator`). `noticeValidator` and `requests.queue` take every kind automatically.
- A kind whose decisions change data has `threadResolutions: []` and its own approve/decline with a private `decide` (closeRequest if open, else postMessage closed) — copy `collectionRequests.decide`.
- Reopen-on-reply lives only in `requests.postMessage` (`reopening`); a per-kind exception goes there.
- The global reset drains every request in `resetCardRequestsBatch`, so a side table carrying `requestId` needs its own reset step before it.

**Why:** the schema-only commit leaves 16 typecheck errors whose fix sites are these lists. **How to apply:** grep `"card", "set"` and `kind !== "sync"` first. Related: convex-schema-specialist's request-kind-widening-blast-radius.
