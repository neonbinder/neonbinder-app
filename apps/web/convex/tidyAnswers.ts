/**
 * NEO-924 (NEO-339 step 1, PR 2) — answer the questions `tidyWorklist.setWorklist`
 * lists, through Tidy Up's own writes.
 *
 *   - `answer`    public, admin action: up to `ANSWERS_MAX` answers for one set.
 *   - `answerAs`  internal: the same for a user the server names (the MCP).
 *
 * Each answer names its question's `key` and the cards it applies to (1 to
 * `ANSWER_CARDS_MAX`), and comes back as one `AnswerResult` (`lib/tidyAnswerResults`):
 * applied, already so, refused or partial. Caps refuse, never truncate: a call
 * past `ANSWERS_MAX` answers is refused whole; an answer naming no card, or more
 * than `ANSWER_CARDS_MAX`, comes back refused and the rest run.
 *
 * Each answer runs through `applyAnswerPage` (an internal mutation): the cards
 * are checked against the set, the answer's production write is called (the same
 * `…Impl` the Tidy Up tile calls, with the arguments the tile passes), and the
 * titles are read before and after. Per-card answers go in pages of
 * `ANSWER_PAGE` cards; an answer whose write is one thing for a whole row
 * (set name in titles, an autograph format on the row, a tag's meaning, a
 * stint) is one page of up to `ANSWER_CARDS_MAX`. A dry run runs the first page
 * and throws `ConvexError({dryRunResult})`, which rolls the page back and which
 * the action catches.
 */
import { ConvexError, v, type Infer } from "convex/values";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { AUTOGRAPH_FORMATS } from "./features/deriveCardFeatures";
import { MAX_CARD_TEAMS } from "./features/cardAttention";
import { MAX_CARD_PLAYERS } from "./lib/splitPlayerNames";
import { stintRoleValidator } from "./lib/stintRole";
import {
  classifyAgainstEndState,
  diffTitles,
  mergePageResults,
  refusedResult,
  resultFromCards,
  tallyCards,
  type AnswerPlayer,
  type AnswerResult,
  type CardOutcome,
} from "./lib/tidyAnswerResults";
import { oneLine } from "./lib/oneLine";
import { findSetForSelectorOption, findSetYearForSelectorOption } from "./lib/selectorAncestry";
import { computeCoverage } from "./lib/careerCoverageFacts";
import { hasAttribute } from "./lib/cardAttributes";
import { normalizeStickerCaption } from "./lib/stickerCaption";
import { nameKeyOf, takeFactsInto } from "./lib/tidyOpenPass";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { stripInvisible } from "./lib/stripInvisible";
import { hasCardName } from "../lib/cards/unnamed-card";
import { cardPlayerNamesText } from "../lib/cards/card-player-names";
import { teamFullName } from "../lib/teams/team-name";
import { roleField } from "../lib/players/stint-role";
import {
  applyNameToCardsImpl,
  applyAnswer,
  createPlayerEnrichmentValidator,
  createPlayerImpl,
  nameAndKey,
  type GateItem,
  tidyApplyInputValidator,
  tidyAnswerInputValidator,
} from "./tidyNames";
import { editCardNamesImpl } from "./tidyEditNames";
import { cardHoldsName } from "./tidyCardWrites";
import { cleanPickNames, entryFor } from "./tidyPickSource";
import {
  applySetNameToTitlesImpl,
  applyTeamToPlayerCardsImpl,
  pickSourceValueImpl,
  retitleLeafPageImpl,
  saveCardImpl,
  usePrintRunImpl,
  type RetitleLeafPageArgs,
} from "./tidyCards";
import { confirmCardNoTeamImpl } from "./cardChecklist";
import { appendCareerStintsImpl } from "./players";
import {
  setAutographFormatImpl,
  cascadeAutographFormatPageImpl,
  type CascadeAutographFormatPageArgs,
} from "./autographFormat";
import { retitleTagPageImpl, saveTagImpl, type RetitleTagPageArgs } from "./attributeTags";
import { setCardFeatureImpl, tidyLeafFactsImpl, updateCardImpl } from "./selectorOptions";
import { nameLookupAnswer } from "./tidyLookups";
import { setHistoryOffersPlayer } from "./setHistory";

/** Answers one call takes; a call past it is refused whole. */
export const ANSWERS_MAX = 25;
/** Cards one answer names (1 to this); an answer past it is refused. */
export const ANSWER_CARDS_MAX = 200;
/** Cards one `applyAnswerPage` transaction works through. */
export const ANSWER_PAGE = 50;

// ─── the answers ───────────────────────────────────────────────────────────
// One variant per kind `lib/tidyQuestions.ANSWERS` describes; the fields are
// what the production writes take (`tidyNames`, `tidyEditNames`, `tidyCards`,
// `selectorOptions.updateCard`, `players.addStint`, `attributeTags.save`, …).

const cardIdsValidator = v.array(v.id("cardChecklist"));
/** On every answer: the question's key, and the cards it applies to. */
const base = { key: v.string(), cardIds: cardIdsValidator };
/** A name answer echoes the question's printed spelling and the sport it is asked in. */
const nameBase = { ...base, printed: v.string(), sportId: v.id("selectorOptions") };

const stintValidator = v.object({
  teamId: v.id("teams"),
  fromYear: v.number(),
  toYear: v.optional(v.number()),
  role: v.optional(stintRoleValidator),
});

const autographFormatValidator = v.union(...AUTOGRAPH_FORMATS.map((f) => v.literal(f)));

export const answerValidator = v.union(
  // playerName
  v.object({
    kind: v.literal("linkPlayer"),
    ...nameBase,
    playerId: v.id("players"),
    addSetSport: v.optional(v.literal(true)),
    saveAsAlias: v.optional(v.literal(true)),
  }),
  v.object({
    kind: v.literal("createPlayer"),
    ...nameBase,
    stints: v.optional(v.array(stintValidator)),
    oneNamePlayer: v.optional(v.literal(true)),
    excludedCareerTeamNames: v.optional(v.array(v.string())),
  }),
  v.object({ kind: v.literal("notEntity"), ...nameBase }),
  v.object({ kind: v.literal("editNames"), ...base, cardId: v.id("cardChecklist"), text: v.string() }),
  // teamName
  v.object({
    kind: v.literal("linkTeam"),
    ...nameBase,
    teamId: v.id("teams"),
    saveAsAlias: v.optional(v.literal(true)),
  }),
  // noTeam
  v.object({ kind: v.literal("setTeams"), ...base, teamIds: v.array(v.id("teams")) }),
  v.object({ kind: v.literal("noTeam"), ...base }),
  // sourcesDisagree
  v.object({
    kind: v.literal("pickSource"),
    ...base,
    cardId: v.id("cardChecklist"),
    field: v.union(v.literal("players"), v.literal("teams")),
    value: v.array(v.string()),
  }),
  // needsName
  v.object({ kind: v.literal("cardName"), ...base, cardId: v.id("cardChecklist"), name: v.string() }),
  // autograph
  v.object({
    kind: v.literal("autographFormat"),
    ...base,
    format: autographFormatValidator,
    scope: v.union(v.literal("row"), v.literal("card")),
  }),
  // titleOverLimit, titleCut
  v.object({ kind: v.literal("title"), ...base, cardId: v.id("cardChecklist"), title: v.string() }),
  v.object({
    kind: v.literal("setNameInTitles"),
    ...base,
    leafId: v.id("selectorOptions"),
    cardId: v.id("cardChecklist"),
    listingShortName: v.string(),
  }),
  // captionOverLimit
  v.object({ kind: v.literal("caption"), ...base, cardId: v.id("cardChecklist"), caption: v.string() }),
  // careerGap
  v.object({
    kind: v.literal("addStint"),
    ...base,
    playerId: v.id("players"),
    teamId: v.id("teams"),
    fromYear: v.number(),
    toYear: v.optional(v.number()),
    role: v.optional(stintRoleValidator),
  }),
  v.object({
    kind: v.literal("addToCareer"),
    ...base,
    cardId: v.id("cardChecklist"),
    playerId: v.id("players"),
    teamId: v.id("teams"),
  }),
  v.object({
    kind: v.literal("relink"),
    ...base,
    cardId: v.id("cardChecklist"),
    fromPlayerId: v.id("players"),
    toPlayerId: v.id("players"),
  }),
  // variationOverLimit
  v.object({ kind: v.literal("variation"), ...base, cardId: v.id("cardChecklist"), variation: v.string() }),
  // printRun
  v.object({ kind: v.literal("usePrintRun"), ...base }),
  // unknownTag
  v.object({
    kind: v.literal("tag"),
    ...base,
    token: v.string(),
    chip: v.optional(v.string()),
    name: v.optional(v.string()),
    cardId: v.optional(v.id("cardChecklist")),
  }),
);
export type AnswerInput = Infer<typeof answerValidator>;

