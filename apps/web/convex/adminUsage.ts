/**
 * NEO-787 — the admin dashboard's usage counts: how many users, cards in
 * collections (binders) and cards in inventory (boxes) there are, and how many
 * of each were added in the last 7 days. Jason, 2026-12-10: "a very simple
 * users, collection, and inventory count direct on the admin dashboard", "a
 * toggle that excludes my account", and "cache the numbers nightly rather than
 * calculating every time the page opens".
 *
 * `compute` runs once a night (`crons.ts`) and upserts ONE `usageSnapshots` row
 * holding two views of the same numbers: everyone, and without the admins.
 * `latest` reads that row for the dashboard, admin only. Nothing recounts when
 * a page opens, and no public function reaches Clerk.
 *
 * - Users come from Clerk (`created_at` dates the 7 days). A profile row is
 *   only made lazily, so counting profiles would miss collectors who never
 *   wrote one. Admin (`admin` or `superadmin`) is read from the same call,
 *   `public_metadata.role`, the claim `auth.ts` reads on a request: never
 *   stored per user, never a hard-coded id (the repo is public).
 * - Cards follow `sideOfContainer` (`collection.ts`): a binder (Main included)
 *   is the collection, a box (Unsorted included) is inventory. The Want List
 *   and Up for Trade hold no copies of their own and are skipped. A total is
 *   the sum of each home's stored `count.copies`; a count never kept is derived
 *   or counted by hand exactly as `collectionContainers.list` does
 *   (`countContainer`), within one budget per page. A home still unknown past
 *   the budget makes the number "partial" ("N+").
 * - "Added in the last 7 days" is the dashboard's own rule (`dashboard.ts`):
 *   a collection line's `addedAt` (Fresh Pulls) and an inventory line's
 *   `listedAt` (New Listings), each only while the line's current home is on
 *   that side, plus the lines written before the stamps (`legacyLines`). It
 *   sums copies, because the totals are copies. A fold restamps a whole line,
 *   so that line's older copies count again: the number is generous, never
 *   wrong in kind. One owner's range is read to `OWNER_LINE_CAP` lines; past
 *   it the number is partial.
 */

import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { isAdminRole, isSuperAdmin, requireAdmin } from "./auth";
import { HomeSides, MAX_CONTAINER_RECOUNT_LINES, countContainer, sideOfContainer, sideValidator, type Side } from "./collection";
import { legacyLines, mergeStamped } from "./dashboard";
import { usageViewValidator } from "./schema";

/** "Added in the last N days". */
export const USAGE_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Clerk's page size (its maximum) and the most pages one run reads: 10,000 users, then the number shows "+". */
export const CLERK_PAGE_SIZE = 500;
export const CLERK_MAX_PAGES = 20;
/** Containers read per query. Small enough that Main's derivation and a hand recount stay well inside one transaction. */
export const CONTAINER_PAGE_SIZE = 200;
/** Owners read per 7-day query: with both sides and the legacy scan one owner reads about 2,400 lines at the cap. */
export const OWNER_BATCH = 5;
/** Lines of one owner's 7-day range read per side; past it the number is partial. */
export const OWNER_LINE_CAP = 1000;

export type UsageStat = { total: number; new7d: number; partial: boolean };
export type UsageView = { users: UsageStat; collection: UsageStat; inventory: UsageStat };

// ───────────────────────────────────────────────────────────────────────────
// Pure helpers
// ───────────────────────────────────────────────────────────────────────────

/** What the count needs of one Clerk account. */
export type ClerkUserFact = { id: string; createdAt: number; isAdmin: boolean };

/** One Clerk user as `GET /v1/users` returns it, or null when it is not a user object. */
export function clerkUserFactOf(raw: unknown): ClerkUserFact | null {
  if (typeof raw !== "object" || raw === null) return null;
  const u = raw as { id?: unknown; created_at?: unknown; public_metadata?: unknown };
  if (typeof u.id !== "string" || u.id === "") return null;
  const meta = typeof u.public_metadata === "object" && u.public_metadata !== null ? (u.public_metadata as { role?: unknown }) : {};
  return {
    id: u.id,
    createdAt: typeof u.created_at === "number" ? u.created_at : 0,
    isAdmin: isAdminRole(meta.role),
  };
}

/** One container's copies on a side: null when its count is unknown past the budget. */
export type ContainerCountRow = { ownerId: string; side: Side; copies: number | null };

/** One owner's copies added since the window opened, per side, and whether the read stopped early. */
export type OwnerNewRow = {
  ownerId: string;
  collection: { copies: number; partial: boolean };
  inventory: { copies: number; partial: boolean };
};

/** The users stat over `users`: the total, those created since `sinceMs`, and whether paging stopped at its cap. */
export function summarizeClerkUsers(users: readonly ClerkUserFact[], sinceMs: number, partial: boolean): UsageStat {
  return { total: users.length, new7d: users.filter((u) => u.createdAt > sinceMs).length, partial };
}

