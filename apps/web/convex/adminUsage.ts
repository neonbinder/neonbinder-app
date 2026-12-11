/**
 * NEO-787 — the admin dashboard's usage counts: how many users, cards in
 * collections (binders) and cards in inventory (boxes) there are, and how many
 * of each were added on each of the last 7 days. Jason, 2026-12-10: "a very simple
 * users, collection, and inventory count direct on the admin dashboard", "a
 * toggle that excludes my account", and "cache the numbers nightly rather than
 * calculating every time the page opens".
 *
 * `compute` runs once a night (`crons.ts`) and upserts ONE `usageSnapshots` row
 * holding two views of the same numbers: everyone, and without the admins.
 * `latest` reads that row for the dashboard, admin only. Nothing recounts when
 * a page opens, and no public function reaches Clerk.
 *
 * - The 7 days are the 7 complete US Central calendar days ending the day
 *   before the run (`centralDayWindow`; the cron runs just after Central
 *   midnight, so "yesterday" is the day that just ended). Every stat keeps
 *   `daily`, the 7 counts oldest first, and `new7d` is their sum. The row's
 *   `days` names them ("YYYY-MM-DD"). Jason, 2026-12-10: "graphs or something
 *   so we could see new users/cards per day over the last seven days not just
 *   a cumulative number".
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
 * - "Added in the 7 days" is the dashboard's own rule (`dashboard.ts`):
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

/** The window is this many complete US Central calendar days. */
export const USAGE_WINDOW_DAYS = 7;
const USAGE_ZONE = "America/Chicago";
const HOUR_MS = 60 * 60 * 1000;
/** Clerk's page size (its maximum) and the most pages one run reads: 10,000 users, then the number shows "+". */
export const CLERK_PAGE_SIZE = 500;
export const CLERK_MAX_PAGES = 20;
/** Containers read per query. Small enough that Main's derivation and a hand recount stay well inside one transaction. */
export const CONTAINER_PAGE_SIZE = 200;
/** Owners read per 7-day query: with both sides and the legacy scan one owner reads about 2,400 lines at the cap. */
export const OWNER_BATCH = 5;
/** Lines of one owner's 7-day range read per side; past it the number is partial. */
export const OWNER_LINE_CAP = 1000;

/** `daily`: the counts for the 7 Central days, oldest first; `new7d` is their sum. */
export type UsageStat = { total: number; new7d: number; partial: boolean; daily: number[] };
export type UsageView = { users: UsageStat; collection: UsageStat; inventory: UsageStat };

// ───────────────────────────────────────────────────────────────────────────
// Pure helpers
// ───────────────────────────────────────────────────────────────────────────

/** The Central calendar date and wall-clock time of an instant. */
function centralParts(ms: number): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: USAGE_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(ms);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** The instant a Central calendar day begins (Central is UTC-6 or UTC-5, so one of the two reads 00:00 that day). */
function centralMidnightMs(year: number, month: number, day: number): number {
  const base = Date.UTC(year, month - 1, day);
  for (const hours of [6, 5]) {
    const at = base + hours * HOUR_MS;
    const p = centralParts(at);
    if (p.hour === 0 && p.minute === 0 && p.day === new Date(base).getUTCDate() && p.month === new Date(base).getUTCMonth() + 1) {
      return at;
    }
  }
  throw new Error(`No Central midnight found for ${year}-${month}-${day}`);
}

/**
 * The 7 complete US Central calendar days ending the day before `nowMs`'s
 * Central date: `days` ("YYYY-MM-DD", oldest first) and `bounds`, the 8
 * instants that start each of them and then today (day i is
 * `[bounds[i], bounds[i + 1])`). Derived through Intl, so a 23 or 25 hour
 * day at a DST change is its real length.
 */
