---
name: convex-websocket-transition-holds-every-query
description: Convex's websocket client answers a query-set change as one Transition, sent when its slowest query finishes, so a slow useConvex().query holds every subscription back; heavy one-off reads go on a ConvexHttpClient lane instead
metadata:
  type: feedback
---

`useConvex().query(...)` rides the same websocket as every `useQuery`. The client gets one Transition per query-set change, sent only once the slowest query in it has finished, so a 50 ms read can wait seconds behind a heavy one. Removing a page-wide "wait for everything" gate alone does not make sections fill independently.

**Why:** found on the dashboard (NEO-845): all sections landed together even after each had its own state.

**How to apply:** a heavy read-once goes through `ConvexHttpClient` (`convex/browser`) with Clerk's "convex" JWT (`src/hooks/useOneOffQuery.ts`): token asked of Clerk per read, a client per read, wait for `isLoaded && isSignedIn`, never log the token. Light reads stay subscribed. Hold each section's last answer in the hook (a `useState` box written only by a render that has a value, like `useCardMap`'s hold), not in the page, so a re-read never drops a filled section. A test that proves the lane gives `useConvex` a spy `query` and expects zero calls.
