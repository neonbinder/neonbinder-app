import type { Id } from "../../convex/_generated/dataModel";
import { normalizeEntityName } from "../../convex/lib/entityNearMatch";
import { listingNamesAPlayer } from "../../convex/lib/cardPlayerDefaults";
import { teamFullName, teamSplitOf } from "../../lib/teams/team-name";
// Browser-safe: pure feature derivations only, the same ones the insert runs.
import {
  assessNewCardListing,
  checkShortNameAnswer,
  leftOutOfTitle,
  LISTING_TITLE_KEPT_MAX,
  setDescriptionForTitles,
  type TitleAttentionItem,
  type TitleContext,
} from "../../convex/features/listingInputs";
// Browser-safe too: the one rule that says a card is born with TC.
import { isTeamCardShape } from "../../convex/features/deriveCardFeatures";
// NEO-923 — and the one rule for the chips a card's NAME earns (TC, STAD), with
// the one reading of a conflict the commit stores as a disagreement.
import { autoCardChips, type TeamForms } from "../../convex/features/autoCardChips";
import { buildDisagreements } from "../../convex/features/sourceDisagreements";
import {
  titleDescription,
  type ListingCardInputs,
  type ListingTeamSplit,
} from "../../convex/features/generateListing";
import {
  ASPECT_VALUE_MAX,
  LISTING_TITLE_MAX,
} from "../../convex/features/listingLimits";
import { MAX_CARD_PLAYERS, MAX_CARD_TEAMS } from "../../convex/features/cardAttention";
import type { TeamAnswer } from "./teams-on-cards";

/**
 * NEO-335 — the wizard's "Card titles" step: which NEW cards will be born with
 * a title the attention walker would flag, what each title will say, and what
 * the operator answered.
 *
 * Pure: no Convex, no hooks. `CardTitlesStep` draws what this decides.
 *
 * ## Same rules as after save, by construction
 *
 * A card is on the step exactly when the row it is about to become would carry
 * `titleOverLimit` (NEO-535: the builder stopped over the cap rather than cut
 * description words), `titleTruncated` (it lost a first name, or its title
 * came from the set's box text) or `aspectValueOverLimit`: `assessNewCardListing`
 * (convex/features/listingInputs.ts) runs the insert's own feature merge and
 * title generator, and `titleAttentionItems` is the function
 * `deriveCardAttention` calls on a stored row. What this module adds is only
 * what the browser knows that the server does not yet: the names the
 * operator decided in the wizard, and their team answers.
 *
 * ## New rows only
 *
 * A card that re-syncs a stored row keeps that row's title (NB content the
 * operator may already have edited), so it is never asked about here.
 *
 * ## Names: a data claim, never a guess
 *
 * A printed name is in the title only when it will be ON the card: it
 * resolved before the wizard (`titleContext`), or the operator created or
 * linked it in the wizard. A name that did neither — skipped, or ruled out on
 * an earlier sync — is not on the card and not in its title. The printed
 * spelling is never used as a stand-in for a canonical name it did not
 * resolve to.
 */

/** The preview-card fields this module reads (a structural subset of `FetchPreview`'s cards). */
export interface PreviewCardForTitles {
  cardNumber: string;
  cardName: string;
  team?: string;
  teams?: string[];
  players?: string[];
  /**
   * NEO-574 — a printed name the operator pointed at a different existing
   * player in the career step. The commit titles that card with the picked
   * player's own name, so this does too (`TitleNameSources.playerNameById`).
   */
  playerIdByName?: ReadonlyArray<{ name: string; playerId: string }>;
  /**
   * NEO-591 — a printed name the operator gave a NEW player in the career
   * step. The commit titles the card with that player's name, which is on the
   * wizard side (`TitleNameSources.newPlayerNameByRef`), not on the card.
   */
  newPlayerByName?: ReadonlyArray<{ name: string; ref: string }>;
  attributes?: string[];
  /**
   * The typed flags a card NOT YET SAVED may arrive with. The server folds each
   * into the chip the card is born with (`bornCardAttributes`: RC, RELIC,
   * PROSPECT, MGR, VAR), so the title shown here is the one written at insert
   * (NEO-693).
   */
  isRookie?: boolean;
  isRelic?: boolean;
  isProspect?: boolean;
  isManager?: boolean;
  /** NEO-743 — the checklist's card-type chips, folded into the chips the card is born with. */
  claimedChips?: string[];
  isVariation?: boolean;
  /**
   * NEO-923 — the two sources' (or the checklist's) disagreement about the
   * players, unsettled. The commit stores it on the new row, and a card whose
   * players are in dispute is born with no chip from its name
   * (`autoCardChips`), so the preview reads it the same way.
   */
  playersConflict?: { bsc: string[]; sportlots: string[] };
  checklistConflict?: {
    players?: { marketplace: string[]; checklist: string[] };
    teams?: { marketplace: string[]; checklist: string[] };
  };
  printRun?: number;
  /** NEO-714 — a print run that is not serial numbered (never `/N`). */
  unnumberedPrintRun?: number;
  autographType?: string;
  cardVariation?: string;
}

