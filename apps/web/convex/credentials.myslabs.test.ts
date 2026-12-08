/**
 * NEO-749 — MySlabs in credentials.ts: `connectMyslabs`' error-class mapping
 * and bookkeeping, the contract-version gate on the `/myslabs/` routes, the
 * fake-MySlabs key and guard, the token refresh through the browser service's
 * `/myslabs/refresh` route (every error class), and the token read. `fetch` is
 * stubbed; nothing leaves the test.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { __resetContractCache, credKey, fakeMyslabsCredentialKeyFor } from "./credentials";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import * as userProfileModule from "./userProfile";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const USER = "user_myslabs_cred_1";
const OTHER = "user_myslabs_cred_2";
const PASTED = "ZmFrZS1pZDpmYWtlLXNlY3JldA==";
const ACCOUNT_KEY = "a".repeat(64);
const BROWSER = "http://localhost:9999";
const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const FAKE_BASE = "https://neonbinder-fake-bsc-0000-uc.a.run.app";

function res(body: unknown, status = 200): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Calls = Array<{ url: string; method: string; body: unknown }>;

/** The browser service: /health says `health`; every other call is recorded and answered by `handler`. */
function stub(
  handler: (path: string, init?: RequestInit) => Response | Promise<Response>,
  health: Record<string, unknown> = { status: "ok", contractVersion: 3 },
): Calls {
  const calls: Calls = [];
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/health") return res(health);
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return handler(u.pathname, init);
  }) as typeof fetch);
  return calls;
}

const connectOk = () => res({ accountKey: ACCOUNT_KEY, expiresAt: Date.now() + 86_400_000 });

async function seedMyslabs(t: ReturnType<typeof convexTest>, extra: Record<string, unknown> = {}, userId = USER) {
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId,
      siteCredentials: [{ site: "myslabs", hasCredentials: true, lastUpdated: "2020-01-01T00:00:00.000Z", ...extra }],
    } as never);
  });
}

async function entry(t: ReturnType<typeof convexTest>, userId = USER) {
  return t.run(async (ctx) => {
    const p = await ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    return p?.siteCredentials?.find((c) => c.site === "myslabs") ?? null;
  });
}

const settingsRows = (t: ReturnType<typeof convexTest>) =>
  t.run(async (ctx) => ctx.db.query("myslabsSellerSettings").collect());

