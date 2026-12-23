---
name: client-query-types-come-from-the-handler-not-returns
description: A returns-validator optional field can be missing from useQuery's type; the client type is inferred from the handler's return
metadata:
  type: reference
---

A Convex function's client-side return type is inferred from the **handler**, not from
`returns:`. A handler with two branches that return different shapes (one adds a field
the validator marks optional) can give a `useQuery` type with that field absent, so
`c.title` fails to type-check while the runtime value has it.

**How to apply:** widen at the call site (`const list: (Row & { title?: string })[] = hits ?? []`)
or give the handler an explicit return type. Only a root-`tsc` pass over the component
shows it; `npm run typecheck` covers convex only.