// ─── the result ────────────────────────────────────────────────────────────

const statusValidator = v.union(
  v.literal("applied"),
  v.literal("alreadySo"),
  v.literal("refused"),
  v.literal("partial"),
);

export const answerResultValidator = v.object({
  key: v.string(),
  printed: v.optional(v.string()),
  status: statusValidator,
  reason: v.optional(v.string()),
  cards: v.object({
    applied: v.number(),
    alreadySo: v.number(),
    refused: v.array(v.object({ cardId: v.string(), reason: v.string() })),
  }),
  titles: v.array(
    v.object({ cardId: v.string(), before: v.string(), after: v.string(), length: v.number() }),
  ),
  scheduled: v.optional(v.number()),
  previewed: v.optional(v.object({ n: v.number(), of: v.number() })),
  player: v.optional(
    v.object({
      name: v.string(),
      birthYear: v.optional(v.number()),
      career: v.array(
        v.object({ teamName: v.string(), fromYear: v.number(), toYear: v.optional(v.number()) }),
      ),
    }),
  ),
});

export const answersResultValidator = v.object({
  dryRun: v.boolean(),
  /** One per answer, in the order sent. */
  results: v.array(answerResultValidator),
});
export type AnswersResult = Infer<typeof answersResultValidator>;

// ─── the pass ──────────────────────────────────────────────────────────────

/** The printed spelling a name or tag answer is about, for its result. */
function printedOf(answer: AnswerInput): string | undefined {
  if ("printed" in answer) return answer.printed;
  if (answer.kind === "tag") return answer.token;
  return undefined;
}

/** The call refused whole: more answers than `ANSWERS_MAX`. Nothing runs. */
export function assertAnswerCount(count: number): void {
  if (count > ANSWERS_MAX) {
    throw new ConvexError(
      `${count} answers is more than a call takes; send at most ${ANSWERS_MAX} and call again.`,
    );
  }
}

/** An answer that names no card, or more than a call works through, is refused; `null` when it is within the caps. */
export function cardCapRefusal(count: number): string | null {
  if (count < 1) return "An answer needs at least one card.";
  if (count > ANSWER_CARDS_MAX) {
    return `${count} cards is more than an answer takes; name at most ${ANSWER_CARDS_MAX}.`;
  }
  return null;
}

/** Most teams one setTeams answer names (a card carries at most this many). */
export const ANSWER_TEAMS_MAX = MAX_CARD_TEAMS;
/** Most stints a createPlayer answer brings. */
export const ANSWER_STINTS_MAX = 50;
/** Most names a pickSource players value holds (a card carries at most this many players). A teams value holds `ANSWER_TEAMS_MAX`. */
export const ANSWER_PICK_NAMES_MAX = MAX_CARD_PLAYERS;

/** An answer carrying a list past its cap is refused whole, never cut; `null` when every list is within its cap. */
export function innerCapRefusal(answer: AnswerInput): string | null {
  if (answer.kind === "setTeams" && answer.teamIds.length > ANSWER_TEAMS_MAX) {
    return `${answer.teamIds.length} teams is more than a card carries; send at most ${ANSWER_TEAMS_MAX}.`;
  }
  if (answer.kind === "createPlayer" && (answer.stints?.length ?? 0) > ANSWER_STINTS_MAX) {
    return `${answer.stints?.length} stints is more than an answer takes; send at most ${ANSWER_STINTS_MAX}.`;
  }
  if (answer.kind === "pickSource") {
    const max = answer.field === "teams" ? ANSWER_TEAMS_MAX : ANSWER_PICK_NAMES_MAX;
    if (answer.value.length > max) {
      return `${answer.value.length} names is more than a value holds; send at most ${max}.`;
    }
  }
  return null;
}

/**
 * An answer whose write is one thing for a whole row or a whole token, not one
 * write per card: its cards are read and reported in one page (up to
 * `ANSWER_CARDS_MAX`), and the write runs once.
 */
export function isRowLevel(answer: AnswerInput): boolean {
  return (
    answer.kind === "setNameInTitles" ||
    answer.kind === "addStint" ||
    answer.kind === "tag" ||
    (answer.kind === "autographFormat" && answer.scope === "row")
  );
}

/** The `cardId` an answer carries, when it carries one. */
function cardIdOf(answer: AnswerInput): Id<"cardChecklist"> | undefined {
  return "cardId" in answer ? answer.cardId : undefined;
}

const NOT_ON_CARD = "That name isn't on this card.";
const NO_DISAGREEMENT = "The sources don't disagree on this card. Use card_edit to change it.";
const NOT_A_NAME_KEY = "That isn't a name question's key. Read the questions again and send its key as it is.";
const NOT_THIS_CARD = "This answer is for the card named in cardId only.";
const NOT_IN_LIST = "cardId has to be one of the cards named in cardIds.";
const CARRIED_NOT_IN_SET = "The card named in cardId isn't in this set.";
const LEAF_NOT_IN_SET = "leafId has to be the checklist of one of the cards named here.";

// ─── one page ──────────────────────────────────────────────────────────────

/** What the action worked out once for an answer and hands every page. */
const hintsValidator = v.object({
  /** linkPlayer: the lookup itself offered this player (`answerOfferedName`'s `offered`). */
  offered: v.optional(v.boolean()),
  /** linkPlayer: the set's history offers this player for the name (`answerOfferedName`'s `proven`). */
  proven: v.optional(v.boolean()),
  /** linkPlayer: the checklist `proven` was read for; a head card on another checklist is checked as usual. */
  proofLeafId: v.optional(v.id("selectorOptions")),
  /** createPlayer: what the lookup found, as the tile's `seen`. */
  enrichment: v.optional(createPlayerEnrichmentValidator),
  /** createPlayer: the player an earlier page made; the page links to them. */
  playerId: v.optional(v.id("players")),
  /** setTeams: a card an earlier page gave the teams; the page copies from it. */
  sourceCardId: v.optional(v.id("cardChecklist")),
});
type Hints = Infer<typeof hintsValidator>;

const pageOutValidator = v.object({
  result: answerResultValidator,
  carry: v.optional(
    v.object({
      playerId: v.optional(v.id("players")),
      sourceCardId: v.optional(v.id("cardChecklist")),
    }),
  ),
});
type PageOut = Infer<typeof pageOutValidator>;

type Card = Doc<"cardChecklist">;

type PageState = {
  ctx: MutationCtx;
  userId: string;
  setId: Id<"selectorOptions">;
  answer: AnswerInput;
  first: boolean;
  hints: Hints;
  /** The cards that are there and in the set. */
  live: Card[];
  outcomes: Map<string, CardOutcome>;
  carry: NonNullable<PageOut["carry"]>;
  player?: AnswerPlayer;
  /** Chains the writes say they scheduled (a real run reports these; a dry run reads the queue). */
  scheduled: number;
};

const applied = (cardId: string): CardOutcome => ({ cardId, outcome: "applied" });
const already = (cardId: string): CardOutcome => ({ cardId, outcome: "alreadySo" });
const refused = (cardId: string, reason: string): CardOutcome => ({ cardId, outcome: "refused", reason });