/**
 * The operator's own edits on the step, positionally aligned with the preview
 * cards (undefined = untouched). RAW drafts, as typed: what reaches the commit
 * is decided by `titleAnswersForCommit`, which is where a blank or over-long
 * draft stops counting.
 */
export type TitleAnswer = {
  /** Their own title. */
  listingTitle?: string;
  /** Their trimmed variation, shared by every card printing the same one. */
  cardVariation?: string;
};

/** What one card's answer puts on its preview card for `commitCardChecklist`. */
export type TitleCommitFields = {
  listingTitle?: string;
  /**
   * The generated title the step showed and the operator kept. The server
   * regenerates the title and skips the cut-short flag only when it comes
   * out as exactly this text.
   */
  listingTitleKept?: string;
  cardVariation?: string;
  cardVariationAnswered?: true;
};

/** The subset of an `entityReviewQueue.getBatch` row this module reads. */
export interface TitleReviewRow {
  kind: "player" | "team" | "league";
  name: string;
  enrichment?: {
    existingCandidates?: Array<{ playerId: string; name: string }>;
  } | null;
  decision?:
    | { action: "create"; create?: { location?: string; name: string } }
    | { action: "link"; linkedPlayerId?: string; linkedTeamId?: string }
    | { action: "skip" }
    | null;
}

/** Where the names the operator decided in the wizard come from. All optional. */
export interface TitleNameSources {
  /** The review batch, every row decided. Absent = no wizard names (teams/titles only). */
  rows?: readonly TitleReviewRow[];
  /** Linked team id → full name, for a team the operator linked in the Names phase. */
  linkedTeamNameById?: ReadonlyMap<string, string>;
  /** Team id → full name, for the ids in a card's team answer (`teamIdNamesFromGroups`). */
  teamNameById?: ReadonlyMap<string, string>;
  /** NEO-574 — Player id → name, for the players a career-step relink picked. */
  playerNameById?: ReadonlyMap<string, string>;
  /** NEO-591 — Ref → name, for the players the career step creates (as typed, cleaned). */
  newPlayerNameByRef?: ReadonlyMap<string, string>;
  /**
   * NEO-606 — the Location / Name of the teams in the two maps above (and any
   * the operator picked), so a title can give a team's location up before the
   * team, as the commit's will. Matched to a card's team by whole name.
   */
  teamSplits?: readonly ListingTeamSplit[];
}

const norm = (raw: string): string => normalizeEntityName(raw.trim());

interface NameIndex {
  player: (printed: string) => string | null;
  playerById: (id: string) => string | null;
  newPlayerByRef: (ref: string) => string | null;
  team: (printed: string) => string | null;
  /**
   * NEO-923 — a printed name nobody answered: its review row has no decision
   * yet, so the commit keeps it as a pending name (an answered one, skipped
   * included, is not pending; `unreviewedPlayerNames`).
   */
  playerPending: (printed: string) => boolean;
  teamPending: (printed: string) => boolean;
  /** NEO-923 — a team's names as the chip rule reads them, by its full name. */
  formsOfTeam: (fullName: string) => TeamForms;
  teamById: (id: string) => string | null;
  /**
   * NEO-606 — every Location / Name the title could use: the server context's,
   * the wizard sources', and those of teams the operator created in the Names
   * phase. A card's team finds its split by whole name (`teamSplits` on the
   * generator's inputs), so the list needs no per-card filtering.
   */
  splits: ListingTeamSplit[];
}

function nameIndex(context: TitleContext, sources: TitleNameSources | undefined): NameIndex {
  const ctxPlayers = new Map(context.players.map((p) => [p.printed, p.name]));
  const ctxTeams = new Map(context.teams.map((t) => [t.printed, t.name]));
  const playerRows = new Map<string, TitleReviewRow>();
  const teamRows = new Map<string, TitleReviewRow>();
  for (const row of sources?.rows ?? []) {
    const key = norm(row.name);
    if (!key) continue;
    const target = row.kind === "player" ? playerRows : row.kind === "team" ? teamRows : null;
    if (target && !target.has(key)) target.set(key, row);
  }
  const splits: ListingTeamSplit[] = [...(context.teamSplits ?? []), ...(sources?.teamSplits ?? [])];
  for (const row of teamRows.values()) {
    const created = row.decision?.action === "create" ? row.decision.create : undefined;
    const split = created ? teamSplitOf(created) : undefined;
    if (split) splits.push(split);
  }
  // NEO-923 — a team's Name / Location / aliases by its full name: the server's
  // rows first (they carry the aliases), then the splits the title already has,
  // else the full name alone.
  const formsByName = new Map<string, TeamForms>();
  for (const split of splits) {
    const key = norm(teamFullName(split));
    if (!formsByName.has(key)) formsByName.set(key, { name: split.name, location: split.location });
  }
  for (const forms of context.teamForms ?? []) formsByName.set(norm(teamFullName(forms)), forms);
  return {
    splits,
    playerPending(raw) {
      const row = playerRows.get(norm(raw.trim()));
      return !!row && !row.decision;
    },
    teamPending(raw) {
      const row = teamRows.get(norm(raw.trim()));
      return !!row && !row.decision;
    },
    formsOfTeam(fullName) {
      return formsByName.get(norm(fullName)) ?? { name: fullName };
    },
    player(raw) {
      const printed = raw.trim();
      if (!printed) return null;
      const row = playerRows.get(norm(printed));
      if (row) {
        const d = row.decision;
        if (d?.action === "create") return row.name.trim();
        if (d?.action === "link") {
          const candidate = row.enrichment?.existingCandidates?.find(
            (c) => c.playerId === d.linkedPlayerId,
          );
          return candidate?.name ?? ctxPlayers.get(printed) ?? row.name.trim();
        }
        return null; // skipped or undecided: not on the card
      }
      return ctxPlayers.get(printed) ?? null;
    },
    team(raw) {
      const printed = raw.trim();
      if (!printed) return null;
      const row = teamRows.get(norm(printed));
      if (row) {
        const d = row.decision;
        if (d?.action === "create") return d.create ? teamFullName(d.create) : null;
        if (d?.action === "link") {
          return (
            (d.linkedTeamId && sources?.linkedTeamNameById?.get(d.linkedTeamId)) ||
            ctxTeams.get(printed) ||
            row.name.trim()
          );
        }
        return null;
      }
      return ctxTeams.get(printed) ?? null;
    },
    teamById(id) {
      return sources?.teamNameById?.get(id) ?? null;
    },
    playerById(id) {
      return sources?.playerNameById?.get(id) ?? null;
    },
    newPlayerByRef(ref) {
      return sources?.newPlayerNameByRef?.get(ref) ?? null;
    },
  };
}

