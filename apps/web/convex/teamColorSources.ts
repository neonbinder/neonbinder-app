/**
 * NEO-147/156 — the colour source an operator picks for a team, from the
 * teamcolorcodes.com pages parked on `teams.colorCandidates`.
 *
 * ## No cache, by decision
 *
 * This module used to mirror the site's ~2190 pages into a `teamColorSources`
 * table that an operator had to remember to refresh. NEO-156 deleted it: a
 * local copy of someone else's data goes stale silently.
 *
 * ## Nothing searches the site any more (NEO-771)
 *
 * The live sitemap search (`resolveTeamColors`, ~1.5MB per team) ran only from
 * Team Management's "Discover" button. Jason, 2026-12-09: "we can remove the
 * re-enrich buttons from league and teams as well. Those change so
 * infrequently that admins can just make updates manually." The button, the
 * search and the work item that called it are gone; colours are entered by
 * hand. What stays is the picker for a row that already carries candidates
 * (`teams.colorCandidates`), and `chooseColorSource`, which reads ONE chosen
 * page — see its note on why that takes an INDEX rather than a URL.
 */

import { v } from "convex/values";
import { action, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireAdmin } from "./auth";
import { fetchTeamColors } from "./adapters/teamColorCodes";

/**
 * NEO-203 — provenance for colors an OPERATOR typed in Team Management.
 *
 * Stamped by `teams.saveTeamFields` so a hand-entered colour is told apart from one
 * read off a source page. A `colorSource.url` that names where the answer came
 * from when it was not a fetched page.
 */
export const MANUAL_COLOR_SOURCE_URL = "operator:team-management";

export const applyColorsInternal = internalMutation({
  args: {
    teamId: v.id("teams"),
    colors: v.optional(v.object({
      primary: v.optional(v.string()),
      secondary: v.optional(v.string()),
    })),
    colorSource: v.optional(v.object({
      url: v.string(),
      matchedName: v.string(),
      resolvedAt: v.number(),
    })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await ctx.db.get(args.teamId);
    if (!team) return null;

    const patch: Record<string, unknown> = { lastUpdated: Date.now() };
    if (args.colors) patch.colors = args.colors;
    if (args.colorSource) {
      patch.colorSource = args.colorSource;
      // Resolving supersedes any ambiguity that was parked here.
      patch.colorCandidates = undefined;
    }

    await ctx.db.patch(args.teamId, patch);
    return null;
  },
});

/**
 * Human resolution of an ambiguous match, from Team Management.
 *
 * SECURITY — why this takes an INDEX and not a URL:
 *
 * The obvious API is "the client sends back the URL it picked", and it is
 * wrong. A Convex action's `fetch` runs inside Convex's network, so accepting
 * a caller-supplied URL makes this a server-side request forgery primitive: an
 * admin session, or any CSRF-shaped mistake on an admin surface, could aim our
 * backend at an arbitrary host and read the outcome through the
 * resolved/unreadable/timing signal. `requireAdmin` bounds WHO calls this, not
 * WHERE it points.
 *
 * Validating an incoming URL against the stored candidates would also close
 * it, but it keeps the bad shape — a scrape target crossing the trust boundary
 * with the server obliged to prove it legitimate, a check a later edit can
 * weaken. Taking an index means no URL is representable in the argument
 * validator at all.
 */
export const chooseColorSource = action({
  args: { teamId: v.id("teams"), candidateIndex: v.number() },
  returns: v.union(v.literal("resolved"), v.literal("unreadable")),
  handler: async (ctx, args): Promise<"resolved" | "unreadable"> => {
    await requireAdmin(ctx);

    const team = await ctx.runQuery(internal.teams.getInternal, {
      id: args.teamId,
    });
    if (!team) throw new Error("Team not found");

    const candidate = (team.colorCandidates ?? [])[args.candidateIndex];
    if (!candidate) throw new Error("No such color source for this team");

    const parsed = await fetchTeamColors(candidate.url);
    if (!parsed || !parsed.primary) return "unreadable";

    await ctx.runMutation(internal.teamColorSources.applyColorsInternal, {
      teamId: args.teamId,
      colors: { primary: parsed.primary, secondary: parsed.secondary },
      colorSource: {
        url: candidate.url,
        matchedName: candidate.name,
        resolvedAt: Date.now(),
      },
    });
    return "resolved";
  },
});