/** The sentence a refusal carries: a `ConvexError`'s own words. */
function reasonOf(error: unknown): string | null {
  if (!(error instanceof ConvexError)) return null;
  return typeof error.data === "string" ? error.data : "That didn't save.";
}

/** Runs `write`; a `ConvexError` refusal is the card's outcome, anything else propagates and rolls the page back. */
async function tryCard(cardId: string, write: () => Promise<CardOutcome>): Promise<CardOutcome> {
  try {
    return await write();
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    return refused(cardId, reason);
  }
}

async function playerLabel(ctx: MutationCtx, playerId: Id<"players">): Promise<string> {
  return (await ctx.db.get(playerId))?.name ?? "another player";
}

async function teamsLabel(ctx: MutationCtx, teamIds: readonly Id<"teams">[]): Promise<string> {
  const names: string[] = [];
  for (const id of teamIds) {
    const team = await ctx.db.get(id);
    if (team) names.push(teamFullName(team));
  }
  return names.length > 0 ? names.join(" and ") : "another team";
}

// ─── the names ─────────────────────────────────────────────────────────────

type NameSpec = {
  kind: "player" | "team";
  printed: string;
  sportId: Id<"selectorOptions">;
  /** What Apply to all copies to the cards after the first. */
  apply: Infer<typeof tidyApplyInputValidator>;
  /** What the first waiting card is answered with (the tile's own answer). */
  head: Infer<typeof tidyAnswerInputValidator>;
  offered?: boolean;
  proven?: boolean;
  /** The checklist `proven` was read for. */
  proofLeafId?: Id<"selectorOptions">;
};

/**
 * The key is the production one: `nameAndKey(printed).key`, with the characters
 * the name key reads as separators left in (so "Ana\u2028Test" is two words, as
 * on the tile). A stored name matches when it carries that key as it is. Only on
 * the fallback (`loose`, chosen by `answerKey` when no card carries the key as
 * it is) does a stored name also match once its invisible characters are
 * stripped (`stripInvisible`): the MCP's results show names stripped, so an echo
 * may lack characters the stored spelling has. The web sends the stored string
 * itself: identical behaviour.
 */
type AnswerKey = { key: string; loose: boolean };

const keyMatches = ({ key, loose }: AnswerKey) => (name: string) =>
  normalizeEntityName(name) === key || (loose && normalizeEntityName(stripInvisible(name)) === key);

/** Whether a card holds a name of this kind under the key. */
function cardHasName(card: Card, kind: "player" | "team", key: AnswerKey): boolean {
  const matches = keyMatches(key);
  if (kind === "team") return (card.pendingTeamNames ?? []).some(matches);
  return (card.pendingPlayerNames ?? []).some(matches) || (card.playerLinks ?? []).some((l) => matches(l.nameOnCard));
}

/**
 * The key of an answer's printed name. The key as printed is used, exactly, when
 * a card carries it as it is. Only when none does is the looser reading tried
 * (`loose`): stored names with their invisible characters stripped, and the key
 * of the printed name with its own invisible characters stripped (an agent may
 * echo a name that carries them where the stored one does not).
 */
function answerKey(printed: string, cards: Card[], kind: "player" | "team"): AnswerKey {
  const key = nameAndKey(printed).key;
  const exact: AnswerKey = { key, loose: false };
  if (cards.some((c) => cardHasName(c, kind, exact))) return exact;
  const loose: AnswerKey = { key, loose: true };
  if (cards.some((c) => cardHasName(c, kind, loose))) return loose;
  const stripped = stripInvisible(printed);
  if (stripped === printed) return loose;
  let strippedKey: string;
  try {
    strippedKey = nameAndKey(stripped).key;
  } catch {
    return loose;
  }
  const strippedAnswer: AnswerKey = { key: strippedKey, loose: true };
  return cards.some((c) => cardHasName(c, kind, strippedAnswer)) ? strippedAnswer : loose;
}

/**
 * The name handed to the writer: the answer's own spelling when it has the
 * stored name's key (as the tile does), else the card's stored spelling, which
 * the writer matches by key.
 */
function nameForWriter(printed: string, stored: string | undefined): string {
  return stored === undefined || nameAndKey(printed).key === nameAndKey(stored).key ? printed : stored;
}

/** The spelling a card holds for the answered name while it waits, for the writers that match by stored key. */
function waitingNameOn(card: Card, kind: "player" | "team", key: AnswerKey): string | undefined {
  const names = kind === "team" ? card.pendingTeamNames : card.pendingPlayerNames;
  return (names ?? []).find(keyMatches(key));
}

/** One card against a name answer: already so, refused, waiting to be written, or not for this card. */
async function classifyName(
  ctx: MutationCtx,
  card: Card,
  spec: NameSpec,
  key: AnswerKey,
): Promise<CardOutcome | "waiting"> {
  const id = card._id as string;
  if (spec.kind === "team") {
    if ((card.pendingTeamNames ?? []).some(keyMatches(key))) return "waiting";
    // notEntity: the name is already off the card. Linked teams carry no printed name, and stay.
    if (spec.apply.kind === "notEntity") return already(id);
    const teamId = spec.apply.kind === "linkTeam" ? spec.apply.teamId : undefined;
    if (teamId !== undefined && (card.teamOnCardIds ?? []).includes(teamId)) return already(id);
    return refused(id, NOT_ON_CARD);
  }
  const links = (card.playerLinks ?? []).filter((l) => keyMatches(key)(l.nameOnCard));
  const pending = (card.pendingPlayerNames ?? []).some(keyMatches(key));
  if (spec.apply.kind === "linkPlayer") {
    const target = spec.apply.playerId;
    const linked = links.length > 0 ? await playerLabel(ctx, links[0].playerId) : undefined;
    const outcome = classifyAgainstEndState({
      cardId: id,
      inEndState: links.some((l) => l.playerId === target),
      linkedTo: linked,
    });
    if (outcome) return outcome;
    return pending ? "waiting" : refused(id, NOT_ON_CARD);
  }
  // notEntity: the name is off the card. A card linked to someone is not changed.
  if (pending) return "waiting";
  const linked = links.length > 0 ? await playerLabel(ctx, links[0].playerId) : undefined;
  return classifyAgainstEndState({ cardId: id, inEndState: links.length === 0, linkedTo: linked }) ?? already(id);
}

/** Whether a card now reads as the answer's end state. */
function nameEndState(card: Card, spec: NameSpec, key: AnswerKey): boolean {
  if (spec.kind === "team") {
    const waiting = (card.pendingTeamNames ?? []).some(keyMatches(key));
    if (spec.apply.kind === "notEntity") return !waiting;
    const teamId = spec.apply.kind === "linkTeam" ? spec.apply.teamId : undefined;
    return !waiting && teamId !== undefined && (card.teamOnCardIds ?? []).includes(teamId);
  }
  const links = (card.playerLinks ?? []).filter((l) => keyMatches(key)(l.nameOnCard));
  const pending = (card.pendingPlayerNames ?? []).some(keyMatches(key));
  if (spec.apply.kind === "linkPlayer") {
    const target = spec.apply.playerId;
    return !pending && links.some((l) => l.playerId === target);
  }
  return !pending && links.length === 0;
}

/**
 * The tile's answer on the first waiting card (`applyAnswer`, which checks the
 * sport and the player), then Apply to all for the rest of the page
 * (`applyNameToCardsImpl`: only cards still waiting on the name are written).
 * Every page re-proves the answer on its own first waiting card, so a page that
 * follows an all-linked one never writes a player nobody checked.
 */