/** Are the card's players still in dispute between its sources (what the commit stores as `sourceDisagreements`)? */
function playersDisputed(card: PreviewCardForTitles): boolean {
  if (!card.playersConflict && !card.checklistConflict?.players) return false;
  try {
    return buildDisagreements(
      {
        cardNumber: card.cardNumber,
        playersConflict: card.playersConflict,
        checklistConflict: card.checklistConflict,
      },
      [],
    ).some((entry) => entry.field === "players");
  } catch {
    // Over the bounds the commit refuses: it names the card then, not here.
    return true;
  }
}

function printedTeams(card: PreviewCardForTitles): string[] {
  const named = (card.teams ?? []).map((t) => t.trim()).filter(Boolean);
  if (named.length === 0 && card.team?.trim()) named.push(card.team.trim());
  return named;
}

/**
 * The canonical names the card will carry, in the order the commit writes
 * them: the team answer's picks first, then its (or the card's printed) team
 * strings, capped; with no team at all, the set-level team (NEO-277).
 */
function cardNames(
  card: PreviewCardForTitles,
  teamAnswer: TeamAnswer | undefined,
  index: NameIndex,
  context: TitleContext,
): {
  playerNames: string[];
  /** NEO-742 — the raw names the commit stores as `playerLinks[].nameOnCard`. */
  printedPlayerNames: string[];
  teamNames: string[];
  teamSplits: ListingTeamSplit[];
  cameoNames: string[];
  /** NEO-923 — the printed names still waiting for an answer, and the card's teams as the chip rule reads them. */
  pendingPlayerNames: string[];
  teamForms: TeamForms[];
} {
  let playerNames: string[] = [];
  const printedPlayerNames: string[] = [];
  const pendingPlayerNames: string[] = [];
  for (const p of card.players ?? []) {
    // NEO-574 — a name the operator relinked to another player is that
    // player's, as the commit writes it. A relinked player whose name has not
    // arrived yet falls back to the printed name's own reading.
    const relinked = card.playerIdByName?.find((r) => norm(r.name) === norm(p));
    // NEO-591 — and a name given to a NEW player is that player's, as typed.
    const created = card.newPlayerByName?.find((r) => norm(r.name) === norm(p));
    const name =
      (created && index.newPlayerByRef(created.ref)) ||
      (relinked && index.playerById(relinked.playerId)) ||
      index.player(p);
    if (name) {
      playerNames.push(name);
      // The commit keeps the card's own string, trimmed, beside the linked id
      // (`nameOnCard = p.trim()`), a name per player it resolved.
      printedPlayerNames.push(p.trim());
    } else if (p.trim() && index.playerPending(p)) {
      pendingPlayerNames.push(p.trim());
    }
  }
  // NEO-528 — a new card whose listing names nobody is born with the row's
  // "Player on every card", and its title names them, as the commit's will.
  // A card that prints any name (even one ruled "not a person", or still
  // waiting for review) is left blank by the commit, so its title names
  // nobody (`listingNamesAPlayer`, the commit's own test; Jason, 2026-11-15).
  // The name is the server's, never written onto the card here.
  if (playerNames.length === 0 && !listingNamesAPlayer(card.players)) {
    playerNames = [...(context.setPlayerNames ?? [])];
  }
  const fromIds = (teamAnswer?.teamIds ?? [])
    .map((id) => index.teamById(id))
    .filter((n): n is string => !!n);
  const strings = teamAnswer?.teams?.length ? teamAnswer.teams : printedTeams(card);
  const fromStrings = strings.map((t) => index.team(t)).filter((n): n is string => !!n);
  // NEO-923 — a printed team nobody answered is a pending team name on the row.
  const pendingTeamNames = strings
    .filter((t) => t.trim() && !index.team(t) && index.teamPending(t))
    .map((t) => t.trim());
  let teamNames = [...fromIds, ...fromStrings];
  if (fromIds.length > 0 || teamAnswer?.teams?.length) {
    teamNames = Array.from(new Set(teamNames)).slice(0, MAX_CARD_TEAMS);
  }
  if (teamNames.length === 0) teamNames = [...context.setTeamNames];
  // NEO-528 + NEO-535 — the row's default cameos go on every new card, never
  // as one of its own players (the commit's `planDefaultCameos`), so its
  // title names them while it has room, as the insert's will.
  const own = new Set(playerNames.map((n) => normalizeEntityName(n)));
  const cameoNames = (context.setCameoNames ?? [])
    .filter((n) => !own.has(normalizeEntityName(n)))
    .slice(0, MAX_CARD_PLAYERS);
  const teamForms: TeamForms[] = [
    ...teamNames.map((name) => index.formsOfTeam(name)),
    ...pendingTeamNames.map((name) => ({ name })),
  ];
  return {
    playerNames,
    printedPlayerNames,
    teamNames,
    teamSplits: index.splits,
    cameoNames,
    pendingPlayerNames,
    teamForms,
  };
}

