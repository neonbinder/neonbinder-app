/**
 * NEO-24/71-74: auto-generate a card's marketplace-agnostic `listingTitle`
 * and `listingDescription` once, at card-creation time (write-once, same
 * model as every other default this session — the operator can freely edit
 * either field afterward; this module is never called again for an
 * existing row, except by the operator's own Regenerate).
 *
 * Pure functions only — no DB access. Callers (commitCardChecklist's insert
 * branch, addCustomCard, Regenerate, the wizard's pre-save Card titles step)
 * resolve player names / ancestor values first and pass them in as plain
 * data, through `listingInputs.listingInputsForCard`.
 *
 * ## The layout (NEO-535, approved by Jason 2026-11-13)
 *
 *   <description> [Insert/Parallel labels] <players> #<num> [Reprint]
 *     AUTO [EXCH] RELIC /<N> [PR <N>] <variation> RC SP|SSP [Case Hit] <teams>
 *     Rookie <sport> [other chips: ERR UER FY ...]
 *
 * NEO-714: "PR <N>" is a print run that is NOT serial numbered
 * (`unnumberedPrintRun`; Jason, 2026-12-01: '"PR #####" is the right format').
 * It sits where /N sits, right after it when a card has both, is cut at
 * step 11 and is listed as left out when cut. It is never /N.
 *
 * NEO-1075: a card with no number (blank, or "NNO") has no "#<num>" at all
 * (Jason: "NNO is never a valuable thing in a title"). It is not cut and not
 * left out: the other pieces have the room. The description is unchanged.
 *
 * NEO-693: the traits come from the card's chips (`lib/cardAttributes`), and
 * a variation says "Variation: <name>" (or "Variation"), never "Base".
 *
 * The description is the year, the maker and set, the insert's name and the
 * parallel's name. The parallel is part of the description, not the optional
 * tail. "Insert" follows the insert's name and "Parallel" the parallel's.
 *
 * A listing title is the only text eBay's search actually matches on, so an
 * unused character is a search term thrown away. Jason's research
 * (2026-09-02), two samples of SOLD listings: two-thirds of titles run 70-80
 * characters, 70% lead with the year, 82-93% carry the card number, ~50% name
 * the team, ~50% say RC or Rookie and a third of those use both words. So the
 * title starts FULL and is cut down, never built up from a short core.
 *
 * ## The cut loop (eBay's cap, `LISTING_TITLE_MAX` = 80)
 *
 * 1. Start from the full title; walk the cut list (`planCuts` below) from
 *    step 1.
 * 2. Before every cut, the first one included: at 80 or under, stop.
 *    Otherwise try the small trims (NEO-711, NEO-713): the number's "#",
 *    periods, the " & " between the card's people (-> ", " or " "), the
 *    plural words (and "Autographed") of the levels' own names. Each INSTANCE
 *    is its own choice, and the combination that removes the FEWEST
 *    characters and still brings the title to 80 is the one applied (Jason,
 *    2026-12-01: "What if for the trims we count how many of each type we
 *    have and then apply the minimal number of them to get to what we
 *    need."). When no combination reaches 80, none is applied. Nothing is
 *    tried after the last cut (step 26).
 * 3. Otherwise make the next cut.
 * 4. Refill: put cut tokens back, most valuable first, wherever they still
 *    fit, skipping any that do not. A team that lost part of its name comes
 *    back as that short form first, whole only if that fits too (NEO-606). A
 *    REPEAT (steps 5-6) comes back only when no real cut (steps 11-12,
 *    14 on) is still out. (NEO-852: a team whose row carries a list of
 *    title short names comes back as the first of [its whole name, then the
 *    list in the operator's own order] that fits, so the operator's order
 *    decides, never the length.) The number may come back without its "#"
 *    when that is the only way it fits.
 * 5. The result is over 80, or leaves something out ("Left out to fit":
 *    `leftOutOfTitle` is not empty, NEO-637): when the set has box text ("Set name in
 *    titles", `setShortName`), build again from it and rerun the list; that
 *    version is the title, whatever it comes to. Still over 80: STOP. The
 *    over-cap title is returned as it stands (`fits: false`), the card is
 *    flagged `titleOverLimit` by its length, and the operator fixes it in the
 *    Card titles dialog. Description words are never cut: a title that drops
 *    "Dugout Collection" is a title for a different card.
 *
 * Never cut: year, maker, set words, insert name, parallel name, players'
 * surnames, `/N`. A trim (the "#" included) is never reported as left out,
 * and never sends a card to Tidy Up by itself; nor is a generational suffix
 * dropped at step 13 ever reported as left out.
 */

import { LISTING_DESCRIPTION_MAX, LISTING_TITLE_MAX } from "./listingLimits";
import {
  attributeLongForm,
  attributeShownText,
  cardTypeLongForm,
} from "../lib/cardAttributes";
import {
  cardChips,
  namedTagDescriptionLine,
  normalizeTagToken,
  tagMeaningOf,
  type AttributeTagEntry,
} from "../lib/attributeTags";
import { variantTypeKindFromTitle } from "../variantRole";
import { isNoNumber, saysNoNumber } from "../../lib/cards/card-number";
import type { DescribedFeatureFacts } from "./deriveCardFeatures";
import { singularTypeName, singularWord } from "../listingShortName";

export { singularTypeName };
import { isGenerationalSuffix } from "../../lib/players/name-fragment";
import { teamFullName } from "../../lib/teams/team-name";
import {
  cardSubjectName,
  cardSubjectNameBeforeNeo742,
  isPeopleOnlyCardName,
} from "../../lib/cards/unnamed-card";
import { splitMarketplacePlayerNames } from "../lib/splitPlayerNames";
import { foldNameForCompare } from "../../lib/entities/normalize-name";
import {
  afterSetTail,
  foldWord,
  parallelAfterInsert,
  parallelOpensWithInsert,
} from "../listingShortName";

/**
 * NEO-606 — a team row's Location / Name, as `ListingCardInputs.teamSplits`
 * carries it. NEO-711 — `college`: the team's league is a college league
 * (`leagues.level === "college"`, read by the caller). At step 12 a college
 * team keeps its location (the school) and drops its name (the mascot).
 *
 * NEO-852 — `titleShortNames`: the names the operator chose for the team in
 * titles, in the operator's order ("Rakuten Eagles", "Eagles"). A non-empty
 * list REPLACES the automatic short form at step 12: the full name is always
 * tried first and each listed name after it, in the order given, the first
 * that fits kept (the title never reorders them by length). A team with a list
 * and no Location carries `location: ""`; that split gives the title nothing
 * but the list (`teamTitleShortNames`). An absent or empty list changes
 * nothing.
 *
 * NEO-1099 (NEO-1039) — `highSchool`: the team's league is a high school
 * league (`leagues.level === "highSchool"`). Shortened like a college team:
 * the school stays, the mascot goes.
 */
export type ListingTeamSplit = {
  location: string;
  name: string;
  college?: boolean;
  highSchool?: boolean;
  titleShortNames?: string[];
};

/**
 * NEO-609 — one level of the card's set chain, as its variant-type rows name
 * it: the level's own NB name ("Future Stars") and, when a variant type sits
 * above it, that type's name ("Inserts", "Proof"). Top level first. Both are
 * NB data read off the rows (`listingShortName.titleChainFacts`); this module
 * never decides what a level IS, only what the title says of it.
 */
export type ListingTitleLevel = {
  name: string;
  typeName?: string;
  /**
   * The level is the Base kind's: a card sitting directly on the set's Base
   * variant type. Set from that type's kind (`variantRole`), never read off
   * the level's name: a row an operator calls "Base" under an Insert type is
   * an insert called Base (product invariant 4).
   */
  base?: true;
};

export type ListingCardInputs = {
  cardNumber: string;
  /** Resolved player display names, already looked up from playerIds. */
  playerNames?: string[];
  /**
   * NEO-528 + NEO-535 — the NB names of the people also pictured on the card
   * (its cameos), in stored order. The title names them
   * after the card's own players while there is room. NEO-711: they go at
   * step 15, after the sport, the second "Rookie", the print run, part of the
   * team, the names' generational suffixes and Case Hit, as the first Tidy Up
   * step (Jason, 2026-12-01: "Cameo goes into Tidy Up now"). The description
   * states them on a line of their own.
   */
  cameoNames?: string[];
  /**
   * NEO-645, NEO-742 (Jason, 2026-11-23: "whatever name we put on a card
   * should always show up ... If there is a name we include it in title") —
   * the card's own name. Whenever the card has one (`cardSubjectName`: not
   * blank, not NB's "Card #N"), it stands where the player names would go,
   * ahead of the cameos, and the players are not named again (`titleNaming`).
   * A team the name already says is not added, and neither is a tag (RC, AUTO
   * ...) it already says. A name made only of people (`isPeopleOnlyCardName`)
   * is shown as its own parts, each a person the cut steps treat as one: step
   * 13 takes a part's Jr./Sr., step 23 its first name, and the " & " joins
   * between parts trim. Any other name is never cut, like a surname. The
   * variant's word, Base included, stays whenever it fits and is the first
   * word the cut drops (Jason, 2026-11-23). A card with no name is titled by
   * its players, as it always was.
   */
  subjectName?: string;
  /**
   * NEO-742 — the players' names as the card printed them
   * (`playerLinks[].nameOnCard`): "Doc Gooden" on Dwight Gooden. With the NB
   * names and the cameos they are the people a card name may be made of
   * (`isPeopleOnlyCardName`), and a part that reads as one of them takes the
   * first-name cut. Omitted when there are none.
   */
  printedPlayerNames?: string[];
  /** Mirrors the year node's value verbatim — same field `features.season` holds. */
  year?: string;
  /**
   * NEO-1099 (NEO-1080) — the set's season runs across two years: the
   * builder's title prints the year "2026" as "2026-27", and the "-27" is cut
   * at step 3. `year` itself is unchanged, and a saved "Set name in titles" is
   * used as typed.
   */
  splitSeason?: boolean;
  manufacturer?: string;
  /**
   * NEO-272 — `selectorOptions.metadata.isBrandUnknown` on the ancestor
   * `manufacturer` row: NB has not identified the brand of this set. The row
   * above it is the marketplace's all-brands FILTER OPTION ("show all cards
   * from all brands"), carried as a manufacturer row, so the "brand" here names
   * no brand at all.
   *
   * When true the `manufacturer` above is dropped from both the title and the
   * description — see `manufacturerAndSetTokens`. Passed as a FLAG rather than
   * letting this module compare the name, because that name is a marketplace
   * filter label NB does not own and an operator can rename besides — keying
   * behaviour on it is the forward dependency product invariant 4 forbids.
   */
  manufacturerBrandUnknown?: boolean;
  setName?: string;
  /**
   * NEO-335 — the insert's own name ("Dugout Collection"), already gated on
   * the insert row's NB role by `listingInputsForCard`. Set identity: it is
   * part of the description and is never cut.
   */
  insertName?: string;
  /**
   * NEO-609 — EVERY level of the chain below the set, top level first, each
   * with its variant type's name (`ListingTitleLevel`). The title names them
   * all: the level's name is part of the description and is never cut, its
   * type name is a quiet cut (steps 7-8). Absent (a dash card, an older
   * caller): the levels are built from `insertName` / `parallelName` /
   * `parallelIsRole` exactly as before NEO-609.
   */
  titleLevels?: ListingTitleLevel[];
  /**
   * NEO-535 — the set's box text ("Set name in titles"): the WHOLE set
   * description (year, maker, set, insert, parallel) as the operator typed it.
   * Used verbatim, nothing prepended, and only when the builder's own title
   * leaves something out ("Left out to fit": `leftOutOfTitle` is not empty)
   * or is over the cap; see `assessListingTitle`. The chain reading (`titleChainFacts`) has already
   * appended the insert's and parallel's names when the value sits above them.
   */
  setShortName?: string;
  /** features.parallelName — "Base" for a plain base card, a real name otherwise. */
  parallelName?: string;
  /**
   * NEO-335 — the card's leaf is a parallel by NB ROLE (a sub-variant, or an
   * insert-level row under a Parallel type: `derivedVariantFlags`, NEO-334),
   * set by `listingInputsForCard` from the chain's `parallelLeafValue`. It is
   * what earns the parallel its "Parallel" label; never read off the
   * parallel's name. The insert's label needs no such flag: `insertName` is
   * itself present only on the insert role.
   */
  parallelIsRole?: boolean;
  /** NEO-693 — the card's RC chip. */
  isRookie?: boolean;
  /** NEO-693 — the card's RELIC chip. */
  isRelic?: boolean;
  /**
   * NEO-693 — the card's AU chip: AUTO is in the title and the description
   * whether or not a format is known. Absent, an `autographed` format that is
   * not "None" still reads as autographed (a caller that has only the format).
   */
  isAutograph?: boolean;
  /**
   * The autograph's FORMAT, "On Card" / "Sticker/Label" (NEO-693: read only
   * while the AU chip is on). "None" or absent: no format known.
   */
  autographed?: string;
  /** The SP / SSP chip — "None" / "SP" / "SSP". */
  shortPrint?: string;
  /** NEO-693 — the REPRINT chip: "Reprint" follows the number, never cut. */
  isReprint?: boolean;
  /** NEO-693 — the CASEHIT chip: "Case Hit" follows SP, cut just before it. */
  isCaseHit?: boolean;
  /** NEO-693 — the PROSPECT chip: a description line, never in the title. */
  isProspect?: boolean;
  /**
   * NEO-693 — the card is a variation: its VAR chip, a `cardVariation` name or
   * a `variationOfCardId` link (`cardTraits`). A name alone also makes one.
   * The title then says "Variation: <name>" (or "Variation"), never the Base
   * word.
   */
  isVariation?: boolean;
  /**
   * NEO-693 — every chip with no field of its own, as stored (ERR, UER, EXCH,
   * FY, IA ...; `cardTraits().other`). They close the title (quiet cut, step 1)
   * and each has a description line.
   */
  otherAttributes?: string[];
  /**
   * NEO-743 / NEO-915 — what the `attributeTags` table says about the chips in
   * `otherAttributes` that have a row (resolved once, at the
   * `listingInputsForCard` boundary; a card's own slice of the vocabulary).
   * A tag with a `chip` puts that text in the title (once, however many tags
   * share it); a tag with a `name` has "Name (TOKEN)." in the description and
   * goes to eBay Features as its name; a tag with neither is left out of every
   * listing. A chip with no entry is unknown and reads as it always did (the
   * raw token in the title, "Attribute: TOKEN." in the description). Absent
   * when no chip has a row.
   */
  attributeTags?: AttributeTagEntry[];
  /** NEO-693 — `cardChecklist.cardError`: the detail of an ERR / UER chip. */
  cardError?: string;
  /**
   * NEO-693 (Q4: existing text is never rewritten) — build the title and the
   * description as they were built BEFORE NEO-693: a variation's name verbatim
   * and never cut, the Base word kept, no Reprint / Case Hit / Prospect /
   * other-chip text. Set only by `preNeo693Inputs`, to recognise text that was
   * written then as still the builder's own (`storedCardTitle.generatedTextForms`).
   */
  preNeo693?: true;
  /**
   * NEO-742 (existing text is never rewritten) — build the title as it was
   * built BEFORE the card's name became its subject: the players always named
   * (each with its first-name short form), the name ahead of them only when
   * it said something the people did not (`cardSubjectNameBeforeNeo742`), and
   * a tag the name says still added. Set only by `preNeo742Inputs`, to
   * recognise a title written then as still the builder's own.
   */
  preNeo742?: true;
  /**
   * NEO-743 (existing text is never rewritten) — build the title and the
   * description as they were built BEFORE the card-type chips and the tag
   * vocabulary: every other chip in the title tail, in stored order, and
   * "Attribute: TOKEN." for each in the description. Set only by
   * `preNeo743Inputs`, to recognise text written then as still the builder's own.
   */
  preNeo743?: true;
  /**
   * NEO-864 and NEO-904 (existing text is never rewritten) — build the title
   * and the description as they were built BEFORE both: NEO-864, the set's
   * last words, when they open the insert's name, said once ("Topps Chrome
   * Update" + "Chrome Update Autographs" said both); NEO-904, a title carries
   * only one of AU, AUTO or Autograph (so "AU" is no autograph word, a second
   * one is not dropped, and AUTO is a repeat cut rather than left out). The
   * two ship together and share the one flag. Set only by `preNeo864Inputs`,
   * to recognise text written then as still the builder's own.
   */
  preNeo864?: true;
  /**
   * NEO-1075 (existing text is never rewritten): build the title as it was
   * built before a card with no number stopped saying "#NNO". Set only by
   * `preNeo1075Inputs`, to recognise a title written then as still the
   * builder's own.
   */
  preNeo1075?: true;
  /**
   * NEO-1099 (existing text is never rewritten): the title with its "NNO" words
   * taken out and nothing else changed, as the NEO-1075 repair writes an older
   * title. Set only by `earlierBuildInputs`.
   */
  nnoWordsRemoved?: true;
  /**
   * NEO-1099 (existing text is never rewritten): build the title as it was
   * built before NEO-1099's cut order and title rules: the frozen cut table
   * (`CUT_TABLE_BEFORE_NEO1099`), initials trimmed one period at a time, "PR N"
   * printed beside an equal /N, "Variation:" ahead of a name that already says
   * it, a maker's name counting as the autograph word, the year and the
   * maker's words stripped from anywhere in a level's name, the words the set
   * already says never put back, and a card name spelled as typed. Set by
   * `preNeo1099Inputs` (and so by `preNeo864Inputs`), to recognise a title
   * written then as still the builder's own.
   */
  preNeo1099?: true;
  /**
   * NEO-773 — the physical and event facts that are filled in and not at their
   * default (`describedFeatureFacts`): each gets a line in the description.
   * Absent when none qualifies. Not in the title. `preNeo773Inputs` drops it,
   * as the build before NEO-773 had no such lines.
   */
  describedFeatures?: DescribedFeatureFacts;
  /**
   * NEO-773 — the card's own Notes (`cardChecklist.notes`), stated verbatim at
   * the end of the description under a "Notes:" line. Absent when the card has
   * none. Not in the title. Dropped by `preNeo773Inputs`.
   */
  notes?: string;
  printRun?: number;
  /**
   * NEO-714 — `cardChecklist.unnumberedPrintRun`: a known print run that is
   * NOT serial numbered (BSC's "Shohei Ohtani PR25812"). Never `/N`: the title
   * says "PR 25812" where `/N` sits (right after it when a card has both), and
   * the description says it is not serial numbered. Cut at step 11.
   */
  unnumberedPrintRun?: number;
  /**
   * NEO-101/189 — `cardChecklist.cardVariation`, NB's OWN per-card variation
   * name ("Image Variation; Wearing sunglasses", "Nickname", "Sliding").
   *
   * Used VERBATIM. Deliberately not parsed: the `;`-separated shape some rows
   * carry is an artefact of how the string was first authored, not a schema.
   * A variation is very often the reason a buyer searched, which is why it is
   * a title token at all rather than description-only. NEO-693: the title says
   * "Variation: <name>"; with no name, "Variation".
   */
  cardVariation?: string;
  /**
   * NEO-101 — the stored `teams.name` values for this card's `teamOnCardIds`,
   * in stored order. VERBATIM: "Seattle Mariners", "Oregon Ducks baseball".
   * Never parsed into city/nickname, never abbreviated to "SEA".
   */
  teamNames?: string[];
  /**
   * NEO-606 — the Location / Name split (NEO-236) of those `teamNames` whose
   * team row has one: `{ location: "New York", name: "Yankees" }` for the
   * team named "New York Yankees". NB's own data, read off the team rows by
   * the caller; this module never works out where a location ends. A team in
   * `teamNames` is matched to its split by its whole name (`location + " " +
   * name`), so a split can ride in any order and a team with no split — a
   * typed name that has no row yet, a row with no location — simply has none.
   * The title gives part of a team up before the team itself (step 12: the
   * location, or a college team's mascot); a team without a split can only
   * be dropped whole (step 16).
   */
  teamSplits?: ListingTeamSplit[];
  /**
   * NEO-101 — the ancestor sport node's value, e.g. "Baseball". The weakest
   * token in the title; skipped when a team name already says it.
   */
  sport?: string;
};

/**
 * What `assessListingTitle` reports back.
 */
export type ListingTitleAssessment = {
  /**
   * The generated title. At most `LISTING_TITLE_MAX` characters whenever
   * `fits`; over it otherwise (NEO-535: the STOP — description words are never
   * cut to force a fit).
   */
  title: string;
  /** `title.length <= LISTING_TITLE_MAX`: the title can be listed as it is. */
  fits: boolean;
  /**
   * The title lost at least one player's first name (step 23) that the
   * refill could not put back.
   */
  firstNameLost: boolean;
  /**
   * What the title leaves out that an operator should see ("Left out to
   * fit"): `leftOutOfTitle(inputs, title, { codes: false })`. Repeats, labels,
   * the sport and the second "Rookie" are never listed, nor a "#" dropped on
   * its own, nor a trim, nor a generational suffix (step 13). NEO-693: the other chips cut at step 1 are not in this list (it
   * drives the box text and the cut-short flag, which they never do); the line
   * an operator reads lists them (`leftOutOfTitle` without `codes: false`).
   */
  dropped: string[];
  /**
   * Present (and true) only when the title was built from the box text
   * (`setShortName`) instead of the builder's own description.
   */
  shortNameUsed?: true;
  /**
   * NEO-609 — a Tidy Up cut (steps 15, 16, 18 and 21-26: a cameo, a whole
   * team, the card number, a variation's name, RELIC, a first name or AUTO)
   * is still out after the refill. A trim (the "#" included) is never one. True for a title
   * built from the box too when the box version cut one. What a parallel
   * copy's "does the builder's title work" test reads
   * (`features/carriedTitle`). NEO-711 — a step the caller made quiet
   * (`AssessListingTitleOptions.quiet`) does not count.
   */
  tidyUp: boolean;
  /**
   * NEO-711 — every Tidy Up step (15, 16, 18 and 21-26) whose cut is still out
   * after the refill, sorted, each once, whether or not the caller made it
   * quiet. Step 15 is a cameo, 16 a whole team (`TIDY_UP_STEP_TEAM`), 18 the
   * card number (`TIDY_UP_STEP_NUMBER`).
   */
  tidyUpSteps: number[];
  /**
   * False when the card belongs in the Card titles dialog (Tidy Up): a
   * Tidy Up cut is still out, or its title was built from the box. A row is
   * born with `listingTitleTruncated` when this is false. An over-cap title
   * is flagged by its length (`titleOverLimit`), not by this.
   *
   * Kept under its NEO-101 name so the insert paths read one field.
   */
  coreFits: boolean;
};

/**
 * A set node's `value` often already embeds its manufacturer's name as a
 * literal prefix word — either verbatim for a flagship base product
 * (manufacturer "Topps", setName "Topps"), or as part of a full product name
 * (manufacturer "Topps", setName "Topps Heritage"). Joining manufacturer and
 * setName as independent tokens would duplicate the word, so collapse them
 * whenever setName already starts with manufacturer as a whole word.
 *
 * NEO-272 — a set whose brand NB has not identified has no manufacturer
 * token. The test is the caller's NB flag, never the row's name (product
 * invariant 4). Dropping it here makes the title and the description agree.
 */
function manufacturerAndSetTokens(
  inputs: Pick<ListingCardInputs, "manufacturer" | "setName" | "manufacturerBrandUnknown">,
): string[] {
  const manufacturer = knownMaker(inputs);
  const setName = inputs.setName?.trim();
  if (manufacturer && setName && startsWithWord(setName, manufacturer)) {
    return [setName];
  }
  return [manufacturer, setName].filter((value): value is string => Boolean(value));
}

/** The maker as a title says it: absent for a brand NB has not identified. */
function knownMaker(
  inputs: Pick<ListingCardInputs, "manufacturer" | "manufacturerBrandUnknown">,
): string | undefined {
  return inputs.manufacturerBrandUnknown ? undefined : inputs.manufacturer?.trim() || undefined;
}

/**
 * NEO-464 — a set's name the way its cards' listing titles say it: the brand,
 * then the set's own name, collapsed when the name already leads with its
 * brand ("Topps" + "Finest" reads "Topps Finest"; "Topps" + "Topps Chrome"
 * stays "Topps Chrome").
 */
export function brandedSetName(
  inputs: Pick<ListingCardInputs, "manufacturer" | "setName" | "manufacturerBrandUnknown">,
): string {
  return manufacturerAndSetTokens(inputs).join(" ");
}

function startsWithWord(value: string, prefix: string): boolean {
  if (!value.toLowerCase().startsWith(prefix.toLowerCase())) return false;
  const boundaryChar = value[prefix.length];
  return boundaryChar === undefined || /\s/.test(boundaryChar);
}