async function nameFlow(st: PageState, spec: NameSpec): Promise<void> {
  const { ctx } = st;
  let key: AnswerKey;
  try {
    key = answerKey(spec.printed, st.live, spec.kind);
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of st.live) st.outcomes.set(card._id, refused(card._id, reason));
    return;
  }
  const waiting: Card[] = [];
  for (const card of st.live) {
    const outcome = await classifyName(ctx, card, spec, key);
    if (outcome === "waiting") waiting.push(card);
    else st.outcomes.set(card._id, outcome);
  }
  if (waiting.length === 0) return;
  const head = waiting[0];
  const storedName = nameForWriter(spec.printed, waitingNameOn(head, spec.kind, key));
  // A refusal here propagates, as the tile's own answer would throw: the page rolls back (an alias or a sport
  // written before the throw included) and the action reports the reason for the page's cards.
  await applyAnswer(ctx, st.userId, {
    cardId: head._id,
    kind: spec.kind,
    // The writer matches the card's own stored name by key, so it is handed that spelling.
    name: storedName,
    sportId: spec.sportId,
    input: spec.head,
    offered: spec.offered === true,
    // The history proof was read for one checklist; it is passed only to a head card on that checklist.
    ...(spec.proven !== undefined && spec.proofLeafId === head.selectorOptionId ? { proven: spec.proven } : {}),
  });
  st.outcomes.set(head._id, applied(head._id));
  await rest(st, spec, key, waiting.slice(1), nameAndKey(storedName).key);
}

/** Apply to all, for the waiting cards after the first; each is read again to say what happened. */
async function rest(
  st: PageState,
  spec: NameSpec,
  key: AnswerKey,
  cards: Card[],
  /** The key the cards store the name under, when it differs from the answer's (invisible characters). */
  writeKey: string = key.key,
): Promise<void> {
  if (cards.length === 0) return;
  await applyNameToCardsImpl(st.ctx, {
    cardIds: cards.map((c) => c._id),
    kind: spec.kind,
    key: writeKey,
    answer: spec.apply,
    userId: st.userId,
  });
  for (const card of cards) {
    const now = await st.ctx.db.get(card._id);
    st.outcomes.set(
      card._id,
      now && nameEndState(now, spec, key)
        ? applied(card._id)
        : refused(card._id, "This card can't take that answer now."),
    );
  }
}

/** The player an answer made or linked, as the result shows them. */
async function playerSummary(ctx: MutationCtx, playerId: Id<"players">): Promise<AnswerPlayer | undefined> {
  const player = await ctx.db.get(playerId);
  if (!player) return undefined;
  const career: AnswerPlayer["career"] = [];
  for (const stint of player.teamYears ?? []) {
    const team = await ctx.db.get(stint.teamId);
    if (!team || stint.fromYear === undefined) continue;
    career.push({
      teamName: teamFullName(team),
      fromYear: stint.fromYear,
      ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
    });
  }
  return {
    name: player.name,
    ...(player.birthYear !== undefined ? { birthYear: player.birthYear } : {}),
    career,
  };
}

async function createPlayerFlow(
  st: PageState,
  answer: Extract<AnswerInput, { kind: "createPlayer" }>,
): Promise<void> {
  const { ctx } = st;
  if (st.hints.playerId !== undefined) {
    // An earlier page made the player: this page links its cards to them, as a link would.
    const playerId = st.hints.playerId;
    st.carry.playerId = playerId;
    await nameFlow(st, {
      kind: "player",
      printed: answer.printed,
      sportId: answer.sportId,
      apply: { kind: "linkPlayer", playerId },
      head: { kind: "linkPlayer", playerId },
      offered: true,
    });
    return;
  }
  let key: AnswerKey;
  try {
    key = answerKey(answer.printed, st.live, "player");
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of st.live) st.outcomes.set(card._id, refused(card._id, reason));
    return;
  }
  const waiting: Card[] = [];
  for (const card of st.live) {
    const links = (card.playerLinks ?? []).filter((l) => keyMatches(key)(l.nameOnCard));
    if ((card.pendingPlayerNames ?? []).some(keyMatches(key))) {
      waiting.push(card);
    } else if (links.length > 0) {
      st.outcomes.set(
        card._id,
        refused(card._id, `This card is already linked to ${await playerLabel(ctx, links[0].playerId)}.`),
      );
    } else {
      st.outcomes.set(card._id, refused(card._id, NOT_ON_CARD));
    }
  }
  if (waiting.length === 0) return;
  const head = waiting[0];
  // The writer matches the card's own stored name by key, so it is handed that spelling (as nameFlow does).
  const storedName = nameForWriter(answer.printed, waitingNameOn(head, "player", key));
  // A refusal here propagates: the new player would otherwise stay behind a card that did not take it.
  const { playerId } = await createPlayerImpl(ctx, st.userId, {
    cardId: head._id,
    name: storedName,
    sportId: answer.sportId,
    ...(answer.oneNamePlayer ? { oneNamePlayer: true as const } : {}),
    ...((answer.excludedCareerTeamNames?.length ?? 0) > 0
      ? { excludedCareerTeamNames: answer.excludedCareerTeamNames }
      : {}),
    ...(st.hints.enrichment ? { enrichment: st.hints.enrichment } : {}),
  });
  if ((answer.stints?.length ?? 0) > 0) {
    await appendCareerStintsImpl(
      ctx,
      (answer.stints ?? []).map((s) => ({
        playerId,
        teamId: s.teamId,
        fromYear: s.fromYear,
        ...(s.toYear !== undefined ? { toYear: s.toYear } : {}),
        ...roleField(s.role),
      })),
    );
  }
  st.carry.playerId = playerId;
  st.outcomes.set(head._id, applied(head._id));
  await rest(
    st,
    {
      kind: "player",
      printed: answer.printed,
      sportId: answer.sportId,
      apply: { kind: "linkPlayer", playerId },
      head: { kind: "linkPlayer", playerId },
    },
    key,
    waiting.slice(1),
    nameAndKey(storedName).key,
  );
  const summary = await playerSummary(ctx, playerId);
  if (summary) st.player = summary;
}

// ─── the cards ─────────────────────────────────────────────────────────────

/** `updateCardImpl` on one card, the way a tile calls it. */
async function updateOne(
  st: PageState,
  cardId: Id<"cardChecklist">,
  fields: Omit<Parameters<typeof updateCardImpl>[2], "id">,
): Promise<void> {
  await updateCardImpl(st.ctx, st.userId, { id: cardId, ...fields });
}

/**
 * NEO-1020 — are `value`'s names the card's names on that side? Compared by name
 * key, order ignored, each name as NB spells it or as the card prints it (a
 * waiting name has only the print). An empty teams value also needs the No Team
 * stamp: a teamless card nobody has ruled on does not hold "no team".
 */
async function cardHoldsValue(
  ctx: MutationCtx,
  card: Card,
  field: "players" | "teams",
  value: ReadonlyArray<string>,
): Promise<boolean> {
  /** One entry per player or team on the card: the keys it answers to. */
  const held: string[][] = [];
  if (field === "players") {
    const printed = new Map((card.playerLinks ?? []).map((l) => [l.playerId as string, l.nameOnCard]));
    for (const playerId of card.playerIds ?? []) {
      const names = [(await ctx.db.get(playerId))?.name, printed.get(playerId)];
      held.push(names.filter((n): n is string => n !== undefined).map(normalizeEntityName));
    }
    for (const name of card.pendingPlayerNames ?? []) held.push([normalizeEntityName(name)]);
  } else {
    for (const teamId of card.teamOnCardIds ?? []) {
      const team = await ctx.db.get(teamId);
      held.push(team ? [normalizeEntityName(teamFullName(team))] : []);
    }
    for (const name of card.pendingTeamNames ?? []) held.push([normalizeEntityName(name)]);
    if (value.length === 0 && card.teamNoneConfirmedAt === undefined) return false;
  }
  const wanted = cleanPickNames(value).map(normalizeEntityName);
  return (
    wanted.length === held.length &&
    held.every((keys) => keys.some((k) => wanted.includes(k))) &&
    wanted.every((k) => held.some((keys) => keys.includes(k)))
  );
}

