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
 * counts it and this module leaves it out.
 *
 * No server import: ids are plain strings, so the web, a test and the action
 * read one definition.
 */
import type { TidyAttentionItem } from "../features/cardAttention";
import { AUTOGRAPH_FORMATS } from "../features/deriveCardFeatures";
import { LISTING_TITLE_MAX } from "../features/listingLimits";
import { normalizeTagToken } from "./attributeTags";
import { nameKeyOf } from "./tidyOpenPass";
import { idSetKey } from "./teamFill";
import { hasTeamLine, isTeamlessOnLine, teamLineKey } from "./teamLine";

/** Cards one question lists; `cardsMore` says how many it left off. */
export const QUESTION_CARDS_MAX = 200;
/** Questions one `setWorklist` call returns; past it the call says how many more. */
export const WORKLIST_QUESTIONS_MAX = 1000;

/** What the grouping reads of one card the rule flagged (a compact projection). */
export type WorklistCard = {
  cardId: string;
  /** The leaf the card was printed in (a guest counts in its home leaf). */
  leafId: string;
  cardNumber: string;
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
};

export type GroupOptions = {
  /** The sport a name is asked in, for this leaf (the facts', else the set's). */
  sportOf: (leafId: string, kind: "player" | "team", name: string) => string;
  teamLabel: (teamId: string) => string;
  playerLabel: (playerId: string) => string;
};

type Draft = {
  question: Omit<Question, "cards" | "cardCount" | "cardsMore">;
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
 * order; questions come out holding-parallels first, then pink before blue,
 * otherwise in the order they were first asked.
 */
export function groupQuestions(cards: readonly WorklistCard[], options: GroupOptions): Question[] {
  const drafts = new Map<string, Draft>();
  const draftFor = (
    key: string,
    base: Omit<Question, "key" | "cards" | "cardCount" | "cardsMore" | "holdsParallels">,
  ): Draft => {
    let draft = drafts.get(key);
    if (!draft) {
      draft = { question: { key, holdsParallels: false, ...base }, cards: new Map(), order: drafts.size };
      drafts.set(key, draft);
    }
    return draft;
  };
  const teamsOf = (card: WorklistCard): QuestionTeam[] =>
    [...new Set(card.teamIds)].map((teamId) => ({ teamId, name: options.teamLabel(teamId) }));
  const add = (draft: Draft, card: WorklistCard, detail?: Record<string, unknown>) => {
    if (card.holdsParallels) draft.question.holdsParallels = true;
    if (draft.cards.has(card.cardId)) return;
    draft.cards.set(card.cardId, {
      cardId: card.cardId,
      leafId: card.leafId,
      cardNumber: card.cardNumber,
      cardName: card.cardName,
      teams: teamsOf(card),
      ...(detail ? { detail } : {}),
    });
  };

  for (const card of cards) {
    if (card.awaitingTeamLookup) continue;
    for (const item of card.items) {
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
