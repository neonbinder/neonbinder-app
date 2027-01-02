/**
 * NEO-906 (1c) — the whole-set worklist's grouping, pure.
 *
 * Tidy Up asks one card at a time. A person (or an LLM with no screens) wants
 * the set's open work grouped by what is being asked: one printed name on 40
 * cards is ONE question, not 40. This module turns the cards the per-card rule
 * (`deriveCardAttention`) already flagged into those questions. It decides no
 * attention: every kind here is an item kind `deriveCardAttention` raised, and
 * a kind it does not know is grouped per card, never dropped.
 *
 * Scopes (plan D6):
 *  - names group set-wide: `player|<nameKey>|<sportId>` and
 *    `team|<nameKey>|<sportId>` (`nameKeyOf` is the open pass's own key). Each
 *    card carries its teams and the question says whether they differ
 *    (`teamsDiffer`), so two players of one name on different teams read as
 *    two lists, and an answer takes the cards it is for (NEO-862);
 *  - `noTeam` groups by leaf and the card's team line (`teamLineKey`), the
 *    cards Tidy Up's "Apply to all" shares one answer between: a real team line
 *    (`hasTeamLine`) and a card still teamless on it (`isTeamlessOnLine`). A card
 *    with no players, or with a player name waiting, asks its own question;
 *  - autograph, print run and title cut are about the row, so one per leaf;
 *  - an unknown tag token is one question across the whole call
 *    (`unknownTag|<normalizeTagToken>`): an answer saves the token's meaning
 *    globally, so every card carrying it is on the one question, and a card
 *    carrying two tokens is on two;
 *  - everything else is about the one card.
 *
 * A card waiting on the automatic team lookup asks nothing yet (D8): the caller
 * counts it and this module leaves it out. NEO-1147: with `includeWaiting` its
 * waiting NAMES are asked too (an answer is accepted before the lookup ends),
 * marked `awaiting`; nothing else about a waiting card is asked.
 *
 * NEO-1086 — a caller can page inside one grouping: the order is parallel
 * holders, pink, then the first card that asks, so a place in it
 * (`QuestionPosition`) is read off the card and still means the same after
 * other questions have been answered and left the list.
 *
 * No server import: ids are plain strings, so the web, a test and the action
 * read one definition.
 */
import type { TidyAttentionItem } from "../features/cardAttention";
import { AUTOGRAPH_FORMATS } from "../features/deriveCardFeatures";
import { LISTING_TITLE_MAX } from "../features/listingLimits";
import { compareCardNumbers } from "../../lib/cards/card-number";
import { normalizeTagToken } from "./attributeTags";
import { nameKeyOf } from "./tidyOpenPass";
import { idSetKey } from "./teamFill";
import { hasTeamLine, isTeamlessOnLine, teamLineKey } from "./teamLine";
import { hash53 } from "./pickLines";

/** Cards one question lists; `cardsMore` says how many it left off. */
export const QUESTION_CARDS_MAX = 200;
/** Questions one `setWorklist` call returns; past it the call says how many more. */
export const WORKLIST_QUESTIONS_MAX = 1000;
/** NEO-1094 — the longest key a question carries: the longest an answer may echo. */
export const QUESTION_KEY_MAX = 300;

/**
 * NEO-1094 — `key` as it is when an answer can echo it, else its start and a
 * hash of the whole. The same key always shortens the same way, so pages still
 * merge by it.
 */
