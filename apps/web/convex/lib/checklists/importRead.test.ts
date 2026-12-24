/**
 * NEO-941 — the server's checklist read: a file is what its first bytes say it
 * is (never its name or a Content-Type), a link goes through the fetch rules,
 * and the preview says what the panel's preview says.
 */
import { describe, expect, test, vi } from "vitest";
import { STARTING_NAME_TAGS } from "../../../lib/cards/staff-code-tokens";
import { pieceProblem, previewOf, readImportFile, readImportText, readImportUrl } from "./importRead";
import { NO_SECTIONS_FOUND } from "./checklistPreview";

const deps = { nameTags: STARTING_NAME_TAGS, setYear: "2026" };
const TEXT = [
  "FUTURE STARS",
  "FS-1\tJuan Soto\tNew York Mets",
  "FS-2\tAaron Judge\tNew York Yankees",
  "NNO\tShohei Ohtani\tLos Angeles Dodgers",
  "BASE SET",
  "1\tJuan Soto\tNew York Mets",
  "2\tNot A Team Line",
].join("\n");
const enc = (s: string) => new TextEncoder().encode(s);

describe("text", () => {
  test("is read as the paste box reads it, saved as pasted text from an agent", () => {
    const out = readImportText(TEXT, undefined, deps);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out).toMatchObject({ fileName: "Pasted checklist", format: "paste", sourceKind: "agentText" });
    expect(out.parsed.sections.map((s) => s.name)).toEqual(["FUTURE STARS", "BASE SET"]);
  });

  test("a hidden character is stripped and read; a hidden file name stops it before it is parsed", () => {
    const out = readImportText("FS-1\tA\u200BB\u00AD\tC D", undefined, deps);
    expect(out).toMatchObject({ ok: true });
    if (out.ok) expect(JSON.stringify(out.parsed)).not.toMatch(/\u200B|\u00AD/);
    expect(readImportText("   \u200B\n", undefined, deps)).toMatchObject({ ok: false });
    expect(readImportText(TEXT, "x‮.csv", deps)).toMatchObject({ ok: false });
  });
});

describe("a file is what its first bytes say", () => {
  test("a PDF named .csv goes to the PDF reader", async () => {
    const readPdf = vi.fn(async () => ({ ok: false as const, reason: "malformed" as const }));
    const out = await readImportFile("list.csv", enc("%PDF-1.7\n..."), "link", { ...deps, readers: { readPdf } });
    expect(readPdf).toHaveBeenCalledOnce();
    expect(out.ok).toBe(false);
  });

  test("a workbook named .txt goes to the workbook reader, not the text one", async () => {
    const readXlsx = vi.fn(() => ({ ok: false as const, reason: "malformed" as const }));
    const out = await readImportFile("list.txt", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "link", {
      ...deps,
      readers: { readXlsx },
    });
    expect(readXlsx).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ ok: false });
  });

  test("text with no csv, tsv or txt name is not guessed at", async () => {
    const out = await readImportFile("list", enc(TEXT), "link", deps);
    expect(out).toMatchObject({ ok: false });
  });

  test("a .csv name for text reads it, and the format is the file's", async () => {
    const out = await readImportFile("2026 list.tsv", enc(TEXT), "link", deps);
    expect(out).toMatchObject({ ok: true, format: "tsv", sourceKind: "link", fileName: "2026 list.tsv" });
  });

  test("a hidden name is refused before a byte is read", async () => {
    const out = await readImportFile("a​.csv", enc(TEXT), "link", deps);
    expect(out).toMatchObject({ ok: false });
  });
});