/** The variation the card will be saved with: a valid trimmed answer, else its own. */
export function effectiveVariation(
  card: PreviewCardForTitles,
  answer: TitleAnswer | undefined,
): string | undefined {
  const valid = validVariationAnswer(card, answer);
  return valid ?? card.cardVariation;
}

/** A variation answer that counts: changed, not blank, within the aspect cap. */
function validVariationAnswer(
  card: PreviewCardForTitles,
  answer: TitleAnswer | undefined,
): string | undefined {
  const draft = answer?.cardVariation?.trim();
  if (!draft || draft.length > ASPECT_VALUE_MAX) return undefined;
  if (draft === card.cardVariation?.trim()) return undefined;
  return draft;
}

/** One card, assessed the way the insert will assess it. */
export interface CardTitleAssessment {
  index: number;
  cardNumber: string;
  cardName: string;
  /**
   * The generated title, built with the box draft when there is one — what
   * "keep it" keeps. Over the cap when the builder stopped (NEO-535: it never
   * cuts description words to force a fit).
   */
  title: string;
  /** `title` is at most `LISTING_TITLE_MAX`. */
  fits: boolean;
  /**
   * The generator's inputs for this card as shown (the box draft and the
   * variation answer applied). "Left out to fit" is read from these against
   * whatever text the card's field holds now (`leftOutOfTitle`).
   */
  inputs: ListingCardInputs;
  /**
   * The words this card's own players, teams and number are made of. What a
   * card leaves out of these is its own business, never what its group shares
   * (`groupKey`).
   */
  ownWords: ReadonlySet<string>;
  /**
   * The variation when it is over the aspect cap. It has its own field on the
   * step, so "Left out to fit" never repeats it.
   */
  overCapVariation?: string;
  /**
   * Which group the card sits in. Read from the GENERATED title without any
   * of the operator's drafts (box text, variation or title), so the groups
   * never reshuffle under the operator's typing.
   */
  groupKey: string;
  /** The kinds the row would be born with, read with the card's ORIGINAL variation. */
  items: TitleAttentionItem[];
}

/** Options shared by every entry point. */
export interface TitleReviewOptions {
  names?: TitleNameSources;
  /** Preview positions that re-sync a stored row — never asked about. */
  existingIndexes?: Iterable<number>;
  /** The operator's edits; only a variation answer changes what is generated. */
  answers?: ReadonlyArray<TitleAnswer | undefined>;
  /**
   * NEO-535 — the "Set name in titles" box draft, ALREADY CHECKED
   * (`validShortName`) and only when the operator edited the box. Passed to
   * the builder as-is, as the leaf's whole description; the builder decides
   * which cards it rewrites (those whose title shows "Left out to fit"), so
   * the titles shown and the titles kept are the ones the server will
   * generate with it. It never changes which cards are on the step.
   */
  listingShortName?: string;
}

/**
 * NEO-535 — a title (or the "Set name in titles" box) is one line. Its field
 * wraps so the whole text stays in view, but a newline (a paste, say) is
 * never part of the value: each run of line breaks reads as one space.
 */
export function oneLine(raw: string): string {
  return raw.replace(/\s*[\r\n]+\s*/g, " ");
}

/**
 * NEO-335 — the short-name draft that counts: trimmed, within the rule both
 * write paths apply. A draft the server would refuse counts as none, so the
 * titles shown and the titles kept never assume a name that will not land.
 */
export function validShortName(draft: string | undefined): string | undefined {
  return checkShortNameAnswer(draft).value;
}

/**
 * NEO-535 — the "Set name in titles" box's starting text: the set's stored
 * box text (already carrying its insert and parallel names when it sits above
 * them), else the builder's own full description for this set's cards.
 */
export function setNameInTitlesPrefill(titleContext: TitleContext): string {
  return titleContext.listingShortName?.trim() || setDescriptionForTitles(titleContext);
}