/** One side's stat over the owners `include` allows. */
function cardStat(
  side: Side,
  containers: readonly ContainerCountRow[],
  news: readonly OwnerNewRow[],
  include: (ownerId: string) => boolean,
): UsageStat {
  let total = 0;
  let new7d = 0;
  let partial = false;
  for (const row of containers) {
    if (row.side !== side || !include(row.ownerId)) continue;
    if (row.copies === null) partial = true;
    else total += row.copies;
  }
  for (const row of news) {
    if (!include(row.ownerId)) continue;
    const part = row[side];
    new7d += part.copies;
    if (part.partial) partial = true;
  }
  return { total, new7d, partial };
}

/**
 * Both views from what `compute` gathered. An owner Clerk does not list (a
 * deleted account whose cards remain) is not an admin, so both views count it.
 */
export function buildUsageViews(input: {
  users: readonly ClerkUserFact[];
  usersPartial: boolean;
  containers: readonly ContainerCountRow[];
  news: readonly OwnerNewRow[];
  sinceMs: number;
}): { everyone: UsageView; withoutAdmins: UsageView } {
  const { users, usersPartial, containers, news, sinceMs } = input;
  const adminIds = new Set(users.filter((u) => u.isAdmin).map((u) => u.id));
  const everyone = () => true;
  const notAdmin = (ownerId: string) => !adminIds.has(ownerId);
  const nonAdmins = users.filter((u) => !u.isAdmin);
  return {
    everyone: {
      users: summarizeClerkUsers(users, sinceMs, usersPartial),
      collection: cardStat("collection", containers, news, everyone),
      inventory: cardStat("inventory", containers, news, everyone),
    },
    withoutAdmins: {
      users: summarizeClerkUsers(nonAdmins, sinceMs, usersPartial),
      collection: cardStat("collection", containers, news, notAdmin),
      inventory: cardStat("inventory", containers, news, notAdmin),
    },
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Clerk
// ───────────────────────────────────────────────────────────────────────────

/**
 * Every Clerk user, `CLERK_PAGE_SIZE` at a time, at most `CLERK_MAX_PAGES`
 * pages (`partial` when the last page allowed was full: there may be more).
 * A missing key or a Clerk answer that is not ok throws, so the nightly run
 * fails loudly and the last row stays.
 */
export async function fetchClerkUsers(secret: string | undefined): Promise<{ users: ClerkUserFact[]; partial: boolean }> {
  if (!secret) throw new ConvexError("CLERK_SECRET_KEY is not set on this deployment");
  const users: ClerkUserFact[] = [];
  for (let page = 0; page < CLERK_MAX_PAGES; page++) {
    const params = new URLSearchParams({
      limit: String(CLERK_PAGE_SIZE),
      offset: String(page * CLERK_PAGE_SIZE),
      order_by: "created_at",
    });
    const res = await fetch(`https://api.clerk.com/v1/users?${params.toString()}`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new ConvexError(`Clerk answered ${res.status} to the user list`);
    const body: unknown = await res.json();
    if (!Array.isArray(body)) throw new ConvexError("Clerk's user list was not a list");
    for (const raw of body) {
      const fact = clerkUserFactOf(raw);
      if (fact) users.push(fact);
    }
    if (body.length < CLERK_PAGE_SIZE) return { users, partial: false };
  }
  return { users, partial: true };
}

// ───────────────────────────────────────────────────────────────────────────
// Internal reads
// ───────────────────────────────────────────────────────────────────────────

/**
 * One page of containers, each reduced to the copies it holds on its side.
 * The Want List and Up for Trade are skipped (they hold no copies of their
 * own). A count never kept is derived or counted by hand (`countContainer`)
 * within one budget for the page; null when that could not finish.
 */
export const containerCountsPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    rows: v.array(v.object({ ownerId: v.string(), side: sideValidator, copies: v.union(v.number(), v.null()) })),
    cursor: v.union(v.string(), v.null()),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("collectionContainers").paginate({ numItems: CONTAINER_PAGE_SIZE, cursor: args.cursor });
    const budget = { left: MAX_CONTAINER_RECOUNT_LINES };
    const rows: ContainerCountRow[] = [];
    for (const row of page.page) {
      if (row.system === "want" || row.system === "trade") continue;
      const count = row.count ?? (await countContainer(ctx, row, budget));
      rows.push({ ownerId: row.ownerId, side: sideOfContainer(row), copies: count ? count.copies : null });
    }
    return { rows, cursor: page.continueCursor, isDone: page.isDone };
  },
});