let errors: string[];
let logs: string[];
beforeEach(() => {
  __resetContractCache();
  errors = [];
  logs = [];
  vi.stubEnv("NEONBINDER_BROWSER_URL", BROWSER);
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("TESTING_RESET_SECRET", "");
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("connectMyslabs", () => {
  const connect = (t: ReturnType<typeof convexTest>, key = PASTED, userId = USER) =>
    t.action(internal.credentials.connectMyslabs, { userId, key, listing: "save" });

  test("success posts the secret id and the pasted key, records the account key, mints the webhook token and flags credentials", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk());
    expect(await connect(t)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: `${BROWSER}/myslabs/connect`,
      method: "POST",
      body: { key: `myslabs-credentials-${USER}`, myslabsKey: PASTED },
    });
    expect((await entry(t))?.hasCredentials).toBe(true);
    expect((await entry(t))?.needsReauth).toBeFalsy();
    const profile = await t.run(async (ctx) =>
      ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", USER)).unique(),
    );
    expect(profile?.marketplaceAccountIds?.myslabsAccountKey).toBe(ACCOUNT_KEY);
    const rows = await settingsRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].webhookToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rows[0].connectedAt).toBeTypeOf("number");
    // Defaults are an absence, not stored values.
    expect(rows[0].minimumCents).toBeUndefined();
    expect(rows[0].allowOffers).toBeUndefined();
    expect(rows[0].shippingCents).toBeUndefined();
    await drainScheduled(t);
  });

  test("the pasted key is trimmed before it is sent", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk());
    expect(await connect(t, `  ${PASTED}\n`)).toEqual({ ok: true });
    expect(calls[0].body).toMatchObject({ myslabsKey: PASTED });
    await drainScheduled(t);
  });

  test("an empty key and one over 1024 characters are badRequest and never sent", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk());
    expect(await connect(t, "   ")).toEqual({ ok: false, error: "badRequest" });
    expect(await connect(t, "x".repeat(1025))).toEqual({ ok: false, error: "badRequest" });
    expect(calls).toHaveLength(0);
  });

  test("an unconfigured deployment answers notConfigured without a request", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk());
    expect(await connect(t)).toEqual({ ok: false, error: "notConfigured" });
    expect(calls).toHaveLength(0);
  });

  test.each([
    ["401 invalid_client → keyNotAccepted", () => res({ error_class: "invalid_client" }, 401), "keyNotAccepted"],
    ["403 not_seller → notSeller", () => res({ error_class: "not_seller" }, 403), "notSeller"],
    ["400 bad_request → badRequest", () => res({ error_class: "bad_request" }, 400), "badRequest"],
    ["500 internal → internal", () => res({ error_class: "internal" }, 500), "internal"],
    ["502 unavailable → unavailable", () => res({ error_class: "unavailable" }, 502), "unavailable"],
    ["503 unavailable → unavailable", () => res({ error_class: "unavailable" }, 503), "unavailable"],
    ["an unreadable 500 → unavailable", () => res("<html>boom</html>", 500), "unavailable"],
    ["a 404 with a non-JSON body (an older service without the route) → serviceNotReady", () => res("<html>Not Found</html>", 404), "serviceNotReady"],
  ])("%s, and stores nothing", async (_label, make, expected) => {
    const t = convexTest(schema, modules);
    stub(() => make());
    expect(await connect(t)).toEqual({ ok: false, error: expected });
    expect((await entry(t))?.hasCredentials).not.toBe(true);
    expect(await settingsRows(t)).toEqual([]);
  });

  test("a refused key never flags needsReauth, even on a connection that had it", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t, { needsReauth: true, needsReauthSince: 5 });
    stub(() => res({ error_class: "invalid_client" }, 401));
    expect(await connect(t)).toEqual({ ok: false, error: "keyNotAccepted" });
    // Unchanged: still asking for a new key, nothing written.
    expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true, needsReauthSince: 5 });
  });

  test("a network failure is unavailable", async () => {
    const t = convexTest(schema, modules);
    stub(() => {
      throw new TypeError("fetch failed");
    });
    expect(await connect(t)).toEqual({ ok: false, error: "unavailable" });
    expect((await entry(t))?.hasCredentials).not.toBe(true);
  });

  test("an answer without a usable account key discards the stored session and records nothing", async () => {
    const t = convexTest(schema, modules);
    const calls = stub((path, init) =>
      init?.method === "DELETE" ? new Response(null, { status: 204 }) : res({ accountKey: "not-a-hash", expiresAt: 1 }),
    );
    expect(await connect(t)).toEqual({ ok: false, error: "unavailable" });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /myslabs/connect",
      `DELETE /credentials/myslabs-credentials-${USER}`,
    ]);
    expect((await entry(t))?.hasCredentials).not.toBe(true);
    expect(await settingsRows(t)).toEqual([]);
  });

  test("replacing the key keeps the webhook token and the owner's settings", async () => {
    const t = convexTest(schema, modules);
    stub(() => connectOk());
    expect(await connect(t)).toEqual({ ok: true });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("myslabsSellerSettings").first();
      await ctx.db.patch(row!._id, { minimumCents: 2500, allowOffers: false, shippingCents: 400 });
    });
    const before = (await settingsRows(t))[0];
    expect(await connect(t, "cmVwbGFjZWQ6a2V5")).toEqual({ ok: true });
    const after = await settingsRows(t);
    expect(after).toHaveLength(1);
    expect(after[0].webhookToken).toBe(before.webhookToken);
    expect(after[0]).toMatchObject({ minimumCents: 2500, allowOffers: false, shippingCents: 400 });
    await drainScheduled(t);
  });

  test("the one-owner guard: a second NB owner on the same seller account is held back, the first keeps listing", async () => {
    const t = convexTest(schema, modules);
    stub(() => connectOk());
    expect(await connect(t, PASTED, USER)).toEqual({ ok: true });
    expect(await connect(t, PASTED, OTHER)).toEqual({ ok: true });
    const states = await t.run(async (ctx) => ctx.db.query("marketplaceListingStates").collect());
    const first = states.find((s) => s.ownerId === USER && s.platform === "myslabs");
    const second = states.find((s) => s.ownerId === OTHER && s.platform === "myslabs");
    expect(first?.listingStartedAt).toBeTypeOf("number");
    expect(first?.platformAccountId).toBe(ACCOUNT_KEY);
    expect(second?.dormant).toBe("sellerConflict");
    expect(second?.listingStartedAt).toBeUndefined();
    await drainScheduled(t);
  });

  test("a connect run on a service older than contract v3 sends nothing and says the service is not ready", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk(), { status: "ok", contractVersion: 2 });
    expect(await connect(t)).toEqual({ ok: false, error: "serviceNotReady" });
    expect(calls).toHaveLength(0);
    expect((await entry(t))?.hasCredentials).not.toBe(true);
  });

  test("a service that reports no contract version is refused the same way", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk(), { status: "ok" });
    expect(await connect(t)).toEqual({ ok: false, error: "serviceNotReady" });
    expect(calls).toHaveLength(0);
  });

  test("another collector's connect holding the credential lock answers busy and sends nothing", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: USER,
        siteCredentials: [
          { site: "myslabs", hasCredentials: false, lockedAt: Date.now(), lockedOp: "store", lockToken: "held" },
        ],
      } as never);
    });
    const calls = stub(() => connectOk());
    expect(await connect(t)).toEqual({ ok: false, error: "busy" });
    expect(calls).toHaveLength(0);
  });

  test("no log line carries the pasted key", async () => {
    const t = convexTest(schema, modules);
    stub((_path, init) => (init?.method === "DELETE" ? new Response(null, { status: 204 }) : res({ error_class: "invalid_client" }, 401)));
    await connect(t);
    stub(() => connectOk());
    await connect(t);
    await drainScheduled(t);
    const everything = [...logs, ...errors].join("\n");
    expect(everything).not.toContain(PASTED);
    expect(everything).not.toContain("fake-secret");
  });
});

