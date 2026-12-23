/**
 * Browser-only: pdf.js and its worker, imported on first use.
 *
 * Split out of `read-pdf-lines.ts` (NEO-941) so the reader itself holds no
 * Vite-only import and can run where Vite does not (a Convex action injects
 * its own loader). The worker's URL comes from Vite (`?url`), so it is
 * emitted beside our own assets and served from our origin.
 */
import type * as Pdfjs from "pdfjs-dist";
import type { ChecklistFileReaders } from "./read-checklist-file";

type PdfjsModule = Pick<typeof Pdfjs, "getDocument">;

export async function loadPdfjs(): Promise<PdfjsModule> {
  const [pdfjs, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/**
 * The readers the web screens hand `readChecklistFile`: the PDF reader with
 * the browser's pdf.js injected. Both modules load only when a PDF is chosen.
 */
export const browserChecklistReaders: ChecklistFileReaders = {
  readPdf: async (bytes) => {
    // The loader goes in as a function: `readPdfLines` awaits it inside its
    // own try and timer, so a failed chunk load reads as "malformed".
    const { readPdfLines } = await import("./read-pdf-lines");
    return readPdfLines(bytes, { pdfjs: loadPdfjs });
  },
};
