/**
 * NEO-743 — the wire shape of `AttributeTagEntry` (`lib/attributeTags.ts`):
 * one validator for every function that returns a card's listing inputs, the
 * title context or the eBay facts, so the shapes cannot drift. Server only.
 */

import { v } from "convex/values";
import { attributeTagMeaningValidator } from "../schema";

export const attributeTagEntryValidator = v.object({
  token: v.string(),
  meaning: attributeTagMeaningValidator,
});

export const attributeTagEntriesValidator = v.array(attributeTagEntryValidator);