/**
 * NEO-535 — does the step show the "Set name in titles" box? Whenever it lists
 * titles. Read WITHOUT any draft, so the box never vanishes under the
 * operator's typing.
 */
export function shortNameFieldApplies(
  cards: readonly PreviewCardForTitles[],
  titleContext: TitleContext,
  teamAnswers?: ReadonlyArray<TeamAnswer | undefined>,
  options?: Omit<TitleReviewOptions, "answers" | "listingShortName">,
): boolean {
  return assessAll(cards, titleContext, teamAnswers, options).some(isTitleCard);
}

/** On the step for its title: over the cap, or short a first name / on the box. */
export function isTitleCard(a: Pick<CardTitleAssessment, "items">): boolean {
  return a.items.some((i) => i.kind === "titleOverLimit" || i.kind === "titleTruncated");
}

function assessAll(
  cards: readonly PreviewCardForTitles[],
  titleContext: TitleContext,
  teamAnswers: ReadonlyArray<TeamAnswer | undefined> | undefined,
  options: TitleReviewOptions | undefined,
): CardTitleAssessment[] {
  // NEO-535 — the box draft stands in for the set's own box text.
  const drafted = options?.listingShortName
    ? { ...titleContext, listingShortName: options.listingShortName }
    : titleContext;
  const index = nameIndex(titleContext, options?.names);
  const existing = new Set(options?.existingIndexes ?? []);
  const out: CardTitleAssessment[] = [];
  cards.forEach((card, i) => {
    if (existing.has(i)) return;
    // NEO-742 — the card's own name stands where the players go, and the names
    // it printed for them count as people, as the born row titles it
    // (`buildCardRowForInsert`).
    const { pendingPlayerNames, teamForms, ...born } = cardNames(
      card,
      teamAnswers?.[i],
      index,
      titleContext,
    );
    const names = { ...born, cardName: card.cardName };
    // NEO-923 — the commit's own guard: sources still disputing the players
    // born no chip from the name (the disputed field holds nothing, but the
    // sources name someone). `buildDisagreements` is what the commit stores;
    // a card it would refuse is not one the preview can title.
    const playersInDispute = playersDisputed(card);
    const facts = {
      cardNumber: card.cardNumber,
      isRookie: card.isRookie,
      isRelic: card.isRelic,
      isProspect: card.isProspect,
      isManager: card.isManager,
      claimedChips: card.claimedChips,
      // NEO-743 / NEO-915 — a card born with a team and no player is born with
      // TC, and TC is a tag with a chip now, so it is in the title. The server's
      // one rule (`isTeamCardShape`) over what the card will carry: its players
      // (printed, or the set's "Player on every card") and its teams (printed,
      // or the set's team).
      teamCard:
        !playersInDispute &&
        isTeamCardShape({
          players: [...(card.players ?? []).map((p) => p.trim()).filter(Boolean), ...names.playerNames],
          teams: [...printedTeams(card), ...names.teamNames],
        }),
      // NEO-923 — and the chips its name earns (TC for a card named after its
      // team, STAD for a stadium): the same rule, over the same inputs, the
      // commit's insert gives it (`autoChipsOfCard`).
      autoChips: autoCardChips({
        cardName: card.cardName,
        linkedPlayerCount: names.playerNames.length,
        pendingPlayerNames,
        teams: teamForms,
        playersInDispute,
      }),
      isVariation: card.isVariation,
      autographType: card.autographType,
      attributes: card.attributes,
      printRun: card.printRun,
      unnumberedPrintRun: card.unnumberedPrintRun,
    };
    // Membership is read with the card's OWN variation and without the box
    // draft, so nothing the operator types on the step takes a card off it.
    const own = assessNewCardListing({ ...facts, cardVariation: card.cardVariation }, titleContext, names);
    if (own.items.length === 0) return;
    const variation = effectiveVariation(card, options?.answers?.[i]);
    const shown =
      variation === card.cardVariation && drafted === titleContext
        ? own
        : assessNewCardListing({ ...facts, cardVariation: variation }, drafted, names);
    // A variation over the aspect cap has its own field on the step; the
    // title notes do not repeat it as a loss as well.
    const overCapVariation = own.items.some((it) => it.kind === "aspectValueOverLimit")
      ? card.cardVariation?.trim()
      : undefined;
    const ownWords = ownWordsOf(names, card.cardNumber);
    out.push({
      index: i,
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      title: shown.assessment.title,
      fits: shown.assessment.fits,
      inputs: shown.inputs,
      ownWords,
      ...(overCapVariation ? { overCapVariation } : {}),
      groupKey: titleGroupKey(own.inputs, own.assessment.title, ownWords, overCapVariation),
      items: own.items,
    });
  });
  return out;
}

/** `entries` without an over-cap variation (it has its own field). */
function withoutVariation(entries: string[], variation: string | undefined): string[] {
  return variation ? entries.filter((e) => e !== variation) : entries;
}

/** Every word of `entry` is one of the card's own player/team/number words. */
function isOwnEntry(entry: string, ownWords: ReadonlySet<string>): boolean {
  const words = entry.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => ownWords.has(w));
}

