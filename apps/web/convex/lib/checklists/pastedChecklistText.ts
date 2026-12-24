/**
 * NEO-941 — the rules for text an agent pastes as a checklist, and for the
 * file name that rides with it. These are the ONLY new rules in the import:
 * once the text passes, it goes through the same `readChecklistSections` the
 * paste box uses (Jason, 2026-12-22, J3: a checklist from any source the agent
 * judges reliable, pasted as printed).
 *
 * Plan R-table, "Pasted text": "`stripInvisible` then refuse remaining Cc/Cf
 * characters". Text copied out of a PDF carries soft hyphens and zero-width
 * spaces, so the characters `stripInvisible` names (control, format,
 * private-use, separator and variation characters) are removed from each line,
 * and the paste is accepted. Tabs and line breaks are the file's own shape and
 * stay. Only a Cc/Cf character other than tab, CR or LF that is still there
 * after that refuses the paste whole.
 */
import { stripInvisible } from "../stripInvisible";
import { hasHiddenNameChars } from "../publishedChecklistSections";
import { HIDDEN_FILE_NAME_CHARS } from "../../../lib/checklists/read-checklist-file";
import { PUBLISHED_CHECKLIST_MAX_TEXT } from "../../../lib/checklists/parse-published-checklist";
import { PASTED_FILE_NAME } from "./checklistPreview";

/** The longest file name an import takes (the server's own limit is 200). */
export const IMPORT_FILE_NAME_MAX = 80;

export const TEXT_IS_BLANK = "There's no text to read. Paste the checklist as printed, section headings and all.";
export const TEXT_TOO_BIG = "Whoa, that's a lot to paste. Over 2 MB? Paste just this set's checklist.";

/**
 * `text` with the invisible characters removed from each line. The tabs and the
 * line breaks (CRLF, LF, CR) are the file's own shape and are kept as they are.
 */
export function stripInvisibleKeepingLines(text: string): string {
  // Each run between a tab or a line break is one piece of a line.
  return text.replace(/[^\t\r\n]+/g, (piece) => stripInvisible(piece));
}

/** How many Cc/Cf characters in `text` are neither a tab nor a line break. */
export function remainingHiddenCount(text: string): number {
  return (text.match(/[^\P{Cc}\t\r\n]|\p{Cf}/gu) ?? []).length;
}

/**
 * `{ ok: true, text }` with the text to read (invisible characters removed), else
 * the sentence that says why the paste is refused.
 */
export function checkPastedChecklistText(
  text: string,
): { ok: true; text: string } | { ok: false; message: string } {
  if (text.trim() === "") return { ok: false, message: TEXT_IS_BLANK };
  if (text.length > PUBLISHED_CHECKLIST_MAX_TEXT) return { ok: false, message: TEXT_TOO_BIG };
  const cleaned = stripInvisibleKeepingLines(text);
  const hidden = remainingHiddenCount(cleaned);
  if (hidden > 0) {
    return {
      ok: false,
      message: `That text holds ${hidden} hidden ${hidden === 1 ? "character" : "characters"} (control or format marks). Paste it again as plain text.`,
    };
  }
  if (cleaned.trim() === "") return { ok: false, message: TEXT_IS_BLANK };
  return { ok: true, text: cleaned };
}

/**
 * The name a checklist is saved under: the one the agent gave, cleaned, or
 * (when none) `fallback`. Refused when it holds a hidden direction or zero-width
 * character (`checklistFileNameProblem`'s test) or is over `IMPORT_FILE_NAME_MAX`.
 */
export function cleanImportFileName(
  name: string | undefined,
  fallback: string = PASTED_FILE_NAME,
): { ok: true; name: string } | { ok: false; message: string } {
  if (name === undefined) return { ok: true, name: fallback };
  if (hasHiddenNameChars(name)) return { ok: false, message: HIDDEN_FILE_NAME_CHARS };
  const cleaned = stripInvisible(name).replace(/\s+/g, " ").trim();
  if (cleaned === "") return { ok: true, name: fallback };
  if (cleaned.length > IMPORT_FILE_NAME_MAX) {
    return { ok: false, message: `The file name is over ${IMPORT_FILE_NAME_MAX} characters. Use a shorter one.` };
  }
  return { ok: true, name: cleaned };
}

/** A file name for a link's file: the last path segment, cleaned, its end kept if long. */
export function fileNameFromUrl(url: URL): string {
  let last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep the raw segment
  }
  const cleaned = stripInvisible(last).replace(/\s+/g, " ").trim();
  return cleaned === "" ? "Checklist from a link" : cleaned.slice(-IMPORT_FILE_NAME_MAX);
}