async function setTeamsFlow(st: PageState, teamIds: Id<"teams">[]): Promise<void> {
  const { ctx } = st;
  const wanted = [...new Set(teamIds)];
  const waiting: Card[] = [];
  for (const card of st.live) {
    const has = card.teamOnCardIds ?? [];
    const outcome = classifyAgainstEndState({
      cardId: card._id,
      inEndState: has.length === wanted.length && wanted.every((t) => has.includes(t)),
      linkedTo: has.length > 0 ? await teamsLabel(ctx, has) : undefined,
    });
    if (outcome) {
      st.outcomes.set(card._id, outcome);
      if (!st.carry.sourceCardId && outcome.outcome === "alreadySo") st.carry.sourceCardId = card._id;
    } else waiting.push(card);
  }
  if (waiting.length === 0) return;
  let source = st.hints.sourceCardId ?? st.carry.sourceCardId;
  let copyTo = waiting;
  if (source === undefined) {
    const head = waiting[0];
    st.outcomes.set(
      head._id,
      await tryCard(head._id, async () => {
        await updateOne(st, head._id, { teamOnCardIds: wanted, regenerateListing: true });
        return applied(head._id);
      }),
    );
    if (st.outcomes.get(head._id)?.outcome !== "applied") {
      // The first card is the one the others copy from: without it they wait for another answer.
      const reason = (st.outcomes.get(head._id) as { reason?: string }).reason ?? "That didn't save.";
      for (const card of waiting) st.outcomes.set(card._id, refused(card._id, reason));
      return;
    }
    source = head._id;
    st.carry.sourceCardId = head._id;
    copyTo = waiting.slice(1);
  }
  if (copyTo.length === 0) return;
  try {
    await applyTeamToPlayerCardsImpl(ctx, st.userId, {
      sourceCardId: source,
      teamIds: wanted,
      cardIds: copyTo.map((c) => c._id),
    });
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of copyTo) st.outcomes.set(card._id, refused(card._id, reason));
    return;
  }
  for (const card of copyTo) {
    const now = await ctx.db.get(card._id);
    const has = now?.teamOnCardIds ?? [];
    const done = has.length === wanted.length && wanted.every((t) => has.includes(t));
    st.outcomes.set(
      card._id,
      done ? applied(card._id) : refused(card._id, "This card isn't on the same team line, or has a team already."),
    );
  }
}

async function noTeamFlow(st: PageState): Promise<void> {
  for (const card of st.live) {
    const has = card.teamOnCardIds ?? [];
    const outcome = classifyAgainstEndState({
      cardId: card._id,
      // NEO-1109 — a stamped card still holding team text is not done: the write clears it.
      inEndState:
        has.length === 0 && card.teamNoneConfirmedAt !== undefined && (card.pendingTeamNames?.length ?? 0) === 0,
      linkedTo: has.length > 0 ? await teamsLabel(st.ctx, has) : undefined,
    });
    if (outcome) {
      st.outcomes.set(card._id, outcome);
      continue;
    }
    st.outcomes.set(
      card._id,
      await tryCard(card._id, async () => {
        const { confirmed } = await confirmCardNoTeamImpl(st.ctx, st.userId, {
          cardId: card._id,
          regenerateListing: true,
        });
        return confirmed ? applied(card._id) : refused(card._id, "This card has a team, so it can't be marked No Team.");
      }),
    );
  }
}

/** The one card an answer is for. Every other card it lists is refused. */
async function oneCard(
  st: PageState,
  write: (card: Card) => Promise<CardOutcome>,
): Promise<void> {
  const target = cardIdOf(st.answer);
  for (const card of st.live) {
    if (card._id !== target) {
      st.outcomes.set(card._id, refused(card._id, NOT_THIS_CARD));
      continue;
    }
    st.outcomes.set(card._id, await tryCard(card._id, () => write(card)));
  }
}

const SET_NAME_BLANK = "Type the set name for titles.";

async function rowTitlesFlow(
  st: PageState,
  answer: Extract<AnswerInput, { kind: "setNameInTitles" }>,
): Promise<void> {
  const name = answer.listingShortName.trim();
  const reasonAll = (reason: string) => {
    for (const card of st.live) st.outcomes.set(card._id, refused(card._id, reason));
  };
  if (st.live.length === 0) return;
  if (!name) return reasonAll(SET_NAME_BLANK);
  try {
    const { openCardRetitled, scheduled } = await applySetNameToTitlesImpl(st.ctx, {
      leafId: answer.leafId,
      cardId: answer.cardId,
      listingShortName: name,
      regenerateListing: true,
    });
    if (scheduled) st.scheduled += 1;
    const done = openCardRetitled || scheduled;
    for (const card of st.live) st.outcomes.set(card._id, done ? applied(card._id) : already(card._id));
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    reasonAll(reason);
  }
}

async function autographFlow(
  st: PageState,
  answer: Extract<AnswerInput, { kind: "autographFormat" }>,
): Promise<void> {
  const { ctx } = st;
  if (st.live.length === 0) return;
  const done = (card: Card) => card.features?.autographed === answer.format;
  if (answer.scope === "card") {
    for (const card of st.live) {
      if (done(card)) {
        st.outcomes.set(card._id, already(card._id));
        continue;
      }
      st.outcomes.set(
        card._id,
        await tryCard(card._id, async () => {
          await setCardFeatureImpl(ctx, {
            cardChecklistId: card._id,
            key: "autographed",
            value: answer.format,
            regenerateListing: true,
          });
          return applied(card._id);
        }),
      );
    }
    return;
  }
  const leaves = new Set(st.live.map((c) => c.selectorOptionId as string));
  if (leaves.size > 1) {
    for (const card of st.live) {
      st.outcomes.set(card._id, refused(card._id, "A row's format is for the cards of one row; name one row's cards."));
    }
    return;
  }
  const leafId = st.live[0]?.selectorOptionId;
  if (leafId === undefined) return;
  const open = st.live.filter((c) => !done(c));
  for (const card of st.live) if (done(card)) st.outcomes.set(card._id, already(card._id));
  if (open.length === 0) return;
  try {
    await setAutographFormatImpl(ctx, { selectorOptionId: leafId, value: answer.format, regenerateListing: true });
    st.scheduled += 1;
    for (const card of open) st.outcomes.set(card._id, applied(card._id));
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of open) st.outcomes.set(card._id, refused(card._id, reason));
  }
}

async function tagFlow(st: PageState, answer: Extract<AnswerInput, { kind: "tag" }>): Promise<void> {
  if (st.live.length === 0) return;
  const cardId = answer.cardId ?? st.live[0]?._id;
  if (cardId === undefined) return;
  try {
    const result = await saveTagImpl(st.ctx, {
      token: answer.token,
      ...(answer.chip !== undefined ? { chip: answer.chip } : {}),
      ...(answer.name !== undefined ? { name: answer.name } : {}),
      cardId,
    });
    if (result.scheduled) st.scheduled += 1;
    const done = result.scheduled || result.openCardRetitled;
    for (const card of st.live) st.outcomes.set(card._id, done ? applied(card._id) : already(card._id));
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of st.live) st.outcomes.set(card._id, refused(card._id, reason));
  }
}

async function addStintFlow(st: PageState, answer: Extract<AnswerInput, { kind: "addStint" }>): Promise<void> {
  try {
    const counts = await appendCareerStintsImpl(st.ctx, [
      {
        playerId: answer.playerId,
        teamId: answer.teamId,
        fromYear: answer.fromYear,
        ...(answer.toYear !== undefined ? { toYear: answer.toYear } : {}),
        ...roleField(answer.role),
      },
    ]);
    for (const card of st.live) {
      st.outcomes.set(
        card._id,
        counts.added > 0
          ? applied(card._id)
          : counts.existing > 0
            ? already(card._id)
            : refused(card._id, "That stint can't go on this player's career (the team, the sport or the years don't fit)."),
      );
    }
  } catch (error) {
    const reason = reasonOf(error);
    if (reason === null) throw error;
    for (const card of st.live) st.outcomes.set(card._id, refused(card._id, reason));
  }
}

