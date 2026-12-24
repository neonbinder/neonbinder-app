---
name: reference-vi-mock-of-an-action-module-can-miss-one-export
description: convex-test with vi.mock of a whole Convex module — one overridden action kept running the real handler; mock the adapter underneath instead
metadata:
  type: reference
---

Mocking `./baseMatchProbe` (a module of public actions) with `{ ...actual, probeX: action({...}) }` worked for one action and
silently ran the REAL handler for another (real token fetch, then the network guard). Don't debug the mock: mock the
internal adapter the real action calls (`internal.adapters.sportlots.probeSlListcardsBatch`), which also keeps the real
validation and shaping code under test. Also: a marketplace id fixture must match the real id shape (SportLots ids are
digits only, `SL_PROBE_ID_PATTERN`), or the real validator refuses before the mock is reached.
Related: [[reference-component-tests-hand-build-the-api-mock]].
