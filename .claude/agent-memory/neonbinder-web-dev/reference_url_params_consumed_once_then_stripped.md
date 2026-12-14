---
name: url-params-consumed-once-then-stripped
description: Pattern for a page that takes one-shot link params (a scan, an amount), adds them to a stored stack and strips them with replace, so a refresh never re-adds
metadata:
  type: reference
---

A link param that means "add this" (`?sku=`, `?amt=`) is consumed once, then removed from the URL with `navigate(..., { replace: true })`.

- Guard with a ref holding the consumed key, and **reset it when the params are gone**. A ref keyed only on the search string blocks the same link scanned twice in a row, because after the strip the URL is the same string as before.
- Put the body in `useEffectEvent` and call it from a `useEffect` with the raw params (and any awaited query answer) as deps. StrictMode's doubled effect hits the ref guard.
- Wait for any lookup the param needs (an owner/rename query) before consuming; a `skip`ped query is `undefined`, a miss is `null`, so the two are not the same state.
- One effect for all the params: two effects that each `navigate` from the same render's `location.search` re-add the param the other stripped.
- Store the result under a per-seller localStorage key and write it from an effect, never from a `useState` initializer (StrictMode runs initializers twice).

Test it in a `MemoryRouter` with a probe rendering `useNavigationType()`: the strip must read `REPLACE`, a pay tap `PUSH`.

Mocking `useQuery` for such a page: return the **same object** for the same args. A component that copies a query result into state during render ("keep the last answer while a new one loads") loops forever on a mock that builds a new array per call.
