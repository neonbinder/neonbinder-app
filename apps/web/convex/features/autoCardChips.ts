/**
 * NEO-923 — the chips NB puts on a card by itself from what the card IS:
 * TC for a team card, STAD for a stadium card.
 *
 * Jason, 2026-12-21: "yes lets automate what we can there and update the old
 * cards with the automation. If there is a good way to automate Mascot with the
 * MAS tag lets do that too and Stadiums typically have a tag too". His answers:
 *
 *  - TC: a card with no player whose name is its team's name, and the
 *    near-misses: "Team <place>" (Team Italy), a short form of the team's name
 *    ("Hawks" on Fukuoka SoftBank Hawks) and "Team Photo" / "Staff Photo".
 *  - STAD: a name with Stadium, Ballpark, Estadio, Coliseum or Arena in it, or
 *    ending in Park or Field; only a card with no linked player AND no pending
 *    player name.
 *
 * Pure leaf (no ctx, browser-safe). The rule reads the card's own fields only
 * (product invariant 9): it keeps no answer. It is ADD-ONLY by construction: it
 * names chips to add, and no caller ever removes one (a TC may have been set by
 * an operator, and nothing records where a chip came from).
 *
 * `isTeamCardShape` (`deriveCardFeatures.ts`) stays what it was, the matching
 * key of `linkableOf`; a new card's TC is that shape OR this rule's TC.
 */
import {
  takeNameTags,
  type NameTagSet,
} from "../../lib/cards/staff-code-tokens";
import { entityNameTokens } from "../../lib/entities/normalize-name";

export type AutoChip = "TC" | "STAD";

/** A team as the rule reads it: its name, place and the other names it answers to. */
export type TeamForms = {
  name: string;
  location?: string;
  aliases?: ReadonlyArray<string>;
};

/** Words that make a name a stadium wherever they stand. */
const STADIUM_WORDS: ReadonlySet<string> = new Set([
  "stadium",
  "ballpark",
  "estadio",
  "coliseum",
  "arena",
]);
/** Words that make a name a stadium when they end it. */
const STADIUM_LAST_WORDS: ReadonlySet<string> = new Set(["park", "field"]);

/** Names that are a team card with no team named in them. */
export const TEAM_PHOTO_KEYS: ReadonlySet<string> = new Set(["team photo", "staff photo"]);

/** The folded, ordered key of a name ("" when nothing is left of it). */
function keyOf(raw: string | undefined): string {
  return raw === undefined ? "" : entityNameTokens(raw).join(" ");
}

/** Every name a team answers to, as keys: name, location + name, each alias. */
function formKeysOf(team: TeamForms): Set<string> {
  const out = new Set<string>();
  const add = (raw: string | undefined) => {
    const key = keyOf(raw);
    if (key) out.add(key);
  };
  add(team.name);
  if (team.location?.trim()) add(`${team.location} ${team.name}`);
  for (const alias of team.aliases ?? []) add(alias);
  return out;
}

/**
 * The name the rule reads for a SAVED card: the card's name with its tags
 * taken off (`takeNameTags`, NEO-1109; `typed`, because an operator may have
 * written it: "BC Place Stadium" stays), so "Hawks Field STAD" ends in Field.
 * `nameTags` is the tags in force plus whatever the caller adds. The stored name
 * is never changed; `codes` are the chips the name holds.
 */
export function ruleNameOf(
  cardName: string,
  nameTags: NameTagSet,
): { name: string; codes: string[] } {
  return takeNameTags(cardName, nameTags, { typed: true });
}

/** Do these folded name tokens read as a stadium? */
function isStadiumName(tokens: ReadonlyArray<string>): boolean {
  if (tokens.length === 0) return false;
  if (tokens.some((token) => STADIUM_WORDS.has(token))) return true;
  return STADIUM_LAST_WORDS.has(tokens[tokens.length - 1]);
}

/** Does this name read as a stadium (the STAD test on its own, for a caller that only needs to know the chip may come)? */
export function hasStadiumWords(cardName: string): boolean {
  return isStadiumName(entityNameTokens(cardName));
}

/** Does the name read as one of the team's? Exact, "Team <place>", photo, or a short form. */
function isTeamName(nameKey: string, teams: ReadonlyArray<TeamForms>): boolean {
  if (TEAM_PHOTO_KEYS.has(nameKey)) return true;
  for (const team of teams) {
    const forms = formKeysOf(team);
    if (forms.has(nameKey)) return true;
    if (nameKey.startsWith("team ")) {
      const rest = nameKey.slice("team ".length);
      if (rest === keyOf(team.location) || forms.has(rest)) return true;
    }
    // A short form: the name is the whole trailing words of one of the team's names.
    for (const form of forms) {
      if (form.endsWith(` ${nameKey}`)) return true;
    }
  }
  return false;
}

/**
 * The chips the card gets by itself. Empty when a linked player is on the card,
 * and empty when the sources still dispute the players (NEO-915: the disputed
 * field holds nothing, but the sources name someone, so the card is not a team
 * card; product invariant 8).
 *
 *  - TC: a team on the card (linked, or a pending name passed as `{ name }`),
 *    and the name reads as that team (see `isTeamName`). A pending player name
 *    is allowed only when it is itself one of a team's names (the team parsed
 *    as a player).
 *  - STAD: no pending player name, and the name reads as a stadium.
 */
export function autoCardChips(args: {
  cardName: string;
  linkedPlayerCount: number;
  pendingPlayerNames?: ReadonlyArray<string>;
  teams: ReadonlyArray<TeamForms>;
  playersInDispute?: boolean;
  /**
   * The tags a name's end may hold. Given by a caller reading a SAVED card whose
   * name may still end in its source's codes ("Hawks Field STAD"): the STAD test
   * then reads the name without that run (`ruleNameOf`). TC always reads the
   * name as stored: "Amarillo Sod Poodles CL" is a checklist card, not a team
   * card.
   */
  nameTags?: NameTagSet;
}): AutoChip[] {
  if (args.playersInDispute || args.linkedPlayerCount > 0) return [];
  const tokens = entityNameTokens(args.cardName);
  if (tokens.length === 0) return [];
  const nameKey = tokens.join(" ");
  const pending = (args.pendingPlayerNames ?? []).filter((name) => keyOf(name) !== "");
  const out: AutoChip[] = [];
  if (args.teams.length > 0 && isTeamName(nameKey, args.teams)) {
    const pendingAreTeamNames = pending.every((name) => {
      const key = keyOf(name);
      return args.teams.some((team) => formKeysOf(team).has(key));
    });
    if (pendingAreTeamNames) out.push("TC");
  }
  if (pending.length === 0) {
    const stadiumTokens = args.nameTags
      ? entityNameTokens(ruleNameOf(args.cardName, args.nameTags).name)
      : tokens;
    if (isStadiumName(stadiumTokens)) out.push("STAD");
  }
  return out;
}
