/**
 * NEO-997 — add a variant type a set doesn't have yet (the MCP's `set_variant_type_add`).
 *
 * The screen's Variant Types column does this with "+ Custom". This calls the same mutation
 * (`selectorOptions.addCustomSelectorOption`), so the new row is born exactly as a typed one is; its
 * title is its kind (NEO-334, `variantRole.ts`). The one difference: the screen selects the existing
 * row when the typed name is already there, and here a kind the set has (singular or plural) is
 * refused. Additive only: nothing is renamed, removed or unlinked.
 */
import { v, type Infer } from "convex/values";
import { mutation } from "./_generated/server";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { readSelectorOptionRows } from "./selectorOptions";
import { VARIANT_TYPE_RENAME_MESSAGES, variantTypeKind, type VariantTypeKind } from "./variantRole";

export const NOT_A_SET_MESSAGE = "A variant type is added to a set. Pick the set, then add the type.";

export const ALREADY_HAS_TYPE_MESSAGES: Record<VariantTypeKind, string> = {
  base: VARIANT_TYPE_RENAME_MESSAGES.secondBase,
  insert: "This set already has an Insert type.",
  parallel: "This set already has a Parallel type.",
};

/** The titles the checklist's own variant types are born with (`CHECKLIST_KIND_TITLES`). */
export const VARIANT_TYPE_TITLES: Record<VariantTypeKind, string> = {
  base: "Base",
  insert: "Inserts",
  parallel: "Parallels",
};

const resultValidator = v.union(
  v.object({ ok: v.literal(true), variantTypeId: v.id("selectorOptions") }),
  v.object({ ok: v.literal(false), message: v.string() }),
);
type AddResult = Infer<typeof resultValidator>;

export const add = mutation({
  args: {
    setId: v.id("selectorOptions"),
    type: v.union(v.literal("base"), v.literal("insert"), v.literal("parallel")),
  },
  returns: resultValidator,
  handler: async (ctx, args): Promise<AddResult> => {
    await requireAdmin(ctx);
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") return { ok: false, message: NOT_A_SET_MESSAGE };
    const types = await readSelectorOptionRows(ctx, { level: "variantType", parentId: args.setId });
    if (types.some((type) => variantTypeKind(type) === args.type)) {
      return { ok: false, message: ALREADY_HAS_TYPE_MESSAGES[args.type] };
    }
    const variantTypeId: Id<"selectorOptions"> = await ctx.runMutation(
      api.selectorOptions.addCustomSelectorOption,
      { level: "variantType", value: VARIANT_TYPE_TITLES[args.type], parentId: args.setId },
    );
    return { ok: true, variantTypeId };
  },
});