/** Every answer kind, to the production write the tile calls. */
async function dispatch(st: PageState): Promise<void> {
  const { ctx, answer } = st;
  switch (answer.kind) {
    case "linkPlayer":
      return await nameFlow(st, {
        kind: "player",
        printed: answer.printed,
        sportId: answer.sportId,
        apply: { kind: "linkPlayer", playerId: answer.playerId },
        head: {
          kind: "linkPlayer",
          playerId: answer.playerId,
          ...(answer.addSetSport ? { addSetSport: true as const } : {}),
          ...(answer.saveAsAlias ? { saveAsAlias: true as const } : {}),
        },
        offered: st.hints.offered === true,
        ...(st.hints.proven !== undefined ? { proven: st.hints.proven } : {}),
        ...(st.hints.proofLeafId !== undefined ? { proofLeafId: st.hints.proofLeafId } : {}),
      });
    case "createPlayer":
      return await createPlayerFlow(st, answer);
    case "notEntity": {
      // "Not a player" or "Not a team": the answer names no kind, its question's key does (`nameKeyOf`).
      const kind = answer.key.startsWith("team|") ? "team" : answer.key.startsWith("player|") ? "player" : null;
      if (kind === null) {
        for (const card of st.live) st.outcomes.set(card._id, refused(card._id, NOT_A_NAME_KEY));
        return;
      }
      return await nameFlow(st, {
        kind,
        printed: answer.printed,
        sportId: answer.sportId,
        apply: { kind: "notEntity" },
        head: { kind: "notEntity" },
      });
    }
    case "linkTeam":
      return await nameFlow(st, {
        kind: "team",
        printed: answer.printed,
        sportId: answer.sportId,
        apply: { kind: "linkTeam", teamId: answer.teamId },
        head: {
          kind: "linkTeam",
          teamId: answer.teamId,
          ...(answer.saveAsAlias ? { saveAsAlias: true as const } : {}),
        },
      });
    case "editNames":
      return await oneCard(st, async (card) => {
        // The tile submits its field trimmed, with a line break as one space; the same text is compared and written here.
        const text = answer.text.replace(/(?:\r?\n)+/g, " ").trim();
        // The names the card shows are already this text: nothing to write.
        if (cardPlayerNamesText(card) === text) return already(card._id);
        await editCardNamesImpl(ctx, st.userId, { cardId: card._id, text });
        return applied(card._id);
      });
    case "setTeams":
      return await setTeamsFlow(st, answer.teamIds);
    case "noTeam":
      return await noTeamFlow(st);
    case "pickSource":
      return await oneCard(st, async (card) => {
        if (!entryFor(card, answer.field)) {
          // NEO-1020 — with no disagreement open, "already so" only when the card holds that value.
          return (await cardHoldsValue(ctx, card, answer.field, answer.value))
            ? already(card._id)
            : refused(card._id, NO_DISAGREEMENT);
        }
        await pickSourceValueImpl(ctx, st.userId, {
          cardId: card._id,
          field: answer.field,
          value: answer.value,
        });
        return applied(card._id);
      });
    case "cardName":
      return await oneCard(st, async (card) => {
        const name = answer.name.replace(/\s+/g, " ").trim();
        if (!hasCardName(name)) return refused(card._id, "Type what this card is, like Checklist or Team Card.");
        if (card.cardName === name) return already(card._id);
        await updateOne(st, card._id, { cardName: name, regenerateListing: true });
        return applied(card._id);
      });
    case "title":
      return await oneCard(st, async (card) => {
        const title = oneLine(answer.title).trim();
        if (card.listingTitle === title) return already(card._id);
        await updateOne(st, card._id, { listingTitle: title });
        return applied(card._id);
      });
    case "caption":
      return await oneCard(st, async (card) => {
        const caption = oneLine(answer.caption);
        const checked = normalizeStickerCaption(caption);
        if (checked.ok && card.stickerCaption === checked.caption) return already(card._id);
        await updateOne(st, card._id, { stickerCaption: caption });
        return applied(card._id);
      });
    case "variation":
      return await oneCard(st, async (card) => {
        const next = answer.variation.trim();
        if (next === (card.cardVariation ?? "").trim()) return already(card._id);
        await updateOne(st, card._id, { cardVariation: next, regenerateListing: true });
        return applied(card._id);
      });
    case "autographFormat":
      return await autographFlow(st, answer);
    case "setNameInTitles":
      return await rowTitlesFlow(st, answer);
    case "addStint":
      return await addStintFlow(st, answer);
    case "addToCareer":
      return await oneCard(st, async (card) => {
        const player = await ctx.db.get(answer.playerId);
        if (!player) return refused(card._id, "That player is gone.");
        const before = player.teamYears?.length ?? 0;
        await saveCardImpl(ctx, { cardId: card._id, gaps: [{ playerId: answer.playerId, teamId: answer.teamId }] });
        const after = (await ctx.db.get(answer.playerId))?.teamYears?.length ?? 0;
        if (after > before) return applied(card._id);
        // Nothing was added: the career already holds the pair (the coverage the tile reads), or the gap isn't open on this card.
        const setYear = await findSetYearForSelectorOption(ctx, card.selectorOptionId);
        const role = hasAttribute(card.attributes, "MGR") ? ("manager" as const) : undefined;
        const [pair] = await computeCoverage(ctx, {
          sportId: card.sportId,
          setYear: setYear ?? null,
          pairs: [{ playerId: answer.playerId, teamId: answer.teamId, ...(role ? { role } : {}) }],
        });
        return pair?.covered ? already(card._id) : refused(card._id, "That gap isn't open on this card.");
      });
    case "relink":
      return await oneCard(st, async (card) => {
        const ids = card.playerIds ?? [];
        if (ids.includes(answer.toPlayerId) && !ids.includes(answer.fromPlayerId)) return already(card._id);
        if (!ids.includes(answer.fromPlayerId)) {
          return refused(card._id, `${await playerLabel(ctx, answer.fromPlayerId)} isn't on this card.`);
        }
        const next = [...new Set(ids.map((id) => (id === answer.fromPlayerId ? answer.toPlayerId : id)))];
        await updateOne(st, card._id, { playerIds: next, regenerateListing: true });
        return applied(card._id);
      });
    case "usePrintRun":
      for (const card of st.live) {
        st.outcomes.set(
          card._id,
          await tryCard(card._id, async () => {
            await usePrintRunImpl(ctx, { cardId: card._id });
            const now = await ctx.db.get(card._id);
            const same =
              now?.printRun === card.printRun &&
              JSON.stringify(now?.attributes ?? []) === JSON.stringify(card.attributes ?? []);
            return same ? already(card._id) : applied(card._id);
          }),
        );
      }
      return;
    case "tag":
      return await tagFlow(st, answer);
  }
}

// ─── scheduled chains ──────────────────────────────────────────────────────

type ScheduledRow = { _id: string; name: string; args: unknown[] };

/** The newest scheduled functions, to tell the ones a page adds from the ones already waiting. */
async function recentScheduled(ctx: MutationCtx): Promise<ScheduledRow[]> {
  const rows = await ctx.db.system.query("_scheduled_functions").order("desc").take(100);
  return rows.map((r) => ({ _id: r._id as string, name: r.name, args: r.args as unknown[] }));
}

/** Rows to run inline on a dry run: one page of a chain the answer scheduled, so the preview shows its titles. */
const PREVIEW_PAGE = 100;

async function previewChains(ctx: MutationCtx, added: readonly ScheduledRow[]): Promise<void> {
  for (const row of added) {
    const arg = row.args[0];
    if (arg === undefined || typeof arg !== "object") continue;
    // The deployment names a function "module.js:name"; a test names it "module:name".
    const name = row.name.replace(/\.js(?=:)/, "");
    if (name.endsWith("tidyCards:retitleLeafPage")) {
      await retitleLeafPageImpl(ctx, arg as RetitleLeafPageArgs, PREVIEW_PAGE);
    } else if (name.endsWith("attributeTags:retitleTagPage")) {
      await retitleTagPageImpl(ctx, arg as RetitleTagPageArgs, PREVIEW_PAGE);
    } else if (name.endsWith("autographFormat:cascadeAutographFormat")) {
      await cascadeAutographFormatPageImpl(ctx, {
        ...(arg as CascadeAutographFormatPageArgs),
        scanLimit: PREVIEW_PAGE,
      });
    }
  }
}