/**
 * NEO-335 — the label words the old title builder put after an insert's and a
 * parallel's names: "1996 Score Dugout Collection Insert …", "… Gold
 * Parallel". Since NEO-609 a level's label is its variant type's own name
 * (`ListingTitleLevel.typeName`); these two are what the levels are built
 * with when a caller passes no `titleLevels` (the dash card, an older caller).
 */
export const INSERT_LABEL = "Insert";
export const PARALLEL_LABEL = "Parallel";

/**
 * Does `name` already end with `typeName` as a word, singular or plural
 * ("Gold Insert" with "Inserts", "Prizm Parallels" with "Parallel")? Then the
 * type name would only repeat it. A type name of several words is matched
 * word for word, the last one compared singular to singular.
 */
function endsWithTypeName(name: string, typeName: string): boolean {
  const named = wordsOf(name);
  const wanted = wordsOf(typeName);
  if (wanted.length === 0 || named.length < wanted.length) return false;
  const tail = named.slice(named.length - wanted.length);
  return tail.every((word, i) =>
    i < wanted.length - 1 ? word === wanted[i] : singularWord(word) === singularWord(wanted[i]),
  );
}

/**
 * NEO-335 — "Rookie" shortened to "RC" in a level's name ("Rookie Debut" →
 * "RC Debut"). Cut step 17 (NEO-609: every level, not only the insert). Exactly the old builder's replacement: the FIRST
 * occurrence, case-sensitive, no word boundary — so "Rookies" reads "RCs" and
 * a lowercase "rookie" is left alone.
 */
export function rookieAsRc(name: string): string {
  return name.replace("Rookie", "RC");
}

/**
 * A parallel name that names a parallel: not blank, and not the Base kind's
 * word ("Base", "Bases"), read through the role helper (NEO-334), never a
 * literal here.
 */
function isRealParallel(inputs: ListingCardInputs): boolean {
  const name = inputs.parallelName?.trim();
  return !!name && variantTypeKindFromTitle(name) !== "base";
}

/** Lowercased whitespace-delimited words of a string. */
function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

/** A word with its leading and trailing punctuation removed ("Autographs," → "autographs"). */
function bareWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function bareWordsOf(text: string): string[] {
  return wordsOf(text).map(bareWord).filter(Boolean);
}

/**
 * Is every word of `token` already a word of `title`? A word the buyer has
 * already read is not worth characters twice: "Oregon Ducks baseball" then
 * "Baseball", the same team resolved twice, a variation the parallel already
 * says. It never collapses `RC` and `Rookie`: different words, and carrying
 * both is what real sold listings do.
 */
function alreadySaid(title: string, token: string): boolean {
  const present = new Set(wordsOf(title));
  const tokenWords = wordsOf(token);
  return tokenWords.length > 0 && tokenWords.every((w) => present.has(w));
}

/** Does `words` contain `phrase` as a contiguous run of words? */
function hasPhrase(words: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0) return false;
  for (let i = 0; i + phrase.length <= words.length; i += 1) {
    if (phrase.every((w, j) => words[i + j] === w)) return true;
  }
  return false;
}

/**
 * Player names as the title and description say them: whitespace collapsed,
 * blanks dropped, and a name already listed (case-insensitively) listed once.
 * Two players with one display name on one card is all but unheard of, and
 * printing the same name twice tells a buyer nothing; the commit path dedupes
 * typed names the same way (`normalizePendingNames`), but a stored row written
 * before that, or a fixture, can still carry a repeat.
 */
function distinctNames(names: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names ?? []) {
    const name = raw.trim().split(/\s+/).filter(Boolean).join(" ");
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/**
 * NEO-606 — each split team's whole name → its nickname. The key is the name
 * `teamNames` carries for the team (`teamFullName`: location, a space, name),
 * so a split is found by equality, never by taking a name apart. A split with
 * no location or no nickname gives the title nothing to cut and is left out.
 */
function teamNicknames(splits: ReadonlyArray<ListingTeamSplit> | undefined): Map<string, string> {
  return teamSplitWords(splits, (split) => split.name);
}

/**
 * NEO-711 — each split team's whole name → what step 12 leaves of it: the
 * nickname ("New York Yankees" -> "Yankees"), or, for a college or (NEO-1099)
 * high school team, its location, the school ("Michigan Wolverines" ->
 * "Michigan"). Same keys and same "no location or no nickname: nothing to
 * cut" rule as `teamNicknames`.
 */
function teamShortForms(splits: ReadonlyArray<ListingTeamSplit> | undefined): Map<string, string> {
  return teamSplitWords(splits, (split) =>
    split.college || split.highSchool ? split.location : split.name,
  );
}

/**
 * NEO-852 — each team's whole name -> the short names its row lists for
 * titles, in the operator's order (trimmed, blanks dropped). Same key as
 * `teamNicknames`, but a blank Location is allowed: a team with no Location
 * and a list is found by its name alone. A team with no list has no entry.
 */
function teamTitleShortNames(
  splits: ReadonlyArray<ListingTeamSplit> | undefined,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const split of splits ?? []) {
    const names = (split.titleShortNames ?? []).map((n) => n.trim()).filter(Boolean);
    const name = split.name.trim();
    if (names.length === 0 || !name) continue;
    out.set(teamFullName({ name, location: split.location }), names);
  }
  return out;
}

/** NEO-852 — the shortest of the names; a tie goes to the earliest. */
function shortestName(names: ReadonlyArray<string>): string {
  return names.reduce((best, name) => (name.length < best.length ? name : best));
}

function teamSplitWords(
  splits: ReadonlyArray<ListingTeamSplit> | undefined,
  pick: (split: ListingTeamSplit) => string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const split of splits ?? []) {
    const location = split.location.trim();
    const nickname = split.name.trim();
    if (!location || !nickname) continue;
    out.set(
      teamFullName({ name: nickname, location }),
      pick({ ...split, location, name: nickname }),
    );
  }
  return out;
}

/** The words that make AUTO, RC and RELIC repeats (steps 5-6). */
const AUTO_WORDS_BEFORE_NEO904: ReadonlySet<string> = new Set([
  "auto",
  "autos",
  "autograph",
  "autographs",
  "autographed",
]);
/**
 * NEO-904 (Jason, 2026-12-18: "only AU or AUTO or Autograph should be in a
 * title, never more than one of those") — the autograph words: AU joins the
 * ones the generator already knew.
 */
const AUTO_WORDS: ReadonlySet<string> = new Set([...AUTO_WORDS_BEFORE_NEO904, "au"]);
/** The autograph words as `inputs`' build reads them (`preNeo864` knows no "AU"). */
function autoWordsOf(inputs: Pick<ListingCardInputs, "preNeo864">): ReadonlySet<string> {
  return inputs.preNeo864 === true ? AUTO_WORDS_BEFORE_NEO904 : AUTO_WORDS;
}
const ROOKIE_WORDS: ReadonlySet<string> = new Set(["rookie", "rookies", "rc", "rcs"]);
const RELIC_WORDS: ReadonlySet<string> = new Set(["relic", "relics"]);
/** NEO-1099 (NEO-1015): a variation name that says one of these needs no label. */
const VARIATION_WORDS: ReadonlySet<string> = new Set(["variation", "variations"]);
/** NEO-609 — a title that says "Memorabilia" lets RELIC go at step 22. */
const MEMORABILIA_WORDS: ReadonlySet<string> = new Set(["memorabilia"]);
/**
 * NEO-609: before NEO-1099, a title that says "Signature(s)" lets AUTO go
 * ahead of the first names.
 */
const SIGNATURE_WORDS: ReadonlySet<string> = new Set(["signature", "signatures"]);

function says(text: string, words: ReadonlySet<string>): boolean {
  return bareWordsOf(text).some((w) => words.has(w));
}

/**
 * NEO-904 — the words of the people a card names (its players, their printed
 * names, its cameos). A word that is one of them (a surname "Au") is never an
 * autograph word.
 */
function personWordsOf(
  inputs: Pick<ListingCardInputs, "playerNames" | "printedPlayerNames" | "cameoNames">,
): Set<string> {
  return new Set(
    bareWordsOf(
      [...(inputs.playerNames ?? []), ...(inputs.printedPlayerNames ?? []), ...(inputs.cameoNames ?? [])].join(
        " ",
      ),
    ),
  );
}

/** NEO-904 — the words of the people the title names, `personWordsOf` and the printed full names. */
function titleNameWords(
  inputs: Pick<ListingCardInputs, "playerNames" | "printedPlayerNames" | "cameoNames">,
  naming: { people: ReadonlyArray<{ full: string }> },
): Set<string> {
  const words = personWordsOf(inputs);
  for (const person of naming.people) for (const word of bareWordsOf(person.full)) words.add(word);
  return words;
}

/** What the maker-name checks read of a card. */
type MakerInputs = Pick<
  ListingCardInputs,
  "manufacturer" | "manufacturerBrandUnknown" | "preNeo1099"
>;

/**
 * NEO-1099 (ruling 3b) — a maker's name never counts as the title's autograph
 * word ("Historic Autographs"). The places in `words` that are that name, said
 * as a run; none when the name carries no autograph word.
 */
function makerNameAt(words: readonly string[], inputs: MakerInputs): Set<number> {
  const out = new Set<number>();
  if (inputs.preNeo1099 === true) return out;
  const named = knownMaker(inputs);
  // Every autograph word holds "au"; this is asked often, so most makers stop here.
  if (!named || !/au/i.test(named)) return out;
  const maker = wordsOf(named).map(bareWord);
  if (!maker.some((w) => AUTO_WORDS.has(w))) return out;
  const bare = words.map(bareWord);
  for (let i = 0; i + maker.length <= bare.length; i += 1) {
    if (maker.every((w, j) => bare[i + j] === w)) maker.forEach((_, j) => out.add(i + j));
  }
  return out;
}

/** `text` without the maker's name, for reading what the rest of it says (`makerNameAt`). */
function withoutMakerName(text: string, inputs: MakerInputs): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const maker = makerNameAt(words, inputs);
  return words.filter((_, i) => !maker.has(i)).join(" ");
}

/**
 * NEO-904 — does `text` say an autograph word (AU, AUTO, Autograph ...) that is
 * no person's own word, and (NEO-1099, with `maker`) not the maker's name?
 */
function saysAutograph(
  text: string,
  people: ReadonlySet<string> = new Set(),
  maker?: MakerInputs,
): boolean {
  const said = maker ? withoutMakerName(text, maker) : text;
  return bareWordsOf(said).some((w) => AUTO_WORDS.has(w) && !people.has(w));
}

/**
 * NEO-1099 (ruling 3b) — the maker's autograph name counts as the title's AUTO
 * on a card whose own words say Signature: `title` holds that name, and the
 * rest of it, or one of `own`, says "Signature(s)".
 */
function makerCountsAsAuto(
  inputs: MakerInputs,
  title: string,
  own: ReadonlyArray<string | undefined>,
): boolean {
  if (makerNameAt(title.trim().split(/\s+/), inputs).size === 0) return false;
  return [withoutMakerName(title, inputs), ...own].some((t) => !!t && says(t, SIGNATURE_WORDS));
}

/**
 * NEO-904 — `text` with every autograph word after the first dropped: the
 * first in reading order stays ("Chrome Autographs" + "Gold AU Refractor" says
 * the first only). `seen`: an earlier piece of the title already said one, so
 * all of this text's go. Reports whether one has been said by the end of it.
 * NEO-1099: the maker's name (with `maker`) is kept as it is and is not one.
 */
function withoutLaterAutographWords(
  text: string,
  seen: boolean,
  people: ReadonlySet<string> = new Set(),
  maker?: MakerInputs,
): { text: string; seen: boolean } {
  let said = seen;
  const kept: string[] = [];
  const words = text.trim().split(/\s+/).filter(Boolean);
  const makers = maker ? makerNameAt(words, maker) : undefined;
  for (const [index, word] of words.entries()) {
    if (!makers?.has(index) && AUTO_WORDS.has(bareWord(word)) && !people.has(bareWord(word))) {
      if (said) continue;
      said = true;
    }
    kept.push(word);
  }
  return { text: kept.join(" "), seen: said };
}

/**
 * NEO-904 — `text` with every autograph word dropped, except a word that is a
 * person's own ("Au" the surname). Empty when nothing else is left.
 */
function withoutAutographWords(
  text: string,
  people: ReadonlySet<string>,
  maker: MakerInputs,
): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const makers = makerNameAt(words, maker);
  return words
    .filter(
      (word, i) => makers.has(i) || !AUTO_WORDS.has(bareWord(word)) || people.has(bareWord(word)),
    )
    .join(" ");
}

/**
 * NEO-904 — the box text ("Set name in titles") as a title says it: the first
 * autograph word only. Text with none or one stays verbatim. `preNeo864` says
 * it whole.
 */
export function titleBoxText(
  box: string,
  inputs: Pick<ListingCardInputs, "preNeo864"> & MakerInputs = {},
): string {
  const text = box.trim();
  return inputs.preNeo864 === true
    ? text
    : withoutLaterAutographWords(text, false, undefined, inputs).text;
}

/**
 * NEO-904 (existing text is never rewritten) — has a hand edit, whose words
 * `shorter` (a description or box text as today's build says it) matches up to
 * `following`, a stray autograph word right after it that `shorter` dropped?
 * True when `following` opens with an autograph word (a person's own aside) and
 * one of `wholes` (the same text as an earlier build said it) is `shorter` plus
 * autograph words. Such a match is no match: the words after it are the
 * operator's, and the rest of the title is built as before.
 */
export function leavesDroppedAutographWord(
  inputs: ListingCardInputs,
  shorter: string,
  wholes: readonly string[],
  following: string,
): boolean {
  const first = bareWordsOf(following)[0];
  if (!first || !AUTO_WORDS.has(first) || personWordsOf(inputs).has(first)) return false;
  const plain = (text: string) => bareWordsOf(text).filter((w) => !AUTO_WORDS.has(w));
  const said = (text: string) => bareWordsOf(text).length - plain(text).length;
  const key = plain(shorter).join(" ");
  return wholes.some((whole) => plain(whole).join(" ") === key && said(whole) > said(shorter));
}

/** NEO-904 — how many autograph words `text` carries (a person's own word aside). */
export function autographWordCount(inputs: ListingCardInputs, text: string): number {
  const people = personWordsOf(inputs);
  return bareWordsOf(withoutMakerName(text, inputs)).filter(
    (w) => AUTO_WORDS.has(w) && !people.has(w),
  ).length;
}

/**
 * NEO-904 — `text` carried into a title (a hand edit's words behind a
 * heading) with its autograph words dropped when the heading says one already:
 * the first in reading order stays. With `seen` false, the first of `text`
 * itself stays. `preNeo864` keeps them all.
 */
export function withOneAutographWord(
  inputs: ListingCardInputs,
  text: string,
  seen: boolean,
): string {
  if (inputs.preNeo864 === true) return text;
  return withoutLaterAutographWords(text, seen, personWordsOf(inputs), inputs).text;
}

/** The words of the builder's description: the set, then each level's own name. */
function descriptionOf(parts: DescriptionParts): string {
  return [parts.head, ...parts.levels.filter((l) => !l.base).map((l) => l.text)]
    .filter(Boolean)
    .join(" ");
}

/**
 * NEO-904 — the variation's name as the title says it: its autograph words go
 * when the description or the card's name already says one (they come first in
 * reading order). Nothing left reads as no name ("Variation" alone).
 */
function titleVariationName(
  inputs: ListingCardInputs,
  parts: DescriptionParts,
  subject: string | undefined,
): string | undefined {
  const name = variationOf(inputs).name;
  if (!name || inputs.preNeo864 === true) return name;
  const people = personWordsOf(inputs);
  const seen =
    saysAutograph(descriptionOf(parts), undefined, inputs) ||
    (!!subject && saysAutograph(subject, people, inputs));
  return withoutLaterAutographWords(name, seen, undefined, inputs).text || undefined;
}

const REPRINT_WORDS: ReadonlySet<string> = new Set(["reprint", "reprints"]);

/** NEO-693 — AU is on (or, for a caller with only the format, a real format). */
export function isAutographed(inputs: ListingCardInputs): boolean {
  if (inputs.isAutograph === true) return true;
  return !!inputs.autographed && inputs.autographed !== "None";
}

/** NEO-693 — the autograph format, when one is really known. */
function autographFormat(inputs: ListingCardInputs): string | undefined {
  const format = inputs.autographed?.trim();
  return format && format !== "None" ? format : undefined;
}

/**
 * NEO-693 — a variation card, and its name when it has one. A name alone
 * makes a card a variation, as `cardTraits` reads it.
 */
function variationOf(inputs: ListingCardInputs): { is: boolean; name?: string } {
  const name = inputs.cardVariation?.trim() || undefined;
  const flagged = inputs.preNeo693 !== true && inputs.isVariation === true;
  return { is: flagged || name !== undefined, ...(name ? { name } : {}) };
}

/** NEO-693 — a variation card is built without the Base word (Jason, 2026-11-29). */
function leavesOutBase(inputs: ListingCardInputs): boolean {
  return inputs.preNeo693 !== true && variationOf(inputs).is;
}

/**
 * NEO-693 (Q4: existing text is never rewritten) — `inputs` as the card's text
 * was built before NEO-693, so a title or description written then still reads
 * as the builder's own. Traits that had no text of their own then (Reprint,
 * Case Hit, Prospect, every other chip, an error's detail, a variation with no
 * name, an autograph with no format) are left out, and a variation's name is
 * said verbatim and never cut.
 */
export function preNeo693Inputs(inputs: ListingCardInputs): ListingCardInputs {
  const {
    isReprint: _isReprint,
    isCaseHit: _isCaseHit,
    isProspect: _isProspect,
    isVariation: _isVariation,
    isAutograph: _isAutograph,
    otherAttributes: _otherAttributes,
    attributeTags: _attributeTags,
    cardError: _cardError,
    ...rest
  } = inputs;
  return { ...rest, preNeo693: true };
}

/**
 * NEO-742 (existing text is never rewritten) — `inputs` as the card's title
 * was built before NEO-742 (`ListingCardInputs.preNeo742`).
 */
export function preNeo742Inputs(inputs: ListingCardInputs): ListingCardInputs {
  return { ...inputs, preNeo742: true };
}

/**
 * NEO-743 (existing text is never rewritten) — `inputs` as the card's text was
 * built before the card-type chips and the tag vocabulary
 * (`ListingCardInputs.preNeo743`): the vocabulary is left out, and the flag
 * makes every other chip read as it did.
 */
export function preNeo743Inputs(inputs: ListingCardInputs): ListingCardInputs {
  const { attributeTags: _attributeTags, ...rest } = inputs;
  return { ...rest, preNeo743: true };
}

/**
 * NEO-773 (existing text is never rewritten) — `inputs` as the card's
 * description was built before the physical-feature lines and the Notes block:
 * both are left out. No flag: their absence IS the old build.
 */
export function preNeo773Inputs(inputs: ListingCardInputs): ListingCardInputs {
  const { describedFeatures: _describedFeatures, notes: _notes, ...rest } = inputs;
  return rest;
}

/**
 * NEO-852 (existing text is never rewritten) — `inputs` as the card's title
 * was built before a team could list its title short names: every split's
 * `titleShortNames` is left out. No flag: their absence IS the old build.
 * Returns `inputs` itself when no team carries a list.
 */
export function preNeo852Inputs(inputs: ListingCardInputs): ListingCardInputs {
  if (!inputs.teamSplits?.some((split) => split.titleShortNames !== undefined)) return inputs;
  return {
    ...inputs,
    teamSplits: inputs.teamSplits.map(({ titleShortNames: _titleShortNames, ...split }) => split),
  };
}

/**
 * NEO-864 and NEO-904 (existing text is never rewritten) — `inputs` as the
 * card's text was built before the words the set ends with were said once when
 * the insert's name opens with them (NEO-864), and before a title carried one
 * autograph word only (NEO-904): `ListingCardInputs.preNeo864`, one flag for
 * the two, since they ship together.
 */
export function preNeo864Inputs(inputs: ListingCardInputs): ListingCardInputs {
  return { ...preNeo1099Inputs(inputs), preNeo864: true };
}

/**
 * NEO-1099 (existing text is never rewritten): `inputs` as the card's title
 * was built before NEO-1099 (`ListingCardInputs.preNeo1099`), when there was
 * no split season and no high school team. Every older form is built on top of
 * it.
 */
export function preNeo1099Inputs(inputs: ListingCardInputs): ListingCardInputs {
  return { ...withoutLeagueFacts(inputs), preNeo1099: true };
}

/** NEO-1099: `inputs` as they were before the card's leagues said anything. */
function withoutLeagueFacts(inputs: ListingCardInputs): ListingCardInputs {
  const { splitSeason: _splitSeason, teamSplits, ...rest } = inputs;
  return {
    ...rest,
    ...(teamSplits
      ? { teamSplits: teamSplits.map(({ highSchool: _highSchool, ...split }) => split) }
      : {}),
  };
}

/**
 * NEO-1075 (existing text is never rewritten): `inputs` as the card's title
 * was built while a card with no number still said "#NNO"
 * (`ListingCardInputs.preNeo1075`).
 */
export function preNeo1075Inputs(inputs: ListingCardInputs): ListingCardInputs {
  return { ...inputs, preNeo1075: true };
}

/**
 * NEO-1075: the number a title says: the card's, trimmed. None when the card
 * has no number (blank, or "NNO"), unless the build predates the rule.
 */
function titleNumberOf(
  inputs: Pick<ListingCardInputs, "cardNumber" | "preNeo1075">,
): string | undefined {
  const number = inputs.cardNumber?.trim();
  if (!number) return undefined;
  return inputs.preNeo1075 !== true && isNoNumber(number) ? undefined : number;
}

/**
 * NEO-864 and NEO-904 — do the two rules (the set's last words said once, one
 * autograph word in a title) change the text `inputs` builds: the title's
 * description, the description, or the title?
 */
function neo864ChangesText(inputs: ListingCardInputs): boolean {
  if (inputs.preNeo864 === true) return false;
  // Neither rule has anything to read on a card with no level, no signature,
  // no variation and no box text: no extra work for it.
  if (
    !(inputs.titleLevels?.length || inputs.insertName?.trim() || inputs.parallelName?.trim()) &&
    !isAutographed(inputs) &&
    !inputs.cardVariation?.trim() &&
    !inputs.setShortName?.trim() &&
    // The set's own words and the card's name can carry autograph words too.
    !says(`${inputs.manufacturer ?? ""} ${inputs.setName ?? ""}`, AUTO_WORDS) &&
    !says(inputs.subjectName ?? "", AUTO_WORDS)
  ) {
    return false;
  }
  const before = preNeo864Inputs(inputs);
  return (
    titleDescription(inputs) !== titleDescription(before) ||
    generateListingDescription(inputs) !== generateListingDescription(before) ||
    assessListingTitle(inputs).title !== assessListingTitle(before).title
  );
}

/**
 * One way a chip of a card read before NEO-915: the stored token it was read as
 * (an old chip alias read its target), and the tag it was (none: unknown).
 */
type PreNeo915Reading = {
  token: string;
  entry: AttributeTagEntry | undefined;
  /** It reads as the chip does now (a tag with neither field, read as left out). */
  now?: true;
};

/**
 * NEO-915 (existing text is never rewritten) — how the chips of `inputs` read
 * in the build production ran BEFORE tags had a chip, every way one chip may
 * have read (an empty list for a chip that read as it reads now):
 * - a card-type chip (TC, LL ... 1ST): out of the title, "Long (shown)." in the
 *   description (they were code-table chips, whatever the Tags page says now);
 * - a tag whose chip is one of those (an old alias row): read as that chip;
 * - a tag with a name: "Name (TOKEN)." and out of the title, whatever chip it
 *   has now;
 * - a tag with a chip or neither field (a staff code, a card tag nobody had
 *   named): unknown, so the raw token in the title and "Attribute: TOKEN." in
 *   the description. A tag with neither also read as left out (a dropped row),
 *   which is how it reads now.
 * A tag with a name and no chip reads as it did.
 */
function preNeo915Readings(inputs: ListingCardInputs, token: string): PreNeo915Reading[] {
  const key = normalizeTagToken(token);
  const longForm = cardTypeLongForm(token);
  if (longForm !== undefined) return [{ token, entry: { token: key, meaning: { name: longForm } } }];
  const meaning = tagMeaningOf(inputs.attributeTags, token);
  if (meaning === undefined) return [];
  const target = meaning.chip === undefined ? undefined : normalizeTagToken(meaning.chip);
  const targetLong = target === undefined ? undefined : cardTypeLongForm(target);
  if (target !== undefined && targetLong !== undefined) {
    return [{ token: target, entry: { token: target, meaning: { name: targetLong } } }];
  }
  if (meaning.chip === undefined && meaning.name !== undefined) return [];
  const readings: PreNeo915Reading[] = [];
  if (meaning.chip === undefined) {
    readings.push({ token, entry: { token: key, meaning }, now: true });
  } else if (meaning.name !== undefined) {
    readings.push({ token, entry: { token: key, meaning: { name: meaning.name } } });
  }
  readings.push({ token, entry: undefined });
  return readings;
}

