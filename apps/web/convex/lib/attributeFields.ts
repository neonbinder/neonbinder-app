/**
 * NEO-941 (P2-B2) — which attributes the Set Up Attributes screen lets an operator set, on which
 * rows, and what a value may be, as pure rules for the MCP's `setUpAttributes`.
 *
 * The single source for `components/SetUp/AttributesGrid.tsx` (its `applies` and its feature columns
 * import `fieldApplies` and `ATTRIBUTE_FEATURES` from here) and the Attributes panel's feature list
 * (`EXPECTED_FEATURES`); the grid and the server share one rule. The plan's S5 caps are what is
 * added: "field enum per tool; values capped (short name 80, totals 0-99999, team ids exist)".
 */
import { EXPECTED_FEATURES, type ExpectedFeature } from "../features/expectedFeatures";
import { MAX_LISTING_SHORT_NAME_LENGTH } from "../listingShortName";
import { stripInvisible } from "./stripInvisible";

/** The grid's row, as far as `applies` reads it. */
export type FieldRow = {
  isSet: boolean;
  insertRole: boolean;
  parallelCount: number;
  parallelsNameThemselves: boolean;
};

/**
 * The features a row may be given through `setSelectorOptionFeature`: the panel's own list, less the
 * keys another door owns (`autographFormat` has its own field) and the card-only ones.
 */
export const ATTRIBUTE_FEATURES: ReadonlyArray<ExpectedFeature> = EXPECTED_FEATURES.filter(
  (f) => !f.hiddenAtLevels?.includes("set") && f.key !== "autographFormat",
);

const BY_KEY = new Map(ATTRIBUTE_FEATURES.map((f) => [f.key, f]));
export const attributeFeature = (key: string): ExpectedFeature | undefined => BY_KEY.get(key);

/** `selectorOptions.FEATURE_TEXT_MAX`, kept here so this module stays pure; a test pins the two together. */
export const ATTRIBUTE_TEXT_MAX = 200;

/** Total Cards: a whole number, 0 to 99999 (S5). */
export const TOTAL_CARDS_MAX = 99_999;
export const MAX_ATTRIBUTE_CHANGES = 100;

/**
 * `AttributesGrid.applies`, for the three grid-only columns and the print run: the set row carries no
 * print run (the default for new cards: a card hangs from the Base, an insert or a parallel) or
 * autograph format, and "Self Titled Parallels" belongs to an insert with a parallel beneath it (the
 * panel's own rule) or one already on.
 */
export function fieldApplies(row: FieldRow, field: "shortName" | "parallelTitles" | "autographFormat" | `feature:${string}`): boolean {
  if (field === "autographFormat") return !row.isSet;
  if (field === "feature:defaultPrintRun") return !row.isSet;
  if (field === "parallelTitles") return row.insertRole && (row.parallelCount > 0 || row.parallelsNameThemselves);
  return true;
}

/** The fields (`feature:<key>` for a feature) that do NOT apply to this row. */
export function fieldsOff(row: FieldRow): string[] {
  const off: string[] = [];
  if (!fieldApplies(row, "parallelTitles")) off.push("parallelTitles");
  if (!fieldApplies(row, "autographFormat")) off.push("autographFormat");
  if (!fieldApplies(row, "feature:defaultPrintRun")) off.push("feature:defaultPrintRun");
  return off;
}

/** Why a short name or feature value is refused before any write, or null. */
export function shortNameProblem(value: string): string | null {
  return value.trim().length > MAX_LISTING_SHORT_NAME_LENGTH
    ? `Set name in titles tops out at ${MAX_LISTING_SHORT_NAME_LENGTH} characters.`
    : null;
}

export function featureValueProblem(key: string, value: string): string | null {
  const feat = attributeFeature(key);
  if (!feat) return "That isn't an attribute the Attributes screen sets.";
  if (value === "") return null; // a clear
  if (stripInvisible(value) !== value) return "Keep this to plain text: take out the line breaks and hidden characters.";
  if (value.length > ATTRIBUTE_TEXT_MAX) return `Keep this to ${ATTRIBUTE_TEXT_MAX} characters or fewer.`;
  if (feat.inputType === "checkbox") return value === "true" ? null : 'This is a yes/no switch: send "true", or "" to clear it.';
  if (feat.inputType === "select" || feat.inputType === "toggleOptions") {
    const choices = feat.inputType === "toggleOptions" ? (feat.options ?? []).slice(1) : (feat.options ?? []);
    return choices.includes(value) ? null : `Pick one of: ${choices.join(", ")} (or "" to clear).`;
  }
  if (key === "totalCardCount") {
    return /^\d{1,5}$/.test(value) && Number(value) <= TOTAL_CARDS_MAX
      ? null
      : `Total Cards is a whole number from 0 to ${TOTAL_CARDS_MAX}.`;
  }
  return null;
}
