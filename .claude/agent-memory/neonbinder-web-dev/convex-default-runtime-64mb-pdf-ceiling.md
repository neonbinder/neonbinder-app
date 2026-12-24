---
name: convex-default-runtime-64mb-pdf-ceiling
description: A default-runtime Convex action holds 64 MB; pdf.js reads a dense 10 MB PDF there but a ~16 MB one runs out of memory, so a server fetch caps PDFs lower than the browser's 20 MB
metadata:
  type: reference
---

- The default runtime (no `"use node"`) dies with "JavaScript execution ran out of memory (maximum memory usage: 64 MB)", and the action's `finally` never runs. Measured with a synthetic dense PDF: 300 pages, 30,000 lines, 10.7 MB reads in ~4 s; ~16 MB of real page content does not. Padding a PDF with unreferenced bytes proves nothing (pdf.js never parses it).
- Every copy counts: the fetch's chunks + the joined buffer, `file.arrayBuffer()` returning a slice, `bytes.slice()` inside `readPdfLines`. Hand back the buffer itself when the view fills it; keep a probe from holding two parses at once or it misreports the ceiling.
- A probe is a throwaway `internalAction` pushed to the worktree's own deployment, run with `npx convex run`, then deleted before commit (never commit a `zz*` probe).
- pdf.js on the server: legacy build + `globalThis.pdfjsWorker = await import(".../legacy/build/pdf.worker.mjs")` + a `structuredClone` that drops the transfer list while one parse runs (see `convex/lib/checklists/loadPdfjsServer.ts`). The worker module has no types: `// @ts-ignore TS7016` on that one import.
- A public action that calls `api.*` inside its own module needs an explicit handler return type (`Promise<Infer<typeof returnsValidator>>`) and typed `ctx.runQuery` results; otherwise TS7022/7023 circularity breaks the whole convex typecheck with unrelated "implicit any" errors in other modules.
- `export { importAction as import }` is accepted by Convex for a function named `import` (a reserved word), reachable as `api.<module>.import`.