export function centralDayWindow(nowMs: number): { days: string[]; bounds: number[] } {
  const today = centralParts(nowMs);
  const days: string[] = [];
  const bounds: number[] = [];
  for (let back = USAGE_WINDOW_DAYS; back >= 0; back--) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - back));
    if (back > 0) days.push(d.toISOString().slice(0, 10));
    bounds.push(centralMidnightMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()));
  }
  return { days, bounds };
}

/** Add `n` to the day of `daily` that `at` falls in; a time outside the window adds nothing. */
function addToDay(daily: number[], bounds: readonly number[], at: number, n: number): void {
  if (at < bounds[0] || at >= bounds[USAGE_WINDOW_DAYS]) return;
  for (let i = 0; i < USAGE_WINDOW_DAYS; i++) {
    if (at < bounds[i + 1]) {
      daily[i] += n;
      return;
    }
  }
}

const emptyDaily = (): number[] => new Array<number>(USAGE_WINDOW_DAYS).fill(0);
const sumOf = (daily: readonly number[]): number => daily.reduce((a, b) => a + b, 0);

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

/** One owner's copies added on each day of the window, per side, and whether the read stopped early. */
export type OwnerNewRow = {
  ownerId: string;
  collection: { daily: number[]; partial: boolean };
  inventory: { daily: number[]; partial: boolean };
};

/** The users stat over `users`: the total, those created on each day of the window (`bounds`), and whether paging stopped at its cap. */
export function summarizeClerkUsers(users: readonly ClerkUserFact[], bounds: readonly number[], partial: boolean): UsageStat {
  const daily = emptyDaily();
  for (const u of users) addToDay(daily, bounds, u.createdAt, 1);
  return { total: users.length, new7d: sumOf(daily), partial, daily };
}

