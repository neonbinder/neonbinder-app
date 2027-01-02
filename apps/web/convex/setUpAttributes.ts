/**
 * NEO-941 (P2-B2) — the Set Up wizard's Attributes step, on the server, for the MCP's `set_attributes`
 * and `set_attributes_save`. The grid (`AttributesGrid`) and its drawer keep their screen; these two
 * functions read the same rows in the same order and save through the same mutations.
 *
 *   grid({ setId, cursor? })      the grid's rows (`attributesRowsOfSet`, PR 1's `attributesRowsOf`:
 *                                 the whole set, the Base, the Base's parallels, then each insert A to
 *                                 Z with its parallels, then the lists under every other variant type,
 *                                 NEO-1104), each with the values the grid's cells show and the Total
 *                                 Cards the Attributes step would offer (`offeredTotalOf`, which
 *                                 `fillOfferedTotals` writes). At most 100 rows a call; `nextCursor`
 *                                 says where the next page starts. The whole-set row also returns its
 *                                 leagues (NEO-1057, `readSelectorOptionLeagues`).
 *   save({ setId, changes })      at most 100 changes, one existing mutation each, in the order given:
 *                                 `setSelectorOptionListingShortName`,
 *                                 `setSelectorOptionParallelsNameThemselves`, `setAutographFormat`
 *                                 (an insert's choice carries down to its parallels, as the grid does),
 *                                 `setSelectorOptionFeature`, and for the whole set
 *                                 `setSelectorOptionTeams` and `setSelectorOptionLeagues` (the League
 *                                 control's mutation: the whole list, `[]` to clear). Each change is
 *                                 applied or refused on its own.
 *
 * The plan rules, each where it lands:
 *  - D5: the rows, the offered totals and which cell applies to which row are the grid's own.
 *  - S5 "Every rowId / placement / target must sit under `setId` (walk the parent chain); field enum
 *    per tool; values capped (short name 80, totals 0-99999, team ids exist); `fillOfferedTotals`
 *    computes the counts server-side and takes no numbers from the caller": a row must be one of the
 *    set's own grid rows, a field is one of six, a feature is one the panel lists, and the caps are
 *    `lib/attributeFields`. Total Cards is only ever set to a number the caller types here, and the
 *    fill (`setUpTotals.fillOfferedTotals`) is untouched: it takes no numbers.
 *
 * Nothing is stored (invariant 9) beyond the attribute values themselves.
 */
import { v, type Infer } from "convex/values";
import { action, internalQuery, query } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { attributesRowsOfSet, offeredTotalOf } from "./setUpTotals";
import { loadRowCardCounts } from "./lib/rowCardCounts";
import {
  ATTRIBUTE_FEATURES,
  MAX_ATTRIBUTE_CHANGES,
  featureValueProblem,
  fieldApplies,
  fieldsOff,
  shortNameProblem,
  type FieldRow,
} from "./lib/attributeFields";
import { AUTOGRAPH_FORMATS } from "./features/deriveCardFeatures";
import { MAX_CARD_TEAMS } from "./features/cardAttention";
import { teamDefaultOf } from "./lib/selectorTeams";
import { readSelectorOptionLeagues } from "./cardLeague";
import { teamFullName } from "../lib/teams/team-name";
import { userFacingMessage } from "../lib/errors/user-facing-message";

/** Rows a `grid` call returns. */
export const GRID_PAGE_ROWS = 100;

export const NOT_A_SET_MESSAGE = "Attributes are set on a set. Pick the set, then set its attributes.";
export const NOT_A_ROW_MESSAGE = "That row isn't one of this set's rows. Ask for the attributes again.";
export const DOES_NOT_APPLY_MESSAGE = "That attribute doesn't apply to that row.";
export const TOO_MANY_CHANGES_MESSAGE = `That's more than ${MAX_ATTRIBUTE_CHANGES} changes in one save. Save in smaller batches.`;
export const NO_CHANGES_MESSAGE = "There's nothing to save. Send at least one change.";
export const WHOLE_SET_ONLY_MESSAGE = "A team is set on the whole set here. Use the whole set's row.";
export const LEAGUES_WHOLE_SET_ONLY_MESSAGE = "A league is set on the whole set here. Use the whole set's row.";
export const TOO_MANY_TEAMS_MESSAGE = `A set can carry at most ${MAX_CARD_TEAMS} teams.`;
export const SAVE_FAILED_MESSAGE = "Couldn't save that change.";