async function runPage(
  ctx: MutationCtx,
  args: {
    userId: string;
    setId: Id<"selectorOptions">;
    answer: AnswerInput;
    cardIds: Id<"cardChecklist">[];
    first: boolean;
    dryRun: boolean;
    hints?: Hints;
  },
): Promise<PageOut> {
  const { answer } = args;
  const cap = isRowLevel(answer) ? ANSWER_CARDS_MAX : ANSWER_PAGE;
  if (args.cardIds.length > cap) {
    throw new ConvexError(`A page of this answer holds at most ${cap} cards.`);
  }
  if (isRowLevel(answer) && !args.first) {
    throw new ConvexError("A row-level answer runs in one page.");
  }
  const base = { key: answer.key, printed: printedOf(answer) };
  const outcomes = new Map<string, CardOutcome>();
  const live: Card[] = [];
  const setOfLeaf = new Map<string, Id<"selectorOptions"> | undefined>();
  for (const id of args.cardIds) {
    const card = await ctx.db.get(id);
    if (!card) {
      outcomes.set(id, refused(id, "That card is gone. Refresh and try again."));
      continue;
    }
    const leaf = card.selectorOptionId as string;
    if (!setOfLeaf.has(leaf)) setOfLeaf.set(leaf, await findSetForSelectorOption(ctx, card.selectorOptionId));
    if (setOfLeaf.get(leaf) !== args.setId) {
      outcomes.set(id, refused(id, "That card isn't in this set."));
      continue;
    }
    live.push(card);
  }
  // An id the answer carries (cardId, leafId) is acted on by the write, so it has to be a card or a
  // checklist of this set's own cards named on the page: otherwise the whole page is refused, nothing written.
  // A card the answer carries that sits on another page is checked on its own page; the cards here are
  // refused as not-this-card by their kind (a one-card kind) or never share a page with it (a row-level answer is one page).
  const carried = cardIdOf(answer);
  const carriedProblem =
    carried !== undefined && args.cardIds.includes(carried) && !live.some((c) => c._id === carried)
      ? CARRIED_NOT_IN_SET
      : answer.kind === "setNameInTitles" && !live.some((c) => c.selectorOptionId === answer.leafId)
        ? LEAF_NOT_IN_SET
        : null;
  if (carriedProblem !== null) {
    for (const card of live) outcomes.set(card._id, refused(card._id, carriedProblem));
    const cards = tallyCards(
      args.cardIds.map((id) => outcomes.get(id) ?? refused(id, "Nothing was written for this card.")),
    );
    return { result: resultFromCards(base, cards, { titles: [] }) };
  }
  const before = new Map(live.map((c) => [c._id as string, c.listingTitle ?? ""] as const));
  // Only a dry run reads the deployment's queue (to preview the chains it would start); a real run reports what the writes return.
  const scheduledBefore = args.dryRun ? new Set((await recentScheduled(ctx)).map((r) => r._id)) : null;

  const st: PageState = {
    ctx,
    userId: args.userId,
    setId: args.setId,
    answer,
    first: args.first,
    hints: args.hints ?? {},
    live,
    outcomes,
    carry: {},
    scheduled: 0,
  };
  await dispatch(st);

  const added = scheduledBefore
    ? (await recentScheduled(ctx)).filter((r) => !scheduledBefore.has(r._id))
    : [];
  if (args.dryRun) await previewChains(ctx, added);
  const scheduled = args.dryRun ? added.length : st.scheduled;

  const after = new Map<string, string>();
  for (const card of live) {
    const now = await ctx.db.get(card._id);
    if (now) after.set(card._id, now.listingTitle ?? "");
  }
  const cards = tallyCards(
    args.cardIds.map(
      (id) => outcomes.get(id) ?? refused(id, "Nothing was written for this card."),
    ),
  );
  const result = resultFromCards(base, cards, {
    titles: diffTitles(before, after),
    ...(scheduled > 0 ? { scheduled } : {}),
    // A dry run's chain retitles one page of the checklist; say how many cards it looked at.
    ...(args.dryRun
      ? {
          previewed: {
            n: isRowLevel(answer) && added.length > 0 ? Math.min(PREVIEW_PAGE, live.length) : args.cardIds.length,
            of: args.cardIds.length,
          },
        }
      : {}),
    ...(st.player ? { player: st.player } : {}),
  });
  const carry =
    st.carry.playerId !== undefined || st.carry.sourceCardId !== undefined ? { carry: st.carry } : {};
  return { result, ...carry };
}

/**
 * One page of one answer, in one transaction. A dry run throws
 * `ConvexError({dryRunResult})` after the work, which rolls back every write and
 * scheduled call; the caller reads the result off the error.
 */
export const applyAnswerPage = internalMutation({
  args: {
    userId: v.string(),
    setId: v.id("selectorOptions"),
    answer: answerValidator,
    cardIds: v.array(v.id("cardChecklist")),
    first: v.boolean(),
    dryRun: v.boolean(),
    hints: v.optional(hintsValidator),
  },
  returns: pageOutValidator,
  handler: async (ctx, args): Promise<PageOut> => {
    const out = await runPage(ctx, args);
    if (args.dryRun) throw new ConvexError({ dryRunResult: out });
    return out;
  },
});

// ─── what the action reads first ───────────────────────────────────────────

/**
 * The first of the named cards that sits in the set, and the checklist it is on,
 * for the facts the lookup is read with. A card of another set is never read.
 * Internal.
 */
export const answerCardLeaf = internalQuery({
  args: { setId: v.id("selectorOptions"), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.union(v.object({ cardId: v.id("cardChecklist"), leafId: v.id("selectorOptions") }), v.null()),
  handler: async (ctx, args) => {
    const setOfLeaf = new Map<string, Id<"selectorOptions"> | undefined>();
    for (const cardId of args.cardIds) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const leaf = card.selectorOptionId as string;
      if (!setOfLeaf.has(leaf)) setOfLeaf.set(leaf, await findSetForSelectorOption(ctx, card.selectorOptionId));
      if (setOfLeaf.get(leaf) === args.setId) return { cardId, leafId: card.selectorOptionId };
    }
    return null;
  },
});

/**
 * What the Tidy Up name tile reads before it answers: the players the lookup
 * offers (`offeredIds` in `PlayerNameRow`) and what it found for a new player
 * (`seen`). Same read as `tidyLookups.nameLookup`, without the sign-in. Internal.
 */
export const answerNameLookup = internalQuery({
  args: {
    cardId: v.id("cardChecklist"),
    name: v.string(),
    sportId: v.id("selectorOptions"),
    historyPlayerIds: v.optional(v.array(v.id("players"))),
    preselect: v.optional(
      v.object({
        playerId: v.id("players"),
        sportId: v.id("selectorOptions"),
        sportValue: v.string(),
        reason: v.union(v.literal("priorYearProduct"), v.literal("onlyNamesake")),
      }),
    ),
    full: v.optional(v.literal(true)),
  },
  returns: v.object({
    offeredPlayerIds: v.array(v.id("players")),
    seen: v.optional(createPlayerEnrichmentValidator),
  }),
  handler: async (ctx, args) => {
    const lookup = await nameLookupAnswer(ctx, { ...args, kind: "player" });
    const enrichment = lookup.enrichment;
    const offered = [
      ...(enrichment?.preselect ? [enrichment.preselect.playerId] : []),
      ...(enrichment?.existingCandidates ?? []).map((c) => c.playerId),
    ];
    const seen =
      enrichment &&
      (enrichment.isHallOfFame !== undefined || (enrichment.careerTeams?.length ?? 0) > 0)
        ? {
            ...(enrichment.isHallOfFame !== undefined ? { isHallOfFame: enrichment.isHallOfFame } : {}),
            ...(enrichment.careerTeams
              ? {
                  careerTeams: enrichment.careerTeams.map((ct) => ({
                    name: ct.name,
                    fromYear: ct.fromYear,
                    ...(ct.toYear !== undefined ? { toYear: ct.toYear } : {}),
                    ...(ct.wikidataId !== undefined ? { wikidataId: ct.wikidataId } : {}),
                  })),
                }
              : {}),
          }
        : undefined;
    return { offeredPlayerIds: offered, ...(seen ? { seen } : {}) };
  },
});