/** The most pre-NEO-915 readings of one card built; past it the chips read all one way. */
const MAX_PRE_NEO915_FORMS = 16;

/**
 * NEO-915 (existing text is never rewritten) — `inputs` as the card's text was
 * built BEFORE a tag had a chip: one entry per way the card's chips read then
 * (`preNeo915Readings`; each of the card's chips takes each of its readings).
 * Empty when no chip of the card is affected, so a card without one costs
 * nothing.
 */
export function preNeo915Inputs(inputs: ListingCardInputs): ListingCardInputs[] {
  if (inputs.preNeo743 === true) return [];
  const others = otherAttributesOf(inputs);
  const perToken = others.map((token) => preNeo915Readings(inputs, token));
  if (perToken.every((readings) => readings.length === 0)) return [];
  let combos = 1;
  for (const readings of perToken) combos *= Math.max(readings.length, 1);
  let picks: Array<Array<PreNeo915Reading | undefined>> = [[]];
  if (combos <= MAX_PRE_NEO915_FORMS) {
    for (const readings of perToken) {
      const options: Array<PreNeo915Reading | undefined> = readings.length > 0 ? readings : [undefined];
      picks = picks.flatMap((head) => options.map((one) => [...head, one]));
    }
  } else {
    // Too many chips to try every mix: each reads its first way, then its last.
    picks = [
      perToken.map((readings) => readings[0]),
      perToken.map((readings) => readings[readings.length - 1]),
    ];
  }
  const { attributeTags: _attributeTags, ...rest } = inputs;
  return picks
    .filter((pick) => !pick.every((one) => one === undefined || one.now === true))
    .map((pick) => {
      const tokens: string[] = [];
      const seen = new Set<string>();
      const entries = new Map<string, AttributeTagEntry>();
      for (const entry of inputs.attributeTags ?? []) entries.set(entry.token, entry);
      pick.forEach((one, index) => {
        const original = others[index];
        // A chip with no reading reads as it does now.
        const read = one ?? { token: original, entry: undefined };
        const key = normalizeTagToken(read.token);
        if (one !== undefined) {
          entries.delete(normalizeTagToken(original));
          if (read.entry === undefined) entries.delete(key);
          else entries.set(key, read.entry);
        }
        if (!seen.has(key)) {
          seen.add(key);
          tokens.push(read.token);
        }
      });
      return {
        ...rest,
        otherAttributes: tokens,
        ...(entries.size > 0 ? { attributeTags: [...entries.values()] } : {}),
      };
    });
}

/**
 * The builds that came before the one that wrote the text `base` builds: one
 * per generation and their combinations (see `earlierBuildInputs`). A caller
 * that already has the form that drops the chips (NEO-693's) or reads them raw
 * (NEO-743's) from today's inputs leaves it out here.
 */
function olderBuildInputs(
  base: ListingCardInputs,
  skip: { preNeo693?: boolean; preNeo743?: boolean } = {},
): ListingCardInputs[] {
  const earlier = preNeo852Inputs(preNeo864Inputs(base));
  const preNeo693 = preNeo693Inputs(earlier);
  const preNeo743 = preNeo743Inputs(earlier);
  return [
    preNeo773Inputs(earlier),
    ...[
      ...(skip.preNeo693 ? [] : [preNeo693, preNeo742Inputs(preNeo693)]),
      preNeo742Inputs(earlier),
      ...(skip.preNeo743 ? [] : [preNeo743, preNeo742Inputs(preNeo743)]),
    ].map(preNeo773Inputs),
    ...(neo864ChangesText(base) ? [preNeo864Inputs(base)] : []),
  ];
}

/**
 * Every earlier build of the card's text, to recognise a stored title or
 * description as the builder's own: before NEO-693, before NEO-742, before
 * NEO-743, and their combinations. (Before NEO-743 on top of before NEO-693
 * reads the same as before NEO-693 alone: that build carries no other chips.)
 * NEO-773: every one of them also predates the feature lines and the Notes
 * block, so each is built without them, and so is the first form: today's
 * facts as they were described before NEO-773. NEO-852: and every one of them
 * predates the teams' title short names, so each is derived from `inputs`
 * without them (`preNeo852Inputs`), the first form included. NEO-864 and NEO-904: and
 * every one of them predates the set's last words being said once and a
 * title's one autograph word, so each is derived from `inputs` with
 * `preNeo864`; one more form is today's inputs with only that, when the rules
 * change the text at all. NEO-915: and every one of them was built as well with
 * the chips as production read them before a tag had a chip
 * (`preNeo915Inputs`: the build production ran until then, then each older one
 * derived from it); a card with no such chip adds nothing. NEO-1075: on a card
 * numbered "NNO" every one of them said "#NNO", so each is derived with
 * `preNeo1075`. NEO-1099: every one of them was built by the old cut order and
 * title rules, so each is derived from `preNeo1099Inputs(current)`, and one
 * more form is today's inputs with only that (NEO-1075 ships with NEO-1099, so
 * on an "NNO" card that form has both: today's inputs with `preNeo1099` and
 * `preNeo1075`; and an "NNO" card also has what the NEO-1075 repair writes,
 * `preNeo1099` alone and each form with `nnoWordsRemoved`). NEO-1099: a league
 * is flagged (`splitSeason`, high school) on its own day, so a title built by
 * today's rules before that is one more form: today's inputs without those two
 * facts, when either is set. Today's build is the caller's own `inputs`.
 */
export function earlierBuildInputs(current: ListingCardInputs): ListingCardInputs[] {
  // NEO-915: every earlier build also predates the name of a tag whose chip is
  // RC being printed; the build with just that left out is one more form.
  const production = preNeo1099Inputs(current);
  const number = current.cardNumber?.trim();
  const printed = number && isNoNumber(number) ? preNeo1075Inputs(production) : production;
  const inputs = preRookieTagNameInputs(printed);
  const out = olderBuildInputs(inputs);
  if (inputs !== printed) out.push(inputs);
  out.push(printed);
  for (const base of preNeo915Inputs(inputs)) {
    // Its NEO-693 form is the one above (it drops the chips), and its NEO-743
    // form is too unless the chips' own tokens changed (an old alias).
    const sameTokens = otherAttributesOf(base).join("\n") === otherAttributesOf(inputs).join("\n");
    out.push(base, ...olderBuildInputs(base, { preNeo693: true, preNeo743: sameTokens }));
  }
  // NEO-1075: on a card numbered "NNO" the repair writes one of two things: the
  // title as built just before NEO-1099, without the number, or an older title
  // with only its "NNO" words taken out. Both are the builder's own.
  if (printed !== production) {
    out.push(production, ...out.map((build) => ({ ...build, nnoWordsRemoved: true as const })));
  }
  if (current.splitSeason === true || current.teamSplits?.some((s) => s.highSchool === true)) {
    out.push(withoutLeagueFacts(current));
  }
  return out;
}

/**
 * NEO-915 — the named tags on the card whose chip is RC (a tag that reads as
 * the rookie trait): the vocabulary's word on them travels in `attributeTags`
 * beside the others (`listingInputsForCard`). Each is its token and its name.
 */
function rookieTagNames(
  inputs: Pick<ListingCardInputs, "attributeTags" | "preNeo743">,
): Array<{ token: string; name: string }> {
  if (inputs.preNeo743 === true) return [];
  const out: Array<{ token: string; name: string }> = [];
  for (const entry of inputs.attributeTags ?? []) {
    const { chip, name } = entry.meaning;
    if (name !== undefined && chip !== undefined && chip.trim().toUpperCase() === "RC") {
      out.push({ token: entry.token, name });
    }
  }
  return out;
}

/**
 * NEO-915 (existing text is never rewritten) — `inputs` as the card's text was
 * built before a tag whose chip is RC had its name printed: those entries are
 * left out of the vocabulary. Returns `inputs` itself when the card has none.
 */
function preRookieTagNameInputs(inputs: ListingCardInputs): ListingCardInputs {
  if (rookieTagNames(inputs).length === 0) return inputs;
  const { attributeTags, ...rest } = inputs;
  const kept = (attributeTags ?? []).filter(
    (entry) => !rookieTagNames({ attributeTags: [entry] }).length,
  );
  return kept.length > 0 ? { ...rest, attributeTags: kept } : rest;
}

/** NEO-693 — the chips `otherAttributes` carries that hold an error's detail. */
const ERROR_TOKENS: ReadonlySet<string> = new Set(["ERR", "UER"]);

/** NEO-693 — the other chips, trimmed and blanks dropped, in stored order. */
function otherAttributesOf(
  inputs: Pick<ListingCardInputs, "otherAttributes">,
): string[] {
  return (inputs.otherAttributes ?? []).map((t) => t.trim()).filter(Boolean);
}

/**
 * NEO-743 / NEO-915 — the other chips the title may carry, as the title says
 * them (Jason, 2026-12-19: "All Chips get added to the title of the card"):
 * a tag with a chip says that chip's text, once however many of the card's tags
 * share it (`cardChips`); a tag with a name only, or with neither, says nothing
 * (its words are the description's, or it is left out); a chip no tag defines
 * is unknown and says the raw token, as it always did. In stored order, a
 * chip where its first tag stands. The title tail, `leftOutOfTitle` and the
 * preview all read through this.
 */
export function titleAttributesOf(
  inputs: Pick<ListingCardInputs, "otherAttributes" | "attributeTags" | "preNeo743">,
): string[] {
  return titleAttributeEntries(inputs).map((entry) => entry.text);
}

/**
 * NEO-915 — `titleAttributesOf` with where each chip came from: `fromTag` is
 * true for a chip a tag defines (`cardChips`), false for a built-in chip (ERR,
 * UER, MGR, FY ...) or an unknown raw token. Step 1 cuts the tag chips first.
 */
function titleAttributeEntries(
  inputs: Pick<ListingCardInputs, "otherAttributes" | "attributeTags" | "preNeo743">,
): Array<{ text: string; fromTag: boolean }> {
  const others = otherAttributesOf(inputs);
  // NEO-743 — a card written before the card-type chips had every other chip
  // in its title, whatever the chip.
  if (inputs.preNeo743 === true) return others.map((text) => ({ text, fromTag: false }));
  // The text each chip says, at its first tag; a later tag of the same chip is
  // already said.
  const chipAt = new Map<string, string | null>();
  for (const entry of cardChips(others, inputs.attributeTags)) {
    entry.tokens.forEach((token, index) => {
      chipAt.set(normalizeTagToken(token), index === 0 ? entry.chip : null);
    });
  }
  const out: Array<{ text: string; fromTag: boolean }> = [];
  for (const token of others) {
    const key = normalizeTagToken(token);
    if (chipAt.has(key)) {
      const chip = chipAt.get(key);
      chipAt.set(key, null);
      if (chip) out.push({ text: chip, fromTag: true });
      continue;
    }
    // A tag with a name only, or neither, says nothing here; an unknown one
    // stays in, as it always did.
    if (tagMeaningOf(inputs.attributeTags, token) !== undefined) continue;
    out.push({ text: token, fromTag: false });
  }
  return out;
}

/**
 * NEO-535 — a player's name with the first name cut (step 23), or undefined
 * when it may not be cut. One display name per player (`players.name`); the
 * first WORD goes, and only when the name has two or more words not counting
 * a trailing Jr./Sr./II/III/IV (the suffix list in
 * lib/players/name-fragment.ts). "Aiva Arquette" → "Arquette", "Vladimir
 * Guerrero Jr." → "Guerrero Jr.", "Elly De La Cruz" → "De La Cruz", "J.D.
 * Martinez" → "Martinez"; a one-word name, or "Griffey Jr.", is never cut.
 */
export function withoutFirstName(name: string): string | undefined {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const counted =
    words.length > 1 && isGenerationalSuffix(words[words.length - 1])
      ? words.length - 1
      : words.length;
  if (counted < 2) return undefined;
  return words.slice(1).join(" ");
}

/**
 * NEO-535 — the builder's description strips the year and the
 * maker's words out of an insert's or a parallel's name, so the title does
 * not say them twice: "1991 Gold Leaf Prospects" under Leaf reads "1991 Gold
 * Prospects". Only whole words, compared case-insensitively. NEO-1099: only a
 * build before it strips them from anywhere in the name.
 */
function stripDoubledWords(name: string, inputs: ListingCardInputs): string {
  const doubled = new Set<string>();
  const year = inputs.year?.trim().toLowerCase();
  if (year) doubled.add(year);
  for (const word of wordsOf(knownMaker(inputs) ?? "")) doubled.add(word);
  return name
    .trim()
    .split(/\s+/)
    .filter((word) => word && !doubled.has(word.toLowerCase()))
    .join(" ");
}

/** NEO-1099 — words a level's name keeps even when the maker's name says them too. */
const LEVEL_KEEPS_WORDS: ReadonlySet<string> = new Set([...AUTO_WORDS, ...SIGNATURE_WORDS]);

/**
 * NEO-1099 (rulings 3b, 11) — how many words at the start of `words` the set
 * says once for the level, at every level: the year and the maker's words. An
 * autograph or signature word is one of them only as part of the maker's whole
 * name said again.
 */
function openingRun(words: readonly string[], inputs: ListingCardInputs): number {
  const year = inputs.year?.trim().toLowerCase();
  const maker = wordsOf(knownMaker(inputs) ?? "");
  const lower = words.map((word) => word.toLowerCase());
  let at = 0;
  while (at < lower.length) {
    if (year && lower[at] === year) {
      at += 1;
    } else if (maker.length > 0 && maker.every((w, i) => lower[at + i] === w)) {
      at += maker.length;
    } else if (maker.includes(lower[at]) && !LEVEL_KEEPS_WORDS.has(bareWord(lower[at]))) {
      at += 1;
    } else {
      break;
    }
  }
  return at;
}

/**
 * NEO-1099 — `name` without its opening words the set says (`openingRun`).
 * Only a level whose own name (`raw`) opens with one loses any: the set's year
 * inside a name stays (NEO-1023).
 */
function withoutOpeningWords(name: string, raw: string, inputs: ListingCardInputs): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (openingRun(raw.trim().split(/\s+/), inputs) === 0) return words.join(" ");
  return words.slice(openingRun(words, inputs)).join(" ");
}

/**
 * NEO-1099 (ruling 12) — `name` without the maker's words that do not open it
 * ("Team Finest"), which are held back and offered back last. Autograph and
 * signature words stay.
 */
function withoutMakerWords(name: string, inputs: ListingCardInputs): string {
  const maker = new Set(wordsOf(knownMaker(inputs) ?? ""));
  return name
    .split(/\s+/)
    .filter(
      (word) =>
        word && (!maker.has(word.toLowerCase()) || LEVEL_KEEPS_WORDS.has(bareWord(word))),
    )
    .join(" ");
}

/**
 * NEO-1099 (ruling 3b) — do `words` (the set, and the levels above) already
 * say every word of `name`? The maker's autograph word does not say a level's.
 */
function saidBefore(words: string, name: string, inputs: ListingCardInputs): boolean {
  return alreadySaid(
    says(name, LEVEL_KEEPS_WORDS) ? withoutMakerName(words, inputs) : words,
    name,
  );
}

/**
 * NEO-609 — the switches Jason may flip. Each is one constant or one function;
 * nothing else in this module knows the answer.
 *
 *   Q1  DECIDED (Jason 2026-11-18): "Base" IS in the full title ("2024 Topps
 *       Chrome Base Mike Trout"), and is the first word cut (step 2). Wherever
 *       a Base level or type sits in the chain it renders as a token and goes
 *       first, quietly. A Base card with no Base level in its chain (a dash
 *       card, a caller with no `titleLevels`) says it through its features'
 *       parallel name, when that is the Base kind's word. Not a switch any
 *       more: `LevelParts.base` / `typeBase` are the whole of it.
 *   Q2  Where a type name sits against its level's name. Default after:
 *       "Future Stars Inserts". false: before, "Inserts Future Stars".
 *   Q3  How a type name is worded: `typeNameAsSaid`. DECIDED (Jason
 *       2026-11-18): singular, "Inserts" reads "Insert" (`singularTypeName`).
 *   Q4  RETIRED (NEO-711): the "#"-at-81 rule is gone. The "#" is the first
 *       of the small trims tried before every step (`chooseTrims`).
 *   Q5  "Left out to fit" is unchanged (`leftOutOfTitle`), except that it
 *       reads through the trims (NEO-711).
 */
const TYPE_NAME_FOLLOWS_LEVEL = true;
function typeNameAsSaid(typeName: string): string {
  return singularTypeName(typeName);
}

/**
 * NEO-1099 (ruling 13) — "Insert" and "Parallel", singular or plural, are
 * filler: they never cost a trim (`cutToFit`). Any other type name
 * ("Autographs", "Relics") says something and is cut and trimmed for like any
 * other word. Read through the role helper (NEO-334).
 */
function isFillerTypeName(typeName: string | undefined): boolean {
  const kind = variantTypeKindFromTitle(typeName);
  return kind === "insert" || kind === "parallel";
}

/** Is `text` the Base kind's word ("Base", "Bases"), read through the role helper? */
function isBaseWord(text: string | undefined): boolean {
  return variantTypeKindFromTitle(text) === "base";
}

/**
 * One level of a description: the words the title says of it and the type
 * name that may follow (or lead) them. A level whose words the set already
 * says has no `text`.
 */
type LevelParts = {
  /** The level's own words, year and maker stripped. Never cut (but see `base`). */
  text?: string;
  /** The level IS the Base word ("Base"): its `text` is cut first (step 2). */
  base?: true;
  /** The type name is the Base word: cut at step 2 rather than at step 7 or 8. */
  typeBase?: true;
  /** The level's words with "Rookie" → "RC" (step 17), when that differs. */
  rc?: string;
  /** The variant type's name (steps 7-8). */
  typeName?: string;
  /**
   * NEO-1099 (ruling 12) — the level's words with what is held back in them:
   * a level the set already says, or a maker's word elsewhere in its name.
   * Offered to the finished title only (`cutToFit`).
   */
  held?: string;
  /** The type name a lower level the set already says gets once its words are in. */
  heldTypeName?: string;
};

/** The description half of a title: the builder's own, or the box text. */
type DescriptionParts = {
  /** Year + maker + set, or the whole box text. Never cut. */
  head: string;
  /** Every level of the chain, top level first. Empty for the box text. */
  levels: LevelParts[];
  /**
   * NEO-1099 (ruling 7) — a split season: `head` opens with `year`, and the
   * title says it with `end` ("2026-27") until step 3.
   */
  season?: { year: string; end: string };
};

/** NEO-1099 — `head` with the split season's end on its year. */
function withSeason(head: string, season: DescriptionParts["season"]): string {
  if (!season || (head !== season.year && !head.startsWith(`${season.year} `))) return head;
  return `${season.year}${season.end}${head.slice(season.year.length)}`;
}

/** NEO-1099 — the split season the card's year is printed with, if it has one. */
function seasonOf(inputs: ListingCardInputs): DescriptionParts["season"] {
  const year = inputs.year?.trim();
  if (inputs.preNeo1099 === true || inputs.splitSeason !== true || !year) return undefined;
  if (!/^\d{4}$/.test(year)) return undefined;
  return { year, end: `-${String((Number(year) + 1) % 100).padStart(2, "0")}` };
}

/**
 * The levels the title names (NEO-609): the caller's `titleLevels` when it
 * has them, else the insert and the parallel as before. A real parallel name
 * the levels do not already carry (the features' snapshot name, a copy's own)
 * follows them with no type name; one that is the card's own variation text
 * (NEO-189 copies `cardVariation` into `features.parallelName`) is not a
 * level: the variation states itself in the tail.
 */
export function effectiveLevels(inputs: ListingCardInputs): ListingTitleLevel[] {
  const levels: ListingTitleLevel[] = [];
  // NEO-693 (Jason, 2026-11-29: "If it is a Variation then we should never
  // include the word Base"): a variation card is never built with the Base
  // word, so a Base level (and below, a Base type name) is not a token at all.
  const variationCard = leavesOutBase(inputs);
  if (inputs.titleLevels) {
    for (const level of inputs.titleLevels) {
      const name = level.name.trim();
      if (!name) continue;
      if (variationCard && level.base) continue;
      levels.push({
        name,
        ...(level.typeName?.trim() ? { typeName: level.typeName.trim() } : {}),
        ...(level.base ? { base: true as const } : {}),
      });
    }
  } else {
    const insert = inputs.insertName?.trim();
    if (insert) levels.push({ name: insert, typeName: INSERT_LABEL });
  }
  if (isRealParallel(inputs)) {
    const raw = inputs.parallelName!.trim();
    const variation = inputs.cardVariation?.trim().toLowerCase();
    const carried = levels.some((l) => l.name.toLowerCase() === raw.toLowerCase());
    if (raw.toLowerCase() !== variation && !carried) {
      levels.push({
        name: raw,
        ...(!inputs.titleLevels && inputs.parallelIsRole === true ? { typeName: PARALLEL_LABEL } : {}),
      });
    }
  }
  // Q1 — a Base card with no level in its chain says Base through its
  // features' parallel name, when that is the Base kind's word.
  const featuresName = inputs.parallelName?.trim();
  if (levels.length === 0 && !variationCard && featuresName && isBaseWord(featuresName)) {
    levels.push({ name: featuresName, base: true });
  }
  return levels;
}

/**
 * The builder's description, in parts. The top level collapses into the set
 * when it is named after it ("Topps Chrome Refractor" under "Topps Chrome"),
 * and is left out when the set already says every word of it; otherwise it
 * follows the set with the year and maker words stripped. Each level below
 * follows the same way, and the leading words it shares with the level above
 * are said once (NEO-535, `parallelAfterInsert`). A level literally named
 * Base is a token of its own (cut first, Q1): it takes no part in any of that.
 * NEO-864: the top level also drops its leading words that are the set's last
 * words ("Topps Chrome Update" + "Chrome Update Autographs" → "Autographs").
 *
 * NEO-1099: the year and the maker's words that open a name are said once, at
 * every level (`openingRun`). A level the set already says, and a maker's word
 * that does not open its name, are held back (`LevelParts.held`). A maker's
 * name is never the title's autograph word.
 */