export function questionKey(key: string): string {
  if (key.length <= QUESTION_KEY_MAX) return key;
  const tail = `~${hash53(key)}`;
  let end = QUESTION_KEY_MAX - tail.length;
  // Never half of a surrogate pair: a lone surrogate is not a string Convex stores.
  const last = key.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${key.slice(0, end)}${tail}`;
}

/** The characters of a card number a position compares (and a page cursor carries). */
const POSITION_NUMBER_MAX = 24;
/** Each listed question of the cursor's card, as this many characters of its key's hash. */
const MARK_LENGTH = 4;

const markOf = (key: string): string => hash53(key).slice(-MARK_LENGTH).padStart(MARK_LENGTH, "0");
/** Most of one card's questions a page may stop after, so a cursor stays under 200 characters. */
const LISTED_MAX = 16;
/** `QuestionPosition.listed` once every question of the card has been listed. */
const ALL_LISTED = "*";

/**
 * Where a page stopped: the order's terms (holder, pink, the leaf among those
 * grouped, the first card that asks) and which of that card's questions have
 * been listed.
 */
export type QuestionPosition = {
  holds: boolean;
  fix: boolean;
  leaf: number;
  cardNumber: string;
  createdAt: number;
  cardId: string;
  listed: string;
};

/** The order two cards are handed to the grouping in, inside one leaf: by number, then as made. */
export function compareQuestionCards(
  a: { cardNumber: string; createdAt: number; cardId: string },
  b: { cardNumber: string; createdAt: number; cardId: string },
): number {
  return (
    compareCardNumbers(
      a.cardNumber.slice(0, POSITION_NUMBER_MAX),
      b.cardNumber.slice(0, POSITION_NUMBER_MAX),
    ) ||
    a.createdAt - b.createdAt ||
    (a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0)
  );
}

type Place = Omit<QuestionPosition, "listed">;

function placeOf(question: Question, leafIndex: (leafId: string) => number): Place {
  return {
    holds: question.holdsParallels,
    fix: question.level === "fix",
    leaf: leafIndex(question.first.leafId),
    cardNumber: question.first.cardNumber.slice(0, POSITION_NUMBER_MAX),
    createdAt: question.first.createdAt,
    cardId: question.first.cardId,
  };
}

const comparePlaces = (a: Place, b: Place): number =>
  Number(b.holds) - Number(a.holds) ||
  Number(b.fix) - Number(a.fix) ||
  a.leaf - b.leaf ||
  compareQuestionCards(a, b);

/**
 * The questions of `ordered` (a grouping's own output) still to list after
 * `position`. `leafIndex` is the leaf's place in the order the cards were given.
 */
export function questionsAfter(
  ordered: readonly Question[],
  position: QuestionPosition,
  leafIndex: (leafId: string) => number,
): Question[] {
  const whole = position.listed === ALL_LISTED;
  const listed = new Set<string>();
  for (let at = 0; at < position.listed.length; at += MARK_LENGTH) {
    listed.add(position.listed.slice(at, at + MARK_LENGTH));
  }
  return ordered.filter((question) => {
    const order = comparePlaces(placeOf(question, leafIndex), position);
    return order > 0 || (order === 0 && !whole && !listed.has(markOf(question.key)));
  });
}

/**
 * How many of `ordered` a page cut at `wanted` lists: `wanted`, unless stopping
 * there would leave more than `LISTED_MAX` questions of one card to remember,
 * when the page takes the rest of that card's questions too.
 */
export function pageLength(
  ordered: readonly Question[],
  wanted: number,
  leafIndex: (leafId: string) => number,
  before?: QuestionPosition,
): number {
  if (wanted <= 0 || wanted >= ordered.length) return Math.min(Math.max(wanted, 0), ordered.length);
  const position = positionAfter(ordered.slice(0, wanted), leafIndex, before);
  if (position.listed !== ALL_LISTED) return wanted;
  let n = wanted;
  while (n < ordered.length && comparePlaces(placeOf(ordered[n], leafIndex), position) === 0) n += 1;
  return n;
}

/**
 * The position after listing `page` (at least one question, in order), which
 * itself carried on after `before`. Past `LISTED_MAX` of one card's questions
 * it reads "the whole card", which `pageLength` makes true.
 */
export function positionAfter(
  page: readonly Question[],
  leafIndex: (leafId: string) => number,
  before?: QuestionPosition,
): QuestionPosition {
  const last = placeOf(page[page.length - 1], leafIndex);
  let listed = before && comparePlaces(before, last) === 0 ? before.listed : "";
  for (const question of page) {
    if (comparePlaces(placeOf(question, leafIndex), last) === 0) listed += markOf(question.key);
  }
  return { ...last, listed: listed.length > LISTED_MAX * MARK_LENGTH ? ALL_LISTED : listed };
}

const CURSOR_PREFIX = "q~";

/**
 * NEO-1086 — a page that stops inside its checklists: which they were (the leaf
 * before the first, "" for the set's start, and how many) and the last question
 * listed. Any other cursor is a leaf id: everything up to it is done.
 */
export type QuestionCursor = { from: string; span: number; after: QuestionPosition };

export function encodeQuestionCursor({ from, span, after }: QuestionCursor): string {
  const head = [
    from,
    span,
    after.holds ? 1 : 0,
    after.fix ? 1 : 0,
    after.leaf,
    after.listed,
    after.createdAt,
    after.cardId,
  ];
  // The card number last: it may hold the separator.
  return `${CURSOR_PREFIX}${head.join("~")}~${after.cardNumber}`;
}

/** Null when `cursor` is not a question cursor. */
export function decodeQuestionCursor(cursor: string): QuestionCursor | null {
  if (!cursor.startsWith(CURSOR_PREFIX)) return null;
  const parts = cursor.slice(CURSOR_PREFIX.length).split("~");
  if (parts.length < 9) return null;
  const [from, span, holds, fix, leaf, listed, createdAt, cardId, ...number] = parts;
  const counts = [Number(span), Number(leaf)];
  if (counts.some((n) => !Number.isInteger(n) || n < 0) || counts[0] < 1) return null;
  return {
    from,
    span: counts[0],
    after: {
      holds: holds === "1",
      fix: fix === "1",
      leaf: counts[1],
      listed,
      createdAt: Number(createdAt),
      cardId,
      cardNumber: number.join("~"),
    },
  };
}

/**
 * NEO-1147 — the names waiting on cards whose automatic team lookup has not
 * ended, each once (`nameKeyOf`). A waiting card has no team name pending
 * (`isAwaitingTeamLookup`), so these are player names.
 */
export function namesAwaitingLookupKeys(
  cards: Iterable<{ awaitingTeamLookup: boolean; pendingPlayerNames?: readonly string[] }>,
): Set<string> {
  const keys = new Set<string>();
  for (const card of cards) {
    if (!card.awaitingTeamLookup) continue;
    for (const name of card.pendingPlayerNames ?? []) {
      if (name.trim().length > 0) keys.add(nameKeyOf("player", name));
    }
  }
  return keys;
}

/** What the grouping reads of one card the rule flagged (a compact projection). */
export type WorklistCard = {
  cardId: string;
  /** The leaf the card was printed in (a guest counts in its home leaf). */
  leafId: string;
  cardNumber: string;
  /** The card row's creation time: the order of cards that share a number. */
  createdAt: number;
  cardName: string;
  level: "fix" | "check";
  items: readonly TidyAttentionItem[];
  playerIds: readonly string[];
  /** Names still waiting on the card (`isTeamlessOnLine` reads them). */
  pendingPlayerNames?: readonly string[];
  teamIds: readonly string[];
  bscTeamName?: string;
  teamCheckOutcome?: string;
  /** `isAwaitingTeamLookup`: counted by the caller, asks nothing yet. */
  awaitingTeamLookup: boolean;
  /** `parallelBuildHold(row) !== null`: the card keeps its parallels from building. */
  holdsParallels: boolean;
  /** Fields a title, caption or variation answer shows. */
  listingTitle?: string;
  stickerCaption?: string;
  cardVariation?: string;
  /** The open `sourceDisagreements`, as stored. */
  sourceDisagreements?: ReadonlyArray<{
    field: string;
    values: ReadonlyArray<{ value: readonly string[]; sources: readonly string[] }>;
  }>;
};

export type QuestionTeam = { teamId: string; name: string };

/** One card on a question. */
export type QuestionCard = {
  cardId: string;
  leafId: string;
  cardNumber: string;
  cardName: string;
  /** The teams printed on the card (all of them), so same-name players can be told apart. */
  teams: QuestionTeam[];
  /** What this card's own item says (a length, a printed spelling, the print runs it holds). */
  detail?: Record<string, unknown>;
  /** NEO-1147: the card's automatic team lookup has not ended. */
  awaiting?: true;
};

/** A question before its evidence and answers are attached. */
export type Question = {
  key: string;
  level: "fix" | "check";
  kind: string;
  /** A name or tag question: the spelling printed (the first seen). */
  printed?: string;
  /** A name question: the sport it is asked in. */
  sportId?: string;
  /** A row-scoped or `noTeam` question: the leaf it is about. */
  leafId?: string;
  /** At most `QUESTION_CARDS_MAX`, same-team cards together. */
  cards: QuestionCard[];
  cardCount: number;
  cardsMore: number;
  /** A name question whose cards do not all carry the same teams. */
  teamsDiffer?: boolean;
  /** Some card on it keeps its parallels from building (D8: these sort first). */
  holdsParallels: boolean;
  /** NEO-1147: every card on it is still waiting on the team lookup (`includeWaiting` only). */
  awaiting?: true;
  /** The first card that asks it: where it stands in the order. The worklist does not return it. */
  first: { leafId: string; cardNumber: string; createdAt: number; cardId: string };
};

export type GroupOptions = {
  /** NEO-1147: ask the names of cards still waiting on the team lookup too. */
  includeWaiting?: boolean;
  /** The sport a name is asked in, for this leaf (the facts', else the set's). */
  sportOf: (leafId: string, kind: "player" | "team", name: string) => string;
  teamLabel: (teamId: string) => string;
  playerLabel: (playerId: string) => string;
};

type Draft = {
  question: Omit<Question, "cards" | "cardCount" | "cardsMore" | "first">;
  first?: Question["first"];
  cards: Map<string, QuestionCard>;
  order: number;
};

/** The item's own payload, without the discriminants. */
function detailOf(item: TidyAttentionItem): Record<string, unknown> | undefined {
  const rest: Record<string, unknown> = { ...item };
  delete rest.level;
  delete rest.kind;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/**
 * The questions the flagged cards ask. `cards` come in leaf order then card
 * order (`compareQuestionCards`); questions come out holding-parallels first,
 * then pink before blue, otherwise in the order they were first asked.
 */
export function groupQuestions(cards: readonly WorklistCard[], options: GroupOptions): Question[] {
  const drafts = new Map<string, Draft>();
  const draftFor = (
    key: string,
    base: Omit<Question, "key" | "cards" | "cardCount" | "cardsMore" | "holdsParallels" | "first">,
  ): Draft => {
    let draft = drafts.get(key);
    if (!draft) {
      draft = {
        question: { key: questionKey(key), holdsParallels: false, ...base },
        cards: new Map(),
        order: drafts.size,
      };
      drafts.set(key, draft);
    }
    return draft;
  };
  const teamsOf = (card: WorklistCard): QuestionTeam[] =>
    [...new Set(card.teamIds)].map((teamId) => ({ teamId, name: options.teamLabel(teamId) }));
  const add = (draft: Draft, card: WorklistCard, detail?: Record<string, unknown>) => {
    if (card.holdsParallels) draft.question.holdsParallels = true;
    draft.first ??= {
      leafId: card.leafId,
      cardNumber: card.cardNumber,
      createdAt: card.createdAt,
      cardId: card.cardId,
    };
    if (draft.cards.has(card.cardId)) return;
    draft.cards.set(card.cardId, {
      cardId: card.cardId,
      leafId: card.leafId,
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      teams: teamsOf(card),
      ...(detail ? { detail } : {}),
      ...(card.awaitingTeamLookup ? { awaiting: true as const } : {}),
    });
  };

  for (const card of cards) {
    if (card.awaitingTeamLookup && !options.includeWaiting) continue;
    for (const item of card.items) {
      if (card.awaitingTeamLookup && item.kind !== "playerName" && item.kind !== "teamName") continue;
      switch (item.kind) {
        case "playerName":
        case "teamName": {
          const kind = item.kind === "playerName" ? "player" : "team";
          for (const name of item.names) {
            const sportId = options.sportOf(card.leafId, kind, name);
            const draft = draftFor(`${nameKeyOf(kind, name)}|${sportId}`, {
              level: "fix",
              kind: item.kind,
              printed: name.trim(),
              sportId,
            });
            add(draft, card, { printed: name.trim() });
          }
          break;
        }
        case "noTeam": {
          // Tidy Up's "Apply to all" reaches only a card on a real team line that is still
          // teamless (`tidyCards.cardTakesLineTeams`); any other card is its own question.
          const lineKey = teamLineKey(card);
          const shared =
            hasTeamLine(lineKey) &&
            isTeamlessOnLine({
              playerIds: card.playerIds,
              pendingPlayerNames: card.pendingPlayerNames,
              teamOnCardIds: card.teamIds,
            });
          const draft = draftFor(shared ? `noTeam|${card.leafId}|${lineKey}` : `noTeam|${card.cardId}`, {
            level: "fix",
            kind: "noTeam",
            leafId: card.leafId,
          });
          add(draft, card);
          break;
        }
        case "unknownTag": {
          for (const token of item.tokens) {
            const draft = draftFor(`unknownTag|${normalizeTagToken(token)}`, {
              level: item.level,
              kind: "unknownTag",
              printed: token.trim(),
            });
            add(draft, card, { token: token.trim() });
          }
          break;
        }
        case "autograph":
        case "titleCut":
        case "printRun": {
          const draft = draftFor(`${item.kind}|${card.leafId}`, {
            level: item.level,
            kind: item.kind,
            leafId: card.leafId,
          });
          add(draft, card, detailOf(item));
          break;
        }
        case "sourcesDisagree": {
          const open = card.sourceDisagreements?.find((d) => d.field === item.field);
          const draft = draftFor(`sourcesDisagree|${card.cardId}|${item.field}`, {
            level: "fix",
            kind: "sourcesDisagree",
          });
          add(draft, card, { field: item.field, ...(open ? { values: open.values } : {}) });
          break;
        }
        case "careerGap": {
          const draft = draftFor(`careerGap|${card.cardId}|${item.teamId}`, {
            level: "check",
            kind: "careerGap",
          });
          add(draft, card, {
            playerId: item.playerId,
            playerName: options.playerLabel(item.playerId),
            teamId: item.teamId,
            teamName: options.teamLabel(item.teamId),
          });
          break;
        }
        case "titleOverLimit": {
          const draft = draftFor(`titleOverLimit|${card.cardId}`, { level: "fix", kind: item.kind });
          add(draft, card, {
            length: item.length,
            max: LISTING_TITLE_MAX,
            ...(card.listingTitle !== undefined ? { title: card.listingTitle } : {}),
          });
          break;
        }
        case "captionOverLimit": {
          const draft = draftFor(`captionOverLimit|${card.cardId}`, { level: "fix", kind: item.kind });
          add(draft, card, {
            length: item.length,
            ...(card.stickerCaption !== undefined ? { caption: card.stickerCaption } : {}),
          });
          break;
        }
        case "variationOverLimit": {
          const draft = draftFor(`variationOverLimit|${card.cardId}`, { level: "check", kind: item.kind });
          add(draft, card, {
            length: item.length,
            ...(card.cardVariation !== undefined ? { variation: card.cardVariation } : {}),
          });
          break;
        }
        default: {
          // needsName, and any kind a later rule raises: about the one card.
          const draft = draftFor(`${item.kind}|${card.cardId}`, { level: item.level, kind: item.kind });
          add(draft, card, detailOf(item));
        }
      }
    }
  }

  const out = [...drafts.values()].map((draft): Question & { order: number } => {
    let list = [...draft.cards.values()];
    const isName = draft.question.kind === "playerName" || draft.question.kind === "teamName";
    let teamsDiffer: boolean | undefined;
    if (isName) {
      const setKey = (c: QuestionCard) => idSetKey(c.teams.map((t) => t.teamId));
      const sizes = new Map<string, number>();
      const firstSeen = new Map<string, number>();
      list.forEach((c, i) => {
        const key = setKey(c);
        sizes.set(key, (sizes.get(key) ?? 0) + 1);
        if (!firstSeen.has(key)) firstSeen.set(key, i);
      });
      teamsDiffer = sizes.size > 1;
      if (teamsDiffer) {
        // Same-team cards together, the biggest list first: two players of one name read as two lists.
        list = list
          .map((c, i) => ({ c, i }))
          .sort(
            (a, b) =>
              (sizes.get(setKey(b.c)) ?? 0) - (sizes.get(setKey(a.c)) ?? 0) ||
              (firstSeen.get(setKey(a.c)) ?? 0) - (firstSeen.get(setKey(b.c)) ?? 0) ||
              a.i - b.i,
          )
          .map(({ c }) => c);
      }
    }
    return {
      ...draft.question,
      cards: list.slice(0, QUESTION_CARDS_MAX),
      cardCount: list.length,
      cardsMore: Math.max(0, list.length - QUESTION_CARDS_MAX),
      ...(teamsDiffer !== undefined ? { teamsDiffer } : {}),
      ...(list.every((c) => c.awaiting) ? { awaiting: true as const } : {}),
      first: draft.first!,
      order: draft.order,
    };
  });
  out.sort(
    (a, b) =>
      Number(b.holdsParallels) - Number(a.holdsParallels) ||
      Number(b.level === "fix") - Number(a.level === "fix") ||
      a.order - b.order,
  );
  return out.map((entry) => {
    const { order, ...question } = entry;
    void order;
    return question;
  });
}

/** One answer a question accepts, described: the kind and the fields it takes (`?` = optional). */
export type AnswerOption = { kind: string; takes: string[]; note?: string };

/** The cards an answer applies to: required on every answer, 1 to 200. */
const CARD_IDS = "cardIds";
/** A name answer echoes the question's printed spelling and the sport it is asked in. */
const NAME = ["printed", "sportId"];
/** What the "Set name in titles" save covers (NEO-1100): `applySetNameToTitlesImpl` with `regenerateListing`. */
const SET_NAME_NOTE =
  "listingShortName is the whole start of the title: year, brand and set, and the row's own name; it rebuilds every title in the row, hand-typed ones included";

/**
 * The answers each question kind accepts (plan §4, PR 2), as `tidyAnswers.answer`
 * takes them. Every answer also carries the question's `key`. Left out on
 * purpose: Drop Team / Drop Number (the human reviewer's), a team created from
 * a name (not offered yet, D12). An autograph format is searched for first, and
 * is Sticker/Label only when nothing is found (NEO-1100), which that answer says.
 */
const ANSWERS: Record<string, AnswerOption[]> = {
  playerName: [
    { kind: "linkPlayer", takes: [...NAME, "playerId", CARD_IDS, "addSetSport?", "saveAsAlias?"] },
    {
      kind: "createPlayer",
      takes: [...NAME, CARD_IDS, "stints?", "oneNamePlayer?", "excludedCareerTeamNames?"],
    },
    { kind: "notEntity", takes: [...NAME, CARD_IDS] },
    { kind: "editNames", takes: ["text", "cardId", CARD_IDS] },
  ],
  teamName: [
    { kind: "linkTeam", takes: [...NAME, "teamId", CARD_IDS, "saveAsAlias?"] },
    { kind: "noTeam", takes: [CARD_IDS] },
    { kind: "notEntity", takes: [...NAME, CARD_IDS] },
  ],
  noTeam: [
    { kind: "setTeams", takes: ["teamIds", CARD_IDS] },
    { kind: "noTeam", takes: [CARD_IDS] },
  ],
  sourcesDisagree: [
    {
      kind: "pickSource",
      takes: ["cardId", "field", "value", CARD_IDS],
      note: "value is one of the evidence values[].value",
    },
  ],
  needsName: [{ kind: "cardName", takes: ["cardId", "name", CARD_IDS] }],
  autograph: [
    {
      kind: "autographFormat",
      takes: ["format", "scope (row | card)", CARD_IDS],
      note: `format is one of ${AUTOGRAPH_FORMATS.join(", ")}; find it first, from the card's own words, its source, photos or listings; Sticker/Label only when a source shows the card is signed and a real search finds nothing, and say in your report that it was a fallback; never scope row when the row mixes formats or holds any card no source shows is signed`,
    },
  ],
  titleOverLimit: [
    { kind: "title", takes: ["cardId", "title", CARD_IDS] },
    { kind: "setNameInTitles", takes: ["leafId", "cardId", "listingShortName", CARD_IDS], note: SET_NAME_NOTE },
  ],
  captionOverLimit: [{ kind: "caption", takes: ["cardId", "caption", CARD_IDS] }],
  careerGap: [
    { kind: "addStint", takes: ["playerId", "teamId", "fromYear", "toYear?", "role?", CARD_IDS] },
    { kind: "addToCareer", takes: ["cardId", "playerId", "teamId", CARD_IDS] },
    { kind: "relink", takes: ["cardId", "fromPlayerId", "toPlayerId", CARD_IDS] },
  ],
  titleCut: [
    { kind: "setNameInTitles", takes: ["leafId", "cardId", "listingShortName", CARD_IDS], note: SET_NAME_NOTE },
  ],
  variationOverLimit: [{ kind: "variation", takes: ["cardId", "variation", CARD_IDS] }],
  printRun: [{ kind: "usePrintRun", takes: [CARD_IDS] }],
  unknownTag: [
    {
      kind: "tag",
      takes: ["token", "chip?", "name?", "cardId?", CARD_IDS],
      note: "chip is 1 to 4 characters; with neither chip nor name the tag is left out of listings",
    },
  ],
};

/** The answers a question of this kind accepts; none for a kind no answer is described for. */
export function answersFor(kind: string): AnswerOption[] {
  return (ANSWERS[kind] ?? []).map((a) => ({ ...a, takes: [...a.takes] }));
}
