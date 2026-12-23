---
name: status-read-never-spreads-a-doc-and-a-sentinel-test-proves-it
description: A public status query names every returned field (no doc spread) and a test plants sentinels in the private fields, then asserts JSON.stringify of the answer contains neither the values nor the key names
metadata:
  type: reference
---

For a public read over a table that holds internal fields (actor id, Clerk session, starter id, marketplace platform value, candidate batch id), build the answer field by field and pin it with a sentinel-leak test: insert recognisable strings in those fields, call the function as admin, and `expect(JSON.stringify(result)).not.toContain(sentinel)` for each value and for each internal key name. The same test runs over the mutation that returns a count. Measure the read count with `convexTest({ schema, modules, transactionLimits: { documentsRead: N } })` and bisect N on a freshly seeded deployment per probe (the seed counts too if you seed through the capped client, so seed inside `t.run` and compare to a baseline).

How to apply: any admin status read an MCP or native client will call.
