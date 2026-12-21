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
 * PHASE A: the validators, caps and signatures. Every answer is refused "not
 * built" until the dispatcher (`applyAnswerPage`, pages of `ANSWER_PAGE` cards,
 * dry run by a thrown `ConvexError({dryRunResult})`) lands.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { action, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireAdmin } from "./auth";
import { AUTOGRAPH_FORMATS } from "./features/deriveCardFeatures";
import { stintRoleValidator } from "./lib/stintRole";
import { refusedResult, type AnswerResult } from "./lib/tidyAnswerResults";

/** Answers one call takes; a call past it is refused whole. */
export const ANSWERS_MAX = 25;
/** Cards one answer names (1 to this); an answer past it is refused. */
export const ANSWER_CARDS_MAX = 200;
/** Cards one `applyAnswerPage` transaction works through. */
export const ANSWER_PAGE = 50;

export const ANSWER_NOT_BUILT = "Answering isn't built yet.";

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
    addSetSport: v.optional(v.literal(true)),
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

async function answerPass(
  args: { setId: string; answers: AnswerInput[]; dryRun?: boolean },
  _userId: string,
): Promise<AnswersResult> {
  assertAnswerCount(args.answers.length);
  const results: AnswerResult[] = args.answers.map((answer) => {
    const question = { key: answer.key, printed: printedOf(answer) };
    const capped = cardCapRefusal(answer.cardIds.length);
    return refusedResult(question, capped ?? ANSWER_NOT_BUILT, capped ? [] : answer.cardIds);
  });
  return { dryRun: args.dryRun === true, results };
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
    return await answerPass(args, userId);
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
    return await answerPass(args, args.userId);
  },
});

// ─── dryRun probe ──────────────────────────────────────────────────────────

/**
 * NEO-924 (NEO-339 step 1, PR 2) — dryRun probe. Proves, on convex-test and on a
 * live deployment, the two things `applyAnswerPage`'s dry run rests on:
 *   1. a `ConvexError` thrown by a mutation run through `ctx.runMutation` from an
 *      action reaches the action's catch with its structured `data` intact;
 *   2. the mutation's writes AND its `ctx.scheduler.runAfter` calls are rolled back.
 * Writes only the `numbers` table. Internal; nothing calls it but the probe test
 * and `npx convex run tidyAnswers:dryRunProbe`.
 */
export const dryRunProbeMutation = internalMutation({
  args: { value: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("numbers", { value: args.value });
    await ctx.scheduler.runAfter(0, internal.tidyAnswers.dryRunProbeScheduled, {
      value: args.value + 1,
    });
    throw new ConvexError({ dryRunResult: { wrote: args.value, nested: { list: [1, 2, 3] } } });
  },
});

/** What a scheduled probe call would write, if it ever ran. */
export const dryRunProbeScheduled = internalMutation({
  args: { value: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("numbers", { value: args.value });
    return null;
  },
});

export const dryRunProbeCounts = internalQuery({
  args: {},
  returns: v.object({ numbers: v.number(), scheduled: v.number() }),
  handler: async (ctx) => {
    const numbers = await ctx.db.query("numbers").collect();
    const scheduled = await ctx.db.system.query("_scheduled_functions").collect();
    return { numbers: numbers.length, scheduled: scheduled.length };
  },
});

type ProbeCounts = { numbers: number; scheduled: number };
type DryRunProbeOut = {
  isConvexError: boolean;
  caught: unknown;
  before: ProbeCounts;
  after: ProbeCounts;
};

export const dryRunProbe = internalAction({
  args: { value: v.optional(v.number()), waitMs: v.optional(v.number()) },
  returns: v.any(),
  handler: async (ctx, args): Promise<DryRunProbeOut> => {
    const before: ProbeCounts = await ctx.runQuery(internal.tidyAnswers.dryRunProbeCounts, {});
    let caught: unknown = null;
    let isConvexError = false;
    try {
      await ctx.runMutation(internal.tidyAnswers.dryRunProbeMutation, { value: args.value ?? 41 });
    } catch (error) {
      isConvexError = error instanceof ConvexError;
      caught = error instanceof ConvexError ? error.data : String(error);
    }
    // Give a scheduled call (if one survived) time to run.
    await new Promise((resolve) => setTimeout(resolve, args.waitMs ?? 0));
    const after: ProbeCounts = await ctx.runQuery(internal.tidyAnswers.dryRunProbeCounts, {});
    return { isConvexError, caught, before, after };
  },
});
