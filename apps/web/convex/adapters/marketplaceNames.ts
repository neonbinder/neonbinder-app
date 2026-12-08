/**
 * NEO-333 — split one marketplace free-text value into the several players or
 * teams it names.
 *
 * BSC's per-card `card-listing` endpoint answered "Cleveland Guardians,
 * Washington Nationals" for a two-team card, and that string reached the
 * entity-review wizard as ONE new team. A separated value is several entities;
 * this is the one place that says how a marketplace value is cut into them.
 *
 * ## Players and teams split on DIFFERENT separators, on purpose
 *
 * - **Players** split on `,`, `/` and `|`. BSC separates a roster with commas
 *   and slashes; SportLots uses `/` and `|`. No NB player name contains any of
 *   the three.
 * - **Teams** split on `,` ONLY. Real NB team names contain `/` ("Bodø/Glimt",
 *   Negro League clubs such as "Browns/Stogies"), so a slash split would cut a
 *   real team in two. A comma is the separator BSC actually sent.
 *
 *   A comma is not a perfect separator either: real team names and aliases
 *   carry one ("Korea, South"), and BSC has sent a single team as
 *   "Scranton, Wilkes-Barre RailRiders". That is why `fetchBscCardTeamNameRaw`
 *   keeps the raw, unsplit string beside the split, and why every resolver
 *   tries the WHOLE string against existing team names and aliases first: the
 *   split applies only when the whole string does not resolve to one team.
 *
 * The two rules are two named separators and two thin wrappers, so a caller
 * cannot reach for the wrong one by accident.
 *
 * ## What the splitter does, in order
 *
 * 1. Split on the separator, then cleanse each part with
 *    `cleanseExternalName` (NEO-643: BSC's backslash stand-in for an accent,
 *    the soft hyphen and zero-width characters are deleted; whitespace is
 *    collapsed and the part trimmed), and drop empty parts (a trailing comma, a
 *    doubled separator). None of the junk characters is a separator, so
 *    cleansing before or after the split reads the same.
 * 2. Re-attach a generational suffix. A part that is ONLY `Jr`/`Sr`/`II`/
 *    `III`/`IV` (period optional, any case) belongs to the name before it:
 *    "Ken Griffey, Jr., Mike Trout" is two names, the first "Ken Griffey Jr.".
 *    A suffix with no name before it is dropped; it names nobody. A suffix
 *    after a name that already ends in one is dropped too: "Ken Griffey Jr,
 *    Jr." is "Ken Griffey Jr" (the first suffix wins).
 * 3. Dedupe case-insensitively, keeping the first spelling.
 * 4. Bound with `boundParsedNames`: an over-length name is dropped, and a list
 *    longer than the limit is refused whole.
 *
 * Pure, and deliberately carries NO `"use node"` directive, so both Node
 * adapters (and anything in the default runtime) can import it.
 */

import {
  boundParsedNames,
  GENERATIONAL_SUFFIX_ONLY,
  PLAYER_NAME_SEPARATOR,
  splitMarketplaceNames,
  splitMarketplacePlayerNames,
  type SplitMarketplaceNames,
} from "../lib/splitPlayerNames";
import { MAX_CARD_TEAMS } from "../features/cardAttention";

// NEO-742 — the player half of the splitter lives in `../lib/splitPlayerNames`
// (pure, so the listing generator can import it without a cycle); re-exported
// here so every other caller is unchanged.
export {
  boundParsedNames,
  GENERATIONAL_SUFFIX_ONLY,
  PLAYER_NAME_SEPARATOR,
  splitMarketplaceNames,
  splitMarketplacePlayerNames,
  type SplitMarketplaceNames,
};

/**
 * Team values: comma only. Real NB team names contain `/` and `|` is not a
 * team separator any marketplace has sent; see the module header.
 */
export const TEAM_NAME_SEPARATOR = /,/;

/** A team value: split on `,` only, bounded by `MAX_CARD_TEAMS`. */
export function splitMarketplaceTeamNames(raw: string): SplitMarketplaceNames {
  return splitMarketplaceNames(raw, MAX_CARD_TEAMS, TEAM_NAME_SEPARATOR);
}