describe("a link", () => {
  const HOSTS = ["files.example-publisher.test"];
  test("is fetched, named from its path and read", async () => {
    const fetchImpl = vi.fn(async () => new Response(TEXT, { status: 200 })) as unknown as typeof fetch;
    const out = await readImportUrl("https://files.example-publisher.test/pub/2026%20donruss.tsv", undefined, {
      ...deps,
      fetchImpl,
      hosts: HOSTS,
    });
    expect(out).toMatchObject({ ok: true, fileName: "2026 donruss.tsv", sourceKind: "link", format: "tsv" });
  });

  test("the agent's own file name wins, and is checked first", async () => {
    const fetchImpl = vi.fn(async () => new Response(TEXT, { status: 200 })) as unknown as typeof fetch;
    const named = await readImportUrl("https://files.example-publisher.test/x", "mine.csv", {
      ...deps,
      fetchImpl,
      hosts: HOSTS,
    });
    expect(named).toMatchObject({ ok: true, fileName: "mine.csv" });
    const bad = await readImportUrl("https://files.example-publisher.test/x", "m‮.csv", {
      ...deps,
      fetchImpl,
      hosts: HOSTS,
    });
    expect(bad).toMatchObject({ ok: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test("no proved host: the sentence to paste the text, nothing fetched", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const out = await readImportUrl("https://files.example-publisher.test/x.csv", undefined, { ...deps, fetchImpl });
    expect(out).toEqual({ ok: false, message: "Paste the checklist's text instead." });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("previewOf", () => {
  test("says what the panel's preview says", () => {
    const read = readImportText(TEXT, "My list", deps);
    if (!read.ok) throw new Error("read");
    const p = previewOf(read);
    expect(p).toMatchObject({
      fileName: "My list",
      format: "paste",
      sourceKind: "agentText",
      summary: "2 sections, 5 cards",
      sectionCount: 2,
      cardCount: 5,
      canSave: true,
    });
    expect(p.sections).toEqual([
      { name: "FUTURE STARS", cards: 3, numbers: "FS-1 to FS-2, plus 1 NNO" },
      { name: "BASE SET", cards: 2, numbers: "1 to 2" },
    ]);
    expect(p.sampleTeams).toEqual(["New York Mets", "New York Yankees", "Los Angeles Dodgers"]);
    expect(p.skippedLines.reduce((n, g) => n + g.count, 0)).toBe(read.parsed.skipped.length);
  });

  test("a read with no section can't be saved, and says why in the panel's words", () => {
    const read = readImportText("1\tJuan Soto\tNew York Mets\n2\tAaron Judge\tNew York Yankees", undefined, deps);
    if (!read.ok) throw new Error("read");
    const p = previewOf(read);
    expect(p).toMatchObject({ canSave: false, sectionCount: 0, problem: NO_SECTIONS_FOUND });
  });
});

describe("pieces of a checklist (NEO-941)", () => {
  const read = (text: string) => {
    const out = readImportText(text, undefined, deps);
    if (!out.ok) throw new Error("read");
    return out;
  };
  const HEADLESS = ["FS-0\tA Guy\tNew York Mets", "FS-9\tB Guy\tNew York Yankees", TEXT].join("\n");

  test("pieceProblem: only a next or last piece with card lines under no heading", () => {
    const r = read(HEADLESS);
    expect(pieceProblem(r.parsed, "first")).toBeUndefined();
    for (const piece of ["next", "last"] as const) {
      expect(pieceProblem(r.parsed, piece)).toBe(
        "2 card lines in this piece sit under no section heading, so it starts partway through a section. Start each piece at a section heading (for a table, repeat its column header line).",
      );
    }
    // One line reads in the singular.
    const one = read(["FS-0\tA Guy\tNew York Mets", TEXT].join("\n"));
    expect(pieceProblem(one.parsed, "next")).toBe(
      "1 card line in this piece sits under no section heading, so it starts partway through a section. Start each piece at a section heading (for a table, repeat its column header line).",
    );
    expect(pieceProblem(read(TEXT).parsed, "next")).toBeUndefined();
    expect(pieceProblem(read(TEXT).parsed, "last")).toBeUndefined();
  });

  test("previewOf: a headless next or last piece can't be saved, a first piece and a whole read can", () => {
    const r = read(HEADLESS);
    expect(previewOf(r, "next")).toMatchObject({ canSave: false, problem: expect.stringContaining("2 card lines") });
    expect(previewOf(r, "last")).toMatchObject({ canSave: false });
    expect(previewOf(r, "first")).toMatchObject({ canSave: true });
    expect(previewOf(r)).toMatchObject({ canSave: true });
    expect(previewOf(r)).not.toHaveProperty("problem");
    expect(previewOf(read(TEXT), "next")).toMatchObject({ canSave: true });
  });

  test("a piece of only headless lines says the heading problem, not 'no sections'", () => {
    const r = read("1\tJuan Soto\tNew York Mets\n2\tAaron Judge\tNew York Yankees");
    expect(previewOf(r)).toMatchObject({ canSave: false, problem: NO_SECTIONS_FOUND });
    expect(previewOf(r, "next")).toMatchObject({ canSave: false, problem: expect.stringContaining("under no section heading") });
  });
});