const refusalValidator = v.object({ ok: v.literal(false), message: v.string() });
const roleValidator = v.union(
  v.literal("set"),
  v.literal("base"),
  v.literal("parallel"),
  v.literal("insert"),
  v.literal("insertParallel"),
);

const rowValidator = v.object({
  rowId: v.id("selectorOptions"),
  name: v.string(),
  role: roleValidator,
  /** The row a parallel sits beneath (the Base or an insert). */
  parentRowId: v.optional(v.id("selectorOptions")),
  parallelCount: v.number(),
  /** The Total Cards the Attributes step offers for this row (its card count); absent when unknown. */
  offeredTotal: v.optional(v.number()),
  /** "Set name in titles": what is stored ("" when none). */
  shortName: v.string(),
  /** "Self Titled Parallels": on an insert it applies to. */
  parallelTitles: v.optional(v.boolean()),
  /** Stored autograph format ("" when none); absent on the whole-set row. */
  autographFormat: v.optional(v.string()),
  /** The stored values of the attributes in `catalog`, only the ones this row has. */
  features: v.record(v.string(), v.string()),
  /** Fields that do not apply to this row (`parallelTitles`, `autographFormat`, `feature:defaultPrintRun`). */
  fieldsOff: v.array(v.string()),
  /** The whole-set row: its team default. */
  teams: v.optional(v.object({ teams: v.array(v.object({ teamId: v.id("teams"), name: v.string() })), noTeam: v.boolean() })),
  /** The whole-set row: its leagues (NEO-1057), empty when it has none. */
  leagues: v.optional(v.array(v.object({ leagueId: v.id("leagues"), name: v.string() }))),
});

const catalogValidator = v.array(
  v.object({
    key: v.string(),
    label: v.string(),
    kind: v.union(v.literal("text"), v.literal("number"), v.literal("yesNo"), v.literal("choice")),
    /** The values a `choice` takes ("" clears). */
    choices: v.optional(v.array(v.string())),
  }),
);

const gridResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    rows: v.array(rowValidator),
    /** Pass as `cursor` for the next rows; null at the end. */
    nextCursor: v.union(v.string(), v.null()),
    /** The attributes `feature` changes may set, and the autograph formats. */
    catalog: catalogValidator,
    autographFormats: v.array(v.string()),
  }),
  refusalValidator,
);
type GridResult = Infer<typeof gridResultValidator>;

function catalogOf(): Infer<typeof catalogValidator> {
  return ATTRIBUTE_FEATURES.map((f) => ({
    key: f.key,
    label: f.label,
    kind:
      f.inputType === "checkbox"
        ? ("yesNo" as const)
        : f.inputType === "select" || f.inputType === "toggleOptions"
          ? ("choice" as const)
          : f.numeric
            ? ("number" as const)
            : ("text" as const),
    ...(f.inputType === "select"
      ? { choices: [...(f.options ?? [])] }
      : f.inputType === "toggleOptions"
        ? { choices: (f.options ?? []).slice(1) }
        : {}),
  }));
}

const ROLE_OF = { base: "base", parallel: "parallel", insert: "insert", insertParallel: "insertParallel" } as const;