/** One owner's copies added to `side` since `sinceMs`, by the dashboard's own rule (`freshPulls`, `newListings`). */
async function newCopiesOnSide(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  side: Side,
  sinceMs: number,
  sides: HomeSides,
): Promise<{ copies: number; partial: boolean }> {
  type Line = Doc<"collectionCopies">;
  const stampedField = side === "collection" ? "addedAt" : "listedAt";
  const rows: Line[] =
    side === "collection"
      ? await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_addedAt", (q) => q.eq("ownerId", ownerId).gt("addedAt", sinceMs))
          .order("desc")
          .take(OWNER_LINE_CAP + 1)
      : await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_listedAt", (q) => q.eq("ownerId", ownerId).gt("listedAt", sinceMs))
          .order("desc")
          .take(OWNER_LINE_CAP + 1);
  const kept = await sides.keep(rows.slice(0, OWNER_LINE_CAP), side);
  const stamped = kept.flatMap((row) => {
    const at = row[stampedField];
    return at === undefined ? [] : [{ row, at }];
  });
  const legacy = await legacyLines(
    ctx,
    ownerId,
    side === "collection" ? "by_owner_and_addedAt" : "by_owner_and_listedAt",
    stampedField,
    sinceMs,
    sides,
    side,
  );
  const merged = mergeStamped(stamped, legacy.lines, OWNER_LINE_CAP, rows.length > OWNER_LINE_CAP || legacy.truncated);
  let copies = 0;
  for (const { row } of merged.lines) copies += row.quantity;
  return { copies, partial: merged.truncated };
}

/** For each owner, the copies added to each side since `sinceMs`. At most `OWNER_BATCH` owners a call. */
export const newSinceForOwners = internalQuery({
  args: { ownerIds: v.array(v.string()), sinceMs: v.number() },
  returns: v.array(
    v.object({
      ownerId: v.string(),
      collection: v.object({ copies: v.number(), partial: v.boolean() }),
      inventory: v.object({ copies: v.number(), partial: v.boolean() }),
    }),
  ),
  handler: async (ctx, args) => {
    const out: OwnerNewRow[] = [];
    for (const ownerId of args.ownerIds.slice(0, OWNER_BATCH)) {
      const sides = new HomeSides(ctx, ownerId);
      out.push({
        ownerId,
        collection: await newCopiesOnSide(ctx, ownerId, "collection", args.sinceMs, sides),
        inventory: await newCopiesOnSide(ctx, ownerId, "inventory", args.sinceMs, sides),
      });
    }
    return out;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The nightly run, the one row and its reader
// ───────────────────────────────────────────────────────────────────────────

/** Keep the one row: patch the first, insert when there is none, drop any other. */
export const saveSnapshot = internalMutation({
  args: { computedAt: v.number(), everyone: usageViewValidator, withoutAdmins: usageViewValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("usageSnapshots").take(10);
    const [first, ...extra] = rows;
    const value = { computedAt: args.computedAt, everyone: args.everyone, withoutAdmins: args.withoutAdmins };
    if (first) await ctx.db.patch(first._id, value);
    else await ctx.db.insert("usageSnapshots", value);
    for (const row of extra) await ctx.db.delete(row._id);
    return null;
  },
});

/**
 * Count everything and keep the result (`crons.ts`, nightly). Reads Clerk's
 * user list, every container in pages, then the 7-day ranges for each owner
 * that has a container, and writes the one row. A failure throws and leaves
 * the last row standing. Run by hand once after a deploy to fill the first
 * row: `npx convex run adminUsage:compute`.
 */
export const compute = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const now = Date.now();
    const sinceMs = now - USAGE_WINDOW_DAYS * DAY_MS;
    const { users, partial: usersPartial } = await fetchClerkUsers(process.env.CLERK_SECRET_KEY);

    const containers: ContainerCountRow[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page: { rows: ContainerCountRow[]; cursor: string | null; isDone: boolean } = await ctx.runQuery(
        internal.adminUsage.containerCountsPage,
        { cursor },
      );
      containers.push(...page.rows);
      if (page.isDone) break;
      cursor = page.cursor;
    }

    const ownerIds = [...new Set(containers.map((c) => c.ownerId))];
    const news: OwnerNewRow[] = [];
    for (let i = 0; i < ownerIds.length; i += OWNER_BATCH) {
      news.push(
        ...(await ctx.runQuery(internal.adminUsage.newSinceForOwners, {
          ownerIds: ownerIds.slice(i, i + OWNER_BATCH),
          sinceMs,
        })),
      );
    }

    const views = buildUsageViews({ users, usersPartial, containers, news, sinceMs });
    await ctx.runMutation(internal.adminUsage.saveSnapshot, { computedAt: now, ...views });
    return null;
  },
});

/**
 * The latest nightly count, or null before the first run. Admin only; one
 * document. Only a superadmin gets the `withoutAdmins` view (Jason,
 * 2026-12-10: "the toggle to turn off accounts should only be on my
 * account"); every other admin gets the everyone counts.
 */
export const latest = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ computedAt: v.number(), everyone: usageViewValidator, withoutAdmins: v.optional(usageViewValidator) }),
  ),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const row = await ctx.db.query("usageSnapshots").first();
    if (!row) return null;
    return {
      computedAt: row.computedAt,
      everyone: row.everyone,
      ...((await isSuperAdmin(ctx)) ? { withoutAdmins: row.withoutAdmins } : {}),
    };
  },
});
