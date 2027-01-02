/**
 * NEO-1002 / NEO-1020 — the argument and result shapes of `cardEdits`, in one
 * place so the module, its rules and any caller read the same ones.
 *
 * Pure: validators only.
 */

import { v, type Infer } from "convex/values";

/** The chips a read filters by. */
export const cardFlagValidator = v.union(
  v.literal("RC"),
  v.literal("AU"),
  v.literal("RELIC"),
  v.literal("SP"),
  v.literal("SSP"),
  v.literal("CASEHIT"),
);

/** What one edit writes. Every field is optional; at least one is required. */
export const cardEditSetValidator = v.object({
  cardNumber: v.optional(v.string()),
  /** A number sets the serial print run; `null` clears it. */
  printRun: v.optional(v.union(v.number(), v.null())),
  /** 1 to 8 teams, replacing the card's. */
  teamIds: v.optional(v.array(v.id("teams"))),
  noTeam: v.optional(v.literal(true)),
  /** One player swapped for another; every other player stays. */
  player: v.optional(v.object({ fromPlayerId: v.id("players"), toPlayerId: v.id("players") })),
  rookie: v.optional(v.boolean()),
  relic: v.optional(v.boolean()),
  caseHit: v.optional(v.boolean()),
  shortPrint: v.optional(v.union(v.literal("SP"), v.literal("SSP"), v.literal("none"))),
  autograph: v.optional(
    v.union(
      v.literal("On Card"),
      v.literal("Sticker/Label"),
      v.literal("formatUnknown"),
      v.literal("none"),
    ),
  ),
});
export type CardEditSet = Infer<typeof cardEditSetValidator>;

export const cardEditValidator = v.object({
  cardIds: v.array(v.id("cardChecklist")),
  set: cardEditSetValidator,
  /** Replace a field that already holds a different value. */
  overwrite: v.optional(v.boolean()),
  /** Rebuild a title somebody typed, instead of keeping it. */
  replaceTypedTitle: v.optional(v.boolean()),
  /** Also write the card's one match in each row built from its row. */
  carryToParallels: v.optional(v.boolean()),
});
export type CardEdit = Infer<typeof cardEditValidator>;

/** One value swapped for another across a set, or one row of it. */
export const cardSwapValidator = v.union(
  v.object({
    kind: v.literal("team"),
    /** Only this player's cards. */
    playerId: v.id("players"),
    fromTeamId: v.id("teams"),
    toTeamId: v.id("teams"),
    rowId: v.optional(v.id("selectorOptions")),
  }),
  v.object({
    kind: v.literal("player"),
    fromPlayerId: v.id("players"),
    toPlayerId: v.id("players"),
    rowId: v.optional(v.id("selectorOptions")),
  }),
);
export type CardSwap = Infer<typeof cardSwapValidator>;

/** A field of a card an edit can move. */
export const cardChangeFieldValidator = v.union(
  v.literal("cardNumber"),
  v.literal("printRun"),
  v.literal("players"),
  v.literal("teams"),
  v.literal("noTeam"),
  v.literal("flags"),
  v.literal("autographFormat"),
  v.literal("waitingNames"),
);
export type CardChangeField = Infer<typeof cardChangeFieldValidator>;

const textOrNull = v.union(v.string(), v.null());

export const cardChangeValidator = v.object({
  field: cardChangeFieldValidator,
  before: textOrNull,
  after: textOrNull,
  /**
   * On `players` or `teams`: one the write puts on the card is of another sport
   * than the set. Allowed, as in the card editor; said so it can be checked.
   */
  otherSport: v.optional(v.literal(true)),
});
export type CardChange = Infer<typeof cardChangeValidator>;

export const cardTitleChangeValidator = v.object({
  before: v.string(),
  after: v.string(),
  /** Somebody typed the title this card had. */
  typed: v.boolean(),
  /** The typed title stayed. */
  kept: v.boolean(),
});

export const cardCaptionChangeValidator = v.object({ before: textOrNull, after: textOrNull });
