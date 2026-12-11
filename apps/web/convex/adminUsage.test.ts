/**
 * NEO-787 — the admin dashboard's nightly usage counts (`convex/adminUsage.ts`):
 * the pure rules first, the Clerk paging, then `compute` end to end on a small
 * collection (users, sides, 7-day sums, the admin views, the one kept row) and
 * the `latest` read's gates.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import {
  CLERK_MAX_PAGES,
  CLERK_PAGE_SIZE,
  OWNER_LINE_CAP,
  buildUsageViews,
  centralDayWindow,
  clerkUserFactOf,
  fetchClerkUsers,
  summarizeClerkUsers,
  type ClerkUserFact,
  type ContainerCountRow,
  type OwnerNewRow,
} from "./adminUsage";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const DAY = 24 * 60 * 60 * 1000;
const SIGNED_IN = { subject: "user_plain" };
const ADMIN = { subject: "user_admin", role: "admin" };
const SUPER = { subject: "user_boss", role: "superadmin" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("clerkUserFactOf", () => {
  test("reads the id, created_at and an admin or superadmin role", () => {
    expect(clerkUserFactOf({ id: "u1", created_at: 5, public_metadata: { role: "admin" } })).toEqual({ id: "u1", createdAt: 5, isAdmin: true });
    expect(clerkUserFactOf({ id: "u2", created_at: 6, public_metadata: { role: "superadmin" } })).toEqual({ id: "u2", createdAt: 6, isAdmin: true });
    expect(clerkUserFactOf({ id: "u3", created_at: 7, public_metadata: {} })).toEqual({ id: "u3", createdAt: 7, isAdmin: false });
    expect(clerkUserFactOf({ id: "u4", created_at: 7, public_metadata: { role: "administrator" } })?.isAdmin).toBe(false);
    expect(clerkUserFactOf({ id: "u5", public_metadata: null })).toEqual({ id: "u5", createdAt: 0, isAdmin: false });
  });

  test("is null for anything that is not a user", () => {
    for (const bad of [null, undefined, 4, "x", {}, { id: "" }, { id: 3 }]) expect(clerkUserFactOf(bad)).toBeNull();
  });
});

describe("centralDayWindow", () => {
  const HOUR = 60 * 60 * 1000;
  // Eight day starts, 0..7; day i is [bounds[i], bounds[i + 1]).
  const lengthsInHours = (bounds: number[]) => bounds.slice(1).map((b, i) => (b - bounds[i]) / HOUR);

  test("is the 7 complete Central days ending the day before now's Central date, oldest first", () => {
    // 06:00 UTC on Dec 10 is 00:00 CST on Dec 10: the day that just ended is Dec 9.
    const { days, bounds } = centralDayWindow(Date.UTC(2026, 11, 10, 6, 0));
    expect(days).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(bounds).toHaveLength(8);
    expect(bounds[0]).toBe(Date.UTC(2026, 11, 3, 6, 0));
    expect(bounds[7]).toBe(Date.UTC(2026, 11, 10, 6, 0));
    expect(lengthsInHours(bounds)).toEqual([24, 24, 24, 24, 24, 24, 24]);
  });

  test("uses the Central date, not the UTC date, when the two differ", () => {
    // 03:30 UTC on Dec 10 is still Dec 9 (9:30 PM CST): the window ends Dec 8.
    const { days, bounds } = centralDayWindow(Date.UTC(2026, 11, 10, 3, 30));
    expect(days[6]).toBe("2026-12-08");
    expect(bounds[7]).toBe(Date.UTC(2026, 11, 9, 6, 0));
  });

  test("spring forward (2026-03-08): that Central day is 23 hours, and its edges follow the offset", () => {
    const { days, bounds } = centralDayWindow(Date.UTC(2026, 2, 11, 6, 0));
    expect(days).toEqual(["2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10"]);
    expect(bounds[4]).toBe(Date.UTC(2026, 2, 8, 6, 0)); // midnight in CST (UTC-6)
    expect(bounds[5]).toBe(Date.UTC(2026, 2, 9, 5, 0)); // midnight in CDT (UTC-5)
    expect(lengthsInHours(bounds)).toEqual([24, 24, 24, 24, 23, 24, 24]);
  });

  test("fall back (2026-11-01): that Central day is 25 hours, and its edges follow the offset", () => {
    const { days, bounds } = centralDayWindow(Date.UTC(2026, 10, 4, 6, 0));
    expect(days).toEqual(["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
    expect(bounds[4]).toBe(Date.UTC(2026, 10, 1, 5, 0)); // midnight in CDT (UTC-5)
    expect(bounds[5]).toBe(Date.UTC(2026, 10, 2, 6, 0)); // midnight in CST (UTC-6)
    expect(lengthsInHours(bounds)).toEqual([24, 24, 24, 24, 25, 24, 24]);
  });

  test("a window that starts before and ends after a change keeps the right dates and edges", () => {
    const spring = centralDayWindow(Date.UTC(2026, 2, 8, 12, 0)); // Mar 8, 7:00 AM CDT: the window is Mar 1 to Mar 7
    expect(spring.days[0]).toBe("2026-03-01");
    expect(spring.days[6]).toBe("2026-03-07");
    expect(spring.bounds[7]).toBe(Date.UTC(2026, 2, 8, 6, 0));
    const fall = centralDayWindow(Date.UTC(2026, 10, 1, 12, 0)); // Nov 1, 7:00 AM CDT
    expect(fall.days[6]).toBe("2026-10-31");
    expect(fall.bounds[7]).toBe(Date.UTC(2026, 10, 1, 5, 0));
  });
});

describe("summarizeClerkUsers", () => {
  // Seven 100 ms "days" from 1000 to 1700.
  const bounds = [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700];

  test("totals the users and buckets the ones created inside the window by day", () => {
    const users: ClerkUserFact[] = [
      { id: "a", createdAt: 999, isAdmin: false }, // before the window
      { id: "b", createdAt: 1000, isAdmin: false }, // first instant of day 0
      { id: "c", createdAt: 1099, isAdmin: false },
      { id: "d", createdAt: 1100, isAdmin: true }, // first instant of day 1
      { id: "e", createdAt: 1650, isAdmin: false },
      { id: "f", createdAt: 1700, isAdmin: false }, // the window's end is exclusive
      { id: "g", createdAt: 0, isAdmin: false },
    ];
    expect(summarizeClerkUsers(users, bounds, false)).toEqual({
      total: 7,
      new7d: 4,
      partial: false,
      daily: [2, 1, 0, 0, 0, 0, 1],
    });
    expect(summarizeClerkUsers([], bounds, true)).toEqual({ total: 0, new7d: 0, partial: true, daily: [0, 0, 0, 0, 0, 0, 0] });
  });
});

describe("buildUsageViews", () => {
  const bounds = [500, 600, 700, 800, 900, 1000, 1100, 1200];
  const users: ClerkUserFact[] = [
    { id: "admin", createdAt: 10, isAdmin: true },
    { id: "boss", createdAt: 20, isAdmin: true },
    { id: "plain", createdAt: 1000, isAdmin: false },
  ];
  const containers: ContainerCountRow[] = [
    { ownerId: "admin", side: "collection", copies: 100 },
    { ownerId: "boss", side: "collection", copies: 1000 },
    { ownerId: "plain", side: "collection", copies: 7 },
    { ownerId: "plain", side: "inventory", copies: 3 },
    { ownerId: "gone", side: "collection", copies: 50 },
    { ownerId: "admin", side: "inventory", copies: 10 },
  ];
  const days = (...n: number[]) => [...n, ...new Array<number>(7 - n.length).fill(0)];
  const news: OwnerNewRow[] = [
    { ownerId: "admin", collection: { daily: days(9), partial: false }, inventory: { daily: days(), partial: false } },
    { ownerId: "plain", collection: { daily: days(0, 2), partial: false }, inventory: { daily: days(0, 0, 1), partial: false } },
  ];

  test("everyone counts every owner, including one Clerk no longer lists", () => {
    const { everyone } = buildUsageViews({ users, usersPartial: false, containers, news, bounds });
    expect(everyone).toEqual({
      users: { total: 3, new7d: 1, partial: false, daily: days(0, 0, 0, 0, 0, 1) },
      collection: { total: 1157, new7d: 11, partial: false, daily: days(9, 2) },
      inventory: { total: 13, new7d: 1, partial: false, daily: days(0, 0, 1) },
    });
  });

  test("without admins leaves out both an admin and a superadmin, in users and in cards", () => {
    const { withoutAdmins } = buildUsageViews({ users, usersPartial: false, containers, news, bounds });
    expect(withoutAdmins).toEqual({
      users: { total: 1, new7d: 1, partial: false, daily: days(0, 0, 0, 0, 0, 1) },
      collection: { total: 57, new7d: 2, partial: false, daily: days(0, 2) },
      inventory: { total: 3, new7d: 1, partial: false, daily: days(0, 0, 1) },
    });
  });

  test("new7d is always the sum of daily", () => {
    const { everyone, withoutAdmins } = buildUsageViews({ users, usersPartial: false, containers, news, bounds });
    for (const view of [everyone, withoutAdmins]) {
      for (const stat of [view.users, view.collection, view.inventory]) {
        expect(stat.new7d).toBe(stat.daily.reduce((a, b) => a + b, 0));
      }
    }
  });

  test("an unknown count is partial and adds nothing; a capped range is partial", () => {
    const { everyone, withoutAdmins } = buildUsageViews({
      users,
      usersPartial: true,
      containers: [...containers, { ownerId: "plain", side: "inventory", copies: null }],
      news: [{ ownerId: "plain", collection: { daily: days(4), partial: true }, inventory: { daily: days(), partial: false } }],
      bounds,
    });
    expect(everyone.inventory).toEqual({ total: 13, new7d: 0, partial: true, daily: days() });
    expect(everyone.collection.partial).toBe(true);
    expect(everyone.users.partial).toBe(true);
    expect(withoutAdmins.inventory.partial).toBe(true);
    // The admins' own numbers do not make the other view partial.
    expect(
      buildUsageViews({
        users,
        usersPartial: false,
        containers,
        news: [{ ownerId: "boss", collection: { daily: days(1), partial: true }, inventory: { daily: days(), partial: false } }],
        bounds,
      }).withoutAdmins.collection.partial,
    ).toBe(false);
  });
});

/** Stub Clerk's user list: `limit` and `offset` paging over `users`. */
function stubClerk(users: unknown[], status = 200) {
  const fetchMock = vi.fn(async (input: unknown, _init?: unknown) => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    return new Response(JSON.stringify(status === 200 ? users.slice(offset, offset + limit) : { errors: [] }), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function clerkUsers(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `user_${i}`, created_at: i, public_metadata: {} }));
}