/** One side's stat over the owners `include` allows. */
function cardStat(
  side: Side,
  containers: readonly ContainerCountRow[],
  news: readonly OwnerNewRow[],
  include: (ownerId: string) => boolean,
): UsageStat {
  let total = 0;
  const daily = emptyDaily();
  let partial = false;
  for (const row of containers) {
    if (row.side !== side || !include(row.ownerId)) continue;
    if (row.copies === null) partial = true;
    else total += row.copies;
  }
  for (const row of news) {
    if (!include(row.ownerId)) continue;
    const part = row[side];
    part.daily.forEach((n, i) => {
      daily[i] += n;
    });
    if (part.partial) partial = true;
  }
  return { total, new7d: sumOf(daily), partial, daily };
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
  bounds: readonly number[];
}): { everyone: UsageView; withoutAdmins: UsageView } {
  const { users, usersPartial, containers, news, bounds } = input;
  const adminIds = new Set(users.filter((u) => u.isAdmin).map((u) => u.id));
  const everyone = () => true;
  const notAdmin = (ownerId: string) => !adminIds.has(ownerId);
  const nonAdmins = users.filter((u) => !u.isAdmin);
  return {
    everyone: {
      users: summarizeClerkUsers(users, bounds, usersPartial),
      collection: cardStat("collection", containers, news, everyone),
      inventory: cardStat("inventory", containers, news, everyone),
    },
    withoutAdmins: {
      users: summarizeClerkUsers(nonAdmins, bounds, usersPartial),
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

/** One owner's copies added to `side` on each day of the window, by the dashboard's own rule (`freshPulls`, `newListings`). */
async function newCopiesOnSide(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  side: Side,
  bounds: readonly number[],
  sides: HomeSides,
): Promise<{ daily: number[]; partial: boolean }> {
  type Line = Doc<"collectionCopies">;
  const from = bounds[0];
  const to = bounds[USAGE_WINDOW_DAYS];
  const stampedField = side === "collection" ? "addedAt" : "listedAt";
  const rows: Line[] =
    side === "collection"
      ? await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_addedAt", (q) => q.eq("ownerId", ownerId).gte("addedAt", from).lt("addedAt", to))
          .order("desc")
          .take(OWNER_LINE_CAP + 1)
      : await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_listedAt", (q) => q.eq("ownerId", ownerId).gte("listedAt", from).lt("listedAt", to))
          .order("desc")
          .take(OWNER_LINE_CAP + 1);
  const kept = await sides.keep(rows.slice(0, OWNER_LINE_CAP), side);
  const stamped = kept.flatMap((row) => {
    const at = row[stampedField];
    return at === undefined ? [] : [{ row, at }];
  });
  // `legacyLines` reads strictly after its `sinceMs`, so one less than the window's start keeps that instant in.
  const legacy = await legacyLines(
    ctx,
    ownerId,
    side === "collection" ? "by_owner_and_addedAt" : "by_owner_and_listedAt",
    stampedField,
    from - 1,
    sides,
    side,
  );
  const merged = mergeStamped(
    stamped,
    legacy.lines.filter((line) => line.at < to),
    OWNER_LINE_CAP,
    rows.length > OWNER_LINE_CAP || legacy.truncated,
  );
  const daily = emptyDaily();
  for (const { row, at } of merged.lines) addToDay(daily, bounds, at, row.quantity);
  return { daily, partial: merged.truncated };
}

/** For each owner, the copies added to each side on each day of the window (`bounds`, 8 instants). At most `OWNER_BATCH` owners a call. */
export const newSinceForOwners = internalQuery({
  args: { ownerIds: v.array(v.string()), bounds: v.array(v.number()) },
  returns: v.array(
    v.object({
      ownerId: v.string(),
      collection: v.object({ daily: v.array(v.number()), partial: v.boolean() }),
      inventory: v.object({ daily: v.array(v.number()), partial: v.boolean() }),
    }),
  ),
  handler: async (ctx, args) => {
    const out: OwnerNewRow[] = [];
    for (const ownerId of args.ownerIds.slice(0, OWNER_BATCH)) {
      const sides = new HomeSides(ctx, ownerId);
      out.push({
        ownerId,
        collection: await newCopiesOnSide(ctx, ownerId, "collection", args.bounds, sides),
        inventory: await newCopiesOnSide(ctx, ownerId, "inventory", args.bounds, sides),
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
  args: { computedAt: v.number(), days: v.array(v.string()), everyone: usageViewValidator, withoutAdmins: usageViewValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const rows = await ctx.db.query("usageSnapshots").take(10);
    const [first, ...extra] = rows;
    const value = { computedAt: args.computedAt, days: args.days, everyone: args.everyone, withoutAdmins: args.withoutAdmins };
    if (first) await ctx.db.patch(first._id, value);
    else await ctx.db.insert("usageSnapshots", value);
    for (const row of extra) await ctx.db.delete(row._id);
    return null;
  },
});

/**
 * Count everything and keep the result (`crons.ts`, nightly). Reads Clerk's
 * user list, every container in pages, then the 7 Central days' ranges for each owner
 * that has a container, and writes the one row. A failure throws and leaves
 * the last row standing. Run by hand once after a deploy to fill the first
 * row: `npx convex run adminUsage:compute`.
 */
export const compute = internalAction({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const now = Date.now();
    const { days, bounds } = centralDayWindow(now);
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
          bounds,
        })),
      );
    }

    const views = buildUsageViews({ users, usersPartial, containers, news, bounds });
    await ctx.runMutation(internal.adminUsage.saveSnapshot, { computedAt: now, days, ...views });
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
    v.object({
      computedAt: v.number(),
      days: v.optional(v.array(v.string())),
      everyone: usageViewValidator,
      withoutAdmins: v.optional(usageViewValidator),
    }),
  ),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const row = await ctx.db.query("usageSnapshots").first();
    if (!row) return null;
    return {
      computedAt: row.computedAt,
      ...(row.days ? { days: row.days } : {}),
      everyone: row.everyone,
      ...((await isSuperAdmin(ctx)) ? { withoutAdmins: row.withoutAdmins } : {}),
    };
  },
});
