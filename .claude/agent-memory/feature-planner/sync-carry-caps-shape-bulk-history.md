---
name: sync-carry-caps-shape-bulk-history
description: Nightly-sync ports (MLB/NFL/college) carry plan state in scheduler args capped at 8000 (CARRY_CAPS); a history that creates thousands per season must plan/apply per team, and a multi-MB source file is fetched once and staged
metadata:
  type: project
---

The sync chains (mlbSync, footballSync, their histories) run plan then apply, carrying created/asked keys in `scheduler.runAfter` args, capped by `lib/mlbSync/carryCaps.ts` (8000, under Convex's 8192-entry array limit). Past a cap the plan halts and writes nothing. The safety stop (1500 players created a night) sums every pass in one run.

**Why:** found planning NEO-772 (CFBD college sync, 2026-12-10): one college season creates ~18k players, so a per-season history phase halts, and a new college season's first night (~5k) would trip the shared stop and block the NFL night.

**How to apply:** when a new source creates in bulk, plan its history's plan→apply per team (not per season), give it its own run/lease/safety verdict, and if its file is multi-MB or its calls are budgeted, fetch once in a "use node" action and stage a slim blob in file storage for every step to read (delete at run end). Check carry and stop sizes before porting any sync. See [[mlb-stats-api-history-depth]].
