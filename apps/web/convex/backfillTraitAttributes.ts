/**
 * NEO-693 — move every stored card's traits onto its chips, once.
 *
 * Until NEO-693 a card's traits lived in four places: the `RC` / `RELIC`
 * chips, the `isRookie` / `isRelic` columns, and the `features` keys
 * (`isRookie`, `isRelic`, `shortPrint`, `isReprint`, `isCaseHit`,
 * `isProspect`, plus `autographed`'s format). The listing readers did not agree
 * on which to trust. From NEO-693 the chips (`cardChecklist.attributes`) are
 * the one record, so this pass makes each card's chips say what production's
 * listing readers said, then clears the duplicates.
 *
 * ## What a card gets (chips are only ever ADDED, never removed)
 *
 *   RC        the `isRookie` column is true; when the column is UNSET,
 *             `features.isRookie === "true"`. A column that is false wins over a
 *             feature that says "true" (production read the column).
 *   RELIC     the same, from `isRelic`.
 *   SP / SSP  `features.shortPrint` of "SP" or "SSP".
 *   AU        `features.autographed` is anything but "None" or blank;
 *             production read that as autographed. The value itself STAYS on
 *             the card (it is the one feature left).
 *   REPRINT   `features.isReprint === "true"`.
 *   CASEHIT   `features.isCaseHit === "true"`.
 *   PROSPECT  `features.isProspect === "true"`.
 *
 * A chip the card already carries (case-insensitive) is not added twice. A
 * card whose column says false but whose chips carry RC / RELIC keeps the chip
 * and is counted (`rookieColumnFalseChipKept`, `relicColumnFalseChipKept`).
 *
 * ## What is cleared
 *
 * Every `CARD_TRAIT_FEATURE_KEYS` key, `features.autographed === "None"`, and
 * the `isRookie` / `isRelic` columns. An `autographed` value that is neither
 * "None" nor a real format is LEFT and listed in the report. A `features`
 * left empty is unset.
 *
 * ## What is NOT touched
 *
 * No `listingTitle`, no `listingDescription` (Jason, NEO-693 Q4=B: existing
 * titles and descriptions stay as they are; Regenerate rebuilds a card's
 * text), and no eBay retitle is queued. Cards only (`cardChecklist`): set,
 * insert and parallel nodes keep their trait defaults.
 *
 * ## Operator command
 *
 *   # 1. dry run — reports exactly what an armed run would do, writes nothing
 *   npx convex run backfillTraitAttributes:run '{}'
 *   #    then again with the returned cursor until `done` is true:
 *   npx convex run backfillTraitAttributes:run '{"cursor": <cursor>}'
 *
 *   # 2. arm the deployment, then walk it for real (same cursor loop)
 *   npx convex env set ALLOW_TRAIT_ATTRIBUTE_BACKFILL 1
 *   npx convex run backfillTraitAttributes:run '{"confirm":"BACKFILL"}'
 *   npx convex env remove ALLOW_TRAIT_ATTRIBUTE_BACKFILL
 *
 *   # production: same steps, with --prod
 *
 * Two independent arms, as in `backfillBscAttributeFeatures`: `confirm` is
 * per-invocation intent, the env flag is per-deployment. Dry run is the
 * DEFAULT, and an armed invocation on an unarmed deployment is REFUSED with
 * the report, not thrown. No `--identity` — internal function, the deploy
 * credential is the gate.
 *
 * ## One planner for dry and armed
 *
 * `planCardTraitMove` is a pure function of the row. A dry run tallies its
 * answer and drops the patch; an armed run tallies the same answer and applies
 * it. The two cannot disagree about what a row needs.
 *
 * ## Paging
 *
 * Cursor-paged over the whole table in `_creationTime` order: up to
 * `SCAN_PER_PAGE` rows read and `WRITES_PER_PAGE` rows written per call, the
 * cursor being the last row EXAMINED, so a page that ends on its write bound
 * resumes at the first row it did not decide. Counts are per page; the
 * operator sums them.
 *
 * ## Idempotent
 *
 * A second walk writes nothing: every trait key and column is gone and every
 * chip is present. (An `autographed` value outside the known formats is not a
 * write, so it is reported again on every walk.)
 */

