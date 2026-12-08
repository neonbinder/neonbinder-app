---
name: set-up-fetch-line-node-hop-is-structural
description: setUpFetch.fetchLine (V8) reaches the BSC/SL adapters only through runAction because they are "use node"; the BSC "in flight 2" constant is a browser limiter, the server gate is a rate bucket
metadata:
  type: reference
---

- `fetchLine` lives in a V8 module (it sits beside internalMutations), and
  `adapters/buysportscards.ts` / `sportlots.ts` are `"use node"` (google-auth-library),
  so a direct call is impossible: the nested `ctx.runAction` is the runtime boundary.
  Dropping it means moving `fetchLine` to a node file (new `api.*` path the browser
  calls) AND extracting the adapter handlers into plain functions; the Lambda
  invocation cost just moves to the top-level call, so the saving is small.
- `MAX_IN_FLIGHT_PER_SIDE = 2` is `components/SetSelector/base-match-probe.ts`
  (a browser limiter). The server's `bscCallGate` is a breaker + token bucket per
  gate key (rate, not concurrency); concurrency is bounded by how many fetchLine
  calls the browser keeps out.
- Batch mutations that replace N serial point-writes (`declareLines`): point-read each
  line with `headerForKey` (never the whole range up front: a batch of existing lines
  must not read what concurrent `fetchLine` header writes touch), keep a Map keyed
  side+key (first header wins on a duplicate) so a repeat behaves like the serial
  second call, and read the cap range lazily once at the first NEW line, then count
  inserts. Test equality against a twin set run serially, and count range reads by
  calling `_handler` with a Proxy over `ctx.db`.

Related: [[convex-test-spy-handler-to-count-calls]].
