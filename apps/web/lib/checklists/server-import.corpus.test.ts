/**
 * NEO-941 (P2-A, "Parse parity") — the server's checklist read equals the
 * panel's on every fixture in `playwright/fixtures/checklists/`.
 *
 * The panel reads a file with `readChecklistFile` (pdf.js with its own worker)
 * and parses it with `readChecklistSections`, the deployment's name tags and the
 * set's year. The server's import (`readImportFile`, the core of
 * `publishedChecklistImport`) reads the same bytes with pdf.js's legacy build run
 * on the main thread (`loadPdfjsServer`). The two must come out identical: the
 * sections, every row, every skipped line and every left-out section.
 *
 * Lives under `lib/` (a node test) because pdf.js's worker is real here; the
 * action itself is tested in `convex/publishedChecklistImport.test.ts`. The
 * set year is the file name's leading four digits, as the corpus test does.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { STARTING_NAME_TAGS } from "@/lib/cards/staff-code-tokens";
import { readImportFile, readImportText } from "@/convex/lib/checklists/importRead";
import { checkPastedChecklistText } from "@/convex/lib/checklists/pastedChecklistText";
import { serverChecklistReaders } from "@/convex/lib/checklists/loadPdfjsServer";
import { readChecklistFile, readChecklistSections } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "../../playwright/fixtures/checklists");
const FILES = readdirSync(FIXTURES)
  .filter((f) => [".csv", ".tsv", ".txt", ".xlsx", ".pdf"].includes(extname(f).toLowerCase()))
  .sort();

/** pdf.js for Node, as the panel's own corpus test loads it. */
async function nodePdfjs() {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
  ).href;
  return pdfjs;
}

/** What the panel does with a chosen file. */
async function panelRead(name: string, bytes: Buffer, setYear: string | null) {
  const read = await readChecklistFile(
    {
      name,
      size: bytes.length,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    },
    extname(name).toLowerCase() === ".pdf"
      ? { readPdf: async (b) => readPdfLines(b, { pdfjs: await nodePdfjs() }) }
      : {},
  );
  if (!read.ok) return { refused: read.message };
  return { sections: readChecklistSections(read.input, { setYear, nameTags: STARTING_NAME_TAGS }) };
}

describe("the server's checklist read equals the panel's on every corpus fixture", () => {
  it("finds the fixtures", () => {
    expect(FILES.length).toBeGreaterThan(30);
    expect(new Set(FILES.map((f) => extname(f).toLowerCase()))).toEqual(new Set([".csv", ".pdf", ".xlsx"]));
  });

  for (const name of FILES) {
    it(`${name}: the same sections, rows, skipped lines and left-out sections`, async () => {
      const bytes = readFileSync(join(FIXTURES, name));
      const setYear = /^(\d{4})/.exec(name)?.[1] ?? null;
      const panel = await panelRead(name, bytes, setYear);
      const server = await readImportFile(name, bytes, "link", {
        nameTags: STARTING_NAME_TAGS,
        setYear,
        readers: serverChecklistReaders,
      });
      if ("refused" in panel) {
        expect(server).toEqual({ ok: false, message: panel.refused });
        return;
      }
      expect(server.ok).toBe(true);
      if (!server.ok) return;
      expect(server.parsed).toEqual(panel.sections);
      // Not an empty-equals-empty pass: every PDF and workbook in the corpus has sections.
      if ([".pdf", ".xlsx"].includes(extname(name).toLowerCase())) {
        expect(server.parsed.sections.length).toBeGreaterThan(0);
      }
      expect(server.sourceKind).toBe("link");
      expect(server.fileName).toBe(name);
    }, 60_000);
  }

  // The paste path: a text fixture the pasted-text rules accept reads as the panel's paste box reads it.
  for (const name of FILES.filter((f) => extname(f).toLowerCase() === ".csv")) {
    it(`${name}: pasted as text, the same sections as the paste box`, () => {
      const text = readFileSync(join(FIXTURES, name), "utf8");
      const setYear = /^(\d{4})/.exec(name)?.[1] ?? null;
      const checked = checkPastedChecklistText(text);
      const server = readImportText(text, undefined, { nameTags: STARTING_NAME_TAGS, setYear });
      if (!checked.ok) {
        // A fixture the pasted-text rules refuse is refused whole, with the sentence that says so.
        expect(server).toEqual({ ok: false, message: checked.message });
        return;
      }
      // The server reads the text with its invisible characters removed.
      const box = readChecklistSections({ kind: "text", text: checked.text }, { setYear, nameTags: STARTING_NAME_TAGS });
      expect(server.ok).toBe(true);
      if (!server.ok) return;
      expect(server.parsed).toEqual(box);
      expect(server.format).toBe("paste");
      expect(server.sourceKind).toBe("agentText");
    });
  }
});
