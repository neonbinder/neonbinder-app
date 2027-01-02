/**
 * `mcpSessions` (NEO-1185): the one-row-per-user table behind the MCP's Clerk
 * session, and the daily sweep that ends the idle ones. Clerk is a `fetch` stub;
 * only `Date` is faked.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import crons from "./crons";
import * as mcpSessions from "./mcpSessions";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const T0 = Date.parse("2027-01-01T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ALICE = "user_2aliceEI5X2qWRvtV13BzSj8H6D";
const BOB = "user_2bobZZZI5X2qWRvtV13BzSj8H6Dk";
const ALICE_SESSION = "sess_2aliceAAAAAAAAAAAAAAAAAAAAA";
const BOB_SESSION = "sess_2bobBBBBBBBBBBBBBBBBBBBBBBB";

const newT = () => convexTest(schema, modules);
type T = ReturnType<typeof newT>;

const claim = (t: T, userId = ALICE) => t.mutation(internal.mcpSessions.claim, { userId });

async function claimToken(t: T, userId = ALICE): Promise<number> {
  const answer = await claim(t, userId);
  if (answer.kind !== "create") throw new Error(`expected create, got ${answer.kind}`);
  return answer.token;
}

async function seed(t: T, userId: string, sessionId: string) {
  const token = await claimToken(t, userId);
  await t.mutation(internal.mcpSessions.store, { userId, sessionId, claim: token });
}

const rows = (t: T) => t.run((ctx) => ctx.db.query("mcpSessions").collect());
const owners = async (t: T) => (await rows(t)).map((r) => r.userId).sort();
const sweep = (t: T) => t.action(internal.mcpSessions.sweep, {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  process.env.CLERK_SECRET_KEY = "sk_test_deployment_secret_do_not_log";
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("claim, store, release, forget", () => {
  test("while one request holds the claim, another for the same user is told to wait", async () => {
    const t = newT();
    await claimToken(t);
    vi.setSystemTime(T0 + MINUTE - 1);
    expect(await claim(t)).toEqual({ kind: "wait" });
    expect(await rows(t)).toHaveLength(1);
  });

  test("a claim is per user: one user's creator holds up nobody else", async () => {
    const t = newT();
    await claimToken(t, ALICE);
    expect((await claim(t, BOB)).kind).toBe("create");
  });

  test("a stored session is what every later claim answers", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    expect(await claim(t)).toEqual({ kind: "have", sessionId: ALICE_SESSION });
  });

  test("a claim that ran out goes to the next caller, and the old token can no longer store", async () => {
    const t = newT();
    const stale = await claimToken(t);
    vi.setSystemTime(T0 + MINUTE);
    const fresh = await claimToken(t);
    expect(fresh).not.toBe(stale);
    const stored = await t.mutation(internal.mcpSessions.store, {
      userId: ALICE,
      sessionId: ALICE_SESSION,
      claim: stale,
    });
    expect(stored).toBe(false);
    expect((await rows(t))[0].sessionId).toBeUndefined();
  });

  test("a stale token's release leaves the newer creator's claim standing", async () => {
    const t = newT();
    const stale = await claimToken(t);
    vi.setSystemTime(T0 + MINUTE);
    await claimToken(t);
    await t.mutation(internal.mcpSessions.release, { userId: ALICE, claim: stale });
    expect(await claim(t)).toEqual({ kind: "wait" });
  });

  test("releasing one's own claim removes the empty row", async () => {
    const t = newT();
    const token = await claimToken(t);
    await t.mutation(internal.mcpSessions.release, { userId: ALICE, claim: token });
    expect(await rows(t)).toEqual([]);
  });

  const release = (t: T, token: number, holdMs?: number) =>
    t.mutation(internal.mcpSessions.release, { userId: ALICE, claim: token, holdMs });

  test("releasing with a hold keeps the claim that long, and a waiter is told what is left", async () => {
    const t = newT();
    await release(t, await claimToken(t), 10_000);
    vi.setSystemTime(T0 + 4_000);
    expect(await claim(t)).toEqual({ kind: "wait", retryAfterMs: 6_000 });
    expect((await rows(t))[0]).toMatchObject({ creatingUntil: T0 + 10_000, heldAfterRefusal: true });
  });

  test("a hold is a minute at most", async () => {
    const t = newT();
    await release(t, await claimToken(t), 5 * MINUTE);
    expect(await claim(t)).toEqual({ kind: "wait", retryAfterMs: MINUTE });
  });

  test("a lapsed hold is claimed by the next caller, whose claim reads as a creator at work", async () => {
    const t = newT();
    await release(t, await claimToken(t), 10_000);
    vi.setSystemTime(T0 + 10_000);
    const token = await claimToken(t);
    expect(await claim(t)).toEqual({ kind: "wait" });
    const stored = await t.mutation(internal.mcpSessions.store, {
      userId: ALICE,
      sessionId: ALICE_SESSION,
      claim: token,
    });
    expect(stored).toBe(true);
    expect(await rows(t)).toHaveLength(1);
  });

  test("a stale token's hold leaves the newer creator's claim alone", async () => {
    const t = newT();
    const stale = await claimToken(t);
    vi.setSystemTime(T0 + MINUTE);
    const fresh = await claimToken(t);
    await release(t, stale, 10_000);
    expect((await rows(t))[0]).toMatchObject({ creatingUntil: fresh });
    expect(await claim(t)).toEqual({ kind: "wait" });
  });

  test("forget of a session that has since been replaced leaves the new one", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    await t.mutation(internal.mcpSessions.forget, { userId: ALICE, sessionId: BOB_SESSION });
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([ALICE_SESSION]);
  });

  test("forget of the stored session removes the row", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    await t.mutation(internal.mcpSessions.forget, { userId: ALICE, sessionId: ALICE_SESSION });
    expect(await rows(t)).toEqual([]);
  });

  test("lastUsedAt is not rewritten within an hour, so parallel calls do not conflict", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    vi.setSystemTime(T0 + HOUR);
    await claim(t);
    expect((await rows(t))[0].lastUsedAt).toBe(T0);
  });

  test("lastUsedAt is refreshed once it is over an hour old", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    vi.setSystemTime(T0 + HOUR + 1);
    await claim(t);
    expect((await rows(t))[0].lastUsedAt).toBe(T0 + HOUR + 1);
  });
});

/** Clerk for the sweep: session reads and revokes. */
function stubClerk(opts: { revokeStatus?: number; onRevoke?: (id: string) => Promise<void>; ownerOf?: Record<string, string> } = {}) {
  const ownerOf = opts.ownerOf ?? { [ALICE_SESSION]: ALICE, [BOB_SESSION]: BOB };
  const calls: string[] = [];
  const revoked: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const id = url.match(/\/sessions\/([^/?]+)/)?.[1] ?? "";
    if (url.endsWith("/revoke")) {
      await opts.onRevoke?.(id);
      if (opts.revokeStatus) return new Response("{}", { status: opts.revokeStatus });
      revoked.push(id);
      return new Response("{}", { status: 200 });
    }
    return ownerOf[id]
      ? new Response(JSON.stringify({ id, user_id: ownerOf[id], status: "active" }), { status: 200 })
      : new Response("{}", { status: 404 });
  });
  return { calls, revoked };
}