describe("fetchClerkUsers", () => {
  test("pages until a short page and sends the secret as a bearer token", async () => {
    const fetchMock = stubClerk(clerkUsers(CLERK_PAGE_SIZE + 3));
    const { users, partial } = await fetchClerkUsers("sk_test");
    expect(users).toHaveLength(CLERK_PAGE_SIZE + 3);
    expect(partial).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const init = fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(init.headers.Authorization).toBe("Bearer sk_test");
  });

  test("stops at the page cap and says the count is partial", async () => {
    const fetchMock = stubClerk(clerkUsers(CLERK_PAGE_SIZE * (CLERK_MAX_PAGES + 2)));
    const { users, partial } = await fetchClerkUsers("sk_test");
    expect(fetchMock).toHaveBeenCalledTimes(CLERK_MAX_PAGES);
    expect(users).toHaveLength(CLERK_PAGE_SIZE * CLERK_MAX_PAGES);
    expect(partial).toBe(true);
  });

  test("throws with no key and on a Clerk error", async () => {
    stubClerk([]);
    await expect(fetchClerkUsers(undefined)).rejects.toThrow(/CLERK_SECRET_KEY/);
    stubClerk([], 500);
    await expect(fetchClerkUsers("sk_test")).rejects.toThrow(/Clerk answered 500/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// compute, end to end
// ───────────────────────────────────────────────────────────────────────────

type T = ReturnType<typeof convexTest>;

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  const homes = await t.run(async (ctx) => {
    const home = (
      ownerId: string,
      kind: "binder" | "box",
      name: string,
      opts: { system?: "main" | "unsorted" | "want" | "trade"; copies?: number } = {},
    ) =>
      ctx.db.insert("collectionContainers", {
        ownerId,
        kind,
        ...(opts.system ? { system: opts.system } : {}),
        name,
        ...(opts.copies !== undefined ? { count: { copies: opts.copies, lines: 1 } } : {}),
        lastUpdated: 0,
      });
    return {
      main: await home("u1", "binder", "Main", { system: "main", copies: 5 }),
      mets: await home("u1", "binder", "Mets", { copies: 3 }),
      loose: await home("u1", "binder", "Loose"), // never counted: counted by hand
      unsorted: await home("u1", "box", "Unsorted", { system: "unsorted", copies: 6 }),
      want: await home("u1", "binder", "Want List", { system: "want", copies: 9 }),
      trade: await home("u1", "binder", "Up for Trade", { system: "trade", copies: 4 }),
      adminMain: await home("admin1", "binder", "Main", { system: "main", copies: 100 }),
      adminBox: await home("admin1", "box", "Unsorted", { system: "unsorted", copies: 10 }),
      bossMain: await home("boss1", "binder", "Main", { system: "main", copies: 1000 }),
      goneMain: await home("gone", "binder", "Main", { system: "main", copies: 50 }),
    };
  });
  return { t, fx, homes };
}
type S = Awaited<ReturnType<typeof setup>>;

function copy(
  s: S,
  ownerId: string,
  homeId: Id<"collectionContainers">,
  quantity: number,
  stamps: { addedAt?: number; listedAt?: number },
  slot?: number,
) {
  return s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId,
      cardId: s.fx.gooden1,
      variantId: s.fx.baseId,
      setId: s.fx.setId,
      homeId,
      ...(slot !== undefined ? { slot } : {}),
      quantity,
      lastUpdated: 0,
      ...stamps,
    }),
  );
}

/**
 * The run's clock: 06:00 UTC on Dec 10 is Central midnight, so the window is the
 * 7 Central days Dec 3 to Dec 9. Dates are faked (and only Date) so a stamp can
 * be placed on a given day, and a line's `_creationTime` too.
 */
const NOW = Date.UTC(2026, 11, 10, 6, 0);
const HOUR = 60 * 60 * 1000;
const WINDOW = centralDayWindow(NOW);

function clockAt(ms: number) {
  vi.setSystemTime(ms);
}

/**
 * Rows are created in time order (convex-test never lets a `_creationTime` run
 * backwards), so a test starts a fortnight early and `run` moves the clock to
 * the nightly run's instant.
 */
const EARLY = WINDOW.bounds[0] - 14 * DAY;
function run(t: T) {
  clockAt(NOW);
  return t.action(internal.adminUsage.compute, {});
}

/** The scenario's lines: see the expectations below for what each is. */
async function seedLines(s: S) {
  const { bounds } = WINDOW;
  const before = bounds[0] - 1; // the last instant before the window
  const after = bounds[7] + HOUR; // today, which the window leaves out
  // u1: two copies added to a binder on the last day; five and two added before the window; a recent add that now
  // sits in a box (its listedAt is old, so it is news on neither side); one more on the window's first instant and one
  // on its last; one added today (left out); a legacy line (no stamps) written on day 3 and another written today
  // (left out); a box listing on day 4 and one today (left out).
  clockAt(bounds[3] + 5 * HOUR);
  await copy(s, "u1", s.homes.main, 3, {});
  clockAt(after - HOUR / 2);
  await copy(s, "u1", s.homes.main, 8, {});
  await copy(s, "u1", s.homes.mets, 2, { addedAt: bounds[6] + 3 * HOUR });
  await copy(s, "u1", s.homes.loose, 2, { addedAt: before });
  await copy(s, "u1", s.homes.mets, 5, { addedAt: before });
  await copy(s, "u1", s.homes.unsorted, 1, { addedAt: bounds[6] + HOUR, listedAt: before });
  await copy(s, "u1", s.homes.mets, 1, { addedAt: bounds[0] });
  await copy(s, "u1", s.homes.mets, 1, { addedAt: bounds[7] - 1 });
  await copy(s, "u1", s.homes.mets, 9, { addedAt: after });
  await copy(s, "u1", s.homes.unsorted, 4, { listedAt: bounds[4] + 2 * HOUR });
  await copy(s, "u1", s.homes.unsorted, 6, { listedAt: after });
  await copy(s, "admin1", s.homes.adminMain, 7, { addedAt: bounds[2] + HOUR });
  // The legacy rule reads from the owner's first dashboard open under the stamps.
  await s.t.run((ctx) => ctx.db.insert("userProfiles", { userId: "u1", dashboardStampsFrom: bounds[7] + 2 * HOUR }));
}

function clerkRoster() {
  const { bounds } = WINDOW;
  return [
    { id: "admin1", created_at: NOW - 30 * DAY, public_metadata: { role: "admin" } },
    { id: "boss1", created_at: NOW - 30 * DAY, public_metadata: { role: "superadmin" } },
    { id: "u1", created_at: bounds[5] + 3 * HOUR, public_metadata: {} },
    { id: "u2", created_at: bounds[7] + HOUR, public_metadata: {} },
  ];
}

async function snapshots(t: T) {
  return t.run((ctx) => ctx.db.query("usageSnapshots").collect());
}

describe("compute", () => {
  beforeEach(() => {
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(EARLY);
  });

  test("counts users, both sides and the 7 Central days, in two views, and keeps one row", async () => {
    const s = await setup();
    await seedLines(s);
    stubClerk(clerkRoster());
    await run(s.t);

    const [row, ...rest] = await snapshots(s.t);
    expect(rest).toEqual([]);
    expect(row.computedAt).toBe(NOW);
    expect(row.days).toEqual(WINDOW.days);
    expect(row.days).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);

    // u1: Main 5 + Mets 3 + Loose 2 (counted by hand) = 10; Want List and Up for Trade skipped.
    // Collection news, by day: day 0 one copy on the first instant; day 2 the admin's 7; day 3 the legacy 3;
    // day 6 the 2 and the 1 on the last instant. Out: the adds before the window, the recent add now in a box,
    // and the lines from today (a stamped add of 9 and a legacy line of 8).
    // admin1: 100; boss1: 1000; gone (not in Clerk): 50.
    expect(row.everyone).toEqual({
      users: { total: 4, new7d: 1, partial: false, daily: [0, 0, 0, 0, 0, 1, 0] },
      collection: { total: 10 + 100 + 1000 + 50, new7d: 14, partial: false, daily: [1, 0, 7, 3, 0, 0, 3] },
      inventory: { total: 6 + 10, new7d: 4, partial: false, daily: [0, 0, 0, 0, 4, 0, 0] },
    });
    // Without the admin and the superadmin: u1 and the owner Clerk no longer lists.
    expect(row.withoutAdmins).toEqual({
      users: { total: 2, new7d: 1, partial: false, daily: [0, 0, 0, 0, 0, 1, 0] },
      collection: { total: 10 + 50, new7d: 7, partial: false, daily: [1, 0, 0, 3, 0, 0, 3] },
      inventory: { total: 6, new7d: 4, partial: false, daily: [0, 0, 0, 0, 4, 0, 0] },
    });
    for (const stat of [row.everyone.users, row.everyone.collection, row.everyone.inventory]) {
      expect(stat.daily).toHaveLength(7);
      expect(stat.new7d).toBe(stat.daily?.reduce((a, b) => a + b, 0));
    }
  });

  test("in a fall-back week the 25-hour day takes a line stamped past 24 hours in and one stamped just before its end", async () => {
    // 06:00 UTC on Nov 4 is Central midnight: the window is Oct 28 to Nov 3, and Nov 1 (day 4) is 25 hours long.
    const dstNow = Date.UTC(2026, 10, 4, 6, 0);
    const { days, bounds } = centralDayWindow(dstNow);
    expect(days[4]).toBe("2026-11-01");
    expect(bounds[5] - bounds[4]).toBe(25 * HOUR);
    vi.setSystemTime(bounds[0] - 14 * DAY);
    const s = await setup();
    await copy(s, "u1", s.homes.mets, 2, { addedAt: bounds[4] + 24 * HOUR + HOUR / 2 }); // past 24 h in, still Nov 1
    await copy(s, "u1", s.homes.mets, 3, { addedAt: bounds[5] - 1 }); // the day's last instant
    await copy(s, "u1", s.homes.mets, 5, { addedAt: bounds[5] }); // the next day's first instant
    stubClerk(clerkRoster());
    clockAt(dstNow);
    await s.t.action(internal.adminUsage.compute, {});
    const [row] = await snapshots(s.t);
    expect(row.days).toEqual(days);
    expect(row.everyone.collection.daily).toEqual([0, 0, 0, 0, 5, 5, 0]);
    expect(row.everyone.collection.new7d).toBe(10);
  });

  test("a second run replaces the row, and a stray extra row is dropped", async () => {
    const s = await setup();
    stubClerk(clerkRoster());
    await run(s.t);
    await s.t.run((ctx) => ctx.db.insert("usageSnapshots", { computedAt: 1, everyone: emptyView, withoutAdmins: emptyView }));
    expect(await snapshots(s.t)).toHaveLength(2);
    await run(s.t);
    const rows = await snapshots(s.t);
    expect(rows).toHaveLength(1);
    expect(rows[0].computedAt).toBeGreaterThan(1);
  });

  test("a range past the line cap is partial, and the number stops at the cap", async () => {
    const s = await setup();
    const lastDay = WINDOW.bounds[6];
    await s.t.run(async (ctx) => {
      for (let i = 0; i < OWNER_LINE_CAP + 1; i++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: "u1",
          cardId: s.fx.gooden1,
          variantId: s.fx.baseId,
          setId: s.fx.setId,
          homeId: s.homes.mets,
          slot: i,
          quantity: 1,
          lastUpdated: 0,
          addedAt: lastDay + i,
        });
      }
    });
    stubClerk(clerkRoster());
    await run(s.t);
    const [row] = await snapshots(s.t);
    expect(row.everyone.collection.new7d).toBe(OWNER_LINE_CAP);
    expect(row.everyone.collection.daily).toEqual([0, 0, 0, 0, 0, 0, OWNER_LINE_CAP]);
    expect(row.everyone.collection.partial).toBe(true);
    expect(row.everyone.inventory.partial).toBe(false);
  });

  test("a missing key or a Clerk error throws and leaves the last row standing", async () => {
    const s = await setup();
    stubClerk(clerkRoster());
    await run(s.t);
    const [before] = await snapshots(s.t);

    stubClerk([], 500);
    await expect(run(s.t)).rejects.toThrow(/Clerk answered 500/);
    vi.stubEnv("CLERK_SECRET_KEY", "");
    stubClerk(clerkRoster());
    await expect(run(s.t)).rejects.toThrow(/CLERK_SECRET_KEY/);
    expect(await snapshots(s.t)).toEqual([before]);
  });
});

