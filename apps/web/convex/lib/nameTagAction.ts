/**
 * NEO-915 — an action's one read of the tags a name's end may hold. An action
 * has no `ctx.db`, so it asks `internal.attributeTags.nameTagTokens` (the tags
 * in force: the Tags list plus the starting-tag overlay) ONCE and hands the set
 * to every name it parses, never one read per name or card. A mutation reads
 * `loadNameTags` (`./attributeTagStore`) directly.
 */

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { nameTagSetOf, type NameTagSet } from "../../lib/cards/staff-code-tokens";

export async function readNameTagsForAction(ctx: Pick<ActionCtx, "runQuery">): Promise<NameTagSet> {
  return nameTagSetOf(await ctx.runQuery(internal.attributeTags.nameTagTokens, {}));
}
