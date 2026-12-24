/**
 * NEO-941 — what a set checklist's preview says, moved out of
 * `PublishedChecklistPanel.tsx` so the server's `preview` action (and so the
 * MCP) says the same numbers in the same words the panel does. The panel
 * imports (and re-exports) every name here; nothing was edited in the move.
 */
import type { ChecklistSection } from "../../../lib/checklists/checklist-sections";
import type { ChecklistInput } from "../../../lib/checklists/read-checklist-file";
import type { SkippedLine } from "../../../lib/checklists/parse-published-checklist";
import type { StoredChecklistFormat } from "../publishedChecklistUpload";

/** Rows drawn per skip reason; the count beside the reason is always the whole. */
export const SKIPPED_PER_REASON = 50;

export const n = (value: number) => value.toLocaleString("en-US");

/** "1 card", "1,643 cards". */
export function cardCountText(count: number): string {
  return `${n(count)} ${count === 1 ? "card" : "cards"}`;
}

/** "1 section", "56 sections". */
export function sectionCountText(count: number): string {
  return `${n(count)} ${count === 1 ? "section" : "sections"}`;
}

/** "56 sections, 1,643 cards". */
export function checklistSizeText(sections: number, cards: number): string {
  return `${sectionCountText(sections)}, ${cardCountText(cards)}`;
}

/**
 * A section's card numbers as the preview shows them: "1 to 200",
 * "FS-1 to FS-10", "NNO only", "1 to 30, plus 2 NNO". The first and last
 * numbered rows in file order, as printed: a range, never a claim that every
 * number between is there.
 */
export function sectionNumbersText(section: Pick<ChecklistSection, "rows">): string {
  const numbered = section.rows.filter((r) => !r.noNumber);
  const nno = section.rows.length - numbered.length;
  if (numbered.length === 0) return nno > 0 ? "NNO only" : "";
  const first = numbered[0].number;
  const last = numbered[numbered.length - 1].number;
  const range = first === last ? first : `${first} to ${last}`;
  return nno > 0 ? `${range}, plus ${n(nno)} NNO` : range;
}

/** The stored format for a file the reader read. */
export function storedFormatOf(fileName: string, input: ChecklistInput): StoredChecklistFormat {
  if (input.kind === "cells") return input.cells.format;
  const ext = /\.(csv|tsv|txt)$/i.exec(fileName)?.[1]?.toLowerCase();
  return ext === "csv" || ext === "tsv" ? ext : "txt";
}

/** The name a pasted checklist is saved under. */
export const PASTED_FILE_NAME = "Pasted checklist";

/** Said when the parse found cards but no section to put them in. */
export const NO_SECTIONS_FOUND =
  "No sections found. A set checklist needs a section heading (like FUTURE STARS) above its cards, or a set column.";

/** Skipped lines, grouped by reason, in the order each reason first appears. */
export function groupSkippedByReason(
  skipped: readonly SkippedLine[],
): Array<{ reason: string; lines: SkippedLine[] }> {
  const byReason = new Map<string, SkippedLine[]>();
  for (const line of skipped) {
    const list = byReason.get(line.reason);
    if (list) list.push(line);
    else byReason.set(line.reason, [line]);
  }
  return [...byReason].map(([reason, lines]) => ({ reason, lines }));
}