// NEO-749 audit: a replaced key must stay on the account NB has slabs on.
describe("connectMyslabs: replacing the key on another MySlabs account", () => {
  const OLD_ACCOUNT = "b".repeat(64);
  const connect = (t: ReturnType<typeof convexTest>, key = PASTED) =>
    t.action(internal.credentials.connectMyslabs, { userId: USER, key, listing: "save" });

  /** A connected seller: profile key, the settings row, the listing state bound to `account`, and link rows. */
  async function seller(
    t: ReturnType<typeof convexTest>,
    opts: { account: string | null; statuses: Array<"live" | "posting" | "pending" | "ended" | "sold"> },
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("userProfiles", {
        userId: USER,
        ...(opts.account !== null ? { marketplaceAccountIds: { myslabsAccountKey: opts.account } } : {}),
        siteCredentials: [{ site: "myslabs", hasCredentials: opts.account !== null, lastUpdated: "2020-01-01T00:00:00.000Z" }],
      } as never);
      await ctx.db.insert("myslabsSellerSettings", {
        ownerId: USER,
        lastUpdated: 1,
        ...(opts.account !== null ? { webhookToken: "t".repeat(43), connectedAt: 5 } : {}),
      });
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: USER,
        platform: "myslabs",
        platformAccountId: OLD_ACCOUNT,
        listingStartedAt: 1,
        lastUpdated: 1,
      } as never);
      const sel = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "x", platformData: {}, isCustom: false, children: [], lastUpdated: 0,
      } as never);
      const card = await ctx.db.insert("cardChecklist", {
        selectorOptionId: sel, cardNumber: "1", cardName: "P", listingTitle: "t", sportId: sel,
        platformData: {}, isCustom: false, sortOrder: 0, lastUpdated: 0,
      } as never);
      for (const [i, status] of opts.statuses.entries()) {
        await ctx.db.insert("myslabsListingLinks", {
          ownerId: USER,
          cardId: card,
          listingKey: `R-${"ABCDE"[i]}`,
          target: { kind: "raw", condition: "A" },
          sku: `NB3-x-${card}-R-${"ABCDE"[i]}`,
          slabId: String(100 + i),
          status,
          lastUpdated: 0,
        } as never);
      }
    });
  }
  const profileKey = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => {
      const p = await ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", USER)).unique();
      return p?.marketplaceAccountIds?.myslabsAccountKey ?? null;
    });
  const links = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) =>
      (await ctx.db.query("myslabsListingLinks").collect()).map((r) => `${r.listingKey}:${r.status}`).sort(),
    );
  /** The listing state as the drain leaves it: bound to `account`. */
  const bindState = (t: ReturnType<typeof convexTest>, account: string) =>
    t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { platformAccountId: account } as never);
    });
  const stampOf = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query("marketplaceListingStates").first())?.listingStartedAt ?? null);
  /** The service as it behaves: a different account than `expectAccountKey` is a 409 before anything is stored. */
  const serviceChecking = (answerAccount: string) => (path: string, init?: RequestInit) => {
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    const body = JSON.parse(String(init?.body ?? "{}")) as { expectAccountKey?: string };
    if (body.expectAccountKey !== undefined && body.expectAccountKey !== answerAccount) {
      return res({ error_class: "account_switch" }, 409);
    }
    return res({ accountKey: answerAccount, expiresAt: Date.now() + 86_400_000 });
  };

  test.each([["live"], ["posting"], ["pending"]] as const)(
    "a different account while a %s link exists is refused: the service is told which account, and nothing is stored or changed",
    async (status) => {
      const t = convexTest(schema, modules);
      await seller(t, { account: OLD_ACCOUNT, statuses: [status, "ended"] });
      const calls = stub(serviceChecking(ACCOUNT_KEY));
      expect(await connect(t)).toEqual({ ok: false, error: "accountSwitch" });
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toMatchObject({ key: `myslabs-credentials-${USER}`, myslabsKey: PASTED, expectAccountKey: OLD_ACCOUNT });
      expect(await profileKey(t)).toBe(OLD_ACCOUNT);
      expect(await links(t)).toEqual([`R-A:${status}`, "R-B:ended"]);
      const settings = (await settingsRows(t))[0];
      expect(settings.webhookToken).toBe("t".repeat(43));
      expect(settings.connectedAt).toBe(5);
      expect((await entry(t))?.hasCredentials).toBe(true);
      // The old session was not touched (no DELETE) and nothing was queued.
      expect(calls.some((c) => c.method === "DELETE")).toBe(false);
      expect(await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
    },
  );

  test("the same account replaces the key as usual", async () => {
    const t = convexTest(schema, modules);
    await seller(t, { account: ACCOUNT_KEY, statuses: ["live", "pending"] });
    await bindState(t, ACCOUNT_KEY);
    const calls = stub(serviceChecking(ACCOUNT_KEY));
    expect(await connect(t, "cmVwbGFjZWQ6a2V5")).toEqual({ ok: true });
    expect(calls[0].body).toMatchObject({ expectAccountKey: ACCOUNT_KEY });
    expect(await profileKey(t)).toBe(ACCOUNT_KEY);
    expect(await links(t)).toEqual(["R-A:live", "R-B:pending"]);
    expect((await settingsRows(t))[0].webhookToken).toBe("t".repeat(43));
    await drainScheduled(t);
  });

  test("with no slab held (ended and sold rows only) no account is expected and another account may connect", async () => {
    const t = convexTest(schema, modules);
    await seller(t, { account: OLD_ACCOUNT, statuses: ["ended", "sold"] });
    const calls = stub(serviceChecking(ACCOUNT_KEY));
    expect(await connect(t)).toEqual({ ok: true });
    expect(calls[0].body).not.toHaveProperty("expectAccountKey");
    expect(await profileKey(t)).toBe(ACCOUNT_KEY);
    await drainScheduled(t);
  });

  test("the first connect (no account on the profile) sends no expectation", async () => {
    const t = convexTest(schema, modules);
    const calls = stub(serviceChecking(ACCOUNT_KEY));
    expect(await connect(t)).toEqual({ ok: true });
    expect(calls[0].body).not.toHaveProperty("expectAccountKey");
    await drainScheduled(t);
  });

  test("if the service lets a different account through, the record refuses it, writes nothing and discards the new session", async () => {
    const t = convexTest(schema, modules);
    await seller(t, { account: OLD_ACCOUNT, statuses: ["live"] });
    // An older/misbehaving service that ignores expectAccountKey.
    const calls = stub((path, init) =>
      init?.method === "DELETE" ? new Response(null, { status: 204 }) : connectOk(),
    );
    expect(await connect(t)).toEqual({ ok: false, error: "accountSwitch" });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /myslabs/connect",
      `DELETE /credentials/myslabs-credentials-${USER}`,
    ]);
    expect(await profileKey(t)).toBe(OLD_ACCOUNT);
    expect(await links(t)).toEqual(["R-A:live"]);
    expect((await settingsRows(t))[0].connectedAt).toBe(5);
  });

  test("after Disconnect (no account on the profile) a DIFFERENT account clears the live and pending rows Disconnect kept", async () => {
    const t = convexTest(schema, modules);
    await seller(t, { account: null, statuses: ["live", "pending", "posting"] });
    const calls = stub(serviceChecking(ACCOUNT_KEY));
    expect(await connect(t)).toEqual({ ok: true });
    expect(calls[0].body).not.toHaveProperty("expectAccountKey");
    expect(await profileKey(t)).toBe(ACCOUNT_KEY);
    expect(await links(t)).toEqual([]);
    await drainScheduled(t);
  });

  test("after Disconnect the SAME account keeps the rows Disconnect kept", async () => {
    const t = convexTest(schema, modules);
    await seller(t, { account: null, statuses: ["live", "pending"] });
    await t.run(async (ctx) => {
      const st = await ctx.db.query("marketplaceListingStates").first();
      await ctx.db.patch(st!._id, { platformAccountId: ACCOUNT_KEY } as never);
    });
    stub(serviceChecking(ACCOUNT_KEY));
    expect(await connect(t)).toEqual({ ok: true });
    expect(await links(t)).toEqual(["R-A:live", "R-B:pending"]);
    await drainScheduled(t);
  });

  describe("a discard the service refuses leaves the seller a prompt, not a silent off", () => {
    const failing = (how: "http" | "network") => (path: string, init?: RequestInit) => {
      if (init?.method !== "DELETE") return path === "/myslabs/connect" ? connectOk() : res({}, 404);
      if (how === "network") throw new TypeError("fetch failed");
      return res({ error_class: "internal" }, 500);
    };

    test.each([
      ["no usable account key, DELETE 500", (p: string, i?: RequestInit) =>
        i?.method === "DELETE" ? res({ error_class: "internal" }, 500) : res({ accountKey: "nope", expiresAt: 1 }), "unavailable"],
      ["no usable account key, DELETE unreachable", (p: string, i?: RequestInit) => {
        if (i?.method === "DELETE") throw new TypeError("fetch failed");
        return res({ accountKey: "nope", expiresAt: 1 });
      }, "unavailable"],
      ["the service lets another account through, DELETE 500", failing("http"), "accountSwitch"],
      ["the service lets another account through, DELETE unreachable", failing("network"), "accountSwitch"],
    ])("%s: needsReauth is flagged, the hold stays and listing is not restarted", async (_label, handler, error) => {
      const t = convexTest(schema, modules);
      await seller(t, { account: OLD_ACCOUNT, statuses: ["live"] });
      await bindState(t, OLD_ACCOUNT);
      const calls = stub(handler);
      expect(await connect(t)).toEqual({ ok: false, error });
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
      expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true });
      expect((await entry(t))?.needsReauthSince).toBeTypeOf("number");
      // The hold is kept (no stamp) and nothing was started.
      expect(await stampOf(t)).toBeNull();
      expect(await links(t)).toEqual(["R-A:live"]);
      await drainScheduled(t);
      expect(await stampOf(t)).toBeNull();
    });

    describe("the re-auth prompt outlives a working token while the hold stands", () => {
      /** A failed discard: the prompt is up and the listing state is held (no stamp, not dormant). */
      async function discardFailed(t: ReturnType<typeof convexTest>) {
        await seller(t, { account: OLD_ACCOUNT, statuses: ["ended"] });
        await bindState(t, OLD_ACCOUNT);
        stub((p, i) =>
          i?.method === "DELETE" ? res({ error_class: "internal" }, 500) : res({ accountKey: "nope", expiresAt: 1 }),
        );
        expect(await connect(t)).toEqual({ ok: false, error: "unavailable" });
        expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true });
        expect(await stampOf(t)).toBeNull();
      }
      /**
       * Disconnect's token step: a stale cached token is renewed through
       * `refreshMyslabsToken` (no backoff; the lock is already held), and the
       * service still refuses to delete the session.
       */
      async function disconnectRefreshing(t: ReturnType<typeof convexTest>) {
        let reads = 0;
        const calls = stub((path, init) => {
          if (init?.method === "DELETE") return res({ error_class: "internal" }, 500);
          if (path === "/myslabs/refresh") return res({ token: "ignored", expiresAt: 1 });
          reads += 1;
          return reads === 1
            ? res({ token: "old", expiresAt: Date.now() - 1000 })
            : res({ token: "new", expiresAt: Date.now() + 3_600_000 });
        });
        expect(await t.action(internal.credentials.disconnectMyslabsAndWithdraw, { userId: USER })).toEqual({
          ok: false,
          notEnded: 0,
        });
        expect(calls.map((c) => new URL(c.url).pathname)).toContain("/myslabs/refresh");
      }

      test("a later Disconnect's refresh leaves needsReauth set (and its since stamp)", async () => {
        const t = convexTest(schema, modules);
        await discardFailed(t);
        const since = (await entry(t))?.needsReauthSince;
        await disconnectRefreshing(t);
        expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true, needsReauthSince: since });
      });

      test.each([
        ["listing started (a stamp)", { listingStartedAt: 7 }],
        ["listing stopped (dormant)", { dormant: "noCredentials" }],
        ["the E2E marker", { testListingOff: true }],
      ])("a refresh still clears it when the state is not held: %s", async (_label, patch) => {
        const t = convexTest(schema, modules);
        await discardFailed(t);
        await t.run(async (ctx) => {
          const st = await ctx.db.query("marketplaceListingStates").first();
          await ctx.db.patch(st!._id, patch as never);
        });
        await disconnectRefreshing(t);
        expect((await entry(t))?.needsReauth).toBeFalsy();
      });
    });

    test("a status removal that throws after a DELETE that worked still flags needsReauth and never throws", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: OLD_ACCOUNT, statuses: ["live"] });
      await bindState(t, OLD_ACCOUNT);
      const remove = userProfileModule.removeSiteCredentialStatus as unknown as {
        _handler: (...args: unknown[]) => Promise<unknown>;
      };
      const spy = vi.spyOn(remove, "_handler").mockRejectedValueOnce(new Error("write conflict"));
      const calls = stub((p, i) => (i?.method === "DELETE" ? new Response(null, { status: 204 }) : res({ accountKey: "nope", expiresAt: 1 })));
      expect(await connect(t)).toEqual({ ok: false, error: "unavailable" });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
      expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true });
      expect(await stampOf(t)).toBeNull();
      expect(logs.join("\n")).toContain("status_remove_failed");
    });

    test("a discard that works removes the sign-in instead (no prompt)", async () => {
      const t = convexTest(schema, modules);
      stub((p, i) => (i?.method === "DELETE" ? new Response(null, { status: 204 }) : res({ accountKey: "nope", expiresAt: 1 })));
      expect(await connect(t)).toEqual({ ok: false, error: "unavailable" });
      expect(await entry(t)).toBeNull();
    });
  });

  describe("the drain is held while the key is replaced", () => {
    const claim = (t: ReturnType<typeof convexTest>) =>
      t.mutation(internal.listingDrain.claimDrain, { ownerId: USER, platform: "myslabs", leaseToken: "late-run" });

    test("a drain run cannot claim between the guard and the service's swap; listing is back as it was afterwards", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: ACCOUNT_KEY, statuses: ["live"] });
      await bindState(t, ACCOUNT_KEY);
      let duringStamp: number | null | undefined;
      let claimDuring: unknown;
      stub(async (path, init) => {
        duringStamp = await stampOf(t);
        claimDuring = await claim(t);
        return serviceChecking(ACCOUNT_KEY)(path, init);
      });
      expect(await connect(t, "cmVwbGFjZWQ6a2V5")).toEqual({ ok: true });
      expect(duringStamp).toBeNull();
      expect(claimDuring).toEqual({ claimed: false, reason: "off" });
      expect(await stampOf(t)).toBe(1);
      await drainScheduled(t);
    });

    test("a refused key puts listing back: the old key stands, the stamp and the queue are untouched", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: ACCOUNT_KEY, statuses: ["live"] });
      await bindState(t, ACCOUNT_KEY);
      await t.run(async (ctx) => {
        const card = (await ctx.db.query("cardChecklist").first())!;
        await ctx.db.insert("listingOutbox", {
          ownerId: USER, platform: "myslabs", cardId: card._id, variantId: card.selectorOptionId, seq: 1, changedAt: 1,
        } as never);
      });
      stub(() => res({ error_class: "invalid_client" }, 401));
      expect(await connect(t)).toEqual({ ok: false, error: "keyNotAccepted" });
      expect(await stampOf(t)).toBe(1);
      expect(await t.run(async (ctx) => (await ctx.db.query("listingOutbox").collect()).length)).toBe(1);
      expect(await profileKey(t)).toBe(ACCOUNT_KEY);
      await drainScheduled(t);
    });

    test("a busy credential lock refuses the connect and puts listing back", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: ACCOUNT_KEY, statuses: ["live"] });
      await bindState(t, ACCOUNT_KEY);
      await t.run(async (ctx) => {
        const p = await ctx.db.query("userProfiles").withIndex("by_user", (q) => q.eq("userId", USER)).unique();
        await ctx.db.patch(p!._id, {
          siteCredentials: [
            { site: "myslabs", hasCredentials: true, lastUpdated: "2020-01-01T00:00:00.000Z", lockedAt: Date.now(), lockedOp: "store", lockToken: "held" },
          ],
        } as never);
      });
      const calls = stub(serviceChecking(ACCOUNT_KEY));
      expect(await connect(t)).toEqual({ ok: false, error: "busy" });
      expect(calls).toHaveLength(0);
      expect(await stampOf(t)).toBe(1);
    });

    test("a drain that does not stand down in time refuses with busy, sends nothing and changes nothing", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
      try {
        const t = convexTest(schema, modules);
        await seller(t, { account: ACCOUNT_KEY, statuses: ["live"] });
        await bindState(t, ACCOUNT_KEY);
        await t.run(async (ctx) => {
          const st = await ctx.db.query("marketplaceListingStates").first();
          await ctx.db.patch(st!._id, { drainLeaseToken: "running", drainLeaseExpiresAt: Date.now() + 10 * 60_000 } as never);
        });
        const calls = stub(serviceChecking(ACCOUNT_KEY));
        const pending = connect(t);
        await vi.advanceTimersByTimeAsync(61_000);
        expect(await pending).toEqual({ ok: false, error: "busy" });
        expect(calls).toHaveLength(0);
        expect(await stampOf(t)).toBe(1);
        expect(await profileKey(t)).toBe(ACCOUNT_KEY);
        expect(await links(t)).toEqual(["R-A:live"]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("no listing on, nothing to hold: the connect runs as before", async () => {
      const t = convexTest(schema, modules);
      stub(serviceChecking(ACCOUNT_KEY));
      expect(await connect(t)).toEqual({ ok: true });
      await drainScheduled(t);
    });
  });

  describe("the stale-link purge is resumable", () => {
    /** More rows than one connect's purge reads (MAX_STALE_LINK_PAGES x 200). */
    const MANY = 100 * 200 + 5;
    async function seedMany(t: ReturnType<typeof convexTest>) {
      await t.run(async (ctx) => {
        const card = (await ctx.db.query("cardChecklist").first())!;
        for (let i = 0; i < MANY; i += 1) {
          await ctx.db.insert("myslabsListingLinks", {
            ownerId: USER,
            cardId: card._id,
            listingKey: `K-${String(i).padStart(6, "0")}`,
            target: { kind: "raw", condition: "A" },
            sku: `NB3-x-${i}`,
            slabId: String(1000 + i),
            status: "live",
            lastUpdated: 0,
          } as never);
        }
      });
    }
    const linkCount = (t: ReturnType<typeof convexTest>) =>
      t.run(async (ctx) => (await ctx.db.query("myslabsListingLinks").collect()).length);

    test("a purge cut short refuses to start listing, keeps the rest stale, and the next connect finishes it", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: null, statuses: ["live"] });
      await seedMany(t);
      const calls = stub(serviceChecking(ACCOUNT_KEY));

      expect(await connect(t)).toEqual({ ok: false, error: "internal" });
      const left = await linkCount(t);
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(MANY);
      // The key is recorded, but listing did not start on the new account over old rows.
      expect(await profileKey(t)).toBe(ACCOUNT_KEY);
      expect(await stampOf(t)).toBeNull();
      // The session the service stored is discarded with its saved sign-in: no key at rest, not connected.
      expect(calls.filter((c) => c.method === "DELETE").map((c) => new URL(c.url).pathname)).toEqual([
        `/credentials/myslabs-credentials-${USER}`,
      ]);
      expect((await entry(t))?.hasCredentials).not.toBe(true);
      const state = await t.run(async (ctx) => ctx.db.query("marketplaceListingStates").first());
      expect(state?.platformAccountId).toBe(OLD_ACCOUNT);

      // The profile now names this account, yet the rows are still stale: the next connect carries on.
      expect(await connect(t)).toEqual({ ok: true });
      expect(await links(t)).toEqual([]);
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
      expect((await entry(t))?.hasCredentials).toBe(true);
      await drainScheduled(t);
    }, 60_000);

    test("a cut-short purge whose discard fails prompts a new key and keeps the hold", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: null, statuses: ["live"] });
      await seedMany(t);
      const calls = stub((path, init) =>
        init?.method === "DELETE" ? res({ error_class: "internal" }, 500) : serviceChecking(ACCOUNT_KEY)(path, init),
      );
      expect(await connect(t)).toEqual({ ok: false, error: "internal" });
      expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
      expect(await entry(t)).toMatchObject({ hasCredentials: true, needsReauth: true });
      expect(await stampOf(t)).toBeNull();
      expect(await profileKey(t)).toBe(ACCOUNT_KEY);
    }, 60_000);

    test("rows of the account the profile names are never stale (the same account again keeps them)", async () => {
      const t = convexTest(schema, modules);
      await seller(t, { account: ACCOUNT_KEY, statuses: ["live", "pending"] });
      await bindState(t, ACCOUNT_KEY);
      stub(serviceChecking(ACCOUNT_KEY));
      expect(await connect(t)).toEqual({ ok: true });
      expect(await links(t)).toEqual(["R-A:live", "R-B:pending"]);
      await drainScheduled(t);
    });
  });
});

