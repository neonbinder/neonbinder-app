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

describe("summarizeClerkUsers", () => {
  test("totals the users and counts the ones created after the window opened", () => {
    const users: ClerkUserFact[] = [
      { id: "a", createdAt: 100, isAdmin: false },
      { id: "b", createdAt: 200, isAdmin: false },
      { id: "c", createdAt: 300, isAdmin: true },
    ];
    expect(summarizeClerkUsers(users, 150, false)).toEqual({ total: 3, new7d: 2, partial: false });
    expect(summarizeClerkUsers(users, 300, true)).toEqual({ total: 3, new7d: 0, partial: true });
  });
});

describe("buildUsageViews", () => {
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
  const news: OwnerNewRow[] = [
    { ownerId: "admin", collection: { copies: 9, partial: false }, inventory: { copies: 0, partial: false } },
    { ownerId: "plain", collection: { copies: 2, partial: false }, inventory: { copies: 1, partial: false } },
  ];

  test("everyone counts every owner, including one Clerk no longer lists", () => {
    const { everyone } = buildUsageViews({ users, usersPartial: false, containers, news, sinceMs: 500 });
    expect(everyone).toEqual({
      users: { total: 3, new7d: 1, partial: false },
      collection: { total: 1157, new7d: 11, partial: false },
      inventory: { total: 13, new7d: 1, partial: false },
    });
  });

  test("without admins leaves out both an admin and a superadmin, in users and in cards", () => {
    const { withoutAdmins } = buildUsageViews({ users, usersPartial: false, containers, news, sinceMs: 500 });
    expect(withoutAdmins).toEqual({
      users: { total: 1, new7d: 1, partial: false },
      collection: { total: 57, new7d: 2, partial: false },
      inventory: { total: 3, new7d: 1, partial: false },
    });
  });

  test("an unknown count is partial and adds nothing; a capped range is partial", () => {
    const { everyone, withoutAdmins } = buildUsageViews({
      users,
      usersPartial: true,
      containers: [...containers, { ownerId: "plain", side: "inventory", copies: null }],
      news: [{ ownerId: "plain", collection: { copies: 4, partial: true }, inventory: { copies: 0, partial: false } }],
      sinceMs: 500,
    });
    expect(everyone.inventory).toEqual({ total: 13, new7d: 0, partial: true });
    expect(everyone.collection.partial).toBe(true);
    expect(everyone.users.partial).toBe(true);
    expect(withoutAdmins.inventory.partial).toBe(true);
    // The admins' own numbers do not make the other view partial.
    expect(
      buildUsageViews({
        users,
        usersPartial: false,
        containers,
        news: [{ ownerId: "boss", collection: { copies: 1, partial: true }, inventory: { copies: 0, partial: false } }],
        sinceMs: 500,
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

/** The scenario's lines: see the expectations below for what each is. */
async function seedLines(s: S) {
  const recent = Date.now() - 1 * DAY;
  const old = Date.now() - 8 * DAY;
  // u1: two copies added to a binder this week; five added long ago; a recent add that now sits in a box
  // (its listedAt is old, so it is news on neither side); a legacy line (no stamps); a recent box listing.
  await copy(s, "u1", s.homes.mets, 2, { addedAt: recent });
  await copy(s, "u1", s.homes.loose, 2, { addedAt: old });
  await copy(s, "u1", s.homes.mets, 5, { addedAt: old });
  await copy(s, "u1", s.homes.unsorted, 1, { addedAt: recent, listedAt: old });
  await copy(s, "u1", s.homes.main, 3, {});
  await copy(s, "u1", s.homes.unsorted, 4, { listedAt: recent });
  await copy(s, "admin1", s.homes.adminMain, 7, { addedAt: recent });
  // The legacy rule reads from the owner's first dashboard open under the stamps.
  await s.t.run((ctx) => ctx.db.insert("userProfiles", { userId: "u1", dashboardStampsFrom: Date.now() + 60_000 }));
}

function clerkRoster() {
  return [
    { id: "admin1", created_at: Date.now() - 30 * DAY, public_metadata: { role: "admin" } },
    { id: "boss1", created_at: Date.now() - 30 * DAY, public_metadata: { role: "superadmin" } },
    { id: "u1", created_at: Date.now() - 2 * DAY, public_metadata: {} },
    { id: "u2", created_at: Date.now() - 40 * DAY, public_metadata: {} },
  ];
}

async function snapshots(t: T) {
  return t.run((ctx) => ctx.db.query("usageSnapshots").collect());
}

describe("compute", () => {
  beforeEach(() => {
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
  });

  test("counts users, both sides and the 7 days, in two views, and keeps one row", async () => {
    const s = await setup();
    await seedLines(s);
    stubClerk(clerkRoster());
    await s.t.action(internal.adminUsage.compute, {});

    const [row, ...rest] = await snapshots(s.t);
    expect(rest).toEqual([]);
    expect(row.computedAt).toBeGreaterThan(Date.now() - 60_000);

    // u1: Main 5 + Mets 3 + Loose 2 (counted by hand) = 10; Want List and Up for Trade skipped.
    // News: 2 (binder add) + 3 (legacy line); the 5 added long ago and the recent add now in a box are not.
    // admin1: 100 and 7 new; boss1: 1000; gone (not in Clerk): 50.
    expect(row.everyone).toEqual({
      users: { total: 4, new7d: 1, partial: false },
      collection: { total: 10 + 100 + 1000 + 50, new7d: 2 + 3 + 7, partial: false },
      inventory: { total: 6 + 10, new7d: 4, partial: false },
    });
    // Without the admin and the superadmin: u1 and the owner Clerk no longer lists.
    expect(row.withoutAdmins).toEqual({
      users: { total: 2, new7d: 1, partial: false },
      collection: { total: 10 + 50, new7d: 2 + 3, partial: false },
      inventory: { total: 6, new7d: 4, partial: false },
    });
  });

  test("a second run replaces the row, and a stray extra row is dropped", async () => {
    const s = await setup();
    stubClerk(clerkRoster());
    await s.t.action(internal.adminUsage.compute, {});
    await s.t.run((ctx) => ctx.db.insert("usageSnapshots", { computedAt: 1, everyone: emptyView, withoutAdmins: emptyView }));
    expect(await snapshots(s.t)).toHaveLength(2);
    await s.t.action(internal.adminUsage.compute, {});
    const rows = await snapshots(s.t);
    expect(rows).toHaveLength(1);
    expect(rows[0].computedAt).toBeGreaterThan(1);
  });

  test("a range past the line cap is partial, and the number stops at the cap", async () => {
    const s = await setup();
    const recent = Date.now() - DAY;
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
          addedAt: recent + i,
        });
      }
    });
    stubClerk(clerkRoster());
    await s.t.action(internal.adminUsage.compute, {});
    const [row] = await snapshots(s.t);
    expect(row.everyone.collection.new7d).toBe(OWNER_LINE_CAP);
    expect(row.everyone.collection.partial).toBe(true);
    expect(row.everyone.inventory.partial).toBe(false);
  });

  test("a missing key or a Clerk error throws and leaves the last row standing", async () => {
    const s = await setup();
    stubClerk(clerkRoster());
    await s.t.action(internal.adminUsage.compute, {});
    const [before] = await snapshots(s.t);

    stubClerk([], 500);
    await expect(s.t.action(internal.adminUsage.compute, {})).rejects.toThrow(/Clerk answered 500/);
    vi.stubEnv("CLERK_SECRET_KEY", "");
    stubClerk(clerkRoster());
    await expect(s.t.action(internal.adminUsage.compute, {})).rejects.toThrow(/CLERK_SECRET_KEY/);
    expect(await snapshots(s.t)).toEqual([before]);
  });
});

const emptyStat = { total: 0, new7d: 0, partial: false };
const emptyView = { users: emptyStat, collection: emptyStat, inventory: emptyStat };

describe("latest", () => {
  async function withRow() {
    const s = await setup();
    stubClerk(clerkRoster());
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
    await s.t.action(internal.adminUsage.compute, {});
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
  });

  test("a superadmin passes the admin gate and gets both views", async () => {
    const t = await withRow();
    const got = await t.withIdentity(SUPER).query(api.adminUsage.latest, {});
    expect(got?.everyone.users.total).toBe(4);
    expect(got?.withoutAdmins?.users.total).toBe(2);
  });
});
