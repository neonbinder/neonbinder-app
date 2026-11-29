/**
 * NEO-694 — the part of a Tidy Up name lookup that a `tidyLookups` row stores:
 * what Wikidata and ESPN answered, and nothing the walk adds on top of it.
 *
 * The same-name players (`existingCandidates`) and the set's preselect are NOT
 * here on purpose. They are read live on every `tidyLookups.nameLookup` call and
 * merged into the answer, so a row never holds a copy of card or player data
 * that could go stale. `tidyNames.tidyNameEnrichmentValidator` (what the walk
 * receives) is these fields plus those two.
 *
 * In `lib/` so `schema.ts` can import it without pulling in a module that
 * imports the generated api.
 */
import { v } from "convex/values";

/** The validator fields, spread into both the stored and the returned shape. */
export const tidyLookupEnrichmentFields = {
  wikidataId: v.optional(v.string()),
  careerTeams: v.optional(
    v.array(
      v.object({
        name: v.string(),
        fromYear: v.number(),
        toYear: v.optional(v.number()),
        wikidataId: v.optional(v.string()),
      }),
    ),
  ),
  undatedCareerTeams: v.optional(v.array(v.string())),
  isHallOfFame: v.optional(v.boolean()),
  description: v.optional(v.string()),
  birthYear: v.optional(v.number()),
  enwikiTitle: v.optional(v.string()),
  league: v.optional(v.string()),
  leagueWikidataId: v.optional(v.string()),
  location: v.optional(v.string()),
  yearsActive: v.optional(v.object({ from: v.number(), to: v.optional(v.number()) })),
  colors: v.optional(
    v.object({ primary: v.optional(v.string()), secondary: v.optional(v.string()) }),
  ),
  espnId: v.optional(v.string()),
};

/** What a `tidyLookups` row stores in `enrichment`. */
export const tidyLookupEnrichmentValidator = v.object(tidyLookupEnrichmentFields);