const emptyStat = { total: 0, new7d: 0, partial: false }; // a row from before `daily` stays valid
const emptyView = { users: emptyStat, collection: emptyStat, inventory: emptyStat };

describe("latest", () => {
  async function withRow() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(EARLY);
    const s = await setup();
    stubClerk(clerkRoster());
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
    await run(s.t);
    return s.t;
  }

  test("refuses an anonymous caller and a signed-in non-admin", async () => {
    const t = await withRow();
    await expect(t.query(api.adminUsage.latest, {})).rejects.toThrow(/Not authenticated/);
    await expect(t.withIdentity(SIGNED_IN).query(api.adminUsage.latest, {})).rejects.toThrow(/Admin access required/);
  });

  test("is null before the first run", async () => {
    const t = convexTest(schema, modules);
    expect(await t.withIdentity(ADMIN).query(api.adminUsage.latest, {})).toBeNull();
  });

  test("an admin gets the everyone counts and no second view", async () => {
    const t = await withRow();
    const got = await t.withIdentity(ADMIN).query(api.adminUsage.latest, {});
    expect(got?.everyone.users.total).toBe(4);
    expect(got).not.toHaveProperty("withoutAdmins");
    expect(got?.days).toEqual(WINDOW.days);
    expect(got?.everyone.users.daily).toHaveLength(7);
  });

  test("a superadmin passes the admin gate and gets both views", async () => {
    const t = await withRow();
    const got = await t.withIdentity(SUPER).query(api.adminUsage.latest, {});
    expect(got?.everyone.users.total).toBe(4);
    expect(got?.withoutAdmins?.users.total).toBe(2);
    expect(got?.days).toEqual(WINDOW.days);
  });

  test("a row from before the daily counts still reads, with no days", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("usageSnapshots", { computedAt: 5, everyone: emptyView, withoutAdmins: emptyView }));
    const got = await t.withIdentity(ADMIN).query(api.adminUsage.latest, {});
    expect(got).toEqual({ computedAt: 5, everyone: emptyView });
    expect(got).not.toHaveProperty("days");
  });
});