export const grid = query({
  args: { setId: v.id("selectorOptions"), cursor: v.optional(v.string()) },
  returns: gridResultValidator,
  handler: async (ctx, args): Promise<GridResult> => {
    await requireAdmin(ctx);
    const read = await attributesRowsOfSet(ctx, args.setId);
    if (!read) return { ok: false as const, message: NOT_A_SET_MESSAGE };
    const start = args.cursor === undefined ? 0 : /^\d{1,6}$/.test(args.cursor) ? Number(args.cursor) : 0;
    const page = read.rows.slice(start, start + GRID_PAGE_ROWS);
    const counts = await loadRowCardCounts(ctx, args.setId, Date.now());
    const allowed = new Set(ATTRIBUTE_FEATURES.map((f) => f.key));

    const rows = await Promise.all(
      page.map(async (row) => {
        const o = row.option;
        const fieldRow: FieldRow = {
          isSet: row.isSet === true,
          insertRole: row.insertRole === true,
          parallelCount: row.parallels.length,
          parallelsNameThemselves: o.metadata?.parallelsNameThemselves === true,
        };
        const offeredTotal = offeredTotalOf(row, read.base, counts);
        const features: Record<string, string> = {};
        for (const [key, value] of Object.entries(o.features ?? {})) {
          if (allowed.has(key)) features[key] = value;
        }
        let teams;
        let leagues;
        if (row.isSet) {
          const read = await readSelectorOptionLeagues(ctx, o._id);
          leagues = read.effective.map((l) => ({ leagueId: l._id, name: l.name }));
          const def = teamDefaultOf(o);
          const rowsOfTeams = def.kind === "teams" ? await Promise.all(def.teamIds.map((id) => ctx.db.get(id))) : [];
          teams = {
            teams: rowsOfTeams.flatMap((t) => (t ? [{ teamId: t._id, name: teamFullName(t) }] : [])),
            noTeam: def.kind === "noTeam",
          };
        }
        return {
          rowId: o._id,
          name: o.value,
          role: row.role ? ROLE_OF[row.role] : ("set" as const),
          ...(row.parentId ? { parentRowId: row.parentId } : {}),
          parallelCount: row.parallelCount,
          ...(offeredTotal !== undefined ? { offeredTotal } : {}),
          shortName: o.metadata?.listingShortName ?? "",
          ...(fieldApplies(fieldRow, "parallelTitles") ? { parallelTitles: fieldRow.parallelsNameThemselves } : {}),
          ...(fieldApplies(fieldRow, "autographFormat") ? { autographFormat: o.features?.autographFormat ?? "" } : {}),
          features,
          fieldsOff: fieldsOff(fieldRow),
          ...(teams ? { teams } : {}),
          ...(leagues ? { leagues } : {}),
        };
      }),
    );
    const end = start + page.length;
    return {
      ok: true as const,
      rows,
      nextCursor: end < read.rows.length ? String(end) : null,
      catalog: catalogOf(),
      autographFormats: [...AUTOGRAPH_FORMATS],
    };
  },
});

/** What `save` needs to judge a change: the set's own grid rows and which cells apply to each. */
export const rowFacts = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.union(
    v.null(),
    v.array(
      v.object({
        rowId: v.id("selectorOptions"),
        isSet: v.boolean(),
        insertRole: v.boolean(),
        parallelIds: v.array(v.id("selectorOptions")),
        parallelsNameThemselves: v.boolean(),
      }),
    ),
  ),
  handler: async (ctx, args) => {
    const read = await attributesRowsOfSet(ctx, args.setId);
    if (!read) return null;
    return read.rows.map((row) => ({
      rowId: row.option._id,
      isSet: row.isSet === true,
      insertRole: row.insertRole === true,
      parallelIds: row.parallels.map((p) => p._id),
      parallelsNameThemselves: row.option.metadata?.parallelsNameThemselves === true,
    }));
  },
});

const rowIdValidator = v.id("selectorOptions");
const changeValidator = v.union(
  v.object({ rowId: rowIdValidator, field: v.literal("shortName"), value: v.string() }),
  v.object({ rowId: rowIdValidator, field: v.literal("parallelTitles"), on: v.boolean() }),
  v.object({
    rowId: rowIdValidator,
    field: v.literal("autographFormat"),
    value: v.union(v.literal(""), v.literal("On Card"), v.literal("Sticker/Label")),
  }),
  v.object({ rowId: rowIdValidator, field: v.literal("feature"), key: v.string(), value: v.string() }),
  v.object({
    rowId: rowIdValidator,
    field: v.literal("teams"),
    teamIds: v.array(v.id("teams")),
    noTeam: v.optional(v.boolean()),
  }),
  /** The set's whole league list; `[]` clears it. */
  v.object({ rowId: rowIdValidator, field: v.literal("leagues"), leagueIds: v.array(v.id("leagues")) }),
);

const saveResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    applied: v.number(),
    /** One entry per change, in the order sent. */
    results: v.array(
      v.union(
        v.object({ index: v.number(), ok: v.literal(true) }),
        v.object({ index: v.number(), ok: v.literal(false), message: v.string() }),
      ),
    ),
  }),
  refusalValidator,
);
type SaveResult = Infer<typeof saveResultValidator>;