/**
 * NEO-535 — "Left out to fit" for one card, from the text its field holds NOW
 * (the operator's own words included): retyping a cut word takes it off the
 * note. Never from the generator's own assessment.
 */
export function leftOutOfCardTitle(card: CardTitleAssessment, text: string): string[] {
  return withoutVariation(leftOutOfTitle(card.inputs, text.trim(), { codes: false }), card.overCapVariation);
}

/**
 * NEO-693 (Jason, 2026-11-29: "List them") — the same list as
 * `leftOutOfCardTitle`, with the other chips (ERR, UER, EXCH ...) a cut left
 * out as well. Display only: a decision (the grouping, `linesNow`, the
 * set-name retitle) reads the list without codes, because cutting a code is
 * quiet.
 */
export function shownLeftOutOfCardTitle(card: CardTitleAssessment, text: string): string[] {
  return withoutVariation(leftOutOfTitle(card.inputs, text.trim()), card.overCapVariation);
}

/**
 * The preview positions the "Card titles" step asks about, ascending: NEW
 * cards whose row would be born flagged `titleOverLimit`, `titleTruncated` or
 * `aspectValueOverLimit`. Empty → no step. Recomputed from the team answers
 * (the team is part of the title); never from the step's own answers — nor
 * its box draft, so the list holds still while the operator is on it.
 */
export function cardsNeedingTitleReview(
  cards: readonly PreviewCardForTitles[],
  titleContext: TitleContext,
  teamAnswers?: ReadonlyArray<TeamAnswer | undefined>,
  options?: Omit<TitleReviewOptions, "answers" | "listingShortName">,
): number[] {
  return assessAll(cards, titleContext, teamAnswers, options).map((a) => a.index);
}

/** Cards that print the same over-long variation share one field. */
export interface VariationGroup {
  key: string;
  /** The variation as printed (trimmed). */
  variation: string;
  cards: Array<{ index: number; cardNumber: string; cardName: string }>;
}

/** One title row: the card, and what its field's text leaves out beyond its group's line. */
export interface TitleRowView extends CardTitleAssessment {
  /** The text in the card's field now: the operator's draft, else `title`. */
  text: string;
  /** "Left out to fit" under this row: what it lacks that its group line does not say. */
  leftOut: string[];
  /** The same under-row list for display: `leftOut` plus the codes a cut left out. */
  shownLeftOut: string[];
}

/**
 * Cards whose generated titles left out the same words share one line. "The
 * same" is read without each card's own players, teams and number, and from
 * the generated titles before any draft (`groupKey`), so a group never
 * reshuffles while the operator types.
 */
export interface TitleGroup {
  key: string;
  /**
   * What every card on the line is missing NOW, read from each field's
   * current text. Empty for a one-card group: that card's row says it all.
   */
  leftOut: string[];
  /** The shared line as displayed: `leftOut` plus the codes a cut left out. */
  shownLeftOut: string[];
  cards: TitleRowView[];
}

/** The step's two lists, each in the order of its first card. */
export function buildTitleGroups(
  cards: readonly PreviewCardForTitles[],
  titleContext: TitleContext,
  teamAnswers?: ReadonlyArray<TeamAnswer | undefined>,
  options?: TitleReviewOptions,
): { variationGroups: VariationGroup[]; titleGroups: TitleGroup[] } {
  const variationGroups = new Map<string, VariationGroup>();
  const assessments = assessAll(cards, titleContext, teamAnswers, options);
  for (const a of assessments) {
    if (a.items.some((i) => i.kind === "aspectValueOverLimit")) {
      const variation = (cards[a.index].cardVariation ?? "").trim();
      const group = variationGroups.get(variation) ?? {
        key: `variation:${variation}`,
        variation,
        cards: [],
      };
      group.cards.push({ index: a.index, cardNumber: a.cardNumber, cardName: a.cardName });
      variationGroups.set(variation, group);
    }
  }
  return {
    variationGroups: [...variationGroups.values()],
    titleGroups: groupTitleAssessments(assessments, options?.answers),
  };
}

/**
 * NEO-535 — the grouping half of `buildTitleGroups`, over any assessed cards:
 * the wizard's preview cards, or a parallel's stored cards in the Card titles
 * dialog (`parallel-titles.ts`). Only the cards on the step for their TITLE
 * are grouped; each row's text is the operator's draft, else the title.
 */
export function groupTitleAssessments(
  assessments: readonly CardTitleAssessment[],
  answers?: ReadonlyArray<TitleAnswer | undefined>,
): TitleGroup[] {
  const byKey = new Map<string, Array<{ card: CardTitleAssessment; text: string; missing: string[]; shown: string[] }>>();
  for (const a of assessments) {
    if (!isTitleCard(a)) continue;
    const draft = answers?.[a.index]?.listingTitle;
    const text = draft !== undefined && draft.trim() ? draft : a.title;
    const list = byKey.get(a.groupKey) ?? [];
    list.push({
      card: a,
      text,
      missing: leftOutOfCardTitle(a, text),
      shown: shownLeftOutOfCardTitle(a, text),
    });
    byKey.set(a.groupKey, list);
  }
  const titleGroups: TitleGroup[] = [];
  for (const [key, members] of byKey) {
    // What every card is missing, in the first card's order.
    const shared =
      members.length > 1
        ? members[0].missing.filter((entry) => members.every((m) => m.missing.includes(entry)))
        : [];
    const sharedShown =
      members.length > 1
        ? members[0].shown.filter((entry) => members.every((m) => m.shown.includes(entry)))
        : [];
    titleGroups.push({
      key,
      leftOut: shared,
      shownLeftOut: sharedShown,
      cards: members.map(({ card, text, missing, shown }) => ({
        ...card,
        text,
        leftOut: missing.filter((entry) => !shared.includes(entry)),
        shownLeftOut: shown.filter((entry) => !sharedShown.includes(entry)),
      })),
    });
  }
  return titleGroups;
}

