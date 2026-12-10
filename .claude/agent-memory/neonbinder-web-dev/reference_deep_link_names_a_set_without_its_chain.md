---
name: deep-link-names-a-set-without-its-chain
description: The Set Builder drill lives in the URL as a full chain, so a link that names only `?set=` must be resolved to the chain (one-shot getAncestorChain, replace) before the cascade mounts, or useDrillUrlState rewrites it away
metadata:
  type: reference
---

`useDrillUrlState.canonicalPrefix` keeps only a contiguous prefix from the
root, so `?set=<id>` with no sport/year/brand is dropped and the URL rewritten
without it. A link into the Set Builder on one set therefore needs the chain:
`components/SetSelector/SetDeepLinkResolver.tsx` reads
`getAncestorChain` once through `useConvex().query` (not `useQuery`, so a
string that is no id fails in a handler and not into the error boundary),
checks the chain is sport/year/manufacturer/setName ending at that id, and
writes `serializeDrillPath(ids, prev)` with `replace`. The page mounts the
cascade only when `bareSetParam` is null, otherwise it would race the drill's
own truncation. A non-set, a missing row or a failed read drops `set` and the
Set Builder opens as it always did.

Mocking: a page test that mocks `convex/react` with only `useQuery` needs the
resolver mocked (or `useConvex` added); keep any hook that needs a new client
call out of the always-rendered path so existing page tests stay untouched.
