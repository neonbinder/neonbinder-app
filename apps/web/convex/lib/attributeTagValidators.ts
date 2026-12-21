/**
 * NEO-743 — the wire shape of `AttributeTagEntry` (`lib/attributeTags.ts`):
 * one validator for every function that returns a card's listing inputs, the
 * title context or the eBay facts, so the shapes cannot drift. Server only.
 *
 * NEO-915: a meaning on the wire is `{chip?, name?}` (`AttributeTagMeaning`),
 * whatever kind the stored row is; the stored union (`schema.ts`) never crosses
 * the wire. A tag with neither field is left out of listings.
 */

import { v } from "convex/values";

export const attributeTagWireMeaningValidator = v.object({
  chip: v.optional(v.string()),
  name: v.optional(v.string()),
});

export const attributeTagEntryValidator = v.object({
  token: v.string(),
  meaning: attributeTagWireMeaningValidator,
});

export const attributeTagEntriesValidator = v.array(attributeTagEntryValidator);