/**
 * The words a card's own players, teams and number are made of
 * (`CardTitleAssessment.ownWords`).
 */
export function ownWordsOf(
  names: {
    playerNames: readonly string[];
    teamNames: readonly string[];
    cameoNames?: readonly string[];
  },
  cardNumber: string,
): Set<string> {
  return new Set(
    [
      ...names.playerNames,
      ...(names.cameoNames ?? []),
      ...names.teamNames,
      cardNumber,
      `#${cardNumber}`,
    ].flatMap((n) =>
      n.toLowerCase().split(/\s+/).filter(Boolean),
    ),
  );
}

/**
 * The group a card sits in, read from the title it was given (never a
 * draft): what that title leaves out beyond the card's own names and number.
 */
export function titleGroupKey(
  inputs: ListingCardInputs,
  title: string,
  ownWords: ReadonlySet<string>,
  overCapVariation?: string,
): string {
  const baseline = withoutVariation(leftOutOfTitle(inputs, title, { codes: false }), overCapVariation);
  return `left:${baseline.filter((e) => !isOwnEntry(e, ownWords)).join("\u0000")}`;
}

/**
 * NEO-637 — `text` with the run of `oldName` swapped for `newName`, the rest
 * of the words kept as typed. Case is ignored when finding the run; the
 * replacement is `newName` as written. The run is the one at the start of the
 * title (a set name opens a title); failing that, the only one. Undefined when
 * `oldName` is not in `text` as whole words, is blank, or is in it more than
 * once with none at the start: which copy is the set name is a guess, so the
 * caller tries something else or rebuilds instead.
 */
export function swapSetNameInTitle(
  text: string,
  oldName: string,
  newName: string,
): string | undefined {
  const old = oldName.trim();
  if (!old) return undefined;
  const lower = text.toLowerCase();
  const want = old.toLowerCase();
  const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  const runs: number[] = [];
  for (let at = lower.indexOf(want); at >= 0; at = lower.indexOf(want, at + 1)) {
    const end = at + want.length;
    // Whole words only: "Score" is not found inside "Scorecard".
    if (isWordChar(text[at - 1]) && isWordChar(old[0])) continue;
    if (isWordChar(text[end]) && isWordChar(old[old.length - 1])) continue;
    runs.push(at);
  }
  const opening = text.length - text.trimStart().length;
  const at = runs.includes(opening) ? opening : runs.length === 1 ? runs[0] : undefined;
  if (at === undefined) return undefined;
  return oneLine(`${text.slice(0, at)}${newName.trim()}${text.slice(at + want.length)}`);
}

/**
 * NEO-637 — what the "Set name in titles" box does to the operator's own
 * (hand-edited) titles when the set name in effect changes from `oldName` to
 * `newName`. `groups` are the lists as the operator saw them BEFORE the
 * change, so "shows the yellow line" is read off what was on screen: the
 * group's shared line or the row's own.
 *
 *  - a hand edit whose row shows the line gets the new set name: only the old
 *    set-name text inside it is swapped, the rest of the edit is kept; when
 *    the old text is not in the edit (or is in it twice, none at the start),
 *    the builder's own description is tried as the old text, and when that is
 *    not found either the edit is dropped and the title is the generated one
 *    (built with the new set name);
 *  - a hand edit whose row shows no line is left exactly as it is. With
 *    `lineRows` (the rows that showed a line when the current box edit began)
 *    that is judged once for the whole edit: halfway through typing, the box
 *    phrase is no longer whole in a title that carries it, which would show a
 *    line that was never there;
 *  - a draft that is blank, or just the generated title, is no hand edit: the
 *    row follows the generated title and the draft is left alone.
 *
 * Rows with no hand edit need nothing here: their generated title is built
 * with the new set name by the builder's own rule (`assessListingTitle`).
 * Always returns a fresh array.
 */
