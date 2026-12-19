/**
 * NEO-715 — the real 2026 Topps NPB Baseball PDF (a Japanese | English
 * bilingual layout), end to end in set mode: pdf.js → `readPdfLines` →
 * `readChecklistFile` → `readChecklistSections`. Modelled on
 * `checklist-onyx-pdf.test.ts`.
 *
 * The expected values were read off the fixture's own text lines (the English
 * half of each line), not copied from the parser's output. The checklist's
 * ROOKIE / RC tag (the `rookie` claim) is pinned in `rookie-claim.test.ts`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { readChecklistFile, type ChecklistFile } from "./read-checklist-file";
import { readPdfLines } from "./read-pdf-lines";
import { readChecklistSections } from "@/lib/testing/checklist-parse-starting-codes";

const NAME = "2026-topps-npb-baseball.pdf";

type Sections = ReturnType<typeof readChecklistSections>;
type Row = Sections["sections"][number]["rows"][number];

let sections: Sections;

beforeAll(async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
    require.resolve("pdfjs-dist/legacy/build/pdf.worker.min.mjs"),
  ).href;
  const bytes = new Uint8Array(
    readFileSync(join(__dirname, "../../playwright/fixtures/checklists", NAME)),
  );
  const file: ChecklistFile = {
    name: NAME,
    size: bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer,
  };
  const read = await readChecklistFile(file, { readPdf: (b) => readPdfLines(b, { pdfjs }) });
  if (!read.ok || read.input.kind !== "cells") throw new Error("the NPB PDF was not read into cells");
  sections = readChecklistSections(read.input, { setYear: "2026" });
}, 30_000);

const all = (): Row[] => sections.sections.flatMap((s) => s.rows);
const rowsNumbered = (number: string): Row[] => all().filter((r) => r.number === number);
const only = (number: string): Row => {
  const rows = rowsNumbered(number);
  expect(rows).toHaveLength(1);
  return rows[0];
};

describe("2026 Topps NPB Baseball PDF through the real reader and parser", () => {
  it("reads 433 cards", () => {
    expect(sections.rowCount).toBe(433);
    expect(all()).toHaveLength(433);
  });

  it("finds the ten printed sections, in order, with their card counts", () => {
    expect(sections.sections.map((s) => [s.name, s.rows.length])).toEqual([
      ["BASE CARDS", 216],
      ["1991 TOPPS BASEBALL", 24],
      ["BIG TICKET PLAYERS", 12],
      ["SOLAR SLUGGERS", 12],
      ["NIPPON NIGHTS", 24],
      ["NPB Mascots", 12],
      ["BASE CARDS AUTOGRAPHS", 117],
      ["ICHIRO ORIX BLUE WAVE RELIC", 1],
      ["NPB RELIC CARDS", 14],
      ["TOPPS DYNASTY AUTOGRAPH PATCH CARD", 1],
    ]);
    expect(sections.skippedSections).toEqual([]);
  });

  it("marks twelve cards as manager cards", () => {
    expect(all().filter((r) => r.manager === true)).toHaveLength(12);
    expect(all().filter((r) => r.manager !== undefined && r.manager !== true)).toEqual([]);
  });

  it("skips exactly the three lines above the first section", () => {
    expect(sections.skipped.map((s) => [s.line, s.page, s.text])).toEqual([
      [1, 1, "*Checklist is subject to change"],
      [2, 1, "2026 Topps NPB Baseball Card"],
      [3, 1, "⽇本語 | English"],
    ]);
  });

  it("reads #44 as Takahiro Ikeyama, Tokyo Yakult Swallows, a manager (name split, tag read)", () => {
    expect(only("44")).toMatchObject({
      players: ["Takahiro Ikeyama"],
      teams: ["Tokyo Yakult Swallows"],
      manager: true,
    });
  });

  it("reads NPBR-HAS where the number and name were merged into one cell", () => {
    expect(only("NPBR-HAS")).toMatchObject({ players: ["Hiroto Saiki"], teams: ["Hanshin Tigers"] });
  });

  it("reads NPBR-SW where the number, name and team sit in three merged cells", () => {
    expect(only("NPBR-SW")).toMatchObject({ players: ["Seiya Watanabe"], teams: ["Saitama Seibu Lions"] });
  });

  it("reads NPBR-SO with its LEGEND tag after the team", () => {
    expect(only("NPBR-SO")).toMatchObject({ players: ["Sadaharu Oh"], teams: ["Yomiuri Giants"] });
    expect(only("NPBR-SO").manager).toBeUndefined();
  });

  it("reads the LEGEND Ichiro (IOBR-ICH) with no team and no No Team claim", () => {
    const row = only("IOBR-ICH");
    expect(row.players).toEqual(["Ichiro"]);
    expect(row.teams).toEqual([]);
    expect(row.noTeam).toBeUndefined();
    expect(row.manager).toBeUndefined();
  });

  it("keeps an all-caps mascot name as printed (NM-1 HARRY HAWK)", () => {
    expect(only("NM-1")).toMatchObject({ players: ["HARRY HAWK"], teams: ["Fukuoka SoftBank Hawks"] });
  });

  it("keeps a hyphenated number whole and its section (91-2 Livan Moinelo)", () => {
    expect(only("91-2")).toMatchObject({ players: ["Livan Moinelo"], teams: ["Fukuoka SoftBank Hawks"] });
    expect(sections.sections.find((s) => s.name === "1991 TOPPS BASEBALL")?.rows).toContainEqual(only("91-2"));
  });

  it("reads the first card of the base section from its English half (104 Ryuta Inagawa)", () => {
    expect(only("104")).toMatchObject({
      players: ["Ryuta Inagawa"],
      teams: ["Fukuoka SoftBank Hawks"],
    });
    expect(sections.sections[0].rows[0].number).toBe("104");
  });

  it("reads no Japanese script into any player or team", () => {
    const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    for (const row of all()) {
      expect([...row.players, ...row.teams].filter((t) => japanese.test(t))).toEqual([]);
    }
  });

  it("splits an all-caps given name glued to its surname, casing as printed (BCA-LO)", () => {
    // The file prints "RAITOOkumura" (Jason, 2026-12-01: "RAITO Okumura").
    expect(only("BCA-LO").players).toEqual(["RAITO Okumura"]);
  });
});
