/**
 * NEO-924 (NEO-339 step 1, PR 2) — the result of one answer to a worklist question.
 *
 * Pure: the shape `tidyAnswers.answer` returns for each answer, the tally of one
 * page of cards, the merge of a page's tally into the answer's, and the title
 * before/after diff. Nothing here reads or writes the database.
 *
 * "Already so" is presentation, never stored (CLAUDE.md invariant 9): a card
 * already in the answer's end state is counted as `alreadySo`; a card that sits
 * on someone else is refused, with a reason naming who.
 */

export type AnswerStatus = "applied" | "alreadySo" | "refused" | "partial";

export type CardRefusal = { cardId: string; reason: string };

/** A card's title around the answer. `length` is the new title's characters. */
export type TitleChange = { cardId: string; before: string; after: string; length: number };

export type AnswerCards = {
  /** Cards the answer changed. */
  applied: number;
  /** Cards already in the answer's end state; nothing was written for them. */
  alreadySo: number;
  refused: CardRefusal[];
};

/** One stint of a player's career, for the player an answer created or linked. */
export type AnswerPlayer = {
  name: string;
  birthYear?: number;
  career: { teamName: string; fromYear: number; toYear?: number }[];
};

export type AnswerResult = {
  /** The question's `key` the answer was for. */
  key: string;
  printed?: string;
  status: AnswerStatus;
  /** Why the whole answer was refused (nothing applied, nothing already so). */
  reason?: string;
  cards: AnswerCards;
  titles: TitleChange[];
  /** Functions the answer scheduled (retitles, cascades), summed over pages. */
  scheduled?: number;
  /** A dry run: `n` cards were tried, of `of` named. Present only on a dry run. */
  previewed?: { n: number; of: number };
  player?: AnswerPlayer;
};

/** What happened to one card. */
export type CardOutcome =
  | { cardId: string; outcome: "applied" }
  | { cardId: string; outcome: "alreadySo" }
  | { cardId: string; outcome: "refused"; reason: string };

export function emptyCards(): AnswerCards {
  return { applied: 0, alreadySo: 0, refused: [] };
}

/** The refusal reason for a card that is linked to someone else (the answer would take it from them). */
export function linkedElsewhereReason(who: string): string {
  return `This card is already linked to ${who}.`;
}

/**
 * One card against the end state an answer asks for: already there is
 * `alreadySo`; sitting on someone else (`linkedTo` names who) is `refused`;
 * anything else is for the write to apply.
 */
export function classifyAgainstEndState(args: {
  cardId: string;
  inEndState: boolean;
  linkedTo?: string;
}): CardOutcome | null {
  if (args.inEndState) return { cardId: args.cardId, outcome: "alreadySo" };
  if (args.linkedTo !== undefined) {
    return { cardId: args.cardId, outcome: "refused", reason: linkedElsewhereReason(args.linkedTo) };
  }
  return null;
}

/** Counts one page of card outcomes. Refusals keep their order. */
export function tallyCards(outcomes: readonly CardOutcome[]): AnswerCards {
  const cards = emptyCards();
  for (const o of outcomes) {
    if (o.outcome === "applied") cards.applied += 1;
    else if (o.outcome === "alreadySo") cards.alreadySo += 1;
    else cards.refused.push({ cardId: o.cardId, reason: o.reason });
  }
  return cards;
}

/**
 * The status the counts say. `partial` is some cards answered (applied or
 * already so) and some refused. No cards at all is a refusal.
 */
export function statusOf(cards: AnswerCards): AnswerStatus {
  const done = cards.applied + cards.alreadySo;
  if (cards.refused.length > 0) return done > 0 ? "partial" : "refused";
  if (done === 0) return "refused";
  return cards.applied > 0 ? "applied" : "alreadySo";
}

/** A result for a page or an answer from its tally. */
export function resultFromCards(
  base: { key: string; printed?: string },
  cards: AnswerCards,
  extra: Partial<Pick<AnswerResult, "titles" | "scheduled" | "previewed" | "player" | "reason">> = {},
): AnswerResult {
  const status = statusOf(cards);
  return {
    key: base.key,
    ...(base.printed !== undefined ? { printed: base.printed } : {}),
    status,
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    cards,
    titles: extra.titles ?? [],
    ...(extra.scheduled !== undefined ? { scheduled: extra.scheduled } : {}),
    ...(extra.previewed !== undefined ? { previewed: extra.previewed } : {}),
    ...(extra.player !== undefined ? { player: extra.player } : {}),
  };
}

/** An answer refused whole, before any card was tried. */
export function refusedResult(
  base: { key: string; printed?: string },
  reason: string,
  cardIds: readonly string[] = [],
): AnswerResult {
  return {
    key: base.key,
    ...(base.printed !== undefined ? { printed: base.printed } : {}),
    status: "refused",
    reason,
    cards: { applied: 0, alreadySo: 0, refused: cardIds.map((cardId) => ({ cardId, reason })) },
    titles: [],
  };
}

/**
 * Pages of one answer, in order, merged into the answer's result: counts and
 * scheduled summed, refusals and titles joined, the status recomputed from the
 * totals. `reason` is the first page's, kept only while the merged answer is a
 * whole refusal. `player` is the first page's (the one that made or linked them).
 */
export function mergePageResults(key: string, pages: readonly AnswerResult[]): AnswerResult {
  const cards = emptyCards();
  const titles: TitleChange[] = [];
  let scheduled: number | undefined;
  let previewed: { n: number; of: number } | undefined;
  let player: AnswerPlayer | undefined;
  let printed: string | undefined;
  let firstReason: string | undefined;
  for (const page of pages) {
    cards.applied += page.cards.applied;
    cards.alreadySo += page.cards.alreadySo;
    cards.refused.push(...page.cards.refused);
    titles.push(...page.titles);
    if (page.scheduled !== undefined) scheduled = (scheduled ?? 0) + page.scheduled;
    if (page.previewed !== undefined) {
      previewed = { n: (previewed?.n ?? 0) + page.previewed.n, of: (previewed?.of ?? 0) + page.previewed.of };
    }
    player ??= page.player;
    printed ??= page.printed;
    firstReason ??= page.reason;
  }
  const status = statusOf(cards);
  return {
    key,
    ...(printed !== undefined ? { printed } : {}),
    status,
    ...(status === "refused" && firstReason !== undefined ? { reason: firstReason } : {}),
    cards,
    titles,
    ...(scheduled !== undefined ? { scheduled } : {}),
    ...(previewed !== undefined ? { previewed } : {}),
    ...(player !== undefined ? { player } : {}),
  };
}

/**
 * The cards whose title changed, from the titles before and after (cardId →
 * title), in `after`'s order. A card missing from `before` was untitled. A card
 * whose title is the same is not listed.
 */
export function diffTitles(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): TitleChange[] {
  const out: TitleChange[] = [];
  for (const [cardId, next] of after) {
    const prev = before.get(cardId) ?? "";
    if (prev === next) continue;
    out.push({ cardId, before: prev, after: next, length: next.length });
  }
  return out;
}
