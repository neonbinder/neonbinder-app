/**
 * NEO-915 — the staff-code table, the pure half: the bounds, the refusals and
 * the one normaliser. The writer (`staffCodes.ts`) and the admin screen's checks
 * share these, so the text a refusal says is one string.
 *
 * Jason, 2026-12-18: "add MGR to the list"; "oh I thought this was in a table and
 * had a screen to edit it?" Global, like `captionWords`: no sport, set, owner or
 * marketplace key. The codes a fresh deployment starts with are
 * `STARTING_STAFF_CODES` (lib/cards/staff-code-tokens.ts), where the rule lives.
 *
 * Pure: no Convex imports, no env reads.
 */

import { STARTING_STAFF_CODES } from "../../lib/cards/staff-code-tokens";

export { STARTING_STAFF_CODES };

/** The most codes the table holds; an add past it is refused. */
export const MAX_STAFF_CODES = 100;
/** The shortest code: a single letter is never one ("N" has its own rule). */
export const STAFF_CODE_MIN_LENGTH = 2;
/** The longest code a name's trailing run is read for. */
export const STAFF_CODE_MAX_LENGTH = 6;

export const STAFF_CODE_BLANK_MESSAGE = "Type a code to add.";
export const STAFF_CODE_LETTERS_MESSAGE = "A staff code is letters only, with no spaces, digits or punctuation.";
export const STAFF_CODE_TOO_SHORT_MESSAGE = `A staff code is at least ${STAFF_CODE_MIN_LENGTH} letters.`;
export const STAFF_CODE_TOO_LONG_MESSAGE = `A staff code is at most ${STAFF_CODE_MAX_LENGTH} letters.`;
export const STAFF_CODE_N_MESSAGE =
  "N is already read after another code (\"MP / N\"), so it doesn't need a code of its own.";
export const STAFF_CODES_FULL_MESSAGE = `There are already ${MAX_STAFF_CODES} staff codes. Remove one before adding another.`;
export const STAFF_CODE_LAST_MESSAGE = "Keep at least one staff code. Add another before removing this one.";

/** The refusal when `code` is already in force. */
export function staffCodeHeldMessage(code: string): string {
  return `${code} is already a staff code.`;
}

/**
 * Why `raw` cannot be a new staff code, or the code as stored: trimmed and upper
 * case. Checked on what was typed, so "ß" is refused rather than read as "SS".
 */
export function normalizeNewStaffCode(
  raw: string,
): { ok: true; code: string } | { ok: false; message: string } {
  const typed = raw.trim();
  if (typed.length === 0) return { ok: false, message: STAFF_CODE_BLANK_MESSAGE };
  if (typed.toUpperCase() === "N") return { ok: false, message: STAFF_CODE_N_MESSAGE };
  if (!/^[A-Za-z]+$/.test(typed)) return { ok: false, message: STAFF_CODE_LETTERS_MESSAGE };
  if (typed.length < STAFF_CODE_MIN_LENGTH) return { ok: false, message: STAFF_CODE_TOO_SHORT_MESSAGE };
  if (typed.length > STAFF_CODE_MAX_LENGTH) return { ok: false, message: STAFF_CODE_TOO_LONG_MESSAGE };
  return { ok: true, code: typed.toUpperCase() };
}

/** A code as the table keeps it, for finding the row one names (no checks). */
export function staffCodeKey(raw: string): string {
  return raw.trim().toUpperCase();
}

/** Codes in the order the screen lists them. */
export function sortedStaffCodes(codes: Iterable<string>): string[] {
  return [...new Set(codes)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