function builderDescriptionParts(inputs: ListingCardInputs): DescriptionParts {
  const year = inputs.year?.trim();
  const setTokens = manufacturerAndSetTokens(inputs);
  let headTokens = setTokens;
  const levels: LevelParts[] = [];
  const said: string[] = [];
  const head = () => [year, ...headTokens].filter(Boolean).join(" ");
  // NEO-904 — a title carries one autograph word: the first in reading order.
  const oneAutograph = inputs.preNeo864 !== true;
  let autographSeen = false;
  const current = inputs.preNeo1099 !== true;
  let above: { raw: string; text?: string } | undefined;
  for (const level of effectiveLevels(inputs)) {
    if (level.base) {
      levels.push({ text: level.name, base: true });
      continue;
    }
    const raw = level.name;
    const typeRaw = level.typeName?.trim();
    let text: string | undefined;
    let held: string | undefined;
    if (above === undefined) {
      const joined = setTokens.join(" ");
      const last = setTokens[setTokens.length - 1];
      if (setTokens.length > 0 && startsWithWord(raw, joined)) {
        headTokens = [];
        text = raw;
      } else if (last && startsWithWord(raw, last)) {
        headTokens = setTokens.slice(0, -1);
        text = raw;
      } else if (!(current ? saidBefore(joined, raw, inputs) : alreadySaid(joined, raw))) {
        // NEO-864 — the set's last words, when they open the name, are said
        // once: on the name as it is, and again once the maker and year words
        // are stripped ("Topps Update Autographs" under "Topps Chrome Update").
        const once = (value: string) =>
          inputs.preNeo864 === true
            ? value
            : afterSetTail(value, withoutMakerName(joined, inputs));
        if (current) {
          const whole = once(withoutOpeningWords(once(raw), raw, inputs));
          text = withoutMakerWords(whole, inputs) || undefined;
          if (whole && whole !== text) held = whole;
        } else {
          text = once(stripDoubledWords(once(raw), inputs)) || undefined;
        }
      } else if (current) {
        held = raw;
      }
    } else {
      // NEO-535 — the leading words a level shares with the one above it are
      // said once, by that one ("Anime" + "Anime Red Refractors" → "Anime Red
      // Refractors"; `parallelAfterInsert`).
      // The insert's OWN name first: a maker-stripped `above.text` ("1989
      // Base") need not share the words the parallel repeats ("1989 Pro Set
      // Base Prismatic Blue"), which then read "1989 Base Base Prismatic
      // Blue". Only when that shares nothing does the said text decide.
      let trimmed = parallelAfterInsert(raw, above.raw);
      if (wordsOf(trimmed).length === wordsOf(raw).length && above.text !== undefined) {
        trimmed = parallelAfterInsert(raw, above.text);
      }
      const whole = current
        ? withoutOpeningWords(trimmed, raw, inputs)
        : stripDoubledWords(trimmed, inputs);
      const stripped = current ? withoutMakerWords(whole, inputs) : whole;
      const before = [head(), ...said].filter(Boolean).join(" ");
      const saidAlready =
        !stripped ||
        (current ? saidBefore(before, stripped, inputs) : alreadySaid(before, stripped));
      // Held back: a maker's word elsewhere in a name that is printed, or the
      // whole of a level the set (not just the level above) already says.
      if (current && whole !== stripped && !saidAlready) held = whole;
      else if (current && whole && saidAlready && saidBefore(setTokens.join(" "), whole, inputs)) {
        held = whole;
      }
      if (!saidAlready) {
        text = stripped;
        // A type name never lands inside a level's own name. When this level
        // opens with words the one above it says, the two read as one name
        // ("Gold Wave" + "Gold Wave Refractors" -> "Gold Wave Refractors"),
        // so the upper level's type name sits out instead of splitting it
        // ("Gold Wave Parallel Refractors").
        // Only when the words trimmed away include one the upper level says:
        // maker and year words its text already dropped do not make the two
        // one name ("Pro Set Rookies" + "Pro Set Gold").
        const dropped = wordsOf(raw).slice(0, wordsOf(raw).length - wordsOf(trimmed).length);
        // Folded as `parallelAfterInsert` matches ("Autographs" / "Autograph");
        // the insert's own name when its text says nothing (origin/main).
        const saidAbove = wordsOf(above.text ?? above.raw).map(foldWord);
        if (dropped.some((w) => saidAbove.includes(foldWord(w)))) {
          const upper = levels[levels.length - 1];
          if (upper && !upper.base) {
            upper.typeName = undefined;
            upper.typeBase = undefined;
          }
        }
      }
    }
    if (oneAutograph) {
      autographSeen = autographSeen || saysAutograph(head(), undefined, inputs);
      if (held !== undefined) {
        held =
          withoutLaterAutographWords(held, autographSeen, undefined, inputs).text || undefined;
      }
      if (text !== undefined) {
        const once = withoutLaterAutographWords(text, autographSeen, undefined, inputs);
        text = once.text || undefined;
        autographSeen = once.seen;
      }
    }
    // The top level keeps its type name even when the set already says its
    // words ("2026 Topps Chrome Update Insert"); a lower level, only with them.
    const typeName =
      typeRaw &&
      !(leavesOutBase(inputs) && isBaseWord(typeRaw)) &&
      (text !== undefined || above === undefined) &&
      !endsWithTypeName(text ?? raw, typeRaw)
        ? typeNameAsSaid(typeRaw)
        : undefined;
    const heldTypeName =
      held !== undefined &&
      text === undefined &&
      above !== undefined &&
      typeRaw &&
      !isBaseWord(typeRaw) &&
      !endsWithTypeName(held, typeRaw)
        ? typeNameAsSaid(typeRaw)
        : undefined;
    levels.push({
      text,
      rc: text && rookieAsRc(text) !== text ? rookieAsRc(text) : undefined,
      typeName,
      ...(typeName && isBaseWord(typeName) ? { typeBase: true as const } : {}),
      ...(held !== undefined ? { held } : {}),
      ...(heldTypeName ? { heldTypeName } : {}),
    });
    if (text) said.push(text);
    above = { raw, text };
  }
  if (oneAutograph) {
    // NEO-904 — a type name ("Autographs") is cut by the steps on main, so it
    // is the one that yields: it sits out from the start when the card is
    // autographed (AUTO says it) or when the names, the card's own name or the
    // variation's name say one. It stays only when nothing else would say one,
    // and a later type name goes when an earlier one stays.
    const naming = titleNaming(inputs);
    const people = titleNameWords(inputs, naming);
    const variation = variationOf(inputs);
    let said =
      isAutographed(inputs) ||
      saysAutograph(head(), undefined, inputs) ||
      levels.some((l) => !l.base && saysAutograph(l.text ?? "", undefined, inputs)) ||
      (!!naming.subject && saysAutograph(naming.subject, people, inputs)) ||
      (variation.is && saysAutograph(variation.name ?? "", people, inputs));
    for (const level of levels) {
      if (level.heldTypeName && said && saysAutograph(level.heldTypeName)) {
        level.heldTypeName = undefined;
      }
      if (!level.typeName || !saysAutograph(level.typeName)) continue;
      if (said) {
        level.typeName = undefined;
        level.typeBase = undefined;
      } else {
        said = true;
      }
    }
  }
  // NEO-904 — a set name that carries two autograph words keeps the first.
  const season = seasonOf(inputs);
  return {
    head: oneAutograph
      ? withoutLaterAutographWords(head(), false, undefined, inputs).text
      : head(),
    levels,
    ...(season ? { season } : {}),
  };
}

/** The box text as a description: verbatim, no type names, nothing to shorten. */
function boxDescriptionParts(box: string, inputs: ListingCardInputs): DescriptionParts {
  return { head: titleBoxText(box, inputs), levels: [] };
}

/** A level's words and type name, in the order the title says them (Q2). */
function levelWords(name: string | undefined, typeName: string | undefined): string[] {
  const words = TYPE_NAME_FOLLOWS_LEVEL ? [name, typeName] : [typeName, name];
  return words.filter((w): w is string => !!w);
}

/**
 * NEO-535 — the builder's full set description, without the type names:
 * "2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver". What the
 * "Set name in titles" box is prefilled with when no value is stored
 * (`listingInputs.setDescriptionForTitles`). Ignores `setShortName`.
 */
export function titleDescription(inputs: ListingCardInputs): string {
  const parts = builderDescriptionParts(inputs);
  return [
    withSeason(parts.head, parts.season),
    ...parts.levels.filter((l) => !l.base).map((l) => l.text),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * NEO-535 — every form the builder's description can take in a title it
 * wrote, longest first: with and without each level's type name (steps
 * 7-8, or 2 for Base), with each level's "Rookie" read as "RC" (step 17),
 * and with or without the Base word (step 2), a split season's end (step 3)
 * and any words held back. What `features/carriedTitle` looks for in a
 * source card's hand-edited title to tell its description from the
 * operator's own words. Ignores `setShortName` (the caller adds the box text
 * as its own candidate).
 */
export function titleDescriptionForms(inputs: ListingCardInputs): string[] {
  const parts = builderDescriptionParts(inputs);
  let forms: string[][] = [...new Set([withSeason(parts.head, parts.season), parts.head])].map(
    (head) => [head],
  );
  for (const level of parts.levels) {
    const names = level.text
      ? [level.text, ...(level.rc ? [level.rc] : []), ...(level.base ? [undefined] : [])]
      : [undefined];
    if (level.held) {
      names.push(level.held);
      if (rookieAsRc(level.held) !== level.held) names.push(rookieAsRc(level.held));
    }
    const typeName = level.typeName ?? level.heldTypeName;
    const types = typeName ? [typeName, undefined] : [undefined];
    const next: string[][] = [];
    for (const form of forms) {
      for (const name of names) {
        for (const type of types) next.push([...form, ...levelWords(name, type)]);
      }
    }
    forms = next;
  }
  const out = new Set(forms.map((words) => words.filter(Boolean).join(" ")).filter(Boolean));
  return [...out].sort((a, b) => b.length - a.length);
}

/** NEO-714 — how the title and the left-out line read an unnumbered print run. */
export function unnumberedPrintRunText(run: number): string {
  return `PR ${run}`;
}

/**
 * NEO-1099 (NEO-1028): the unnumbered print run a title says, if any. One that
 * equals the card's /N is said by the /N, so it is neither printed nor listed
 * as left out.
 */
export function titleUnnumberedPrintRun(
  inputs: Pick<ListingCardInputs, "printRun" | "unnumberedPrintRun" | "preNeo1099">,
): number | undefined {
  const run = inputs.unnumberedPrintRun;
  if (!run) return undefined;
  return inputs.preNeo1099 !== true && run === inputs.printRun ? undefined : run;
}

type TailKind =
  | "reprint"
  | "auto"
  | "relic"
  | "printRun"
  | "unnumberedPrintRun"
  | "variation"
  | "rc"
  | "sp"
  | "team"
  | "rookie"
  | "sport"
  | "caseHit"
  | "exch"
  | "other";

/**
 * NEO-693 (Jason, 2026-11-29) — how a variation's token reads as it is cut
 * down: "Variation: Sliding" (or "Variation"), then "VAR: Sliding" (step 4,
 * quiet), then either "Variation" (step 21, Tidy Up, only when that cut alone
 * brings the title to the cap) or "VAR" (step 25, Tidy Up). "VAR" never goes.
 *
 * NEO-1099 (NEO-1015): a name that itself says "Variation(s)" is printed with
 * no "Variation:" / "VAR:" label ("Image Variation"). Such a token starts at
 * "var", so it has no step 4; steps 21 and 25 cut it as they do any other.
 */
type VariationStage = "full" | "var" | "variation" | "varOnly";

function variationTokenText(
  name: string | undefined,
  stage: VariationStage,
  unlabelled = false,
): string {
  // NEO-1099: a name that says "Variation" is its own label.
  if (unlabelled && name && (stage === "full" || stage === "var")) return name;
  switch (stage) {
    case "full":
      return name ? `Variation: ${name}` : "Variation";
    case "var":
      return name ? `VAR: ${name}` : "VAR";
    case "variation":
      return "Variation";
    case "varOnly":
      return "VAR";
  }
}

/**
 * One tail token. `latent`: left out when the full title was built because
 * the title already said every word of it (a team inside the variation, the
 * sport inside a team). It is never cut, but the refill offers it back once
 * whatever said it has been cut and it is no longer said.
 */
type TailToken = {
  kind: TailKind;
  text: string;
  in: boolean;
  latent?: true;
  /**
   * NEO-915 — an "other" chip that a tag defines (not a built-in chip such as
   * ERR, UER or MGR, and not an unknown raw token): step 1 cuts these first.
   */
  fromTag?: true;
  /**
   * NEO-606 — what the title says of a team whose row is split once step 12
   * has cut part of it (`shrunk`): its nickname, or (NEO-711) a college
   * team's location, the school.
   * NEO-852 — with a list of title short names it is the one the title says now.
   */
  short?: string;
  /**
   * NEO-852 — the team row's listed short names that are shorter than the
   * whole name, in the operator's order. Step 12 cuts to the shortest of them;
   * the refill tries the whole name, then each in order. Replaces the automatic
   * short form.
   */
  shortNames?: string[];
  shrunk?: boolean;
  /** NEO-693 — a variation token's name and where it is on its way down. */
  variationName?: string;
  stage?: VariationStage;
  /** NEO-1099: the variation's name says "Variation", so it takes no label. */
  unlabelled?: true;
};

/** One title under construction: what is in, what is cut. */
type TitleState = {
  parts: DescriptionParts;
  /**
   * Per level of `parts.levels`: its "Rookie" read as "RC" (step 17), its type
   * name in (steps 7-8), and its own words in (only a Base level's are ever
   * cut, step 2).
   */
  levels: Array<{
    abbreviated: boolean;
    typeIn: boolean;
    textIn: boolean;
    /** NEO-1099: the level's held-back words are in (`LevelParts.held`). */
    heldIn?: boolean;
    heldTypeIn?: boolean;
    /** NEO-1099: the level's type name is filler (`isFillerTypeName`). */
    filler?: boolean;
  }>;
  /** NEO-1099: the split season's end is in (`DescriptionParts.season`). */
  seasonIn: boolean;
  players: Array<{ full: string; short?: string; firstOut: boolean }>;
  /** NEO-528 — the cameos, after the players; each whole name in or out. */
  cameos: Array<{ name: string; in: boolean }>;
  /**
   * NEO-711, step 13: every generational suffix word is gone from the
   * players' and cameos' names (`withoutSuffixes`).
   */
  suffixesOut: boolean;
  /**
   * NEO-645, NEO-742 — the card's own name where it is not made only of
   * people: it stands where the players would, ahead of the cameos. Never cut.
   * (A people-only name is in `players`, as its parts.)
   */
  subject?: string;
  number?: { text: string; mode: "hash" | "bare" | "out" };
  tail: TailToken[];
  /**
   * NEO-904 — the card's own name (`subject`) without its autograph words (a
   * person's own word aside), when the never-cut description says one, the
   * name has some and keeps a word without them. The name is printed as
   * `subjectWithout` then; what is stored is not changed.
   */
  subjectWithout?: string;
  /**
   * NEO-711, NEO-713 — which instances of the small trims are on
   * (`TrimSelection`); none unless the cut loop chose some (`chooseTrims`).
   */
  trims: TrimSelection;
  /** NEO-1099: a run of initials is trimmed as one instance. */
  initialsTogether: boolean;
};

/**
 * NEO-711 (Jason, 2026-11-30: "more minor cleanups rather than word drops")
 * — the small trims. Not numbered steps: before every step, while the title
 * is over 80, the loop picks the instances to apply (`chooseTrims`). A trim
 * never sends a card to Tidy Up and is never listed as left out
 * (`leftOutOfTitle` reads through them).
 *
 * NEO-713 (Jason, 2026-12-01: "What if for the trims we count how many of each
 * type we have and then apply the minimal number of them to get to what we
 * need." and "this would apply to all of the different trims we can apply not
 * just &s and plural."): every INSTANCE is its own choice, and the loop applies
 * the combination that removes the FEWEST characters and still reaches 80.
 * Among combinations that remove the same number of characters (Jason,
 * 2026-12-01): "Fewer changes win", the one that changes fewest instances;
 * then "Production order", the order NEO-711 tries the trims: "#", periods,
 * " & " -> ", ", that comma dropped, then the plurals, the earlier preferred
 * (see `chooseTrims`). No combination reaching 80 means none is applied. Mixed output ("A, B & C",
 * "J.T") is accepted.
 *
 * The old trim 5, "Jr", is step 13 now (NEO-1099 moved "Rookie" -> "RC" from
 * ahead of it to after the whole team), widened to every generational suffix
 * (Jason, 2026-12-01: "lets take trim 5 (the Jr) and move it to be the new
 * step 13. And lets make it trim all postfixes (jr, sr, III)").
 *
 *   initials  NEO-1099 (NEO-1046): every period of one run of initials at
 *           once ("T.J." -> "TJ", never "TJ."), one instance (saves one per
 *           period). A person's initials: never read in the card number
 *   hash    the card number's "#" (saves 1)
 *   period  one other period that does not sit between two digits ("St." ->
 *           "St", "1.5" stays) (saves 1)
 *   join    one " & " the title puts between the card's people (its players
 *           and cameos): kept, ", " (saves 1) or " " (saves 2). Only that join
 *           (Jason, 2026-12-01: "The & rule should only apply to
 *           players/teams when there are multiples put together it should not
 *           apply to the whole title"): an " & " inside a set, maker, insert,
 *           parallel, card or team name ("Allen & Ginter") is never touched.
 *           Teams are never joined with " & " (each is its own tail token), so
 *           no team join is trimmed.
 *   plural  one of the plural words of `PLURAL_TRIMS`, singular, and
 *           "Autographed" -> "Autograph" (Jason, 2026-12-01), in the levels'
 *           own names only (the insert and the parallel), never the set or
 *           the maker (saves the letters it drops)
 */
type TrimKind = "initials" | "plural" | "join" | "period" | "hash";

/** The trim instances that are on. Keys are `TrimInstance.key`s. */
type TrimSelection = {
  initials: ReadonlySet<string>;
  hash: boolean;
  periods: ReadonlySet<string>;
  /** person key -> 1 (", ") or 2 (" ") */
  joins: ReadonlyMap<string, 1 | 2>;
  plurals: ReadonlySet<string>;
};

/** One thing a trim could change in the title as it stands, and what each way of changing it saves. */
type TrimInstance = { kind: TrimKind; key: string; savings: number[] };

const NO_TRIMS: TrimSelection = {
  initials: new Set(),
  hash: false,
  periods: new Set(),
  joins: new Map(),
  plurals: new Set(),
};

function hasTrims(trims: TrimSelection): boolean {
  return (
    trims.initials.size > 0 ||
    trims.hash ||
    trims.periods.size > 0 ||
    trims.joins.size > 0 ||
    trims.plurals.size > 0
  );
}

/**
 * NEO-711 — the plural trim's fixed list (Jason: "if an insert is called Heroes I
 * really wouldn't want that shortened"): each plural and how many letters its
 * singular drops. Whole words only, any case. "Autographed" -> "Autograph"
 * rides the same list (Jason, 2026-12-01: "lets add Autographed -> Autograph
 * to our trim list. I know that's different than the original drop the S rule
 * but I think it applies the same logic").
 */
const PLURAL_TRIMS: ReadonlyMap<string, number> = new Map([
  ["autographed", 2],
  ["autographs", 1],
  ["signatures", 1],
  ["rookies", 1],
  ["relics", 1],
  ["swatches", 2],
  ["patches", 2],
  ["jerseys", 1],
  ["materials", 1],
  ["autos", 1],
  ["inscriptions", 1],
  ["nameplates", 1],
  ["tags", 1],
  ["bats", 1],
  ["gloves", 1],
  ["buttons", 1],
  ["laces", 1],
  ["sticks", 1],
  ["pucks", 1],
  ["seats", 1],
  ["booklets", 1],
  ["cuts", 1],
]);
const PLURAL_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(${[...PLURAL_TRIMS.keys()].join("|")})(?![\\p{L}\\p{N}])`,
  "giu",
);

/** The listed words in `text` ("Autographs", "Autographed"), shortened, case kept. */
export function singularPlurals(text: string): string {
  return text.replace(PLURAL_WORD, (word: string) =>
    word.slice(0, word.length - (PLURAL_TRIMS.get(word.toLowerCase()) ?? 0)),
  );
}

/**
 * The listed words in `text`, one at a time: `pick(n, saved)` is asked about
 * the nth one (it would save `saved` letters) and a word it accepts is
 * shortened.
 */
function pickedPlurals(text: string, pick: (n: number, saved: number) => boolean): string {
  let n = 0;
  return text.replace(PLURAL_WORD, (word: string) => {
    const saved = PLURAL_TRIMS.get(word.toLowerCase()) ?? 0;
    const here = n;
    n += 1;
    return pick(here, saved) ? word.slice(0, word.length - saved) : word;
  });
}

/** A period that does not sit between two digits. */
const TRIM_PERIOD = /(?<!\d)\.|\.(?!\d)/g;

/**
 * NEO-1099: a run of initials, two or more single letters each with its period
 * ("T.J.", "T. J.").
 */
const INITIALS_RUN = /(?<![\p{L}\p{N}])\p{L}\.(?: ?\p{L}\.)+/u;
/** A run of initials, else a period (`TRIM_PERIOD`), in reading order. */
const INITIALS_RUN_OR_PERIOD = new RegExp(`${INITIALS_RUN.source}|${TRIM_PERIOD.source}`, "gu");

/** Every period that does not sit between two digits, gone. */
function withoutPeriods(text: string): string {
  return text.replace(TRIM_PERIOD, "");
}

/**
 * NEO-711 — `text` with every generational suffix word gone (the words
 * `isGenerationalSuffix` knows: Jr, Sr, II, III, IV, with or without a
 * period), and a comma just before one with it ("Griffey, Jr." -> "Griffey"),
 * as the old "Jr" trim took it. May come to nothing.
 */
function dropSuffixWords(text: string): string {
  const kept: string[] = [];
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    if (!isGenerationalSuffix(word)) {
      kept.push(word);
    } else if (kept.length > 0) {
      kept[kept.length - 1] = kept[kept.length - 1].replace(/,$/, "");
    }
  }
  return kept.join(" ");
}

/**
 * Step 13 (NEO-711) — a player's or cameo's name without its generational
 * suffixes ("Vladimir Guerrero Jr." -> "Vladimir Guerrero", "Cal Ripken Sr."
 * -> "Cal Ripken", "Ken Griffey III" -> "Ken Griffey"). A suffix is never
 * the only token (lib/players/name-fragment), so a name that is nothing but
 * one stays as it is.
 */
function withoutSuffixes(name: string): string {
  return dropSuffixWords(name) || name;
}

/** Does step 13 change this name? */
function hasSuffix(name: string): boolean {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const kept = words.filter((word) => !isGenerationalSuffix(word));
  return kept.length > 0 && kept.length < words.length;
}

/**
 * NEO-711 — `text` read through every trim and step 13, for comparing a fact
 * with a title that may have been trimmed (`leftOutOfTitle`): periods, a
 * comma at a word's end (the people's join, "Trout, Betts"), the generational
 * suffixes (Jr, Sr, II, III, IV) and the listed plurals all folded away. An
 * " & " is not folded: the only one a trim touches is the people's join,
 * which no fact holds. Applied to both sides, so it only ever finds MORE of a
 * fact said.
 */
function foldTrims(text: string): string {
  return singularPlurals(dropSuffixWords(withoutPeriods(text))).replace(/,(?=\s|$)/g, "");
}

/**
 * The title as `state` says it, with the trim instances of `state.trims` on.
 * `found`, when given, is filled with every instance a trim could change in
 * this title (`chooseTrims` reads them from the title with no trim on). Each
 * instance is keyed by what it sits in, not by its place in the title, so a
 * choice stays on its own instance when words are put back.
 */
function renderTitle(state: TitleState, found?: TrimInstance[]): string {
  const trims = state.trims;
  // [period key (the piece it sits in), text], one per piece; periods are
  // trimmed piece by piece after the blank pieces are dropped.
  const pieces: Array<[string, string]> = [
    ["head", state.seasonIn ? withSeason(state.parts.head, state.parts.season) : state.parts.head],
  ];
  state.parts.levels.forEach((level, index) => {
    const now = state.levels[index];
    const held = now.heldIn ? level.held : undefined;
    const raw =
      held !== undefined
        ? now.abbreviated
          ? rookieAsRc(held)
          : held
        : !now.textIn
          ? undefined
          : now.abbreviated && level.rc
            ? level.rc
            : level.text;
    // The listed plurals, in a level's own name only.
    const name = raw
      ? pickedPlurals(raw, (n, saved) => {
          const key = `${index}:${n}`;
          found?.push({ kind: "plural", key, savings: [saved] });
          return trims.plurals.has(key);
        })
      : raw;
    const typeName = now.typeIn
      ? level.typeName
      : now.heldTypeIn
        ? level.heldTypeName
        : undefined;
    for (const word of levelWords(name, typeName)) {
      pieces.push([`level${index}`, word]);
    }
  });
  // Step 13 (NEO-711) — the names' generational suffixes, once cut.
  const named = (name: string) => (state.suffixesOut ? withoutSuffixes(name) : name);
  const people: Array<[string, string]> = state.players.map((p, i) => [
    `p${i}`,
    named(p.firstOut && p.short ? p.short : p.full),
  ]);
  // NEO-528 — the people also pictured follow the card's own, in one run.
  state.cameos.forEach((cameo, i) => {
    if (cameo.in) people.push([`c${i}`, named(cameo.name)]);
  });
  // NEO-645 — a card's own name stands where its player would, and the cameos
  // follow it as a run of their own: no "&" joins a name to a person.
  if (state.subject) pieces.push(["subject", subjectAsSaid(state)]);
  // The joins act on the " & " between two people only, never on one inside a name.
  if (people.length > 0) {
    let said = people[0][1];
    for (const [key, text] of people.slice(1)) {
      found?.push({ kind: "join", key, savings: [1, 2] });
      const join = trims.joins.get(key);
      said += (join === 2 ? " " : join === 1 ? ", " : " & ") + text;
    }
    pieces.push(["people", said]);
  }
  if (state.number && state.number.mode !== "out") {
    // The number's "#".
    if (state.number.mode === "hash") found?.push({ kind: "hash", key: "hash", savings: [1] });
    const hash = state.number.mode === "hash" && !trims.hash;
    pieces.push(["number", hash ? `#${state.number.text}` : state.number.text]);
  }
  state.tail.forEach((token, index) => {
    if (!token.in) return;
    const key = `tail${index}`;
    if (token.shrunk && token.short) {
      // NEO-606 — a nickname the title has already said is a repeat, like a
      // second AUTO: "Giants" after "New York Giants" (or after a variation
      // that says "Yankees") is not said twice. The team has given up its
      // location and has nothing left to add, so it adds nothing.
      if (alreadySaid(pieces.map(([, t]) => t).filter(Boolean).join(" "), token.short)) return;
      pieces.push([key, token.short]);
    } else if (token.kind === "variation" && token.stage) {
      pieces.push([key, variationTokenText(token.variationName, token.stage, token.unlabelled)]);
    } else {
      pieces.push([key, token.text]);
    }
  });
  // Periods that do not sit between two digits, one instance at a time; since
  // NEO-1099 a run of initials is one instance. Initials are a person's, so
  // the card number ("P.P.9-12") is never read for them.
  const seen = new Map<string, number>();
  const runs = new Map<string, number>();
  const periodsIn = (piece: string) =>
    state.initialsTogether && piece !== "number" ? INITIALS_RUN_OR_PERIOD : TRIM_PERIOD;
  const words = pieces
    .filter(([, text]) => Boolean(text))
    .map(([piece, text]) =>
      // Rendered often: a piece with no period skips the search for one.
      !text.includes(".") ? text : text.replace(periodsIn(piece), (match: string) => {
        // More than the one character: a run of initials.
        if (match.length > 1) {
          const n = runs.get(piece) ?? 0;
          runs.set(piece, n + 1);
          const key = `${piece}:${n}`;
          found?.push({ kind: "initials", key, savings: [match.split(".").length - 1] });
          return trims.initials.has(key) ? withoutPeriods(match) : match;
        }
        const n = seen.get(piece) ?? 0;
        seen.set(piece, n + 1);
        const key = `${piece}:${n}`;
        found?.push({ kind: "period", key, savings: [1] });
        return trims.periods.has(key) ? "" : match;
      }),
    );
  // NEO-363 — `listingTitle` is required and never blank. A card with nothing
  // else to say still gets "#", as the pre-NEO-535 builder always gave it.
  return words.join(" ") || "#";
}

