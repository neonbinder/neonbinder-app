---
name: rebuild-loses-hand-patched-generated-files
description: An offline build script that regenerates its load files undoes any earlier hand edit to them; diff the rebuild against a backup before trusting it, keep corrections in an overrides file
metadata:
  type: reference
---

A one-off driver's `build` step rewrites its output files from a cache. An earlier ticket's script had patched six rows of the output by hand (re-split names), so the first rebuild silently reverted them. Found only by diffing the new output against a copy taken before the build (name/location/aliases changes on keys that were not meant to change).

How to apply: copy every generated file to a `*.pre-<ticket>.bak` before the first rebuild, diff by key afterwards (new keys, gone keys, changed fields per field), and move any hand correction into an overrides file the build applies by key. Related: when a window floor moves, an era first seen at the old floor stops taking its earlier start date; those rows change under the same key, so a "send only new keys" mode must not re-send them.
