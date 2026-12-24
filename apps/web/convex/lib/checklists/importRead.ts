/**
 * NEO-941 (D8) — read a checklist for the server's import, the same way the
 * panel reads one: the bytes of a file (or the text of a paste) go through the
 * production `readChecklistFile` / `readChecklistSections`, with the
 * deployment's name tags and the set's year, exactly as `PublishedChecklistPanel`
 * passes them (`useNameTags`, `setYear`). No parser rule lives here.
 *
 * The one entry the corpus test drives is `readImportFile`: a file's name and
 * bytes in, the sections the panel would show out.
 */
import {
  readChecklistFile,
  readChecklistSections,
  type ChecklistFileReaders,
} from "../../../lib/checklists/read-checklist-file";
import type { ChecklistSections } from "../../../lib/checklists/checklist-sections";
import { NOT_IN_A_SECTION } from "../../../lib/checklists/parse-published-checklist";
import type { NameTagSet } from "../../../lib/cards/staff-code-tokens";
import type { StoredChecklistFormat } from "../publishedChecklistUpload";
import { fetchChecklistFile, type FetchChecklistOptions } from "../checklistUrlFetch";
import { checkChecklistUrl } from "../checklistUrlFetch";
import { CHECKLIST_URL_HOSTS } from "../checklistUrlHosts";
import {
  NO_SECTIONS_FOUND,
  PASTED_FILE_NAME,
  SKIPPED_PER_REASON,
  checklistSizeText,
  groupSkippedByReason,
  sectionNumbersText,
  storedFormatOf,
} from "./checklistPreview";
import {
  TEXT_TOO_BIG,
  checkPastedChecklistText,
  cleanImportFileName,
  fileNameFromUrl,
} from "./pastedChecklistText";

/** Where a stored checklist came from (`publishedChecklists.sourceKind`, minus the browser's `upload`). */
export type ImportSourceKind = "link" | "agentText";

export type ImportRead =
  | {
      ok: true;
      fileName: string;
      format: StoredChecklistFormat;
      sourceKind: ImportSourceKind;
      parsed: ChecklistSections;
    }
  | { ok: false; message: string };

export type ImportReadDeps = {
  nameTags: NameTagSet;
  /** The set's year, so a "2026 …" title line is read as a title, not a card. */
  setYear: string | null;
  readers?: ChecklistFileReaders;
};

/**
 * NEO-941 — which part of a checklist sent in pieces a call carries: the first
 * starts the upload, `next` adds to it, `last` adds and finishes it.
 */
export type ImportPiece = "first" | "next" | "last";

/** What an open piece upload holds so far (`publishedChecklists.ownAgentUpload`). */
export type PieceReceived = { sectionCount: number; rowCount: number; byteSize: number };

/**
 * A `next` or `last` piece must start at a section heading: the parser marks
 * card lines under no heading `NOT_IN_A_SECTION`, and any such line means the
 * piece starts partway through a section. A `first` piece reads exactly like a
 * whole paste, so it is never refused here.
 */
export function pieceProblem(parsed: ChecklistSections, piece: ImportPiece): string | undefined {
  if (piece === "first") return undefined;
  const headless = parsed.skipped.filter((s) => s.reason === NOT_IN_A_SECTION).length;
  if (headless === 0) return undefined;
  const lines = headless === 1 ? "1 card line in this piece sits" : `${headless} card lines in this piece sit`;
  return `${lines} under no section heading, so it starts partway through a section. Start each piece at a section heading (for a table, repeat its column header line).`;
}

/** A paste. Its invisible characters are removed; refused before it is parsed when it is blank or too big. */
export function readImportText(
  text: string,
  fileName: string | undefined,
  deps: ImportReadDeps,
): ImportRead {
  const name = cleanImportFileName(fileName, PASTED_FILE_NAME);
  if (!name.ok) return name;
  const checked = checkPastedChecklistText(text);
  if (!checked.ok) return checked;
  const parsed = readChecklistSections(
    { kind: "text", text: checked.text },
    { setYear: deps.setYear, nameTags: deps.nameTags },
  );
  if (parsed.tooBig) return { ok: false, message: TEXT_TOO_BIG };
  return { ok: true, fileName: name.name, format: "paste", sourceKind: "agentText", parsed };
}