describe("the daily sweep", () => {
  test("a session unused for over 24 h is revoked and its row dropped; a newer one is kept", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    vi.setSystemTime(T0 + 2 * HOUR);
    await seed(t, BOB, BOB_SESSION);
    const clerk = stubClerk();
    vi.setSystemTime(T0 + 24 * HOUR + 1);

    await sweep(t);

    expect(clerk.revoked).toEqual([ALICE_SESSION]);
    expect(await owners(t)).toEqual([BOB]);
  });

  test("a session used after the sweep listed it is kept", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    vi.setSystemTime(T0 + MINUTE);
    await seed(t, BOB, BOB_SESSION);
    // Bob's client calls while Alice (longer idle, so first) is being revoked.
    const clerk = stubClerk({ onRevoke: async () => void (await claim(t, BOB)) });
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    expect(clerk.revoked).toEqual([ALICE_SESSION]);
    expect(await owners(t)).toEqual([BOB]);
  });

  test("a revoke Clerk does not answer is logged without the user or session, and ends the run", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    await seed(t, BOB, BOB_SESSION);
    const clerk = stubClerk({ revokeStatus: 500 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    const line = JSON.stringify({ msg: "mcp_session_failed", stage: "revoke", status: 500 });
    expect(warn.mock.calls.map((c) => c[0])).toEqual([line]);
    expect(clerk.calls.filter((c) => c.endsWith("/revoke"))).toHaveLength(1);
    expect(await owners(t)).toEqual([BOB]);

    // The next run takes the one left.
    const later = stubClerk();
    await sweep(t);
    expect(later.revoked).toEqual([BOB_SESSION]);
    expect(await rows(t)).toEqual([]);
  });

  test("a row that throws is logged by stage alone, and the next one is still ended", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    await seed(t, BOB, BOB_SESSION);
    const clerk = stubClerk();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.setSystemTime(T0 + 25 * HOUR);

    // The real handler, over a context whose removal of Alice's row fails.
    const { _handler } = mcpSessions.sweep as unknown as {
      _handler: (ctx: unknown, args: object) => Promise<null>;
    };
    await _handler(
      {
        runQuery: (ref: never, args: never) => t.query(ref, args),
        runMutation: (ref: never, args: { userId: string }) =>
          args.userId === ALICE
            ? Promise.reject(new Error(`conflict on ${ALICE}`))
            : t.mutation(ref, args as never),
      },
      {},
    );

    const line = JSON.stringify({ msg: "mcp_session_failed", stage: "sweep_row" });
    expect(warn.mock.calls.map((c) => c[0])).toEqual([line]);
    expect(clerk.revoked).toEqual([BOB_SESSION]);
    expect(await owners(t)).toEqual([ALICE]);
  });

  test("a session Clerk says is gone does not end the run", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    await seed(t, BOB, BOB_SESSION);
    const clerk = stubClerk({ ownerOf: { [BOB_SESSION]: BOB } });
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    expect(clerk.revoked).toEqual([BOB_SESSION]);
    expect(await rows(t)).toEqual([]);
  });

  test("a row with no session whose hold lapsed is dropped, with nothing to revoke", async () => {
    const t = newT();
    const token = await claimToken(t);
    await t.mutation(internal.mcpSessions.release, { userId: ALICE, claim: token, holdMs: 10_000 });
    const clerk = stubClerk();
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    expect(clerk.calls).toEqual([]);
    expect(await rows(t)).toEqual([]);
  });

  test("a session Clerk no longer has (a deleted account) is not revoked and its row is dropped", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    const clerk = stubClerk({ ownerOf: {} });
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    expect(clerk.calls.filter((c) => c.endsWith("/revoke"))).toEqual([]);
    expect(await rows(t)).toEqual([]);
  });

  test("an old row whose creator holds a live claim is kept", async () => {
    const t = newT();
    await t.run((ctx) =>
      ctx.db.insert("mcpSessions", {
        userId: ALICE,
        lastUsedAt: T0 - 48 * HOUR,
        creatingUntil: T0 + MINUTE,
      }),
    );
    stubClerk();

    await sweep(t);

    expect(await owners(t)).toEqual([ALICE]);
  });

  test("with no Clerk key nothing can be revoked, so the rows are left for a later run", async () => {
    const t = newT();
    await seed(t, ALICE, ALICE_SESSION);
    const clerk = stubClerk();
    delete process.env.CLERK_SECRET_KEY;
    vi.setSystemTime(T0 + 25 * HOUR);

    await sweep(t);

    expect(clerk.calls).toEqual([]);
    expect(await owners(t)).toEqual([ALICE]);
  });

  test("it is registered to run daily, with no arguments", () => {
    const jobs = JSON.parse((crons as unknown as { export: () => string }).export());
    expect(jobs["end idle MCP sessions"]).toMatchObject({
      name: "mcpSessions:sweep",
      args: [{}],
      schedule: { type: "daily" },
    });
  });
});