describe("refreshSiteTokenForUser for myslabs", () => {
  const refresh = (t: ReturnType<typeof convexTest>) =>
    t.action(internal.credentials.refreshSiteTokenForUser, { site: "myslabs", userId: USER });

  test("a 200 refresh answers refreshed:true, posts the user's key id and clears needsReauth", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t, { needsReauth: true, needsReauthSince: Date.now() - 1000 });
    const calls = stub(() => res({ token: "bearer-1", expiresAt: 1 }));
    expect(await refresh(t)).toEqual({ refreshed: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${BROWSER}/myslabs/refresh`, method: "POST", body: { key: `myslabs-credentials-${USER}` } });
    expect((await entry(t))?.needsReauth).toBeFalsy();
    expect([...logs, ...errors].join("\n")).not.toContain("bearer-1");
  });

  test("a 401 invalid_client flags needsReauth and refreshes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    stub(() => res({ error_class: "invalid_client" }, 401));
    expect(await refresh(t)).toEqual({ refreshed: false });
    expect((await entry(t))?.needsReauth).toBe(true);
  });

  test.each([
    ["403 not_seller", () => res({ error_class: "not_seller" }, 403)],
    ["502 unavailable", () => res({ error_class: "unavailable" }, 502)],
    ["503 unavailable", () => res({ error_class: "unavailable" }, 503)],
    ["404 with a non-JSON body (an older service without the route)", () => res("<html>Not Found</html>", 404)],
    ["500 internal (the service's own store fault)", () => res({ error_class: "internal" }, 500)],
    ["a 401 whose body is not invalid_client", () => res("nope", 401)],
  ])("%s fails the refresh without flagging needsReauth", async (_label, make) => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    stub(make);
    expect(await refresh(t)).toEqual({ refreshed: false });
    expect((await entry(t))?.needsReauth).toBeFalsy();
  });

  test("a network failure fails the refresh quietly", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    stub(() => {
      throw new TypeError("fetch failed");
    });
    expect(await refresh(t)).toEqual({ refreshed: false });
    expect((await entry(t))?.needsReauth).toBeFalsy();
  });

  test("an unconfigured deployment refreshes nothing and sends nothing", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    const calls = stub(() => res({ token: "x", expiresAt: 1 }));
    expect(await refresh(t)).toEqual({ refreshed: false });
    expect(calls).toHaveLength(0);
  });

  test("a paused MySlabs is not contacted", async () => {
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "myslabs");
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    const calls = stub(() => res({ token: "x", expiresAt: 1 }));
    expect(await refresh(t)).toEqual({ refreshed: false });
    expect(calls).toHaveLength(0);
  });
});

describe("getSiteTokenForUser for myslabs", () => {
  const get = (t: ReturnType<typeof convexTest>) =>
    t.action(internal.credentials.getSiteTokenForUser, { site: "myslabs", userId: USER });

  test("reads the cached token from the existing token route", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    const calls = stub(() => res({ token: "cached-bearer", expiresAt: Date.now() + 3_600_000 }));
    expect(await get(t)).toMatchObject({ token: "cached-bearer" });
    expect(calls[0]).toMatchObject({ url: `${BROWSER}/credentials/myslabs-credentials-${USER}/token`, method: "GET" });
  });

  test("a stale token is renewed through /myslabs/refresh and re-read", async () => {
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    let reads = 0;
    const calls = stub((path) => {
      if (path === "/myslabs/refresh") return res({ token: "ignored", expiresAt: 1 });
      reads += 1;
      return reads === 1
        ? res({ token: "old", expiresAt: Date.now() - 1000 })
        : res({ token: "new", expiresAt: Date.now() + 3_600_000 });
    });
    expect(await get(t)).toMatchObject({ token: "new" });
    expect(calls.map((c) => new URL(c.url).pathname)).toContain("/myslabs/refresh");
  });

  test("an unconfigured deployment answers null without asking the service", async () => {
    vi.stubEnv("MYSLABS_ENVIRONMENT", "");
    const t = convexTest(schema, modules);
    await seedMyslabs(t);
    const calls = stub(() => res({ token: "x" }));
    expect(await get(t)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("the fake MySlabs", () => {
  function armFake() {
    vi.stubEnv("NEONBINDER_BSC_API_BASE", FAKE_BASE);
    vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
    vi.stubEnv("TESTING_RESET_SECRET", "armed");
    vi.stubEnv("CONVEX_CLOUD_URL", CLOUD_URL);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "fake");
  }

  test("credKey names the deployment on a deployment that asked for the fake, and is the bare key elsewhere", () => {
    vi.stubEnv("CONVEX_CLOUD_URL", CLOUD_URL);
    expect(credKey("myslabs", USER)).toBe(`myslabs-credentials-${USER}`);
    armFake();
    expect(credKey("myslabs", USER)).toBe(`myslabs-credentials-fake-happy-otter-123-${USER}`);
    expect(fakeMyslabsCredentialKeyFor(USER, CLOUD_URL)).toBe(credKey("myslabs", USER));
    // The key still matches the browser service's id pattern.
    expect(credKey("myslabs", USER)).toMatch(/^[a-z0-9]+-credentials-[a-zA-Z0-9_-]+$/);
  });

  test("a fake deployment sends nothing to a service that does not say myslabsFake: true", async () => {
    armFake();
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk(), { status: "ok", contractVersion: 3 });
    expect(await t.action(internal.credentials.connectMyslabs, { userId: USER, key: PASTED, listing: "save" })).toEqual({
      ok: false,
      error: "serviceNotReady",
    });
    expect(calls).toHaveLength(0);
    expect(errors.some((l) => l.includes("fake_myslabs_browser_not_fake"))).toBe(true);
  });

  test("a fake deployment connects through a service that says myslabsFake: true, with the fake key", async () => {
    armFake();
    const t = convexTest(schema, modules);
    const calls = stub(() => connectOk(), { status: "ok", contractVersion: 3, myslabsFake: true });
    expect(await t.action(internal.credentials.connectMyslabs, { userId: USER, key: PASTED, listing: "save" })).toEqual({ ok: true });
    expect(calls[0].body).toMatchObject({ key: `myslabs-credentials-fake-happy-otter-123-${USER}` });
    await drainScheduled(t);
  });
});
