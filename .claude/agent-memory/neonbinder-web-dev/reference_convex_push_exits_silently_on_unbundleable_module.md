---
name: convex-push-exits-silently-on-unbundleable-module
description: npx convex dev --once exits 1 with NO error text when a convex/ module imports something esbuild cannot bundle (Vite ?url, modern pdfjs-dist); bisect by stubbing the module; pdf.js runs in a Convex action via the legacy build
metadata:
  type: reference
---

- A silent `convex dev --once` exit 1 (stops after "Bundling component schemas", `-v` and a TTY add nothing) means a module in the convex/ import graph failed to bundle. Plain esbuild with the same flags may still succeed, so do not trust it. Bisect: stub the module's exports, then add imports back one at a time.
- `lib/checklists/read-pdf-lines.ts` cannot be imported from convex/ as is: its `loadPdfjs` has `import("pdfjs-dist")` (modern build) and `import("pdfjs-dist/build/pdf.worker.min.mjs?url")` (Vite suffix), and either one alone stops the push. `read-checklist-file.ts` pulls it in transitively. The legacy build (`pdfjs-dist/legacy/build/pdf.mjs` + `pdf.worker.mjs`) bundles and runs.
- pdf.js in a Convex action (default runtime or `"use node"`): set `globalThis.pdfjsWorker = await import(".../legacy/build/pdf.worker.mjs")` (main-thread fake worker, no workerSrc), and in the DEFAULT runtime wrap `structuredClone` to ignore the transfer list (pdf.js posts messages with one; the runtime throws `DataCloneError: structuredClone with transfer not supported`). Output matched the corpus snapshots except pdf.js's per-process `g_d<N>_` font ids.
- `parseChecklistInput` needs `nameTags` (required since NEO-915); corpus tests get it from `lib/testing/checklist-parse-starting-tags`. A server caller must pass the set's own list.
- Default runtime was ~5-8x faster than `"use node"` on the same bytes (2 MB xlsx, 27k rows: ~2 s vs ~16 s; 360 KB PDF: ~1.3 s vs ~10 s).