// ─── the action ────────────────────────────────────────────────────────────

/** The facts a name's lookup is read with (the set's history, the obvious candidate), once per checklist per call. */
type FactsCache = Map<string, Map<string, GateItem>>;

async function gateItemFor(
  ctx: ActionCtx,
  cache: FactsCache,
  leafId: Id<"selectorOptions">,
  name: string,
): Promise<GateItem | undefined> {
  let items = cache.get(leafId);
  if (!items) {
    items = new Map();
    try {
      const facts = await tidyLeafFactsImpl(ctx, { selectorOptionId: leafId });
      takeFactsInto(facts, items, new Set());
    } catch {
      // Missing data is not a claim: the name is read without it.
    }
    cache.set(leafId, items);
  }
  return items.get(nameKeyOf("player", name));
}

/** What a name answer reads before its pages: the lookup (as the tile reads it), and the history proof an offered pick needs. */
async function nameHints(
  ctx: ActionCtx,
  cache: FactsCache,
  setId: Id<"selectorOptions">,
  answer: Extract<AnswerInput, { kind: "linkPlayer" | "createPlayer" }>,
): Promise<Hints> {
  // The first named card that is in this set; a card of another set is never read for the lookup or the proof.
  const first = await ctx.runQuery(internal.tidyAnswers.answerCardLeaf, { setId, cardIds: answer.cardIds });
  if (!first) return {};
  const { cardId, leafId } = first;
  let lookup: { offeredPlayerIds: Id<"players">[]; seen?: Infer<typeof createPlayerEnrichmentValidator> };
  try {
    const gate = await gateItemFor(ctx, cache, leafId, answer.printed);
    lookup = await ctx.runQuery(internal.tidyAnswers.answerNameLookup, {
      cardId,
      name: answer.printed,
      sportId: answer.sportId,
      ...((gate?.historyPlayerIds?.length ?? 0) > 0 ? { historyPlayerIds: gate?.historyPlayerIds } : {}),
      ...(gate?.preselect ? { preselect: gate.preselect } : {}),
      // "Add as new player" asks the full lookup, as the tile's Add anyway does.
      ...(answer.kind === "createPlayer" ? { full: true as const } : {}),
    });
  } catch {
    // A lookup that failed or never ran blocks nothing.
    return {};
  }
  if (answer.kind === "createPlayer") return lookup.seen ? { enrichment: lookup.seen } : {};
  const offered = lookup.offeredPlayerIds.includes(answer.playerId);
  if (!offered) return {};
  // `answerOfferedName`'s order: the cheap probe first, the history scan only when it says so.
  let proven = false;
  const probe = await ctx.runQuery(internal.tidyNames.offeredProofProbe, {
    cardId,
    name: answer.printed,
    sportId: answer.sportId,
    playerId: answer.playerId,
  });
  if (probe.needsProof && probe.selectorOptionId) {
    try {
      proven = await setHistoryOffersPlayer(
        ctx,
        probe.selectorOptionId,
        nameAndKey(answer.printed).name,
        answer.playerId,
      );
    } catch {
      proven = false;
    }
  }
  return { offered: true, proven, proofLeafId: probe.selectorOptionId ?? leafId };
}

/** What a page that threw (not a dry run) says for its cards. */
function pageRefusal(
  base: { key: string; printed?: string },
  error: unknown,
  cardIds: readonly string[],
): AnswerResult {
  const reason = error instanceof ConvexError && typeof error.data === "string"
    ? error.data
    : "That didn't save. Try again.";
  return refusedResult(base, reason, cardIds);
}

/** The result a dry run's thrown `ConvexError` carries, or `null` when the error is anything else. */
function dryRunResultOf(error: unknown): PageOut | null {
  if (!(error instanceof ConvexError)) return null;
  const data = error.data as { dryRunResult?: PageOut } | string | undefined;
  return typeof data === "object" && data !== null && data.dryRunResult ? data.dryRunResult : null;
}

async function runAnswer(
  ctx: ActionCtx,
  args: { userId: string; setId: Id<"selectorOptions">; dryRun: boolean },
  cache: FactsCache,
  input: AnswerInput,
): Promise<AnswerResult> {
  const base = { key: input.key, printed: printedOf(input) };
  const capped = cardCapRefusal(input.cardIds.length);
  if (capped) return refusedResult(base, capped);
  const cardIds = [...new Set(input.cardIds)];
  const innerCapped = innerCapRefusal(input);
  if (innerCapped) return refusedResult(base, innerCapped, cardIds);
  const carried = cardIdOf(input);
  if (carried !== undefined && !cardIds.includes(carried)) return refusedResult(base, NOT_IN_LIST, cardIds);

  let hints: Hints = {};
  if (input.kind === "linkPlayer" || input.kind === "createPlayer") {
    hints = await nameHints(ctx, cache, args.setId, input);
  }

  const size = isRowLevel(input) ? ANSWER_CARDS_MAX : ANSWER_PAGE;
  const pages: AnswerResult[] = [];
  for (let at = 0; at < cardIds.length; at += size) {
    const page = cardIds.slice(at, at + size);
    try {
      const out: PageOut = await ctx.runMutation(internal.tidyAnswers.applyAnswerPage, {
        userId: args.userId,
        setId: args.setId,
        answer: input,
        cardIds: page,
        first: at === 0,
        dryRun: args.dryRun,
        hints,
      });
      pages.push(out.result);
      if (out.carry) hints = { ...hints, ...out.carry };
    } catch (error) {
      const previewed = dryRunResultOf(error);
      if (previewed) {
        // A dry run shows the first page only.
        const merged = mergePageResults(input.key, [previewed.result]);
        return { ...merged, previewed: { n: previewed.result.previewed?.n ?? page.length, of: cardIds.length } };
      }
      pages.push(pageRefusal(base, error, page));
    }
    if (args.dryRun) break;
  }
  const merged = mergePageResults(input.key, pages);
  return args.dryRun ? { ...merged, previewed: { n: merged.previewed?.n ?? Math.min(size, cardIds.length), of: cardIds.length } } : merged;
}

async function answerPass(
  ctx: ActionCtx,
  args: { setId: Id<"selectorOptions">; answers: AnswerInput[]; dryRun?: boolean },
  userId: string,
): Promise<AnswersResult> {
  assertAnswerCount(args.answers.length);
  const dryRun = args.dryRun === true;
  const cache: FactsCache = new Map();
  const results: AnswerResult[] = [];
  for (const input of args.answers) {
    results.push(await runAnswer(ctx, { userId, setId: args.setId, dryRun }, cache, input));
  }
  return { dryRun, results };
}

/**
 * Admin: apply answers to a set's questions. `dryRun` runs every write and rolls
 * it back, so the result says what each answer would do.
 */
export const answer = action({
  args: {
    setId: v.id("selectorOptions"),
    answers: v.array(answerValidator),
    dryRun: v.optional(v.boolean()),
  },
  returns: answersResultValidator,
  handler: async (ctx, args): Promise<AnswersResult> => {
    const userId = await requireAdmin(ctx);
    return await answerPass(ctx, args, userId);
  },
});

/** The same for a user the server names (the MCP, the set-building executor). Internal. */
export const answerAs = internalAction({
  args: {
    userId: v.string(),
    setId: v.id("selectorOptions"),
    answers: v.array(answerValidator),
    dryRun: v.optional(v.boolean()),
  },
  returns: answersResultValidator,
  handler: async (ctx, args): Promise<AnswersResult> => {
    return await answerPass(ctx, args, args.userId);
  },
});