export const save = action({
  args: { setId: v.id("selectorOptions"), changes: v.array(changeValidator) },
  returns: saveResultValidator,
  handler: async (ctx, args): Promise<SaveResult> => {
    await requireAdmin(ctx);
    if (args.changes.length === 0) return { ok: false as const, message: NO_CHANGES_MESSAGE };
    if (args.changes.length > MAX_ATTRIBUTE_CHANGES) return { ok: false as const, message: TOO_MANY_CHANGES_MESSAGE };
    const facts = await ctx.runQuery(internal.setUpAttributes.rowFacts, { setId: args.setId });
    if (!facts) return { ok: false as const, message: NOT_A_SET_MESSAGE };
    const byId = new Map<Id<"selectorOptions">, (typeof facts)[number]>(facts.map((f) => [f.rowId, f]));

    /** One change: the sentence that refuses it, or null once it is applied. */
    const applyOne = async (change: (typeof args.changes)[number]): Promise<string | null> => {
      // S5: a row of this set's own grid, nothing else (a row of another set, a variant type, a card).
      const row = byId.get(change.rowId);
      if (!row) return NOT_A_ROW_MESSAGE;
      const fieldRow: FieldRow = {
        isSet: row.isSet,
        insertRole: row.insertRole,
        parallelCount: row.parallelIds.length,
        parallelsNameThemselves: row.parallelsNameThemselves,
      };
      switch (change.field) {
        case "shortName": {
          const problem = shortNameProblem(change.value);
          if (problem) return problem;
          await ctx.runMutation(api.selectorOptions.setSelectorOptionListingShortName, {
            id: change.rowId,
            listingShortName: change.value,
          });
          return null;
        }
        case "parallelTitles": {
          if (!fieldApplies(fieldRow, "parallelTitles")) return DOES_NOT_APPLY_MESSAGE;
          await ctx.runMutation(api.selectorOptions.setSelectorOptionParallelsNameThemselves, {
            id: change.rowId,
            on: change.on,
          });
          return null;
        }
        case "autographFormat": {
          if (!fieldApplies(fieldRow, "autographFormat")) return DOES_NOT_APPLY_MESSAGE;
          // An insert's choice carries down to its parallels: they are set to match, cleared included.
          const carried = row.insertRole ? row.parallelIds : [];
          for (const id of [change.rowId, ...carried]) {
            await ctx.runMutation(api.autographFormat.setAutographFormat, { selectorOptionId: id, value: change.value });
          }
          return null;
        }
        case "feature": {
          const problem = featureValueProblem(change.key, change.value);
          if (problem) return problem;
          if (!fieldApplies(fieldRow, `feature:${change.key}`)) return DOES_NOT_APPLY_MESSAGE;
          await ctx.runMutation(api.selectorOptions.setSelectorOptionFeature, {
            selectorOptionId: change.rowId,
            key: change.key,
            value: change.value,
          });
          return null;
        }
        case "teams": {
          if (!row.isSet) return WHOLE_SET_ONLY_MESSAGE;
          if (change.teamIds.length > MAX_CARD_TEAMS) return TOO_MANY_TEAMS_MESSAGE;
          await ctx.runMutation(api.selectorOptions.setSelectorOptionTeams, {
            selectorOptionId: change.rowId,
            teamIds: change.teamIds,
            ...(change.noTeam ? { noTeam: true } : {}),
          });
          return null;
        }
        case "leagues": {
          if (!row.isSet) return LEAGUES_WHOLE_SET_ONLY_MESSAGE;
          await ctx.runMutation(api.selectorOptions.setSelectorOptionLeagues, {
            selectorOptionId: change.rowId,
            leagueIds: change.leagueIds,
          });
          return null;
        }
      }
    };

    const results: Array<{ index: number; ok: true } | { index: number; ok: false; message: string }> = [];
    for (const [index, change] of args.changes.entries()) {
      let message: string | null;
      try {
        message = await applyOne(change);
      } catch (error) {
        message = userFacingMessage(error, SAVE_FAILED_MESSAGE);
      }
      results.push(message === null ? { index, ok: true } : { index, ok: false, message });
    }
    return { ok: true as const, applied: results.filter((r) => r.ok).length, results };
  },
});