/** A file's bytes (a fetched link's, or a corpus fixture's). Never throws. */
export async function readImportFile(
  fileName: string,
  bytes: Uint8Array,
  sourceKind: ImportSourceKind,
  deps: ImportReadDeps,
): Promise<ImportRead> {
  const read = await readChecklistFile(
    {
      name: fileName,
      size: bytes.length,
      // The bytes themselves when they fill their buffer (a fetched file does): the default
      // runtime holds 64 MB, so a copy of a big PDF here is a copy it may not have room for.
      arrayBuffer: async () =>
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
    },
    deps.readers ?? {},
  );
  if (!read.ok) return { ok: false, message: read.message };
  const parsed = readChecklistSections(read.input, { setYear: deps.setYear, nameTags: deps.nameTags });
  return { ok: true, fileName, format: storedFormatOf(fileName, read.input), sourceKind, parsed };
}

/** A link: fetched under `checklistUrlFetch`'s rules, then read like any file. */
export async function readImportUrl(
  url: string,
  fileName: string | undefined,
  deps: ImportReadDeps & Pick<FetchChecklistOptions, "fetchImpl" | "hosts">,
): Promise<ImportRead> {
  // The name first: it costs nothing and the fetch is not made for a name refused.
  const given = cleanImportFileName(fileName, "");
  if (!given.ok) return given;
  const hosts = deps.hosts ?? CHECKLIST_URL_HOSTS;
  const checked = checkChecklistUrl(url, hosts);
  if (!checked.ok) return { ok: false, message: checked.message };
  const fetched = await fetchChecklistFile(url, { fetchImpl: deps.fetchImpl, hosts });
  if (!fetched.ok) return { ok: false, message: fetched.message };
  return readImportFile(given.name !== "" ? given.name : fileNameFromUrl(fetched.url), fetched.bytes, "link", deps);
}

// ── What the preview says ──────────────────────────────────────────────────

export type ChecklistPreview = {
  fileName: string;
  format: StoredChecklistFormat;
  sourceKind: ImportSourceKind;
  /** "56 sections, 1,643 cards" */
  summary: string;
  sectionCount: number;
  cardCount: number;
  /** False when nothing could be saved; `problem` says why. */
  canSave: boolean;
  problem?: string;
  sections: Array<{ name: string; group?: string; cards: number; numbers: string }>;
  skippedSections: Array<{ name: string; cards: number; reason: string }>;
  skippedLines: Array<{
    reason: string;
    count: number;
    lines: Array<{ line: number; page?: number; sheet?: string; text: string }>;
  }>;
  /** The first teams the rows name, in the order they first appear. */
  sampleTeams: string[];
};

const SAMPLE_TEAMS = 10;

/** The panel's preview as data: its table, its left-out sections and its skipped lines, grouped as it groups them. */
export function previewOf(
  read: Extract<ImportRead, { ok: true }>,
  /** NEO-941: the piece this read is, when the checklist comes in pieces. */
  piece?: ImportPiece,
): ChecklistPreview {
  const { parsed } = read;
  const teams: string[] = [];
  const seen = new Set<string>();
  outer: for (const section of parsed.sections) {
    for (const row of section.rows) {
      for (const team of row.teams) {
        if (seen.has(team)) continue;
        seen.add(team);
        teams.push(team);
        if (teams.length >= SAMPLE_TEAMS) break outer;
      }
    }
  }
  const headless = piece === undefined ? undefined : pieceProblem(parsed, piece);
  const canSave = parsed.sections.length > 0 && headless === undefined;
  return {
    fileName: read.fileName,
    format: read.format,
    sourceKind: read.sourceKind,
    summary: checklistSizeText(parsed.sections.length, parsed.rowCount),
    sectionCount: parsed.sections.length,
    cardCount: parsed.rowCount,
    canSave,
    ...(canSave ? {} : { problem: headless ?? NO_SECTIONS_FOUND }),
    sections: parsed.sections.map((s) => ({
      name: s.name,
      ...(s.group ? { group: s.group } : {}),
      cards: s.rows.length,
      numbers: sectionNumbersText(s),
    })),
    skippedSections: parsed.skippedSections.map((s) => ({
      name: s.name,
      cards: s.rowCount,
      reason: s.reason,
    })),
    skippedLines: groupSkippedByReason(parsed.skipped).map(({ reason, lines }) => ({
      reason,
      count: lines.length,
      lines: lines.slice(0, SKIPPED_PER_REASON).map((l) => ({
        line: l.line,
        ...(l.page !== undefined ? { page: l.page } : {}),
        ...(l.sheet !== undefined ? { sheet: l.sheet } : {}),
        text: l.text.trim(),
      })),
    })),
    sampleTeams: teams,
  };
}