/**
 * NEO-713 (Jason, 2026-12-01: "apply the minimal number of them to get to what
 * we need"; ruled the same day: the combination that removes the FEWEST
 * characters that still brings the title to 80, every instance its own
 * choice) — which of `found` to switch on to save at least `need` characters.
 * Among the combinations that save the same number of characters (Jason,
 * 2026-12-01): "Fewer changes win", the one that changes fewest instances; then
 * "Production order", the order NEO-711 tries the trims: "#", then periods,
 * then " & " -> ", ", then dropping that comma, then the plurals. NEO-1099
 * (NEO-1046) puts the runs of initials ahead of them all. The earlier trim is
 * preferred: more initials wins, then more "#", then more periods, then more
 * ", " joins, then more " " joins (comma dropped), the plurals last. Still tied, the
 * earliest instance in the title. `undefined` when all of them together do not
 * save `need`.
 */
function chooseTrims(found: readonly TrimInstance[], need: number): TrimSelection | undefined {
  type Pick = { index: number; saves: number };
  type Best = { changed: number; kinds: number[]; picks: Pick[] };
  // Production order. A join is two trims: ", " saves 1, " " (comma dropped) saves 2.
  const orderOf = (kind: TrimKind, saves: number): number =>
    kind === "initials"
      ? 0
      : kind === "hash"
        ? 1
        : kind === "period"
          ? 2
          : kind === "join"
            ? saves === 2
              ? 4
              : 3
            : 5;
  const more = (a: Best, b: Best): boolean => {
    if (a.changed !== b.changed) return a.changed < b.changed;
    for (let k = 0; k < a.kinds.length; k += 1) {
      if (a.kinds[k] !== b.kinds[k]) return a.kinds[k] > b.kinds[k];
    }
    return false;
  };
  const most = found.reduce((sum, item) => sum + Math.max(...item.savings), 0);
  if (need > most) return undefined;
  // best[s]: the best way to save exactly s characters with the instances so far.
  let best: Array<Best | undefined> = new Array(most + 1).fill(undefined);
  best[0] = { changed: 0, kinds: [0, 0, 0, 0, 0, 0], picks: [] };
  found.forEach((item, index) => {
    const next = [...best];
    for (let s = 0; s <= most; s += 1) {
      const from = best[s];
      if (!from) continue;
      for (const saves of item.savings) {
        if (s + saves > most) continue;
        const kinds = [...from.kinds];
        kinds[orderOf(item.kind, saves)] += 1;
        const candidate: Best = {
          changed: from.changed + 1,
          kinds,
          picks: [...from.picks, { index, saves }],
        };
        const there = next[s + saves];
        if (!there || more(candidate, there)) next[s + saves] = candidate;
      }
    }
    best = next;
  });
  for (let s = Math.max(need, 0); s <= most; s += 1) {
    const chosen = best[s];
    if (!chosen) continue;
    const initials = new Set<string>();
    const hash = new Set<string>();
    const periods = new Set<string>();
    const plurals = new Set<string>();
    const joins = new Map<string, 1 | 2>();
    for (const { index, saves } of chosen.picks) {
      const item = found[index];
      if (item.kind === "initials") initials.add(item.key);
      else if (item.kind === "hash") hash.add(item.key);
      else if (item.kind === "period") periods.add(item.key);
      else if (item.kind === "plural") plurals.add(item.key);
      else joins.set(item.key, saves === 2 ? 2 : 1);
    }
    return { initials, hash: hash.size > 0, periods, joins, plurals };
  }
  return undefined;
}

/**
 * NEO-645 — the name the title carries: `subjectName`, unless it is no name
 * (blank, "Card #N"). NEO-742: whatever else it says, it is the name; the
 * caller that read the card may already have judged it, and this repeats the
 * check so a caller that did not still cannot title a card with a placeholder.
 */
function subjectOf(inputs: ListingCardInputs): string | undefined {
  return cardSubjectName({ cardName: inputs.subjectName });
}

/**
 * NEO-742 (Jason: with a card name the name stands where the player names go,
 * and the players are not named again) — who the title names, and how, for one
 * card. The one place `fullTitleState` (what the title says) and
 * `leftOutOfTitle` (what it left out) read it, so the two fold the names
 * exactly alike.
 *
 *  - No card name: the card's players, as they always were, each with its
 *    first-name short form (step 23).
 *  - A card name made only of the players', their printed spellings' and the
 *    cameos' own words (`isPeopleOnlyCardName`): the name's parts
 *    (`splitMarketplacePlayerNames` plus the " & " / " and " joins, in card
 *    order, as printed), each a person in the title's people run, so the cut
 *    steps and the joins apply to them as to a player. A part has a
 *    first-name short form only when its folded words equal one linked
 *    player's (NB or printed name) or cameo's name; otherwise it may not lose
 *    its first name.
 *  - Any other card name: the subject. It stands whole and is never cut, and
 *    no player is named.
 *
 * `own` is what a cameo must not repeat: the players' NB names, plus the parts.
 * NEO-1099: the card name is first spelled as its linked players are
 * (`cardNameAsSpelled`).
 */
/** The words between two people in a card name that the title prints as " & ". */
const PEOPLE_JOIN = /\s+(?:&|and)\s+/gi;

/** NEO-1099: what parts a card name's people, kept when the name is taken apart. */
const PEOPLE_SEPARATOR = /(\s+(?:&|and)\s+|\s*[,/|]\s*)/i;

