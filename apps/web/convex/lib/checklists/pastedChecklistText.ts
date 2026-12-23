/**
 * NEO-941 — the rules for text an agent pastes as a checklist, and for the
 * file name that rides with it. These are the ONLY new rules in the import:
 * once the text passes, it goes through the same `readChecklistSections` the
 * paste box uses (Jason, 2026-12-22, J3: a checklist from any source the agent
 * judges reliable, pasted as printed).
 *
 * Text that reaches NB data is checked for what a reader cannot see. Control,
 * format, private-use, separator and variation characters (`stripInvisible`'s
 * set) hide direction changes, zero-width text and instructions inside names, so
 * a paste that holds any is refused whole, not quietly cleaned: a checklist is
 * saved as printed or not at all. Tabs and line breaks are the file's own shape
 * and stay.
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

/** How many characters of `text` (other than tab and line breaks) a reader cannot see. */
export function hiddenCharacterCount(text: string): number {
  // A letter stands in for the file's own tabs and line breaks, which are not hidden.
  const shown = text.replace(/[\t\n\r]/g, "A");
  return shown.length - stripInvisible(shown).length;
}

/** `{ ok: true }` for text the parser may read, else the sentence that says why not. */
export function checkPastedChecklistText(text: string): { ok: true } | { ok: false; message: string } {
  if (text.trim() === "") return { ok: false, message: TEXT_IS_BLANK };
  if (text.length > PUBLISHED_CHECKLIST_MAX_TEXT) return { ok: false, message: TEXT_TOO_BIG };
  const hidden = hiddenCharacterCount(text);
  if (hidden > 0) {
    return {
      ok: false,
      message: `That text holds ${hidden} hidden ${hidden === 1 ? "character" : "characters"} (invisible direction or zero-width marks). Paste it again as plain text.`,
    };
  }
  return { ok: true };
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