export function retitleDraftsForSetName(
  drafts: ReadonlyArray<TitleAnswer | undefined>,
  groups: readonly TitleGroup[],
  oldName: string,
  newName: string,
  lineRows?: ReadonlySet<number>,
): Array<TitleAnswer | undefined> {
  if (oldName.trim() === newName.trim()) return [...drafts];
  const next = [...drafts];
  for (const group of groups) {
    for (const row of group.cards) {
      const draft = drafts[row.index]?.listingTitle;
      if (draft === undefined || !draft.trim() || draft.trim() === row.title) continue;
      const showsLine = lineRows
        ? lineRows.has(row.index)
        : group.leftOut.length > 0 || row.leftOut.length > 0;
      if (!showsLine) continue;
      // The box text in effect first; failing that, the builder's own
      // description, which is the set-name text a title carries when no box
      // applied to it when it was generated.
      const swapped =
        swapSetNameInTitle(draft, oldName, newName) ??
        swapSetNameInTitle(draft, titleDescription(row.inputs), newName);
      const answer: TitleAnswer = { ...next[row.index] };
      if (swapped === undefined) delete answer.listingTitle;
      else answer.listingTitle = swapped;
      next[row.index] = Object.keys(answer).length > 0 ? answer : undefined;
    }
  }
  return next;
}

/** Where an operator's title draft stands against the generated title. */
export type TitleDraftState =
  | { kind: "kept" }
  | { kind: "own"; title: string }
  | { kind: "over"; length: number };

export function titleDraftState(draft: string | undefined, generated: string): TitleDraftState {
  const value = draft?.trim();
  if (!value || value === generated) return { kind: "kept" };
  if (value.length > LISTING_TITLE_MAX) return { kind: "over", length: value.length };
  return { kind: "own", title: value };
}

/**
 * What each card sends to the commit, positionally aligned with `cards`
 * (undefined = nothing; the card commits exactly as it did before the step).
 *
 *  - A card on the step for its TITLE (over the cap, or short a first name)
 *    sends its own title when the operator wrote one that fits, else
 *    `listingTitleKept` carrying the title the step showed (built with the
 *    box draft, when there is one) — keeping is the answer, and the walker
 *    does not ask about the first name again after save as long as the
 *    server generates that same title. A kept title over the cap is still
 *    flagged by its length after save. A draft over the cap sends neither:
 *    the server titles the card itself and flags it, and the walker picks it
 *    up (the step never blocks a save).
 *  - A card on the step for its VARIATION sends the trimmed variation when it
 *    fits the aspect cap; otherwise nothing, and the warn-only item stays.
 */
export function titleAnswersForCommit(
  cards: readonly PreviewCardForTitles[],
  titleContext: TitleContext,
  teamAnswers?: ReadonlyArray<TeamAnswer | undefined>,
  options?: TitleReviewOptions,
): Array<TitleCommitFields | undefined> {
  const out: Array<TitleCommitFields | undefined> = new Array(cards.length).fill(undefined);
  for (const a of assessAll(cards, titleContext, teamAnswers, options)) {
    const answer = options?.answers?.[a.index];
    const fields: TitleCommitFields = {};
    if (isTitleCard(a)) {
      const state = titleDraftState(answer?.listingTitle, a.title);
      if (state.kind === "own") fields.listingTitle = state.title;
      else if (state.kind === "kept" && a.title.length <= LISTING_TITLE_KEPT_MAX) {
        fields.listingTitleKept = a.title;
      }
    }
    if (a.items.some((i) => i.kind === "aspectValueOverLimit")) {
      const variation = validVariationAnswer(cards[a.index], answer);
      if (variation) {
        fields.cardVariation = variation;
        fields.cardVariationAnswered = true;
      }
    }
    if (Object.keys(fields).length > 0) out[a.index] = fields;
  }
  return out;
}

/**
 * A preview card with its title answer put on it, as the commit receives it.
 * No answer → the same object, so the unanswered wire payload is unchanged.
 * `cardVariation` REPLACES the printed one; `cardVariationAnswered` tells the
 * commit it is the operator's and holds it to the aspect cap.
 */
export function withTitleAnswer<T extends PreviewCardForTitles>(
  card: T,
  fields: TitleCommitFields | undefined,
): T & TitleCommitFields {
  if (!fields) return card;
  return { ...card, ...fields };
}

/**
 * Team id → name for every team a Teams-step line offers, so a card's team
 * answer (ids) can be titled. Pass the step's groups' option refs.
 */
export function teamIdNamesFromRefs(
  refs: Iterable<{ teamId?: Id<"teams"> | string; label: string }>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const ref of refs) if (ref.teamId && !out.has(ref.teamId)) out.set(ref.teamId, ref.label);
  return out;
}

/**
 * NEO-535 — where a `CardTitlesStep` gets its cards. The wizard's step reads
 * the preview cards it is given (its default); the parallel Card titles
 * dialog hands it a parallel's stored cards (`parallel-titles.ts`). Keep the
 * object stable across renders (memoise it): the step recomputes its groups
 * whenever it changes.
 */
export interface CardTitlesSource {
  /** Positions the step's answers are aligned with. */
  count: number;
  /** What the "Set name in titles" box opens with. */
  prefill: string;
  /** The step's two lists for these drafts and this checked box draft. */
  groups(options: {
    answers: ReadonlyArray<TitleAnswer | undefined>;
    listingShortName?: string;
  }): { variationGroups: VariationGroup[]; titleGroups: TitleGroup[] };
  /** Cards beyond the ones listed, and the line that says so. */
  more?: { count: number; line: string };
  /**
   * Names the step's controls apart from another step's on the same screen
   * (one per parallel in the dialog): "Title for Gold Refractor #12 …".
   */
  scope?: string;
}