/** NEO-1099: an apostrophe typed twice between two letters ("Ta''Niya"). */
const DOUBLED_APOSTROPHE = /(?<=\p{L})(['’])\1+(?=\p{L})/gu;

/** NEO-1099: what two spellings of one name share once punctuation, spaces, capitals and accents go. */
function spellingKey(name: string): string {
  return foldNameForCompare(name).replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * NEO-1099 (ruling 6; NEO-1081, NEO-1000) — the card's name as the TITLE spells
 * it. A name, or each person of a name made only of people, that is a linked
 * player's (or cameo's) name apart from punctuation, spaces, capitals and
 * accents takes that spelling. Any other name stays as typed ("Doc Gooden"),
 * less a doubled apostrophe. Nothing stored changes.
 */
function cardNameAsSpelled(
  cardName: string,
  linked: { playerNames: string[]; printedPlayerNames: string[]; cameoNames: string[] },
): string {
  // Runs of spaces go first: `PEOPLE_SEPARATOR` is quadratic on a very long one.
  const name = cardName.replace(/\s+/g, " ").replace(DOUBLED_APOSTROPHE, "$1");
  const names = [...linked.playerNames, ...linked.cameoNames];
  const spelled = (part: string): string => {
    if (names.includes(part)) return part;
    const key = spellingKey(part);
    return (key && names.find((other) => spellingKey(other) === key)) || part;
  };
  const whole = spelled(name);
  if (whole !== name) return whole;
  // A part of a longer name is respelled only when every word of it is a
  // person's: "Leaders (Pete Alonso)" keeps its own punctuation.
  const parts = name.split(PEOPLE_SEPARATOR).map(spelled).join("");
  return isPeopleOnlyCardName({ cardName: parts, ...linked }) ? parts : name;
}

type TitleNaming = {
  subject?: string;
  people: Array<{ full: string; short?: string }>;
  own: Set<string>;
};

/**
 * NEO-1099: `asTyped` names the card as its own name is typed, not respelled as
 * its linked players are. The sticker caption reads it so.
 */
type NamingOptions = { asTyped?: boolean };

function titleNaming(inputs: ListingCardInputs, options: NamingOptions = {}): TitleNaming {
  const players = distinctNames(inputs.playerNames);
  const printed = distinctNames(inputs.printedPlayerNames);
  const cameos = distinctNames(inputs.cameoNames);
  const own = new Set(players.map((p) => p.toLowerCase()));
  if (inputs.preNeo742 === true) {
    // The title as it was built before NEO-742: the players are always named,
    // and the name stands ahead of them only when it said more than they did.
    const subject = cardSubjectNameBeforeNeo742({
      cardName: inputs.subjectName,
      playerNames: players,
      printedPlayerNames: printed,
      cameoNames: cameos,
    });
    return {
      ...(subject ? { subject } : {}),
      people: players.map((full) => ({ full, short: withoutFirstName(full) })),
      own,
    };
  }
  const typed = subjectOf(inputs);
  const subject =
    typed && inputs.preNeo1099 !== true && options.asTyped !== true
      ? cardNameAsSpelled(typed, {
          playerNames: players,
          printedPlayerNames: printed,
          cameoNames: cameos,
        })
      : typed;
  if (!subject) {
    return {
      people: players.map((full) => ({ full, short: withoutFirstName(full) })),
      own,
    };
  }
  if (
    !isPeopleOnlyCardName({
      cardName: subject,
      playerNames: players,
      printedPlayerNames: printed,
      cameoNames: cameos,
    })
  ) {
    return { subject, people: [], own };
  }
  const known = [...players, ...printed, ...cameos].map((n) => foldedWords(n).join(" "));
  // The ingest separators plus the joins the title itself prints between
  // people (" & ", and the word "and"): "Gunnar Henderson & Ken Griffey Jr."
  // is two people.
  const parts = distinctNames(
    splitMarketplacePlayerNames(subject.replace(PEOPLE_JOIN, "/")).names,
  );
  for (const part of parts) own.add(part.toLowerCase());
  return {
    people: parts.map((full) => ({
      full,
      short: known.includes(foldedWords(full).join(" ")) ? withoutFirstName(full) : undefined,
    })),
    own,
  };
}

/**
 * NEO-742 — who the title names, for the "Title built from" chips: the
 * card-name subject the title prints whole (never a people-only name), and the
 * people it names (the players with no card name, the parts of a people-only
 * name). Reads `titleNaming`, so the chips and the title cannot disagree.
 * `byName`: the card has a name the title was built from.
 */
export function titleSubjectParts(
  inputs: ListingCardInputs,
  options: NamingOptions = {},
): {
  subject?: string;
  people: string[];
  byName: boolean;
} {
  const naming = titleNaming(inputs, options);
  return {
    ...(naming.subject ? { subject: naming.subject } : {}),
    people: naming.people.map((p) => p.full),
    byName: subjectOf(inputs) !== undefined,
  };
}

/**
 * NEO-831 (Jason, 2026-12-14: the sticker caption's "Last Name") — who the
 * title names, as the last names a caption can say: a card name stands whole
 * and is never cut; otherwise each person (`titleNaming`'s people, cameos left
 * out) is its first-name short form (`withoutFirstName`, the title's step 23
 * cut) less its generational suffix (`withoutSuffixes`, step 13). A person
 * with no short form (one word) keeps the name it has. Additive: no title
 * path calls it. NEO-1099: a card name is said as typed (ruling 6 is the
 * title's alone).
 */
export function titleSurnames(inputs: ListingCardInputs): string[] {
  const naming = titleNaming(inputs, { asTyped: true });
  if (naming.subject) return [naming.subject];
  return naming.people.map(({ full, short }) => withoutSuffixes(short ?? full));
}

/**
 * NEO-645 — does the name already say this team? Its full name, or its
 * nickname: the split's own, else the full name's last word ("Royals Team
 * Card" says Kansas City Royals). Said once, whichever way.
 */
function subjectSaysTeam(
  subject: string,
  team: string,
  nickname: string | undefined,
): boolean {
  if (subjectSays(subject, team)) return true;
  return subjectSays(subject, nickname ?? foldedWords(team).slice(-1).join(" "));
}

function foldedWords(text: string): string[] {
  return foldNameForCompare(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Does the subject's name contain `text` as a run of whole words? */
function subjectSays(subject: string, text: string): boolean {
  const said = foldedWords(subject);
  const phrase = foldedWords(text);
  return (
    phrase.length > 0 &&
    said.some((_, i) => phrase.every((w, j) => said[i + j] === w))
  );
}

/** The full title's state, before any cut, for one description. */
function fullTitleState(inputs: ListingCardInputs, parts: DescriptionParts): {
  state: TitleState;
  repeats: Repeats;
} {
  const naming = titleNaming(inputs);
  const players = naming.people.map(({ full, short }) => ({ full, short, firstOut: false }));
  const cardNumber = titleNumberOf(inputs);
  const subject = naming.subject;
  // NEO-742 — before it, a tag the card's name said was still added.
  const legacyNaming = inputs.preNeo742 === true;
  const cameos = distinctNames(inputs.cameoNames)
    .filter((name) => !naming.own.has(name.toLowerCase()) && !(subject && subjectSays(subject, name)))
    .map((name) => ({ name, in: true }));
  const state: TitleState = {
    parts,
    ...(subject ? { subject } : {}),
    levels: parts.levels.map((level) => ({
      abbreviated: false,
      typeIn: !!level.typeName,
      textIn: true,
      ...(inputs.preNeo1099 !== true && isFillerTypeName(level.typeName ?? level.heldTypeName)
        ? { filler: true }
        : {}),
    })),
    players,
    cameos,
    suffixesOut: false,
    seasonIn: true,
    ...(cardNumber ? { number: { text: cardNumber, mode: "hash" as const } } : {}),
    tail: [],
    trims: NO_TRIMS,
    initialsTogether: inputs.preNeo1099 !== true,
  };

  // What the title says that is never cut: the description (the set words and
  // every level's own name, NOT the cuttable type names: "Autographs" as a
  // type must not make AUTO a repeat) and the variation. AUTO, RC and RELIC
  // are REPEATS when it already says them.
  const description = [parts.head, ...parts.levels.filter((l) => !l.base).map((l) => l.text)]
    .filter(Boolean)
    .join(" ");
  const variation = variationOf(inputs);
  // NEO-904 — the variation's name, its autograph words dropped when the
  // description or the card's name says one first.
  const oneAutograph = inputs.preNeo864 !== true;
  const variationName = titleVariationName(inputs, parts, subject);
  const nameWords = titleNameWords(inputs, naming);
  if (oneAutograph && subject && saysAutograph(description, nameWords, inputs)) {
    const without = withoutAutographWords(subject, nameWords, inputs);
    if (without && without !== subject) state.subjectWithout = without;
  }
  const context = [description, variation.name].filter(Boolean).join(" ");
  const repeats: Repeats = {
    // NEO-904: a title that says an autograph word is never given AUTO, so
    // AUTO is no repeat to cut; only a build before it reads it so.
    auto: !oneAutograph && says(context, autoWordsOf(inputs)),
    rc: says(context, ROOKIE_WORDS),
    relic: says(context, RELIC_WORDS),
    memorabilia: says(context, MEMORABILIA_WORDS),
    signature: says(context, SIGNATURE_WORDS),
  };

  const push = (kind: TailKind, text: string, fromTag = false) => {
    state.tail.push({ kind, text, in: true, ...(fromTag ? { fromTag: true as const } : {}) });
  };
  // NEO-742 (Jason: a tag the card name already says, "Mike Trout RC", is not
  // added to the title again) — a chip the card's name says, as a whole word
  // (folded, case aside), is not pushed: the name is never cut, so it says the
  // tag for good.
  const pushChip = (kind: TailKind, text: string, fromTag = false) => {
    if (!legacyNaming && subject && subjectSays(subject, text)) return;
    push(kind, text, fromTag);
  };
  // A token the title already says sits out, latent, in its own place.
  const pushUnlessSaid = (kind: TailKind, text: string) => {
    if (alreadySaid(renderTitle(state), text)) {
      state.tail.push({ kind, text, in: false, latent: true });
    } else {
      push(kind, text);
    }
  };
  // NEO-693 (Jason, Q1) — Reprint follows the number and is never cut.
  if (inputs.isReprint) pushChip("reprint", "Reprint");
  if (isAutographed(inputs)) {
    if (!oneAutograph) {
      pushChip("auto", "AUTO");
    } else if (
      !saysAutograph(description, nameWords, inputs) &&
      !(subject && saysAutograph(subject, nameWords, inputs)) &&
      !(variation.is && saysAutograph(variation.name ?? "", nameWords, inputs)) &&
      !makerCountsAsAuto(inputs, description, [
        subject,
        variation.is ? variation.name : undefined,
      ])
    ) {
      // NEO-904 (Jason: "only AU or AUTO or Autograph should be in a title,
      // never more than one of those") — the names, the card's name and the
      // variation's name say none, so AUTO is given, in its usual place in the
      // cut order. When one of them says one, AUTO is not given (a type name
      // that says one sits out from the start, `builderDescriptionParts`).
      push("auto", "AUTO");
    }
  }
  // NEO-693 (Jason, 2026-11-29: "EXCH sticks with AUTO"): EXCH sits right
  // after AUTO and is cut only with it. On a card with no autograph it is an
  // ordinary end-of-title code.
  const exchange = isAutographed(inputs)
    ? otherAttributesOf(inputs).find((t) => t.toUpperCase() === "EXCH")
    : undefined;
  // With the AUTO token left out (the card name says it) EXCH has nothing to
  // ride with: it is an ordinary end-of-title code, as on a card with no AU.
  if (exchange) pushChip(state.tail.some((t) => t.kind === "auto") ? "exch" : "other", exchange);
  if (inputs.isRelic) pushChip("relic", "RELIC");
  if (inputs.printRun) push("printRun", `/${inputs.printRun}`);
  // NEO-714 (Jason, 2026-12-01: '"PR #####" is the right format'; "Where /N
  // goes"): the print run that is not numbered sits where /N sits, right
  // after it when a card has both.
  // NEO-1099: one that equals /N is not printed.
  const unnumbered = titleUnnumberedPrintRun(inputs);
  if (unnumbered) push("unnumberedPrintRun", unnumberedPrintRunText(unnumbered));
  if (variation.is && inputs.preNeo693 === true) {
    // The name as it was said before NEO-693: verbatim, never cut.
    pushUnlessSaid("variation", variation.name ?? "");
  } else if (variation.is) {
    // Production held a variation's name back when the title already said it
    // ("already said"). The card is still a variation, so the token reads
    // "Variation" alone, never the name twice.
    const name =
      variationName && !alreadySaid(renderTitle(state), variationName) ? variationName : undefined;
    const unlabelled =
      inputs.preNeo1099 !== true && name !== undefined && says(name, VARIATION_WORDS);
    const text = variationTokenText(name, "full", unlabelled);
    pushUnlessSaid("variation", text);
    const token = state.tail[state.tail.length - 1];
    token.stage = unlabelled ? "var" : "full";
    if (name) token.variationName = name;
    if (unlabelled) token.unlabelled = true;
  }
  if (inputs.isRookie) pushChip("rc", "RC");
  if (inputs.shortPrint && inputs.shortPrint !== "None") pushChip("sp", inputs.shortPrint);
  // NEO-693 (Jason, Q1) — Case Hit follows SP, cut just before it.
  if (inputs.isCaseHit) pushChip("caseHit", "Case Hit");
  const nicknames = teamNicknames(inputs.teamSplits);
  const shortForms = teamShortForms(inputs.teamSplits);
  const shortNameLists = teamTitleShortNames(inputs.teamSplits);
  for (const team of inputs.teamNames ?? []) {
    const trimmed = team.trim();
    if (!trimmed) continue;
    // NEO-645 — a team the subject's name already says is not said twice
    // ("Boston Red Sox" card, Boston Red Sox team; "Royals Team Card", Kansas
    // City Royals): the name stands once, and the team is not added.
    if (subject && subjectSaysTeam(subject, trimmed, nicknames.get(trimmed))) continue;
    pushUnlessSaid("team", trimmed);
    // NEO-606 — a split team can give up part of its name before it goes:
    // its location, or (NEO-711) a college team's mascot.
    // NEO-852 — a team with a list of title short names gives up its name to
    // those, in the operator's order, instead of its automatic short form.
    const listed = shortNameLists.get(trimmed);
    if (listed) {
      const shorter = listed.filter((name) => name.length < trimmed.length);
      if (shorter.length > 0) {
        const token = state.tail[state.tail.length - 1];
        token.shortNames = shorter;
        token.short = shortestName(shorter);
      }
      continue;
    }
    const short = shortForms.get(trimmed);
    if (short) state.tail[state.tail.length - 1].short = short;
  }
  // The second spelling of rookie, only beside an RC that is not a repeat.
  // NEO-742 — RC said by the card's name counts as said: the name is never cut.
  if (
    inputs.isRookie &&
    !repeats.rc &&
    !(!legacyNaming && subject && subjectSays(subject, "RC")) &&
    !alreadySaid(renderTitle(state), "Rookie")
  ) {
    push("rookie", "Rookie");
  }
  const sport = inputs.sport?.trim();
  if (sport) pushUnlessSaid("sport", sport);
  // NEO-693 (Jason, Q2) — every other chip closes the title, as stored.
  // EXCH is not one of them on an autographed card: it rides with AUTO (above).
  for (const entry of titleAttributeEntries(inputs)) {
    if (entry.text !== exchange) pushChip("other", entry.text, entry.fromTag);
  }
  return { state, repeats };
}

/** What the title already says in words that are never cut (see `fullTitleState`). */
type Repeats = {
  auto: boolean;
  rc: boolean;
  relic: boolean;
  /** "Memorabilia" is said: RELIC goes at step 22 instead of 24. */
  memorabilia: boolean;
  /** "Signature(s)" is said: only before NEO-1099 does AUTO go earlier for it. */
  signature: boolean;
};

/**
 * The cut list's steps (NEO-711, Jason 2026-11-30: "when we refer to these we
 * always just use whole numbers"), in NEO-1099's order. A lower number is cut
 * sooner and refilled later. Which of them send a card to Tidy Up, and which
 * are a loss, are the two sets of `CUT_TABLE`: a step's number says neither.
 */
const ROW = {
  /** NEO-693 — the other chips (ERR, UER, FY ...), last first. */
  other: 1,
  base: 2,
  /** NEO-1099 (NEO-1080): a split season's end ("-27"). Quiet. */
  seasonEnd: 3,
  /** NEO-693 — "Variation: X" -> "VAR: X", "Variation" -> "VAR". */
  variationShort: 4,
  rcRepeat: 5,
  relicRepeat: 6,
  /** The top level's type name ("Insert"). */
  topTypeName: 7,
  /** The next level's type name ("Parallel"), and any further levels'. */
  typeName: 8,
  sport: 9,
  secondRookie: 10,
  /**
   * NEO-714 — the print run that is not serial numbered ("PR 25812"). Jason,
   * 2026-12-01: "everything before that is dropping filler words, duplicates
   * or shortening words." A real cut, ahead of part of a team.
   */
  unnumberedPrintRun: 11,
  /** Part of a team: the location, or a college team's mascot. */
  teamPart: 12,
  /** NEO-711 — every generational suffix (Jr, Sr, II, III, IV) in the names. */
  suffix: 13,
  caseHit: 14,
  cameo: 15,
  team: 16,
  /** NEO-1099 (NEO-1042): only once the whole team has gone. */
  rookieAsRc: 17,
  number: 18,
  /** NEO-1099 (NEO-1042): SP / SSP and RC outlast the team and the number. */
  shortPrint: 19,
  rc: 20,
  /** NEO-693 — "VAR: X" -> "Variation", only when that cut alone fits. */
  variationToWord: 21,
  relicMemorabilia: 22,
  firstName: 23,
  relic: 24,
  /** NEO-693 — "VAR: X" -> "VAR" (may run after 21); "VAR" itself is never cut. */
  variationToVar: 25,
  auto: 26,
} as const;

/**
 * NEO-1099 (existing text is never rewritten): the steps as they were numbered
 * before it. Frozen: a title written then is recognised by building it again
 * with these. Never edit a number here.
 */
const ROW_BEFORE_NEO1099 = {
  other: 1,
  base: 2,
  variationShort: 3,
  autoRepeat: 4,
  rcRepeat: 5,
  relicRepeat: 6,
  topTypeName: 7,
  typeName: 8,
  sport: 9,
  secondRookie: 10,
  rookieAsRc: 11,
  unnumberedPrintRun: 12,
  teamPart: 13,
  suffix: 14,
  caseHit: 15,
  shortPrint: 16,
  rc: 17,
  cameo: 18,
  team: 19,
  number: 20,
  variationToWord: 21,
  relicMemorabilia: 22,
  autoSignature: 23,
  firstName: 24,
  relic: 25,
  variationToVar: 26,
  auto: 27,
} as const;

/** One build's cut steps: where each sits, and what a cut of it means. */
type CutTable = {
  row: Readonly<
    Record<Exclude<keyof typeof ROW, "seasonEnd">, number> & {
      /** NEO-1099: a split season's end. A build before it had none. */
      seasonEnd?: number;
      /** Only before NEO-1099: AUTO the title already says. */
      autoRepeat?: number;
      /** Only before NEO-1099: AUTO beside "Signature", ahead of first names. */
      autoSignature?: number;
    }
  >;
  /**
   * A cut of one of these still out after the refill sends the card to Tidy Up
   * ("there are decisions that a human may want to make differently"), unless
   * the caller made it quiet (`AssessListingTitleOptions.quiet`).
   */
  tidyUp: ReadonlySet<number>;
  /**
   * A cut of one of these is a loss: it holds a repeat back from the refill
   * while it is out.
   */
  real: ReadonlySet<number>;
};

/** A variation held back because the title said it ranks past the list. */
function variationLatentRow(table: CutTable): number {
  return table.row.auto + 1;
}

/**
 * NEO-1099's table. Tidy Up: the cameos, a whole team, the card number and
 * steps 21 on. Case Hit, SP / SSP, RC and "Rookie" -> "RC" never send a card
 * there (NEO-746). The generational suffixes are no loss: never shown as left
 * out.
 */
const CUT_TABLE: CutTable = {
  row: ROW,
  tidyUp: new Set([
    ROW.cameo,
    ROW.team,
    ROW.number,
    ROW.variationToWord,
    ROW.relicMemorabilia,
    ROW.firstName,
    ROW.relic,
    ROW.variationToVar,
    ROW.auto,
  ]),
  real: new Set([
    ROW.unnumberedPrintRun,
    ROW.teamPart,
    ROW.caseHit,
    ROW.cameo,
    ROW.team,
    ROW.number,
    ROW.shortPrint,
    ROW.rc,
    ROW.variationToWord,
    ROW.relicMemorabilia,
    ROW.firstName,
    ROW.relic,
    ROW.variationToVar,
    ROW.auto,
    ROW.auto + 1,
  ]),
};

/** The table and Tidy Up line production ran before NEO-1099, as sets. */
const CUT_TABLE_BEFORE_NEO1099: CutTable = {
  row: ROW_BEFORE_NEO1099,
  tidyUp: new Set([18, 19, 20, 21, 22, 23, 24, 25, 26, 27]),
  real: new Set([12, 13, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]),
};

function cutTableOf(inputs: Pick<ListingCardInputs, "preNeo1099">): CutTable {
  return inputs.preNeo1099 === true ? CUT_TABLE_BEFORE_NEO1099 : CUT_TABLE;
}

/** NEO-1100 — the steps and which send to Tidy Up, for the test that keeps the set-builder skill equal to them. */
export const TITLE_CUT_STEPS: Readonly<Record<keyof typeof ROW, number>> = ROW;
export const TITLE_TIDY_UP_STEPS: ReadonlySet<number> = CUT_TABLE.tidyUp;

/** NEO-711 — the Tidy Up step "Drop Team when necessary" makes quiet. */
export const TIDY_UP_STEP_TEAM: number = ROW.team;
/** NEO-711 — the Tidy Up step "Drop Number when necessary" makes quiet. */
export const TIDY_UP_STEP_NUMBER: number = ROW.number;

/**
 * What a restore reports: `false` does not apply now (the cut stays out);
 * "partial" fits but gives back only part of the cut (NEO-852: a team said by
 * one of its listed short names), so the cut stays out and the repeats
 * (steps 5-6) are not put back early.
 */
type Restore = () => void | false | "partial";

/** One cut, and how to undo it. `restores` are tried in order on refill. */
type Cut = {
  row: number;
  /** Cut order within the whole list (step, then position within the step). */
  rank: number;
  /** A latent token's text: offered back only while the title does not say it. */
  latentText?: string;
  /** A token an operator is shown as left out (`CutTable.real`). */
  real: boolean;
  /** Steps 5-6 (and, before NEO-1099, 4): AUTO, RC or RELIC the title already says. */
  repeat: boolean;
  /** NEO-1099: steps 7-8 of a filler type name; it goes before any trim. */
  filler?: true;
  out: boolean;
  /**
   * NEO-693 — the cut does not apply right now (a variation token already past
   * this step): the loop passes over it and makes no cut.
   */
  applies?: () => boolean;
  /**
   * NEO-693 — made only when it alone brings the title to the cap
   * (step 21): the loop tries it and undoes it when the title still does not
   * fit.
   */
  onlyIfFits?: true;
  cut: () => void;
  /** A restore that returns `false` does not apply now: the cut stays out. */
  restores: Restore[];
};

/**
 * The cut list, in order (1 = first to go; NEO-609, reordered by NEO-711 and
 * NEO-1099). A build before NEO-1099 uses `ROW_BEFORE_NEO1099`.
 *
 *   1  the other chips (ERR, UER, FY ...), last first (NEO-693); EXCH is one
 *      of them unless the card is autographed, when it rides with AUTO.
 *      NEO-915: the chips a tag defines (LL ...) go before all the others,
 *      last first among themselves
 *   2  Base: a Base level's word, or a type named Base (a variation card is
 *      built without it)
 *   3  a split season's end ("2026-27" -> "2026"; NEO-1080). Quiet: not a
 *      real cut, never listed as left out
 *   4  "Variation: X" -> "VAR: X", "Variation" -> "VAR" (NEO-693). A name that
 *      says "Variation" takes no label, so has no such step (NEO-1015)
 *   5  RC, when the title says Rookie/Rookies/RC (repeat)
 *   6  RELIC, when the title says Relic/Relics (repeat)
 *   7  the top level's type name ("Insert": whatever its variant type row is
 *      called)
 *   8  the next level's type name ("Parallel"), and any further levels', top
 *      down
 *   9  the sport (already skipped when a team name says it)
 *   10 the second "Rookie" (only ever beside a non-repeat RC)
 *   11 the print run that is not serial numbered, "PR 25812" (NEO-714, Jason
 *      2026-12-01: "everything before that is dropping filler words,
 *      duplicates or shortening words."). A real cut: listed as left out, and
 *      a repeat is not put back while it is out. One that equals /N is never
 *      in the title at all (NEO-1028)
 *   12 part of each team, last team first, for a team whose row has a
 *      Location / Name split: a college team drops its mascot ("Michigan
 *      Wolverines" -> "Michigan"), every other team its location ("New York
 *      Yankees" -> "Yankees", NEO-606). A team with no split has none.
 *      NEO-852: a team whose row lists title short names gives up its name to
 *      the SHORTEST of them that is shorter than the whole name (a tie: the
 *      earliest), in place of the automatic form, and the refill tries the
 *      whole name, then each listed name in the operator's own order, keeping
 *      the first that fits. A team with a list and no Location is cut here
 *      too. None fits: the team goes whole at step 16, as ever.
 *   13 every generational suffix word (Jr, Sr, II, III, IV, as
 *      `isGenerationalSuffix` in lib/players/name-fragment reads them) in the
 *      players' and cameos' names, in one cut (NEO-711, Jason 2026-12-01;
 *      the old trim 5, "Jr"). Never listed as left out. NEO-1099: before the
 *      whole team (Jason: "Drop Jr/III before team").
 *   14 Case Hit (NEO-693). A real cut: listed as left out, never a Tidy Up
 *      (NEO-746)
 *   15 cameos (the people also pictured), last first, each whole name
 *      (NEO-528). Tidy Up
 *   16 whole teams, last first, the shortened ones included. Tidy Up ("Drop
 *      Team when necessary" makes it quiet)
 *   17 "Rookie" -> "RC" inside a level's name, top level first (NEO-1042:
 *      after the whole team). Never a Tidy Up
 *   18 the card number. Tidy Up ("Drop Number when necessary" makes it quiet)
 *   19 SP / SSP (NEO-1042: after the team and the number). A real cut, never a
 *      Tidy Up (NEO-746)
 *   20 RC (as 19)
 *   21 "VAR: X" -> "Variation", only when that cut alone brings the title
 *      to the cap (NEO-693). Tidy Up, as is every step from here on
 *   22 RELIC, when the title says Memorabilia
 *   23 first names, last player first, one per cut (NEO-1025: always before
 *      AUTO)
 *   24 RELIC
 *   25 "VAR: X" -> "VAR" (NEO-693; may run after 21)
 *   26 AUTO (EXCH with it)
 *
 * NEO-904: AUTO is in the title in its place here unless the description, the
 * card's name or the variation's name says an autograph word (then it is never
 * given). A type name that says one sits out from the start whenever the card
 * is autographed or any of those says one, so no piece hides and comes back as
 * the steps cut.
 *
 * Before every cut, while the title is over 80, the small trims are tried
 * (`chooseTrims`: the fewest characters that reach 80); they are not steps.
 * NEO-1099: they are tried after the last step too.
 *
 * NEO-1099 (ruling 13, "filler never costs"): a title that holds "Insert" or
 * "Parallel" (steps 7-8; no other type name) is never trimmed. When trimming
 * it would fit, the filler goes instead, top level first, and the trims are
 * worked out without it (`cutToFit`); it comes back only into a title that
 * needs no trim. A piece of steps 1-6 (Base aside) that only a trim beside the
 * filler would fit takes the filler's place too.
 *
 * Never cut: the year, the maker and set words, every level's own name, /N,
 * the surname, "Reprint" and "VAR". Still over 80 after the list: `fits` is
 * false and the card is flagged `titleOverLimit`.
 *
 * NEO-1099: a maker's name is never one of those autograph words, though
 * beside "Signature" it stands for the AUTO (`makerCountsAsAuto`). Words held
 * back (`LevelParts.held`) are no step: `cutToFit` offers them to the finished
 * title.
 *
 * Steps 3, 7, 8, 17 and the levels exist only on the builder's description,
 * never on the box.
 */
function planCuts(state: TitleState, repeats: Repeats, table: CutTable): Cut[] {
  const rows = table.row;
  const cuts: Cut[] = [];
  const add = (
    row: number,
    cut: () => void,
    restores: Restore[],
    repeat = false,
    within = 0,
  ) => {
    cuts.push({
      row,
      rank: cutRank(row, within),
      real: table.real.has(row),
      repeat,
      out: false,
      cut,
      restores,
    });
  };
  const tokens = (kind: TailKind) => state.tail.filter((t) => t.kind === kind && t.in);
  const toggle = (row: number, token: TailToken, repeat = false) =>
    add(
      row,
      () => { token.in = false; },
      [() => { token.in = true; }],
      repeat,
      token.kind === "team" ? teamPlace(state, token) : 0,
    );

  // Step 1 (NEO-693, Jason Q2): the other chips close the title and go first,
  // last first. Quiet: not a real cut, never listed as left out.
  // NEO-915 (Jason: "LL goes in the title and is the first thing cut when a
  // title is too long"): the chips a tag defines go before every other chip
  // here, last first among themselves; the others keep their order.
  tokens("other").forEach((t, index) => {
    add(
      rows.other,
      () => { t.in = false; },
      [() => { t.in = true; }],
      false,
      (t.fromTag ? TAG_CHIP_PLACES : LAST_FIRST) - index,
    );
  });
  // Step 2: Base, wherever the chain has it (a level of that name, or a type).
  state.parts.levels.forEach((level, index) => {
    const now = state.levels[index];
    if (level.base) {
      add(rows.base, () => { now.textIn = false; }, [() => { now.textIn = true; }], false, index);
    } else if (level.typeBase && now.typeIn) {
      add(rows.base, () => { now.typeIn = false; }, [() => { now.typeIn = true; }], false, index);
    }
  });
  // Step 3 (NEO-1099): a split season's end.
  if (state.parts.season && rows.seasonEnd !== undefined) {
    add(
      rows.seasonEnd,
      () => { state.seasonIn = false; },
      [() => { state.seasonIn = true; }],
    );
  }
  // NEO-693 (Jason, 2026-11-29): the variation's words come down in steps
  // (4, then 21 or 25).
  for (const t of tokens("variation")) {
    if (t.stage === undefined) continue;
    const step = (
      row: number,
      from: VariationStage,
      to: VariationStage,
      extra: { onlyIfFits?: true } = {},
    ) => {
      add(row, () => { t.stage = to; }, [
        () => {
          if (t.stage !== to) return false;
          t.stage = from;
        },
      ]);
      const made = cuts[cuts.length - 1];
      made.applies = () => t.stage === from;
      if (extra.onlyIfFits) made.onlyIfFits = true;
    };
    step(rows.variationShort, "full", "var");
    if (t.variationName) {
      step(rows.variationToWord, "var", "variation", { onlyIfFits: true });
      step(rows.variationToVar, "var", "varOnly");
    }
  }
  // NEO-693 (Jason, 2026-11-29): EXCH goes in the same step as AUTO, so a
  // title never says AUTO without EXCH. (EXCH on a card with no AU is an
  // ordinary end-of-title code, step 1.)
  const exch = tokens("exch")[0];
  const autos = tokens("auto");
  for (const t of autos) {
    // Before NEO-1099 a repeat went first and AUTO beside "Signature" went
    // ahead of the first names; the table has neither step now.
    const row =
      (repeats.auto ? rows.autoRepeat : repeats.signature ? rows.autoSignature : undefined) ??
      rows.auto;
    add(
      row,
      () => { t.in = false; if (exch) exch.in = false; },
      [() => { t.in = true; if (exch) exch.in = true; }],
      repeats.auto,
    );
  }
  for (const t of tokens("rc")) {
    if (repeats.rc) toggle(rows.rcRepeat, t, true);
    else toggle(rows.rc, t);
  }
  for (const t of tokens("relic")) {
    if (repeats.relic) toggle(rows.relicRepeat, t, true);
    else toggle(repeats.memorabilia ? rows.relicMemorabilia : rows.relic, t);
  }
  // Steps 7 and 8: the top level's type name, then each level's below it.
  state.parts.levels.forEach((level, index) => {
    const now = state.levels[index];
    if (!level.typeName || !now.typeIn || level.typeBase) return;
    add(
      index === 0 ? rows.topTypeName : rows.typeName,
      () => { now.typeIn = false; },
      [() => { now.typeIn = true; }],
      false,
      index,
    );
    if (now.filler) cuts[cuts.length - 1].filler = true;
  });
  for (const t of tokens("sport")) toggle(rows.sport, t);
  for (const t of tokens("rookie")) toggle(rows.secondRookie, t);
  state.parts.levels.forEach((level, index) => {
    const now = state.levels[index];
    if (!level.rc || now.abbreviated) return;
    add(
      rows.rookieAsRc,
      () => { now.abbreviated = true; },
      [() => { now.abbreviated = false; }],
      false,
      index,
    );
  });
  // NEO-714 (Jason, 2026-12-01): the print run that is not serial numbered,
  // ahead of part of a team. Meaningful (`real`): listed as left out,
  // and it holds a repeat back from the refill while it is out.
  for (const t of tokens("unnumberedPrintRun")) toggle(rows.unnumberedPrintRun, t);
  // NEO-606, NEO-711: a split team gives up part of its name
  // first, last team first: its location, or a college team's mascot.
  // Meaningful (`real`) like the team it belongs to.
  for (const t of [...tokens("team")].reverse()) {
    if (t.short === undefined) continue;
    const listed = t.shortNames;
    if (listed) {
      // NEO-852 — the cut sets the shortest listed name; the refill offers the
      // whole name, then each listed name in the operator's order. A listed
      // name that fits is only part of the team back, so the cut stays out.
      const shortest = shortestName(listed);
      add(
        rows.teamPart,
        () => { t.short = shortest; t.shrunk = true; },
        [
          () => { t.shrunk = false; },
          ...listed.map((name): Restore => () => {
            t.short = name;
            t.shrunk = true;
            return "partial";
          }),
        ],
        false,
        teamPlace(state, t),
      );
      continue;
    }
    add(
      rows.teamPart,
      () => { t.shrunk = true; },
      [() => { t.shrunk = false; }],
      false,
      teamPlace(state, t),
    );
  }
  // NEO-711: every generational suffix in the players' and
  // cameos' names, in one cut. Quiet (not `real`): never listed as left out.
  if (state.players.some((p) => hasSuffix(p.full)) || state.cameos.some((c) => hasSuffix(c.name))) {
    add(rows.suffix, () => { state.suffixesOut = true; }, [() => { state.suffixesOut = false; }]);
  }
  // NEO-528, NEO-711: the cameos. A meaningful cut (`real`), so a repeat is
  // not put back while a cameo is still out.
  for (const [index, cameo] of [...state.cameos.entries()].reverse()) {
    add(
      rows.cameo,
      () => { cameo.in = false; },
      [() => { cameo.in = true; }],
      false,
      CAMEO_PLACES - index,
    );
  }
  for (const t of [...tokens("team")].reverse()) toggle(rows.team, t);
  const number = state.number;
  if (number) {
    add(rows.number, () => { number.mode = "out"; }, [
      () => { number.mode = "hash"; },
      () => { number.mode = "bare"; },
    ]);
  }
  for (const t of tokens("caseHit")) toggle(rows.caseHit, t);
  for (const t of tokens("sp")) toggle(rows.shortPrint, t);
  for (const [index, player] of [...state.players.entries()].reverse()) {
    if (player.short === undefined) continue;
    add(
      rows.firstName,
      () => { player.firstOut = true; },
      [() => { player.firstOut = false; }],
      false,
      LAST_FIRST - index,
    );
  }
  // Steps run in order: sorted by rank, stable within a rank.
  return cuts.sort((a, b) => a.rank - b.rank);
}

/**
 * A cut's place in the cut order: its step, then its place within the step.
 * Teams and first names go last first, so a later team or player ranks lower
 * (is cut sooner, and refilled later).
 */
const LAST_FIRST = 999;
/**
 * NEO-915 — the places of the tag chips within step 1: all below the other
 * chips' (`LAST_FIRST` minus an index), so they are cut first and refilled last.
 */
const TAG_CHIP_PLACES = 500;
/** The cameos' places within their step, last cameo lowest (cut first). */
const CAMEO_PLACES = 100;
function cutRank(row: number, within = 0): number {
  return row * 1000 + within;
}

/** A team token's place within its step: last first. */
function teamPlace(state: TitleState, token: TailToken): number {
  return LAST_FIRST - state.tail.filter((t) => t.kind === "team").indexOf(token);
}

/**
 * NEO-904 — the card's own name as the title says it. The first autograph word
 * in reading order stays: when the description (never cut) says one, the
 * name's own autograph words go, except a word that is a person's own ("Au"
 * the surname), and never leaving the name empty. The stored name is not
 * changed; with nothing before it saying one, the name is said whole.
 */
function subjectAsSaid(state: TitleState): string {
  return state.subjectWithout ?? state.subject ?? "";
}

/**
 * The latent tokens as cuts already made, ranked where the cut list would
 * have cut them: the sport at its step, a team at the whole-team step in its
 * last-first place. The variation is never cut, so a latent one (left out
 * because the title said it) ranks past the list and comes back first, the
 * moment whatever said it has been cut.
 */
function latentCuts(state: TitleState, table: CutTable): Cut[] {
  const rowOf: Partial<Record<TailKind, number>> = {
    sport: table.row.sport,
    team: table.row.team,
    variation: variationLatentRow(table),
  };
  const out: Cut[] = [];
  for (const token of state.tail) {
    const row = token.latent ? rowOf[token.kind] : undefined;
    if (row === undefined) continue;
    out.push({
      row,
      rank: cutRank(row, token.kind === "team" ? teamPlace(state, token) : 0),
      latentText: token.text,
      real: table.real.has(row),
      repeat: false,
      out: true,
      cut: () => { token.in = false; },
      // NEO-606 — a split team that does not fit whole is offered back as its
      // nickname, as it would have been had the cuts reached it.
      // NEO-852 — a team with listed short names is offered back as each of
      // them in turn, in the operator's order, after the whole name.
      restores:
        token.kind === "team" && token.short !== undefined
          ? [
              () => { token.shrunk = false; token.in = true; },
              ...(token.shortNames
                ? token.shortNames.map((name): Restore => () => {
                    token.short = name;
                    token.shrunk = true;
                    token.in = true;
                  })
                : [() => { token.shrunk = true; token.in = true; }]),
            ]
          : [() => { token.in = true; }],
    });
  }
  return out;
}

/**
 * NEO-711 — the Tidy Up steps a caller may make quiet: "Drop Team when
 * necessary" (step 16) and "Drop Number when necessary" (step 18). Quiet
 * changes only whether a cut still out sends the card to Tidy Up; the cut
 * order, and so the title, is the same either way.
 */
export type AssessListingTitleOptions = {
  quiet?: { team?: boolean; number?: boolean };
};

function quietSteps(options: AssessListingTitleOptions, table: CutTable): ReadonlySet<number> {
  const out = new Set<number>();
  if (options.quiet?.team) out.add(table.row.team);
  if (options.quiet?.number) out.add(table.row.number);
  return out;
}

/**
 * Steps 1-4 of the loop over one description.
 *
 * The refill (put-back) keeps the trims honest (NEO-713; Jason, NEO-711: "more
 * minor cleanups rather than word drops"): a piece put back that makes the
 * title longer than 80 is kept if the fewest trims for THAT title
 * (`chooseForNow`) bring it to 80, and those trims replace the ones in force
 * (if any); if none do, the trims in force stay and the piece is cut again. The
 * trims in force were the fewest for the title without the piece, so without
 * this they leave it no room. This holds whether or not trims were in force
 * (Jason, 2026-12-01: "lets remove the guard"). The trims are then picked once
 * more for the final title.
 */
function cutToFit(
  inputs: ListingCardInputs,
  parts: DescriptionParts,
  quiet: ReadonlySet<number> = new Set(),
): {
  title: string;
  fits: boolean;
  firstNamesLost: number;
  tidyUp: boolean;
  tidyUpSteps: number[];
} {
  const { state, repeats } = fullTitleState(inputs, parts);
  const table = cutTableOf(inputs);
  const length = () => renderTitle(state).length;
  // NEO-1099 (ruling 13): a title holding filler fits only with no trim.
  const fillerIn = () => state.levels.some((l) => l.filler && (l.typeIn || l.heldTypeIn));
  const fitsUntrimmed = () => {
    const inForce = state.trims;
    state.trims = NO_TRIMS;
    const fits = length() <= LISTING_TITLE_MAX;
    state.trims = inForce;
    return fits;
  };
  const fitsNow = () =>
    length() <= LISTING_TITLE_MAX && (!hasTrims(state.trims) || !fillerIn() || fitsUntrimmed());
  // The small trims (NEO-711, NEO-713): the combination of instances that
  // removes the fewest characters and brings the title to 80, or none at all.
  const trimsToFit = (): TrimSelection | undefined => {
    state.trims = NO_TRIMS;
    const found: TrimInstance[] = [];
    const untrimmed = renderTitle(state, found).length;
    if (untrimmed <= LISTING_TITLE_MAX) return NO_TRIMS;
    const chosen = chooseTrims(found, untrimmed - LISTING_TITLE_MAX);
    if (!chosen) return undefined;
    state.trims = chosen;
    const fits = length() <= LISTING_TITLE_MAX;
    state.trims = NO_TRIMS;
    return fits ? chosen : undefined;
  };
  const chooseForNow = (): TrimSelection | undefined => {
    const chosen = trimsToFit();
    return chosen && hasTrims(chosen) && fillerIn() ? undefined : chosen;
  };

  const planned = planCuts(state, repeats, table);
  const done: Cut[] = [];
  // NEO-1099 (ruling 13): a title holding filler that would need a trim loses
  // the filler instead (steps 7-8, top level first), and the trims are worked
  // out without it. A title no trim can bring to the cap keeps it until its
  // step, so the cut order is otherwise unchanged.
  const trimToFit = (): boolean => {
    let chosen = trimsToFit();
    for (const cut of planned) {
      if (!chosen || !hasTrims(chosen) || !fillerIn()) break;
      if (!cut.filler || cut.out) continue;
      cut.cut();
      cut.out = true;
      done.push(cut);
      chosen = trimsToFit();
    }
    state.trims = chosen ?? NO_TRIMS;
    return chosen !== undefined;
  };
  // Before step 1, whether or not the card has anything to cut at step 1.
  if (!fitsNow()) trimToFit();
  for (const cut of planned) {
    if (fitsNow()) break;
    if (cut.applies && !cut.applies()) continue;
    if (trimToFit()) break;
    cut.cut();
    if (cut.onlyIfFits && !fitsNow()) {
      // Not helpful on its own: put the words back and go on.
      cut.restores[0]();
      continue;
    }
    cut.out = true;
    done.push(cut);
  }
  // The steps after the last cut made have nothing to cut on this card, but
  // they are still steps: the trims are tried before them too. NEO-1099: and
  // after the last step (26, AUTO), where a build before it tried nothing.
  const last = done[done.length - 1];
  const afterLast = inputs.preNeo1099 !== true;
  if (last && (afterLast || last.row < table.row.auto) && !fitsNow()) trimToFit();
  // The refill (put-back), most valuable first (the reverse of the cut order).
  // A piece that only fits with some trims re-picks them, whether or not trims
  // were in force.
  // Latent tokens join it in their own places: a team that sat out because
  // the variation said it comes back once the variation is cut.
  const refill = [...done, ...latentCuts(state, table)].sort((a, b) => a.rank - b.rank);
  const stillOut = (c: Cut) =>
    c.out && !(c.latentText !== undefined && alreadySaid(renderTitle(state), c.latentText));
  // NEO-1099 (ruling 13, "filler never costs"): the pieces of steps 1-6 are
  // cut ahead of the filler, but one that only a trim beside the filler would
  // fit takes its place (top level first). Base is of no more use than the
  // filler, so the two keep their order. When no trim would fit it either,
  // the cut order stands.
  const beforeFiller = (c: Cut) => c.row < table.row.topTypeName;
  let gaveWay = false;
  const inPlaceOfFiller = () => {
    const inForce = state.trims;
    const beside = trimsToFit();
    state.trims = inForce;
    if (!beside) return;
    const taken: Array<TitleState["levels"][number]> = [];
    for (const level of state.levels) {
      if (!level.filler || !level.typeIn) continue;
      level.typeIn = false;
      taken.push(level);
      gaveWay = true;
      const trims = chooseForNow();
      if (!trims) continue;
      state.trims = trims;
      // One taken before the one that made the room may still fit untrimmed.
      for (const back of taken.slice(0, -1).reverse()) {
        back.typeIn = true;
        if (!fitsNow()) back.typeIn = false;
      }
      return;
    }
  };
  const putBack = (cut: Cut) => {
    if (!stillOut(cut)) return;
    if (cut.repeat && refill.some((d) => d.real && stillOut(d))) return;
    for (const restore of cut.restores) {
      const restored = restore();
      if (restored === false) continue;
      if (!fitsNow()) {
        // NEO-713: the trims in force (if any) were the fewest for the title
        // WITHOUT this piece, so they leave no slack for it. Choose again for the
        // title with it back; keep it if some trims make it fit, else the
        // trims in force stay and the piece is cut again.
        const inForce = state.trims;
        state.trims = chooseForNow() ?? inForce;
      }
      if (!fitsNow() && beforeFiller(cut) && cut.row !== table.row.base) inPlaceOfFiller();
      if (fitsNow()) {
        // NEO-852: a listed short name is only part of the team back.
        cut.out = restored === "partial";
        break;
      }
      cut.cut();
    }
  };
  for (const cut of [...refill].reverse()) putBack(cut);
  // A piece tried before the filler gave way has its room now.
  if (gaveWay) for (const cut of [...refill].reverse()) if (beforeFiller(cut)) putBack(cut);

  // NEO-1099 (ruling 12): the held-back words, last of all. They go only into
  // the room the finished title has, or in place of filler ("Insert",
  // "Parallel"): their own level's first, then the other levels' (top level
  // first). Never in place of a type name that says something ("Autographs",
  // "Relics"). They are fitted with the trims the title needs WITHOUT the
  // words taken out: they never add a trim, and never keep one to hold it.
  state.parts.levels.forEach((level, index) => {
    if (level.held === undefined) return;
    const now = state.levels[index];
    const inForce = state.trims;
    const typeIn = now.typeIn;
    if (now.filler) now.typeIn = false;
    const fitsWithHeld = () => {
      const trims = chooseForNow();
      if (!trims) return false;
      state.trims = trims;
      now.heldIn = true;
      if (fitsNow()) return true;
      now.heldIn = false;
      return false;
    };
    // Another level's filler gives way too, whether it is its type name or
    // the one its own held words brought (`heldTypeIn`).
    const taken: Array<{ from: TitleState["levels"][number]; key: "typeIn" | "heldTypeIn" }> = [];
    let fits = fitsWithHeld();
    for (const from of state.levels) {
      if (fits) break;
      if (from === now || !from.filler) continue;
      for (const key of ["typeIn", "heldTypeIn"] as const) {
        if (!from[key]) continue;
        from[key] = false;
        taken.push({ from, key });
        fits = fitsWithHeld();
      }
    }
    if (!fits) {
      // Nothing made room: every type name goes back where it was.
      for (const { from, key } of taken) from[key] = true;
      now.typeIn = typeIn;
      state.trims = inForce;
      return;
    }
    // The level's own filler comes back, with the type name the held words
    // bring, when both fit. A type name that says something never left.
    const ownBack = () => {
      now.typeIn = typeIn;
      now.heldTypeIn = level.heldTypeName !== undefined;
      if (!fitsNow()) {
        if (now.filler) now.typeIn = false;
        now.heldTypeIn = false;
      }
    };
    // Back comes what still fits, the lowest level's first (the cut order
    // reversed). A type name that is not filler was never cheaper than one.
    if (!now.filler) ownBack();
    for (const from of [...state.levels].reverse()) {
      if (from === now) {
        if (now.filler) ownBack();
        continue;
      }
      for (const gone of taken) {
        if (gone.from !== from) continue;
        from[gone.key] = true;
        if (!fitsNow()) from[gone.key] = false;
      }
    }
  });

  // The title is final: the trims on are the fewest characters that bring
  // THIS title to 80 (NEO-713), which words put back may have changed.
  if (hasTrims(state.trims)) {
    const inForce = state.trims;
    state.trims = chooseForNow() ?? inForce;
  }
  const title = renderTitle(state);
  // Tidy Up: a cut of a Tidy Up step that the refill could not undo. Only
  // cuts actually made count: a latent token never was one, and a trim (the
  // "#" included, or a number that came back bare) is not.
  const tidyUpSteps = [
    ...new Set(done.filter((c) => c.out && table.tidyUp.has(c.row)).map((c) => c.row)),
  ].sort((a, b) => a - b);
  return {
    title,
    fits: title.length <= LISTING_TITLE_MAX,
    firstNamesLost: state.players.filter((p) => p.firstOut).length,
    tidyUp: tidyUpSteps.some((step) => !quiet.has(step)),
    tidyUpSteps,
  };
}

/**
 * NEO-535 — the listing title, and what it had to give up.
 *
 * The builder's title comes first. The box text ("Set name in titles",
 * `setShortName`) replaces the builder's description when the builder's
 * title shows the yellow "Left out to fit" line, that is when
 * `leftOutOfTitle(inputs, builder.title)` is not empty (NEO-637, Jason
 * 2026-11-21; it replaces NEO-618's "Tidy Up and the boxed version fits"). The
 * box follows the rule the Card titles dialog's line follows, so a title that
 * says nothing was left out is not touched, and one that says something was
 * takes the box whatever the boxed version comes to (an over-cap boxed title
 * is the one returned: it is the text the operator chose and will edit).
 *
 * One more case, from NEO-535, which the line cannot see: a title still over
 * the cap after every cut. A card with nothing left to cut (one-word player,
 * no team or number) is over the cap because the description alone is too
 * long, so nothing is "left out"; that is the case the box exists for.
 *
 * The rule lives here so the pre-save Card titles step, the insert and
 * Regenerate cannot disagree.
 */
export function assessListingTitle(
  inputs: ListingCardInputs,
  options: AssessListingTitleOptions = {},
): ListingTitleAssessment {
  const quiet = quietSteps(options, cutTableOf(inputs));
  const builder = cutToFit(inputs, builderDescriptionParts(inputs), quiet);
  let chosen = builder;
  let boxUsed = false;
  const box = inputs.setShortName?.trim();
  // NEO-693: the other chips cut at step 1 are listed as left out but never
  // take the box text (`codes: false`): they are the quiet cut. NEO-711: the
  // box is chosen exactly as without `quiet`, so the title never depends on it.
  if (
    box &&
    (!builder.fits || leftOutOfTitle(inputs, builder.title, { codes: false }).length > 0)
  ) {
    chosen = cutToFit(inputs, boxDescriptionParts(box, inputs), quiet);
    boxUsed = true;
  }
  const firstNameLost = chosen.firstNamesLost > 0;
  return {
    title: inputs.nnoWordsRemoved === true ? withoutNoNumberWords(chosen.title) : chosen.title,
    fits: chosen.fits,
    firstNameLost,
    dropped: withoutQuietSteps(
      inputs,
      leftOutOfTitle(inputs, chosen.title, { codes: false }),
      options,
    ),
    ...(boxUsed ? { shortNameUsed: true as const } : {}),
    tidyUp: chosen.tidyUp,
    tidyUpSteps: chosen.tidyUpSteps,
    coreFits: !chosen.tidyUp && !boxUsed,
  };
}

/** NEO-1099: `title` without its "NNO" words, as the NEO-1075 repair takes them out. */
function withoutNoNumberWords(title: string): string {
  return title.split(" ").filter((word) => !saysNoNumber(word)).join(" ").trim();
}

/**
 * NEO-711 — the left-out list as the flag reads it when a step is quiet: the
 * card's team names (step 16) and its `#<number>` (step 18) are not counted.
 */
function withoutQuietSteps(
  inputs: ListingCardInputs,
  dropped: string[],
  options: AssessListingTitleOptions,
): string[] {
  if (!options.quiet?.team && !options.quiet?.number) return dropped;
  const teams = new Set(
    options.quiet.team ? (inputs.teamNames ?? []).map((t) => t.trim()) : [],
  );
  const cardNumber = inputs.cardNumber?.trim();
  const number = options.quiet.number && cardNumber ? `#${cardNumber}` : undefined;
  return dropped.filter((value) => !teams.has(value) && value !== number);
}

/**
 * The title alone. Kept as its own export because the demo dashboard and a
 * pile of tests call it; anything that also needs to know what was cut calls
 * `assessListingTitle` directly.
 */
export function generateListingTitle(inputs: ListingCardInputs): string {
  return assessListingTitle(inputs).title;
}

/**
 * NEO-535 — what `text` leaves out of this card's facts: the "Left out to
 * fit" line on the Card titles dialog, computed from whatever is in the title
 * field now (the operator's own words included), never from the generator's
 * assessment.
 *
 * In this order:
 *
 *   1. description words the text does not carry (year + set, then the
 *      insert's, then the parallel's), unless the text carries the box text,
 *      which stands in for the description. "RC" counts for "Rookie" (step 17);
 *   2. cameos (NEO-528), last first, each whole name;
 *   3. teams, last first;
 *   4. the card number, as `#<number>` (present with or without its "#";
 *      NEO-1075: never listed for a card with no number);
 *   5. players, last first: the first name when the surname part is there,
 *      the whole name otherwise;
 *   6. SP/SSP, RC, RELIC, the variation, AUTO, then the print run `/N` and
 *      the unnumbered print run `PR N` (NEO-714);
 *   7. the other chips (ERR, UER, EXCH, FY ...) the text does not carry
 *      (NEO-693; left out of the list with `codes: false`, as a decision's
 *      reading).
 *
 * Never listed: the "Insert" and "Parallel" labels, the sport, the second
 * "Rookie", AUTO / RC / RELIC when the text already says them (a repeat),
 * anything a small trim changed (NEO-711: "J.T." read as "JT"), and a
 * generational suffix step 13 dropped ("Griffey" for "Griffey Jr."). Display
 * only; nothing is stored from this.
 */
export function leftOutOfTitle(
  inputs: ListingCardInputs,
  text: string,
  options: { codes?: boolean } = {},
): string[] {
  const words = wordsOf(text);
  const present = new Set(words);
  const bare = new Set(bareWordsOf(text));
  // NEO-711 — the title may have been trimmed ("J.T." -> "JT", "Trout,",
  // "Autograph" for "Autographs" or "Autographed") or lost its names'
  // suffixes at step 13 ("Griffey" for "Griffey Jr.", "Ripken" for "Ripken
  // Sr."). A fact is said when it is said as it stands OR when both sides,
  // read through every trim and step 13 (`foldTrims`), agree: neither is
  // ever a loss.
  const folded = foldTrims(text);
  const foldedWords = wordsOf(folded);
  const foldedPresent = new Set(foldedWords);
  const foldedBare = new Set(bareWordsOf(folded));
  const out: string[] = [];
  const add = (value: string) => {
    if (value && !out.includes(value)) out.push(value);
  };
  const parts = builderDescriptionParts(inputs);
  // NEO-1099: "2026-27" says the year, and a title that lost "-27" says it too.
  const season = parts.season;
  const wordIn = (word: string) => {
    const lower = word.toLowerCase();
    if (present.has(lower) || bare.has(bareWord(lower))) return true;
    if (season && lower === season.year && present.has(`${season.year}${season.end}`)) return true;
    if (lower === "rookie" && present.has("rc")) return true;
    if (lower === "rookies" && present.has("rcs")) return true;
    const foldedWord = wordsOf(foldTrims(word));
    if (foldedWord.length === 0) return true;
    return foldedWord.every((w) => foldedPresent.has(w) || foldedBare.has(bareWord(w)));
  };
  const phraseIn = (phrase: string) =>
    hasPhrase(words, wordsOf(phrase)) || hasPhrase(foldedWords, wordsOf(foldTrims(phrase)));

  const box = inputs.setShortName?.trim();
  // NEO-904 — a title carries one autograph word: when the text says one (in
  // any form, a person's own word aside), none of the description's is left out.
  const oneAutograph = inputs.preNeo864 !== true;
  const naming0 = titleNaming(inputs);
  const people = personWordsOf(inputs);
  for (const person of naming0.people) for (const word of bareWordsOf(person.full)) people.add(word);
  const textSaysAutograph = oneAutograph && saysAutograph(text, people, inputs);
  // The title carries the box text as the generator writes it (the first
  // autograph word only), or whole as an earlier build wrote it.
  if (!(box && (phraseIn(box) || phraseIn(titleBoxText(box, inputs))))) {
    for (const segment of [parts.head, ...parts.levels.filter((l) => !l.base).map((l) => l.text)]) {
      const missing = (segment ?? "")
        .split(/\s+/)
        .filter(
          (w) =>
            w &&
            w !== "&" &&
            !wordIn(w) &&
            !(textSaysAutograph && AUTO_WORDS.has(bareWord(w))),
        );
      if (missing.length > 0) add(missing.join(" "));
    }
  }

  // NEO-742 — with a card name the title names it where the players would go
  // (a people-only name as its parts), so the names listed are the parts, or
  // none: the name is said whenever the text is, and a player it replaced is
  // not a loss. Folded exactly as the render does (`titleNaming`).
  const naming = naming0;
  const cameos = distinctNames(inputs.cameoNames).filter((n) => !naming.own.has(n.toLowerCase()));
  for (const name of [...cameos].reverse()) {
    if (!phraseIn(name)) add(name);
  }

  // NEO-606 — a team the title still names by its nickname is not left out,
  // only its location is: the note lists a team once the title has stopped
  // naming it at all, and the nickname of a split team is read off its row.
  // NEO-711 — a college team the title names by its school (step 12) is not
  // left out either, and a trimmed title is read through its trims.
  const teams = (inputs.teamNames ?? []).map((t) => t.trim()).filter(Boolean);
  const nicknames = teamNicknames(inputs.teamSplits);
  const shortForms = teamShortForms(inputs.teamSplits);
  const shortNameLists = teamTitleShortNames(inputs.teamSplits);
  const namesTeam = (said: string, team: string, nickname: string | undefined) =>
    titleNamesTeam(said, team, inputs.sport, nickname) ||
    titleNamesTeam(foldTrims(said), foldTrims(team), inputs.sport, nickname && foldTrims(nickname));
  for (const team of [...teams].reverse()) {
    const nickname = nicknames.get(team);
    const short = shortForms.get(team);
    // NEO-852 — a team the title shows by any of the names its row lists is
    // named.
    const named =
      namesTeam(text, team, nickname) ||
      (short !== nickname && namesTeam(text, team, short)) ||
      (shortNameLists.get(team) ?? []).some((listed) => namesTeam(text, team, listed));
    if (!named) add(team);
  }

  const cardNumber = titleNumberOf(inputs);
  if (cardNumber) {
    const numberWords = wordsOf(cardNumber);
    const withHash = [`#${numberWords[0]}`, ...numberWords.slice(1)];
    const foldedNumber = wordsOf(foldTrims(cardNumber));
    // NEO-1099: a number that lost a period and kept its "#" is said too.
    // Only today's rules: a build before them keeps its reading.
    const foldedWithHash =
      inputs.preNeo1099 === true ? [] : [`#${foldedNumber[0]}`, ...foldedNumber.slice(1)];
    if (
      !hasPhrase(words, numberWords) &&
      !hasPhrase(words, withHash) &&
      !hasPhrase(foldedWords, foldedNumber) &&
      !hasPhrase(foldedWords, foldedWithHash)
    ) {
      add(`#${cardNumber}`);
    }
  }

  const players = naming.people.map((p) => p.full);
  // NEO-711 — a father and son fold to one name ("Vladimir Guerrero Jr." reads
  // as "Vladimir Guerrero"), so a phrase matched only through the trims is
  // said only as many times as the title says it: every card name whose folded
  // form holds it needs its own. Short of that, the names left out are the ones
  // the title does not carry as they stand (then the shorter folded forms, then
  // the later name). A phrase the title carries as it stands is said, as before.
  const foldedOf = (value: string) => wordsOf(foldTrims(value));
  const countFolded = (phrase: readonly string[]) => {
    let n = 0;
    for (let i = 0; i + phrase.length <= foldedWords.length; i += 1) {
      if (phrase.every((w, j) => foldedWords[i + j] === w)) n += 1;
    }
    return n;
  };
  const literallyIn = (value: string) => hasPhrase(words, wordsOf(value));
  const shortOfHolders = (name: string, phrase: string) => {
    const form = foldedOf(phrase);
    const holders = players.filter((p) => hasPhrase(foldedOf(p), form));
    if (holders.length < 2) return false;
    const shortfall = holders.length - countFolded(form);
    if (shortfall <= 0) return false;
    const saidFirst = holders
      .map((p, index) => ({ p, index, literal: literallyIn(p), size: foldedOf(p).length }))
      .sort((a, b) => Number(b.literal) - Number(a.literal) || b.size - a.size || a.index - b.index)
      .map((h) => h.p);
    return saidFirst.slice(saidFirst.length - shortfall).includes(name);
  };
  const playerSays = (name: string, phrase: string) =>
    literallyIn(phrase) || (phraseIn(phrase) && !shortOfHolders(name, phrase));
  for (const name of [...players].reverse()) {
    if (playerSays(name, name)) continue;
    const short = naming.people.find((p) => p.full === name)?.short;
    if (short && playerSays(name, short)) add(name.split(/\s+/)[0]);
    else add(name);
  }

  // A repeat is judged on the text itself ("the title says auto"): an
  // operator who removed "Autographs" left the title with no autograph word.
  const repeatOf = (set: ReadonlySet<string>) => says(text, set);
  const said = (word: string) => bare.has(word) || foldedBare.has(bareWord(foldTrims(word)));
  if (inputs.isReprint && !repeatOf(REPRINT_WORDS)) add("Reprint");
  if (inputs.isCaseHit && !phraseIn("case hit")) add("Case Hit");
  const shortPrint = inputs.shortPrint?.trim();
  if (shortPrint && shortPrint !== "None" && !said(shortPrint.toLowerCase())) add(shortPrint);
  if (inputs.isRookie && !repeatOf(ROOKIE_WORDS)) add("RC");
  if (inputs.isRelic && !repeatOf(RELIC_WORDS)) add("RELIC");
  // NEO-693 — a variation's name can come down to "VAR" (step 25) or
  // "Variation" (step 21); the name is then what the title left out. A card
  // with no name says only that it is one, and "VAR" or "Variation" says it.
  // The other chips (ERR, UER ...) are never listed: they close the title and
  // are the first thing it gives up.
  const variation = variationOf(inputs);
  // NEO-904 — the name as the title says it (`titleVariationName`), and with
  // no autograph word of its own when the text already says one.
  const variationName =
    variation.is && oneAutograph
      ? withoutLaterAutographWords(
          titleVariationName(inputs, parts, naming0.subject) ?? "",
          textSaysAutograph,
        ).text || undefined
      : variation.name;
  if (variation.is) {
    if (variationName) {
      if (!alreadySaid(text, variationName) && !alreadySaid(folded, foldTrims(variationName))) {
        add(variationName);
      }
    } else if (!bare.has("var") && !bare.has("variation")) {
      add("Variation");
    }
  }
  const saysAuto = oneAutograph
    ? textSaysAutograph || makerCountsAsAuto(inputs, text, [])
    : repeatOf(autoWordsOf(inputs));
  if (isAutographed(inputs) && !saysAuto) {
    add("AUTO");
  }
  if (inputs.printRun && !present.has(`/${inputs.printRun}`)) add(`/${inputs.printRun}`);
  // NEO-714 (Jason, 2026-12-01: "yes left out") — a print run that is not
  // numbered counts as real information, like part of a team.
  const unnumbered = titleUnnumberedPrintRun(inputs);
  if (unnumbered) {
    const run = unnumberedPrintRunText(unnumbered);
    if (!phraseIn(run)) add(run);
  }
  // NEO-693 (Jason, 2026-11-29: "List them") — the other chips (ERR, UER, EXCH,
  // FY ...) the text does not carry, in stored order. The line is for the
  // operator to read: a decision (the box text, Tidy Up, the cut-short flag)
  // reads the list with `codes: false`, because cutting a code is quiet.
  if (options.codes !== false) {
    // NEO-915 — a chip may hold a space, so it is looked up as a phrase.
    for (const code of titleAttributesOf(inputs)) {
      if (!said(code.toLowerCase()) && !phraseIn(code)) add(code);
    }
  }
  return out;
}

/**
 * NEO-864 — does `tokens` (a title with `piece` possibly taken out) hold the
 * description as the build before the set's last words were said once wrote it,
 * when that differs from today's ("Topps Chrome Update Chrome Update ...")?
 */
function holdsEarlierWording(
  inputs: ListingCardInputs,
  tokens: readonly string[],
  piece: string,
): boolean {
  // NEO-864's rules alone: NEO-1099's own are no sign of that build.
  const earlier = wordsOf(titleDescription({ ...inputs, preNeo864: true }));
  if (earlier.join(" ") === wordsOf(titleDescription(inputs)).join(" ")) return false;
  const text = wordsOf(tokens.join(" "));
  const box = inputs.setShortName?.trim();
  if (box && hasPhrase(text, wordsOf(box))) return false;
  if (hasPhrase(text, earlier)) return true;
  // The piece may be the very word taken out of it: try each run of its words removed.
  const gone = wordsOf(piece);
  for (let at = 0; gone.length > 0 && at + gone.length <= earlier.length; at += 1) {
    if (gone.every((w, i) => earlier[at + i] === w)) {
      if (hasPhrase(text, [...earlier.slice(0, at), ...earlier.slice(at + gone.length)])) return true;
    }
  }
  return false;
}

/**
 * NEO-712 — `text` with one piece `leftOutOfTitle` listed (`item`, as listed)
 * put back where the generator places it. The generator's own full title
 * (`fullTitleState` rendered, nothing cut: the order every step of the cut
 * loop works from) says where: the piece goes just after the nearest word
 * before it in that title that `text` still has, else just before the nearest
 * word after it that `text` still has, else at the end. A word that repeats in
 * the full title is matched by its place among its repeats. Words are compared
 * as `leftOutOfTitle` compares them (case and edge punctuation folded).
 *
 * The piece is written as the full title writes it, not as the list labels
 * it: a variation's pill "Gold" puts back "Variation: Gold", and a second
 * player's whole name comes with the " & " the full title prints before it.
 * Every other pill ("Cincinnati Reds", "#DD-11", "/99", "RC", a first name)
 * is written the same either way. A piece the full title does not print
 * (a team it already says inside the variation) goes in as listed, at the
 * end. Pure: nothing is stored, and the result is the caller's draft to edit
 * and save as any typed title.
 */
export function titleWithPieceBack(inputs: ListingCardInputs, text: string, item: string): string {
  const piece = item.trim();
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (!piece) return tokens.join(" ");
  // NEO-864, NEO-904 (existing text is never rewritten) — a title already
  // holding two or more autograph words, or the set's last words twice, was
  // written before those rules: its pieces go back where the build before
  // them placed them.
  if (inputs.preNeo864 !== true) {
    const people = personWordsOf(inputs);
    if (
      autographWordCount(inputs, text) >= 2 ||
      holdsEarlierWording(inputs, tokens, piece)
    ) {
      return titleWithPieceBack(preNeo864Inputs(inputs), text, item);
    }
  }
  // NEO-904 — a title carries one autograph word: a piece that says one (AUTO,
  // "Autographs") is not put back into text that already says one, whichever
  // form (the line can list both when the text says neither).
  if (inputs.preNeo864 !== true) {
    const people = personWordsOf(inputs);
    if (saysAutograph(piece, people, inputs) && saysAutograph(text, people, inputs)) {
      return tokens.join(" ");
    }
  }
  // The box text stands in for the description exactly when the title carries
  // it (`leftOutOfTitle` reads it the same way).
  const box = inputs.setShortName?.trim();
  const carriesBox =
    !!box &&
    (hasPhrase(wordsOf(text), wordsOf(box)) ||
      hasPhrase(wordsOf(foldTrims(text)), wordsOf(foldTrims(box))));
  const parts = box && carriesBox ? boxDescriptionParts(box, inputs) : builderDescriptionParts(inputs);
  const fullState = fullTitleState(inputs, parts).state;
  // NEO-1099: a title that lost the split season's end is placed against one without it.
  const season = parts.season;
  if (season && !tokens.includes(`${season.year}${season.end}`)) fullState.seasonIn = false;
  const full = renderTitle(fullState).split(/\s+/).filter(Boolean);
  const fullBare = full.map(bareWord);
  const textBare = tokens.map(bareWord);
  // A word with nothing in it but punctuation ("&") is glue: it joins two
  // things the title says, and is no word to place a piece by.
  const isGlue = (word: string | undefined) => word !== undefined && bareWord(word) === "";

  const pieceBare = piece.split(/\s+/).map(bareWord).filter(Boolean);
  // The run of the full title that says the piece, glue between its words
  // included ("Allen & Ginter"): [first word, last word].
  let start = -1;
  let end = -1;
  for (let i = 0; i < fullBare.length && pieceBare.length > 0 && start === -1; i += 1) {
    let at = i;
    let matched = true;
    for (const [n, word] of pieceBare.entries()) {
      while (n > 0 && isGlue(full[at])) at += 1;
      if (fullBare[at] !== word) {
        matched = false;
        break;
      }
      at += 1;
    }
    if (matched) {
      start = i;
      end = at - 1;
    }
  }
  // Words of one segment that the title kept apart ("Score Collection"): the
  // first of them places the piece, and the piece is written as listed.
  let written = piece.split(/\s+/);
  if (start === -1 && pieceBare.length > 0) {
    start = fullBare.indexOf(pieceBare[0]);
    end = start + pieceBare.length - 1;
  } else if (start !== -1) {
    written = full.slice(start, end + 1);
    // A variation's pill names the variation ("Gold"); the full title says
    // "Variation: Gold". Written as the title writes it, the whole token.
    const token = fullState.tail.find((t) => t.kind === "variation" && t.in && t.stage);
    if (
      token?.stage &&
      token.variationName &&
      pieceBare.join(" ") === bareWordsOf(token.variationName).join(" ")
    ) {
      const words = variationTokenText(
        token.variationName,
        token.stage,
        token.unlabelled,
      ).split(/\s+/);
      for (let i = Math.max(0, end - words.length + 1); i <= start; i += 1) {
        if (words.every((w, j) => full[i + j] === w)) {
          start = i;
          end = i + words.length - 1;
          written = words;
          break;
        }
      }
    }
  }
  if (start === -1) return [...tokens, piece].join(" ");

  // Where `fullBare[at]` sits in `text`: its n-th copy there, n being its place
  // among the copies in the full title (the last copy when `text` has fewer).
  const placeInText = (at: number): number => {
    const word = fullBare[at];
    if (!word) return -1;
    const copies = textBare.flatMap((w, i) => (w === word ? [i] : []));
    if (copies.length === 0) return -1;
    const nth = fullBare.slice(0, at).filter((w) => w === word).length;
    return copies[Math.min(nth, copies.length - 1)];
  };
  // The glue the full title prints between the anchor word and the piece
  // (" & " between two players) goes with the piece, unless `text` already
  // has it there. Only when nothing but glue lies between them.
  for (let j = start - 1; j >= 0; j -= 1) {
    const at = placeInText(j);
    if (at === -1) continue;
    const glue = full.slice(j + 1, start);
    if (!glue.every((w) => isGlue(w))) glue.length = 0;
    let cut = at + 1;
    while (glue.length > 0 && tokens[cut] === glue[0]) {
      glue.shift();
      cut += 1;
    }
    return [...tokens.slice(0, cut), ...glue, ...written, ...tokens.slice(cut)].join(" ");
  }
  for (let j = end + 1; j < full.length; j += 1) {
    const at = placeInText(j);
    if (at === -1) continue;
    const glue = full.slice(end + 1, j);
    if (!glue.every((w) => isGlue(w))) glue.length = 0;
    let cut = at;
    while (glue.length > 0 && tokens[cut - 1] === glue[glue.length - 1]) {
      glue.pop();
      cut -= 1;
    }
    return [...tokens.slice(0, cut), ...written, ...glue, ...tokens.slice(cut)].join(" ");
  }
  return [...tokens, ...written].join(" ");
}

/**
 * NEO-665 — does `text` carry every word of `name`, exactly? Case and edge
 * punctuation are folded; a plural "s" is not ("Red" does not say "Reds").
 */
function saysExactly(text: string, name: string): boolean {
  const wanted = bareWordsOf(name);
  if (wanted.length === 0) return false;
  const present = new Set(bareWordsOf(text));
  return wanted.every((w) => present.has(w));
}

/**
 * NEO-535 — does `text` already name `team`, roughly? A title (or the box text
 * it opens with) that says "Dodgers" has told the buyer the team, so "Los
 * Angeles Dodgers" is not "left out" of "2024 Topps Dodgers Japan Edition".
 *
 * Said when the text carries the exact words (`saysExactly`: case and edge
 * punctuation folded, NO plural fold: a parallel "Prismatic Red" does not say
 * the Cincinnati "Reds", NEO-665) of the whole name, or its nickname: the last
 * word of a name of two words or more, once a trailing sport word is set aside
 * ("Oregon Ducks baseball" reads "Ducks"). A one-word team is said only whole.
 * Display only: it decides what "Left out to fit" lists, never what a title
 * carries.
 */
function titleNamesTeam(
  text: string,
  team: string,
  sport: string | undefined,
  nickname?: string,
): boolean {
  if (alreadySaid(text, team) || saysExactly(text, team)) return true;
  const sportWord = sport?.trim().toLowerCase();
  const withoutSport = (name: string): string[] => {
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length > 1 && sportWord && words[words.length - 1].toLowerCase() === sportWord) {
      words.pop();
    }
    return words;
  };
  // NEO-606 — a split team's nickname is its row's own, not the last word of
  // its name: "Red Sox" is said by "Red Sox", and a "Sox" in another team's
  // name does not say it. A one-word nickname is said whole, like a one-word
  // team, and the sport word is set aside as it is for a name.
  if (nickname) {
    return (
      alreadySaid(text, nickname) ||
      saysExactly(text, nickname) ||
      saysExactly(text, withoutSport(nickname).join(" "))
    );
  }
  const words = withoutSport(team);
  if (words.length < team.split(/\s+/).filter(Boolean).length && saysExactly(text, words.join(" "))) {
    return true;
  }
  return words.length > 1 && saysExactly(text, words[words.length - 1]);
}

/**
 * The set label the description opens with: year, maker and set, and the
 * insert's name VERBATIM (the description has room, so nothing is stripped or
 * shortened). Same collapse rules as the title's.
 */
function descriptionSetLabel(inputs: ListingCardInputs): string {
  const setTokens = manufacturerAndSetTokens(inputs);
  const insert = inputs.insertName?.trim();
  let tokens = setTokens;
  if (insert) {
    const joined = setTokens.join(" ");
    const last = setTokens[setTokens.length - 1];
    if (setTokens.length > 0 && startsWithWord(insert, joined)) tokens = [insert];
    else if (last && startsWithWord(insert, last)) tokens = [...setTokens.slice(0, -1), insert];
    else if (!alreadySaid(joined, insert)) {
      // NEO-864 — the set's last words, when they open the insert's name, are said once.
      const said = inputs.preNeo864 === true ? insert : afterSetTail(insert, joined);
      tokens = said ? [...setTokens, said] : setTokens;
    }
  }
  return [inputs.year?.trim(), ...tokens].filter(Boolean).join(" ");
}

/** A line that ends in one full stop, whether or not it already did. */
function withStop(line: string): string {
  return line.endsWith(".") ? line : `${line}.`;
}

/** NEO-773 — the line that opens the Notes block of a description. */
const DESCRIPTION_NOTES_HEADER = "Notes:";

/** NEO-693 — an ERR / UER line: "Error card (ERR): <detail>." or just its label. */
function describedError(label: string, detail: string | undefined): string {
  const text = detail?.trim();
  return text ? withStop(`${label}: ${text}`) : `${label}.`;
}

/**
 * Full prose description: EVERY fact NB knows about the card (NEO-535, Jason
 * Q4), one fact per line. Collector search substring-matches it, so it states
 * both the long forms and the short forms collectors type: "Rookie Card" and
 * `RC`, autograph wording and `AUTO`, `RELIC`, "Serial numbered to N" and
 * `/N`, "Print run: N (not serial numbered)" (NEO-714), `SP`/`SSP`, and
 * `#<cardNumber>` with its "#". Players are named in
 * full and in reading order ("Dwight Gooden", never "Gooden, Dwight").
 *
 * No cap applies: eBay's description field takes ~500k of HTML. Pure and
 * deterministic, so a backfill that reruns it writes nothing the second time.
 * Absent facts are skipped, never rendered as blanks.
 *
 * NEO-528 — the NB names of the people also pictured on the card (its
 * cameos), in stored order, stated on their own line right after the team
 * ("Cameo: Ken Griffey Jr." / "Cameos: A, B."). `extras.cameoNames` when
 * given (`[]` says "no cameo line"), else `inputs.cameoNames`, the ones the
 * title names while it has room.
 *
 * NEO-773 — after the sport, a line for each physical or event fact that is
 * filled in and not at its default (`inputs.describedFeatures`: Signed by,
 * Country of origin, Card size, Material, Card thickness, Language,
 * Event/Tournament, Convention/Event), then the card's Notes (`inputs.notes`)
 * under a "Notes:" line, verbatim and always last.
 */
export function generateListingDescription(
  inputs: ListingCardInputs,
  extras: { cameoNames?: ReadonlyArray<string> } = {},
): string {
  const lines: string[] = [];
  const cardNumber = inputs.cardNumber?.trim();
  const number = cardNumber ? `#${cardNumber}` : "";
  const players = distinctNames(inputs.playerNames);
  const isParallel = isRealParallel(inputs);
  const parallel = isParallel ? inputs.parallelName!.trim() : undefined;
  const variationInfo = variationOf(inputs);
  const variation = variationInfo.name;
  // NEO-189 copies a card's variation into `features.parallelName`; a parallel
  // that IS the variation is stated once, as the variation.
  const parallelIsVariation =
    !!parallel && parallel.toLowerCase() === variation?.toLowerCase();
  const insert = inputs.insertName?.trim();
  // A parallel whose name opens with the insert's whole name ("Anime Red
  // Refractors" under "Anime") already says the insert, so the opening line
  // names it once: the parallel's full name stands where the insert's would.
  // Names that only share leading words ("Gold Refractor" under "Gold
  // Prospects") both stay whole. The Insert and Parallel lines are unchanged.
  const parallelSaysInsert =
    !!parallel && !parallelIsVariation && parallelOpensWithInsert(parallel, insert);
  // NEO-609 (Q6) — with the chain's levels in hand the description names every
  // one of them: the top level in the opening line's set label, the levels
  // below it after it (a level opening with the one above it stands for both,
  // as a parallel does for its insert), and a line per level headed by its
  // variant type's own name. Without them (a dash card, an older caller) the
  // Insert / Parallel lines are exactly what they were.
  const levels = inputs.titleLevels
    ? effectiveLevels(inputs).filter((l) => !l.base)
    : undefined;
  let setLabel: string | null;
  let variant: string;
  if (levels) {
    let labelName = levels[0]?.name;
    const rest: string[] = [];
    for (const level of levels.slice(1)) {
      if (rest.length === 0 && labelName && parallelOpensWithInsert(level.name, labelName)) {
        labelName = level.name;
      } else {
        rest.push(level.name);
      }
    }
    setLabel = descriptionSetLabel({ ...inputs, insertName: labelName }) || null;
    variant = rest.map((name) => ` ${name}`).join("");
  } else {
    setLabel =
      (parallelSaysInsert
        ? descriptionSetLabel({ ...inputs, insertName: parallel })
        : descriptionSetLabel(inputs)) || null;
    variant = parallel && !parallelIsVariation && !parallelSaysInsert ? ` ${parallel}` : "";
  }

  const who = players.join(" & ");
  const numbered = number ? ` ${number}` : "";
  if (setLabel && who) {
    lines.push(`${setLabel}${variant} card of ${who}${number ? `, ${number}` : ""}.`);
  } else if (setLabel) {
    lines.push(`${setLabel}${variant} card${numbered}.`);
  } else if (who) {
    lines.push(`Card${numbered} of ${who}.`);
  } else {
    lines.push(`Card${numbered}.`);
  }

  if (levels) {
    for (const level of levels) {
      if (level.typeName && !isBaseWord(level.typeName)) {
        lines.push(`${typeNameAsSaid(level.typeName)}: ${level.name}.`);
      }
    }
  } else {
    if (insert) lines.push(`Insert: ${insert}.`);
    if (parallel && !parallelIsVariation) lines.push(`Parallel: ${parallel}.`);
  }
  // NEO-693 (Jason, 2026-11-29): "Variation: Sliding." or, with no name known,
  // "Variation.".
  if (variationInfo.is) lines.push(withStop(variation ? `Variation: ${variation}` : "Variation"));
  if (inputs.printRun) {
    lines.push(`Serial numbered to ${inputs.printRun} (/${inputs.printRun}).`);
  }
  // NEO-714 (Jason, 2026-12-01): a print run that is never /N, said as such.
  if (inputs.unnumberedPrintRun) {
    const run = inputs.unnumberedPrintRun;
    lines.push(`Print run: ${run.toLocaleString("en-US")} (not serial numbered).`);
  }
  if (isAutographed(inputs)) {
    const format = autographFormat(inputs);
    lines.push(format ? `Autographed (AUTO), ${format}.` : "Autographed (AUTO).");
  }
  if (inputs.isRelic) lines.push("Includes a memorabilia relic piece (RELIC).");
  if (inputs.isRookie) {
    lines.push("Rookie Card (RC).");
    // NEO-915 (Jason: "If a tag has a name then it is printed in the
    // description"): a tag whose chip is RC is the rookie trait, so it is not
    // among the other chips; a name it has is its line, like any named tag's.
    for (const entry of rookieTagNames(inputs)) {
      lines.push(namedTagDescriptionLine(entry.name, entry.token.toUpperCase()));
    }
  }
  if (inputs.shortPrint && inputs.shortPrint !== "None") {
    const label = inputs.shortPrint === "SSP" ? "Super Short Print" : "Short Print";
    lines.push(`${label} (${inputs.shortPrint}).`);
  }
  if (inputs.isCaseHit) lines.push("Case Hit Card.");
  if (inputs.isReprint) lines.push("Reprint Card.");
  if (inputs.isProspect) lines.push("Prospect Card.");
  // NEO-693 (Jason, Q2): every other chip is an attribute with a line of its
  // own. ERR and UER carry their detail (`cardError`) on the first of the two.
  const others = otherAttributesOf(inputs);
  const errorToken = others.find((t) => ERROR_TOKENS.has(t.toUpperCase()));
  for (const token of others) {
    const upper = token.toUpperCase();
    if (token === errorToken && upper === "ERR") {
      lines.push(describedError("Error card (ERR)", inputs.cardError));
    } else if (token === errorToken && upper === "UER") {
      lines.push(describedError("Uncorrected error (UER)", inputs.cardError));
    } else if (upper === "ERR") {
      lines.push("Error card (ERR).");
    } else if (upper === "UER") {
      lines.push("Uncorrected error (UER).");
    } else if (upper === "EXCH") {
      lines.push("Exchange card (EXCH).");
    } else if (upper === "FY") {
      lines.push("First Year (FY).");
    } else if (inputs.preNeo743 === true) {
      // NEO-743 — as it was built before the card-type chips and the vocabulary.
      lines.push(`Attribute: ${token}.`);
    } else {
      // NEO-743 / NEO-915 — a tag the vocabulary defines: one with a name says
      // "Name (TOKEN).", one with a chip alone (its words are the title's) or
      // with neither (left out) says nothing. A code chip is never in the
      // vocabulary, so this is asked only of the chips the code table does not
      // name.
      const meaning = tagMeaningOf(inputs.attributeTags, token);
      if (meaning?.name !== undefined) {
        lines.push(namedTagDescriptionLine(meaning.name, token.toUpperCase()));
        continue;
      }
      if (meaning !== undefined) continue;
      // An unknown chip: the long form the code table gives it, else as stored.
      const long = attributeLongForm(token);
      lines.push(long ? `${long} (${attributeShownText(token)}).` : `Attribute: ${token}.`);
    }
  }
  const teamNames = (inputs.teamNames ?? []).map((t) => t.trim()).filter(Boolean);
  if (teamNames.length > 0) lines.push(`Team: ${teamNames.join(", ")}.`);
  // NEO-528: who else is pictured, named in full like the teams. A name that
  // already ends in a full stop ("Ken Griffey Jr.") does not get a second one.
  const cameoNames = (extras.cameoNames ?? inputs.cameoNames ?? [])
    .map((n) => n.trim())
    .filter(Boolean);
  if (cameoNames.length > 0) {
    const label = cameoNames.length === 1 ? "Cameo" : "Cameos";
    const list = cameoNames.join(", ");
    lines.push(list.endsWith(".") ? `${label}: ${list}` : `${label}: ${list}.`);
  }
  const sport = inputs.sport?.trim();
  if (sport) lines.push(`Sport: ${sport}.`);
  // NEO-773 (Jason, 2026-12-09: "any feature that is filled in/turned on and
  // not the default value"): the physical and event facts, in the order the
  // features list shows them.
  const described = inputs.describedFeatures;
  if (described) {
    if (described.signedBy) lines.push(withStop(`Signed by: ${described.signedBy}`));
    if (described.countryOfOrigin) {
      lines.push(withStop(`Country of origin: ${described.countryOfOrigin}`));
    }
    if (described.cardSize) lines.push(withStop(`Card size: ${described.cardSize}`));
    if (described.cardMaterial) lines.push(withStop(`Material: ${described.cardMaterial}`));
    if (described.cardThicknessPt !== undefined) {
      lines.push(`Card thickness: ${described.cardThicknessPt}pt.`);
    }
    if (described.language) lines.push(withStop(`Language: ${described.language}`));
    if (described.eventTournament) {
      lines.push(withStop(`Event/Tournament: ${described.eventTournament}`));
    }
    if (described.conventionEvent) {
      lines.push(withStop(`Convention/Event: ${described.conventionEvent}`));
    }
  }
  // NEO-773 — the card's Notes, always last, verbatim: its own line breaks and
  // no full stop added.
  if (inputs.notes && inputs.notes.trim()) lines.push(DESCRIPTION_NOTES_HEADER, inputs.notes);
  return lines.join("\n");
}


/**
 * The lines `generateListingDescription` writes after its opening line, one
 * shape per fact. Kept beside the generator so the two change together; a
 * test runs the generator's own output back through
 * `readsAsGeneratedDescription`.
 */
const DESCRIPTION_FACT_LINES: readonly RegExp[] = [
  /^Insert: .+\.$/,
  /^Parallel: .+\.$/,
  // NEO-609 (Q6) — a level's line is headed by its variant type's own name,
  // whatever that is: "Proof: Animated Autographs Pre-Production Proofs Lazer Red."
  /^[^:\n]{1,60}: .+\.$/,
  /^Variation: .+$/,
  // NEO-693 — a variation with no name known.
  /^Variation\.$/,
  /^Serial numbered to \d+ \(\/\d+\)\.$/,
  // NEO-714 — a print run that is not serial numbered.
  // The earlier "Print run: 25812 (PR 25812), not serial numbered." form stays
  // recognised: a stored line from before the wording changed is still generated.
  /^Print run: \d+ \(PR \d+\), not serial numbered\.$/,
  /^Print run: \d{1,3}(?:,\d{3})* \(not serial numbered\)\.$/,
  /^Autographed \(AUTO\), .+\.$/,
  // NEO-693 — AU with no format known.
  /^Autographed \(AUTO\)\.$/,
  /^Includes a memorabilia relic piece \(RELIC\)\.$/,
  /^Rookie Card \(RC\)\.$/,
  /^(?:Super )?Short Print \(.+\)\.$/,
  // NEO-693 — the trait chips that have a line of their own, and the other
  // chips (ERR / UER with or without their detail, EXCH, FY, anything else).
  /^(?:Case Hit|Reprint|Prospect) Card\.$/,
  /^Error card \(ERR\)(?:: .+|\.)$/,
  /^Uncorrected error \(UER\)(?:: .+|\.)$/,
  /^Exchange card \(EXCH\)\.$/,
  /^First Year \(FY\)\.$/,
  /^Attribute: .+\.$/,
  // NEO-743 / NEO-915 — a named tag's line, "Name (TOKEN).": a name without
  // brackets (1-40, the store refuses brackets), one space, the token in
  // brackets (1-32, never a lower-case letter: a generated token is
  // upper-cased, and at least one A-Z, so an operator's "(see photos)" or
  // "(60/40)" is not taken for one). The card-type chips are such lines too
  // ("Team Card (TC).", "First Card (1st)."); "1st" is the one token that
  // prints in lower case, so "(1st)" is allowed after any name. Anchored and
  // bounded, so the match never backtracks far.
  /^[^()\n]{1,40} \((?:1st|(?=[^A-Z()\n]*[A-Z])[^a-z()\n]{1,32})\)\.$/,
  /^Team: .+\.$/,
  // NEO-528 — the cameo line (no second full stop after "Jr.").
  /^Cameos?: .+$/,
  /^Sport: .+\.$/,
  // NEO-773 — the physical and event lines ("Card thickness: 35pt.", "Signed
  // by: X.", "Card size: Mini.") are "Label: value." and use the generic shape
  // above.
];

/** The opening line: "<set> card of <players>, #<n>." and its shorter forms. */
const DESCRIPTION_OPENING_LINE = /^(?:.+ card|Card)(?:\.| #.+\.| of .+\.)$/;

/**
 * NEO-535 — does `text` read as `generateListingDescription`'s own output (for
 * SOME set of facts, not necessarily the card's current ones)? Its opening
 * line, then only lines of the generator's fact shapes, no blank lines.
 *
 * What the card detail panel's Regenerate goes on: it rebuilds a description
 * that reads as the builder's (one written from older facts, a player renamed
 * since, say) and leaves one an operator wrote alone. The NB-owned write paths
 * use the stricter test instead (`cardDescriptionRefresh`): the stored text
 * must equal what the builder made from the card's facts before the change.
 *
 * NEO-773 (security) — the Notes block is the card's own text, so a block that
 * is not the card's current notes is an operator's: pass `cardNotes` (the
 * card's `notes`, or "" for none) and a Notes block reads as generated only
 * when it equals them, trimmed. "2023 Topps card of Mike Trout, #1.\nNotes:\n
 * Great condition, see photos." is a hand-written description, not the
 * builder's. Left out, the block is not checked (shape-only callers).
 */
export function readsAsGeneratedDescription(text: string, cardNotes?: string): boolean {
  // Longer than any description a door accepts: not the builder's, and the
  // regexes below never run over unbounded text.
  if (text.length > LISTING_DESCRIPTION_MAX) return false;
  const lines = text.trim().split("\n");
  if (lines.length === 0 || !DESCRIPTION_OPENING_LINE.test(lines[0])) return false;
  // NEO-773 — the Notes block ends the description: the line that is exactly
  // "Notes:" and whatever follows it, which is the card's own text and has no
  // shape to check. A "Notes:" with nothing after it is not the builder's.
  const notesAt = lines.indexOf(DESCRIPTION_NOTES_HEADER);
  const facts = notesAt === -1 ? lines.slice(1) : lines.slice(1, notesAt);
  if (notesAt !== -1 && lines.slice(notesAt + 1).every((line) => line.trim() === "")) {
    return false;
  }
  if (
    notesAt !== -1 &&
    cardNotes !== undefined &&
    lines.slice(notesAt + 1).join("\n").trim() !== cardNotes.trim()
  ) {
    return false;
  }
  return facts.every((line) => DESCRIPTION_FACT_LINES.some((shape) => shape.test(line)));
}
