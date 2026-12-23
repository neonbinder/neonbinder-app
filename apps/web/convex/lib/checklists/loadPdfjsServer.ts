/**
 * NEO-941 — pdf.js for a Convex action (the default runtime), the server's
 * counterpart of `lib/checklists/load-pdfjs.browser.ts`.
 *
 * Step 0 spike (2026-12-22): every corpus fixture parses identically in the
 * default runtime, which is several times faster than `"use node"`. Two things
 * make pdf.js run there:
 *
 *  - the legacy build (`pdfjs-dist/legacy/build/pdf.mjs`), with its worker
 *    module imported here and handed over as `globalThis.pdfjsWorker`, so pdf.js
 *    runs its worker on the main thread instead of looking for a Worker;
 *  - `structuredClone` that drops the transfer list. pdf.js clones messages with
 *    `{ transfer }`, which the runtime does not take. The wrapper stands only
 *    while a parse is in flight (counted, so two parses in one isolate share it)
 *    and is put back when the last one ends.
 *
 * The reader itself is the production one (`readPdfLines`), with its page,
 * item and line caps and its own deadline; this file only supplies pdf.js.
 */
import type { ChecklistFileReaders } from "../../../lib/checklists/read-checklist-file";
import { readPdfLines, type PdfjsModule } from "../../../lib/checklists/read-pdf-lines";

let loaded: Promise<PdfjsModule> | null = null;

/** pdf.js (legacy build) with its worker module in place; loaded once per isolate. */
export function loadPdfjsServer(): Promise<PdfjsModule> {
  loaded ??= (async () => {
    const [pdfjs, worker] = await Promise.all([
      import("pdfjs-dist/legacy/build/pdf.mjs"),
      // pdf.js ships no declaration for its worker module.
      // @ts-ignore TS7016
      import("pdfjs-dist/legacy/build/pdf.worker.mjs"),
    ]);
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return pdfjs as unknown as PdfjsModule;
  })().catch((error) => {
    loaded = null;
    throw error;
  });
  return loaded;
}

let parsesInFlight = 0;
let realStructuredClone: typeof structuredClone | null = null;

/** Runs `work` with a `structuredClone` that ignores the transfer list, then restores the real one. */
export async function withoutTransferList<T>(work: () => Promise<T>): Promise<T> {
  if (parsesInFlight === 0) {
    realStructuredClone = globalThis.structuredClone;
    const real = realStructuredClone;
    globalThis.structuredClone = ((value: unknown) => real(value)) as typeof structuredClone;
  }
  parsesInFlight += 1;
  try {
    return await work();
  } finally {
    parsesInFlight -= 1;
    if (parsesInFlight === 0 && realStructuredClone) {
      globalThis.structuredClone = realStructuredClone;
      realStructuredClone = null;
    }
  }
}

/** The readers an action hands `readChecklistFile`: the PDF reader with the server's pdf.js. */
export const serverChecklistReaders: ChecklistFileReaders = {
  readPdf: (bytes) =>
    withoutTransferList(async () => readPdfLines(bytes, { pdfjs: await loadPdfjsServer() })),
};