describe("the module's surface", () => {
  test("every function in mcpSessions is internal: none is callable by a client", () => {
    const functions = Object.entries(mcpSessions).filter(([, v]) => typeof v === "function");
    expect(functions.map(([name]) => name).sort()).toEqual([
      "claim",
      "detachIdle",
      "forget",
      "listIdle",
      "release",
      "store",
      "sweep",
    ]);
    for (const [name, fn] of functions) {
      expect((fn as { isInternal?: boolean }).isInternal, name).toBe(true);
      expect((fn as { isPublic?: boolean }).isPublic, name).toBeUndefined();
    }
  });

  test("none of them is a scheduler or workpool target, so a session id never sits in a scheduled argument", () => {
    const sources = (import.meta as unknown as {
      glob: (p: string[], o: object) => Record<string, string>;
    }).glob(["./**/*.ts", "!./**/*.test.ts", "!./_generated/**"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    const scheduled = /(runAfter|runAt|enqueue\w*)\([^)]*internal\.mcpSessions\./s;
    // Control: the scan does see the store's direct calls, and the pattern does match a scheduled one.
    expect(sources["./mcp/session.ts"]).toContain("internal.mcpSessions.store");
    expect("runAfter(0, internal.mcpSessions.forget, {})").toMatch(scheduled);
    for (const [file, text] of Object.entries(sources)) expect(text, file).not.toMatch(scheduled);
  });
});