import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { CARD_TRAIT_FEATURE_KEYS, hasAttribute } from "./lib/cardAttributes";
import { isAutographFormat } from "./features/deriveCardFeatures";

/** The string an armed run must carry. */
const CONFIRM_TOKEN = "BACKFILL";

/** The deployment-level arm. */
const ENV_FLAG = "ALLOW_TRAIT_ATTRIBUTE_BACKFILL";

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

/** Rows read per call. */
export const SCAN_PER_PAGE = 1000;

/**
 * Rows WRITTEN per call. One patch per row, no other reads; 250 keeps an
 * armed page well under the ~900-operation band. A dry run counts would-be
 * writes against the same bound, so its pages are the armed run's pages.
 */
export const WRITES_PER_PAGE = 250;

/** Distinct unknown `autographed` values reported per page; counts are exact. */
const MAX_REPORTED_VALUES = 50;

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the backfill. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the report below is what ` +
  `an armed run would have done.`;

const APPLIED_MESSAGE =
  "Applied. Continue with the returned cursor until done; a second walk should write nothing.";

const DRY_RUN_MESSAGE =
  `Dry run — nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to apply.`;

/** Chips this pass can add, in the order it appends them. */
const ADDED_TOKENS = [
  "RC",
  "AU",
  "RELIC",
  "SP",
  "SSP",
  "REPRINT",
  "CASEHIT",
  "PROSPECT",
] as const;
type AddedToken = (typeof ADDED_TOKENS)[number];

/** What one row needs: the patch (or none) and what each part of it was. */
export type TraitMovePlan = {
  /** Fields to patch; absent when the row needs nothing. `undefined` unsets. */
  patch?: {
    attributes?: string[];
    features?: Record<string, string> | undefined;
    isRookie?: undefined;
    isRelic?: undefined;
  };
  chipsAdded: AddedToken[];
  /** Trait feature keys removed (a value of "None" under `autographed` too). */
  keysStripped: string[];
  columnsStripped: Array<"isRookie" | "isRelic">;
  rookieColumnFalseChipKept: boolean;
  relicColumnFalseChipKept: boolean;
  /** `features.autographed` when it is neither "None" nor a real format. */
  unknownAutographed?: string;
};

type PlanInput = Pick<
  Doc<"cardChecklist">,
  "attributes" | "features" | "isRookie" | "isRelic"
>;

/** The one rule. Pure: a row in, what it needs out. */
export function planCardTraitMove(row: PlanInput): TraitMovePlan {
  const attributes = row.attributes ?? [];
  const features = row.features ?? {};
  const wanted = new Set<AddedToken>();

  // RC / RELIC: the column when it is set, the feature only when it is not.
  const rookie = row.isRookie ?? features.isRookie === "true";
  const relic = row.isRelic ?? features.isRelic === "true";
  if (rookie) wanted.add("RC");
  if (relic) wanted.add("RELIC");

  // SP / SSP: the feature; SSP wins over SP as production's reader did.
  if (features.shortPrint === "SSP") wanted.add("SSP");
  else if (features.shortPrint === "SP") wanted.add("SP");

  // AU: production read any value but "None" (or blank) as autographed, so
  // a non-standard value gets the chip too; it is also reported below.
  const autographed = features.autographed;
  if (autographed && autographed !== "None") wanted.add("AU");
  const unknownAutographed =
    autographed !== undefined &&
    autographed !== "None" &&
    !isAutographFormat(autographed)
      ? autographed
      : undefined;

  if (features.isReprint === "true") wanted.add("REPRINT");
  if (features.isCaseHit === "true") wanted.add("CASEHIT");
  if (features.isProspect === "true") wanted.add("PROSPECT");

  const chipsAdded = ADDED_TOKENS.filter(
    (token) => wanted.has(token) && !hasAttribute(attributes, token),
  );

  const keysStripped = [
    ...CARD_TRAIT_FEATURE_KEYS.filter((key) => key in features),
    ...(autographed === "None" ? ["autographed"] : []),
  ];
  const columnsStripped: Array<"isRookie" | "isRelic"> = [];
  if (row.isRookie !== undefined) columnsStripped.push("isRookie");
  if (row.isRelic !== undefined) columnsStripped.push("isRelic");

  const plan: TraitMovePlan = {
    chipsAdded,
    keysStripped,
    columnsStripped,
    rookieColumnFalseChipKept:
      row.isRookie === false && hasAttribute(attributes, "RC"),
    relicColumnFalseChipKept:
      row.isRelic === false && hasAttribute(attributes, "RELIC"),
    ...(unknownAutographed !== undefined ? { unknownAutographed } : {}),
  };

  if (
    chipsAdded.length === 0 &&
    keysStripped.length === 0 &&
    columnsStripped.length === 0
  ) {
    return plan;
  }

  const patch: NonNullable<TraitMovePlan["patch"]> = {};
  if (chipsAdded.length > 0) patch.attributes = [...attributes, ...chipsAdded];
  if (keysStripped.length > 0) {
    const kept: Record<string, string> = {};
    for (const [key, value] of Object.entries(features)) {
      if (CARD_TRAIT_FEATURE_KEYS.includes(key)) continue;
      if (key === "autographed" && value === "None") continue;
      kept[key] = value;
    }
    patch.features = Object.keys(kept).length > 0 ? kept : undefined;
  }
  if (row.isRookie !== undefined) patch.isRookie = undefined;
  if (row.isRelic !== undefined) patch.isRelic = undefined;
  plan.patch = patch;
  return plan;
}

export const run = internalMutation({
  args: {
    /** `"BACKFILL"` states the intent to write. Anything else is a dry run. */
    confirm: v.optional(v.string()),
    /** The previous call's `cursor`. Omit to start at the beginning. */
    cursor: v.optional(v.union(v.number(), v.null())),
    /**
     * Can make a page SMALLER, never larger: for tests, and for an operator
     * whose page hits the read limit (shrink it and call again).
     */
    scanLimit: v.optional(v.number()),
    /**
     * Can make a page SMALLER, never larger: for tests, and for an operator
     * whose page hits the read limit (shrink it and call again).
     */
    writeLimit: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    scanned: v.number(),
    /** Every row has been examined; stop calling. */
    done: v.boolean(),
    /** Pass back as `cursor` for the next page; null when done. */
    cursor: v.union(v.number(), v.null()),
    counts: v.object({
      /** Rows written (or that would be written). */
      rowsWritten: v.number(),
      /** One per chip added. */
      rcAdded: v.number(),
      relicAdded: v.number(),
      spAdded: v.number(),
      sspAdded: v.number(),
      auAdded: v.number(),
      reprintAdded: v.number(),
      caseHitAdded: v.number(),
      prospectAdded: v.number(),
      /** One per trait key (or `autographed: "None"`) removed from `features`. */
      shortPrintKeyStripped: v.number(),
      isRookieKeyStripped: v.number(),
      isRelicKeyStripped: v.number(),
      isReprintKeyStripped: v.number(),
      isCaseHitKeyStripped: v.number(),
      isProspectKeyStripped: v.number(),
      autographedNoneStripped: v.number(),
      /** One per `isRookie` / `isRelic` column removed. */
      isRookieColumnStripped: v.number(),
      isRelicColumnStripped: v.number(),
      /** Column false but the chip is present: the chip is kept. */
      rookieColumnFalseChipKept: v.number(),
      relicColumnFalseChipKept: v.number(),
      /** `features.autographed` outside "None" and the real formats; left. */
      autographedUnknownValue: v.number(),
    }),
    /** Those `autographed` values, distinct, capped at MAX_REPORTED_VALUES. */
    autographedUnknownValues: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const armed = intendsToWrite && !refusedForFlag;

    const scanLimit = clampLimit(args.scanLimit, SCAN_PER_PAGE);
    const writeLimit = clampLimit(args.writeLimit, WRITES_PER_PAGE);
    const after = args.cursor ?? undefined;
    const rows = await ctx.db
      .query("cardChecklist")
      .withIndex("by_creation_time", (q) =>
        after === undefined ? q : q.gt("_creationTime", after),
      )
      .take(scanLimit);

    const counts = {
      rowsWritten: 0,
      rcAdded: 0,
      relicAdded: 0,
      spAdded: 0,
      sspAdded: 0,
      auAdded: 0,
      reprintAdded: 0,
      caseHitAdded: 0,
      prospectAdded: 0,
      shortPrintKeyStripped: 0,
      isRookieKeyStripped: 0,
      isRelicKeyStripped: 0,
      isReprintKeyStripped: 0,
      isCaseHitKeyStripped: 0,
      isProspectKeyStripped: 0,
      autographedNoneStripped: 0,
      isRookieColumnStripped: 0,
      isRelicColumnStripped: 0,
      rookieColumnFalseChipKept: 0,
      relicColumnFalseChipKept: 0,
      autographedUnknownValue: 0,
    };
    const unknownValues = new Set<string>();

    let lastExamined: number | null = after ?? null;
    let stoppedOnWrites = false;
    for (const row of rows) {
      if (counts.rowsWritten >= writeLimit) {
        stoppedOnWrites = true;
        break;
      }
      lastExamined = row._creationTime;
      const plan = planCardTraitMove(row);

      if (plan.rookieColumnFalseChipKept) counts.rookieColumnFalseChipKept++;
      if (plan.relicColumnFalseChipKept) counts.relicColumnFalseChipKept++;
      if (plan.unknownAutographed !== undefined) {
        counts.autographedUnknownValue++;
        if (unknownValues.size < MAX_REPORTED_VALUES) {
          unknownValues.add(plan.unknownAutographed);
        }
      }
      if (!plan.patch) continue;

      for (const token of plan.chipsAdded) {
        if (token === "RC") counts.rcAdded++;
        else if (token === "RELIC") counts.relicAdded++;
        else if (token === "SP") counts.spAdded++;
        else if (token === "SSP") counts.sspAdded++;
        else if (token === "AU") counts.auAdded++;
        else if (token === "REPRINT") counts.reprintAdded++;
        else if (token === "CASEHIT") counts.caseHitAdded++;
        else counts.prospectAdded++;
      }
      for (const key of plan.keysStripped) {
        if (key === "shortPrint") counts.shortPrintKeyStripped++;
        else if (key === "isRookie") counts.isRookieKeyStripped++;
        else if (key === "isRelic") counts.isRelicKeyStripped++;
        else if (key === "isReprint") counts.isReprintKeyStripped++;
        else if (key === "isCaseHit") counts.isCaseHitKeyStripped++;
        else if (key === "isProspect") counts.isProspectKeyStripped++;
        else counts.autographedNoneStripped++;
      }
      for (const column of plan.columnsStripped) {
        if (column === "isRookie") counts.isRookieColumnStripped++;
        else counts.isRelicColumnStripped++;
      }
      counts.rowsWritten++;

      if (armed) {
        // Only the three trait fields and the stamp. No title, no description.
        await ctx.db.patch(row._id, { ...plan.patch, lastUpdated: Date.now() });
      }
    }

    const done = !stoppedOnWrites && rows.length < scanLimit;

    // ONE audit line. Counts and the armed flag only — no row values.
    console.log(
      JSON.stringify({
        msg: "backfill_trait_attributes",
        armed,
        refusedForFlag,
        scanned: rows.length,
        done,
        ...counts,
      }),
    );

    return {
      armed,
      message: refusedForFlag
        ? NOT_ARMED_MESSAGE
        : armed
          ? APPLIED_MESSAGE
          : DRY_RUN_MESSAGE,
      scanned: rows.length,
      done,
      cursor: done ? null : lastExamined,
      counts,
      autographedUnknownValues: [...unknownValues],
    };
  },
});

/** A caller may make a bound smaller, never larger, and never below one. */
function clampLimit(requested: number | undefined, ceiling: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return ceiling;
  return Math.max(1, Math.min(ceiling, Math.floor(requested)));
}
