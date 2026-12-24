/**
 * NEO-941 — the per-section checks `addSections` makes of a section's group and
 * rows, in one place so the piece import's pre-check runs the very same ones
 * (a planned piece then never fails partway on one). Server-only: it pulls in
 * the rows' re-check, which `publishedChecklistSections.ts` (client-safe) must not.
 */
import { ConvexError } from "convex/values";
import {
  checkPublishedChecklist,
  type PublishedChecklist,
  type PublishedChecklistStoredRow,
} from "./publishedChecklistCheck";
import { MAX_SECTION_ROWS, checkSectionName } from "./publishedChecklistSections";

/**
 * A section's group (trimmed, or none when blank) and its rows as stored,
 * after the section's name was accepted: the group is held to a name's rules,
 * the section needs rows, at most `MAX_SECTION_ROWS` of them, and every row
 * passes `checkPublishedChecklist`. Throws the refusal `addSections` raises.
 */
export function checkSectionBody(
  sent: { group?: string; rows: PublishedChecklist["rows"] },
  name: string,
): { group: string | undefined; rows: PublishedChecklistStoredRow[] } {
  const label = `section “${name}”`;
  const groupText = sent.group?.trim();
  const group =
    groupText && groupText.length > 0 ? checkSectionName(groupText, `The group of ${label}`) : undefined;
  if (sent.rows.length === 0) {
    throw new ConvexError(`Section “${name}” has no rows.`);
  }
  if (sent.rows.length > MAX_SECTION_ROWS) {
    throw new ConvexError(
      `Section “${name}” has ${sent.rows.length} rows; the limit is ${MAX_SECTION_ROWS}.`,
    );
  }
  const checked = checkPublishedChecklist({ rows: sent.rows }, { label })!;
  return { group, rows: checked.rows };
}
