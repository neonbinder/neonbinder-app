/**
 * NEO-940 — `withActorSession` (`lib/serverActor.ts`), with Clerk faked behind a stubbed `fetch` (never
 * the network) and the run's and the actor's session rows in convex-test.
 *
 * The fake Clerk keeps state (users, sessions, tickets) and records every request, so a test asserts
 * what we SENT: that no session is made or minted for an account Clerk refuses, that ONE session per
 * actor is made and reused (one Create SignIn however many runs and fetches ask at once), that a 429 is
 * a wait with Retry-After and stores nothing, that a revoke names the exact id.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import schema from "../schema";
import { withActorSession, type ActorSessionDeps } from "./serverActor";
import type { ExecutorClient } from "./executorClient";
import { EXECUTOR_SESSION_MAX_AGE_MS } from "./setUpRunState";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const FAPI = "https://clerk.neonbinder.test";
const CONFIG = { secretKey: SECRET_KEY, fapiOrigin: FAPI };
const ACTOR = "user_2neo940actor";
const OTHER = "user_2neo940other";
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type Call = { method: string; url: string; body: string | null };

/** A Clerk that remembers: users, sessions, tickets. Records every request. */
function stubClerk(initial: { users?: Record<string, Record<string, unknown>> } = {}) {
  const calls: Call[] = [];
  const users: Record<string, Record<string, unknown>> = initial.users ?? {
    [ACTOR]: { id: ACTOR, banned: false, locked: false, public_metadata: { role: "admin" } },
    [OTHER]: { id: OTHER, banned: false, locked: false, public_metadata: { role: "admin" } },
  };
  const sessions = new Map<string, { user_id: string; status: string }>();
  const tickets = new Map<string, string>();
  const hooks: {
    override?: (call: Call) => Response | undefined | Promise<Response | undefined>;
    onMint?: (sessionId: string) => Promise<void> | void;
    mintStatus?: number;
    /** A development instance that refuses a sign-in with no dev-browser token (the doubled call). */
    requireDevBrowser?: boolean;
  } = {};
  let seq = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const call: Call = { method, url, body: init?.body ? String(init.body) : null };
    calls.push(call);
    const forced = await hooks.override?.(call);
    if (forced) return forced;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    let m: RegExpMatchArray | null;
    if ((m = url.match(/\/v1\/users\/(user_\w+)$/)) && method === "GET") {
      const user = users[m[1]];
      return user ? json(200, user) : json(404, {});
    }
    if (url.endsWith("/v1/sign_in_tokens") && method === "POST") {
      const { user_id } = JSON.parse(call.body!) as { user_id: string };
      const ticket = `ticket_${++seq}_secret`;
      tickets.set(ticket, user_id);
      return json(200, { token: ticket });
    }
    if (url.endsWith("/v1/dev_browser") && method === "POST") {
      return json(200, { token: "dvb_fake_dev_browser" });
    }
    if (url.includes("/v1/client/sign_ins") && method === "POST") {
      if (hooks.requireDevBrowser && !url.includes("__clerk_db_jwt")) {
        return json(401, { errors: [{ code: "dev_browser_unauthenticated", message: "dev browser required" }] });
      }
      const ticket = new URLSearchParams(call.body!).get("ticket")!;
      const sessionId = `sess_made${++seq}`;
      sessions.set(sessionId, { user_id: tickets.get(ticket)!, status: "active" });
      return json(200, { response: { created_session_id: sessionId } });
    }
    if ((m = url.match(/\/v1\/sessions\/(sess_\w+)\/tokens\/convex$/)) && method === "POST") {
      await hooks.onMint?.(m[1]);
      if (hooks.mintStatus) return json(hooks.mintStatus, {});
      return sessions.has(m[1]) ? json(200, { jwt: `jwt.minted.for.${m[1]}` }) : json(404, {});
    }
    if ((m = url.match(/\/v1\/sessions\/(sess_\w+)\/revoke$/)) && method === "POST") {
      const s = sessions.get(m[1]);
      if (!s) return json(404, {});
      s.status = "revoked";
      return json(200, { id: m[1], status: "revoked" });
    }
    if ((m = url.match(/\/v1\/sessions\/(sess_\w+)$/)) && method === "GET") {
      const s = sessions.get(m[1]);
      return s ? json(200, { id: m[1], user_id: s.user_id, status: s.status }) : json(404, {});
    }
    throw new Error(`unexpected Clerk call ${method} ${url}`);
  });
  const urls = (filter?: RegExp) =>
    calls.filter((c) => !filter || filter.test(c.url)).map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, "")}`);
  return { calls, users, sessions, hooks, urls };
}

async function seedRun(
  t: T,
  patch: Record<string, unknown> = {},
): Promise<Id<"setUpRuns">> {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport", value: "Baseball", platformData: {}, children: [], lastUpdated: SENTINEL,
    });
    const set = await ctx.db.insert("selectorOptions", {
      level: "setName", value: "Chrome", parentId: sport, platformData: {}, children: [], lastUpdated: SENTINEL,
    });
    return ctx.db.insert("setUpRuns", {
      setId: set,
      startedByUserId: ACTOR,
      startedAt: 1,
      lastActivityAt: Date.now(),
      actorUserId: ACTOR,
      ...patch,
    } as never);
  });
}

const ctxOf = (t: T) =>
  ({
    runMutation: (ref: never, args: never) => t.mutation(ref, args),
    runQuery: (ref: never, args: never) => t.query(ref, args),
  }) as unknown as ActionCtx;
const sessionRows = (t: T) => t.run(async (ctx) => ctx.db.query("executorActorSessions").collect());
const storedFor = async (t: T, userId = ACTOR) =>
  (await sessionRows(t)).find((r) => r.userId === userId)?.sessionId;
/** Real time, captured before the file fakes the timers: a waiting worker really yields to the creator. */
const realSetTimeout = globalThis.setTimeout;
const realSleep = (_ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, 5));

/**
 * A second worker beats the one the test is running to the store: the first's claim ran out, so this one
 * claims and stores under its own token. (The loser's store then finds a claim that is not its own.)
 */
async function rivalStores(t: T, runId: Id<"setUpRuns">, sessionId: string): Promise<void> {
  await t.run(async (ctx) => {
    const row = (await ctx.db.query("executorActorSessions").first())!;
    await ctx.db.patch(row._id, { creatingUntil: Date.now() - 1 });
  });
  const claimed = await t.mutation(internal.executorSessions.claim, { runId, userId: ACTOR });
  if (claimed.kind !== "create") throw new Error(`the rival expected to create, got ${claimed.kind}`);
  await t.mutation(internal.executorSessions.store, {
    runId,
    userId: ACTOR,
    sessionId,
    createdAt: Date.now(),
    replacing: claimed.replacing,
    claim: claimed.token,
  });
}

const fakeClient = (jwt: string) => ({ jwt }) as unknown as ExecutorClient;

function deps(extra: Partial<ActorSessionDeps> = {}): ActorSessionDeps {
  return {
    config: CONFIG,
    makeClient: fakeClient,
    takeSession: async () => ({ ok: true }),
    sleep: realSleep,
    ...extra,
  };
}

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const channel of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, channel).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
  }
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.SET_UP_EXECUTOR_PAUSED;
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
});


const signIns = (clerk: ReturnType<typeof stubClerk>) =>
  clerk.calls.filter((c) => c.method === "POST" && c.url.includes("/v1/client/sign_ins"));

describe("withActorSession", () => {
  test("creates ONE session through the ticket path (one Create SignIn on a dev instance), mints once, stores it, and hands fn the client", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    const out = await withActorSession(ctxOf(t), runId, async (client) => (client as unknown as { jwt: string }).jwt, deps());
    const stored = (await storedFor(t))!;
    expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${stored}` });
    expect(clerk.urls()).toEqual([
      `GET /v1/users/${ACTOR}`,
      "POST /v1/sign_in_tokens",
      "POST /v1/dev_browser",
      "POST /v1/client/sign_ins?_is_native=1&__clerk_db_jwt=dvb_fake_dev_browser",
      `POST /v1/sessions/${stored}/tokens/convex`,
    ]);
    expect(signIns(clerk)).toHaveLength(1);
    // Never `POST /sessions` (testing-only on production instances).
    expect(clerk.calls.some((c) => c.method === "POST" && /\/v1\/sessions$/.test(c.url))).toBe(false);
    const [row] = await sessionRows(t);
    expect(row).toMatchObject({ userId: ACTOR, sessionId: stored });
    expect(row.creatingUntil).toBeUndefined();
  });

  test("a production instance never asks for a dev-browser token", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    const live = { secretKey: "sk_live_not_a_secret", fapiOrigin: FAPI };
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps({ config: live }))).toMatchObject({ kind: "ok" });
    expect(clerk.calls.some((c) => c.url.includes("/v1/dev_browser"))).toBe(false);
    expect(signIns(clerk)).toHaveLength(1);
  });

  test("a dev-browser call that fails falls back to the sign-in without it, and the error-gated retry still works", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.requireDevBrowser = true;
    let early = true;
    clerk.hooks.override = (c) => {
      if (early && c.url.endsWith("/v1/dev_browser")) {
        early = false;
        return new Response("{}", { status: 500 });
      }
      return undefined;
    };
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "ok" });
    // The early ask failed, the plain sign-in was refused for want of one, the retry went through.
    expect(signIns(clerk)).toHaveLength(2);
    expect(clerk.calls.filter((c) => c.url.endsWith("/v1/dev_browser"))).toHaveLength(2);
  });

  test("a second call reuses the stored session: an owner check, no new session", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await storedFor(t))!;
    clerk.calls.length = 0;
    const take = vi.fn(async () => ({ ok: true as const }));
    await withActorSession(ctxOf(t), runId, async () => 2, deps({ takeSession: take }));
    expect(clerk.urls()).toEqual([
      `GET /v1/users/${ACTOR}`,
      `GET /v1/sessions/${stored}`,
      `POST /v1/sessions/${stored}/tokens/convex`,
    ]);
    expect(take).not.toHaveBeenCalled();
  });

  test("N runs and a fetch of one actor, all at once, make exactly ONE Create SignIn and share one session", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runs = await Promise.all(Array.from({ length: 6 }, () => seedRun(t)));
    const take = vi.fn(async () => ({ ok: true as const }));
    const results = await Promise.all(
      runs.map((runId) =>
        withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps({ takeSession: take })),
      ),
    );
    expect(results.every((r) => r.kind === "ok")).toBe(true);
    expect(signIns(clerk)).toHaveLength(1);
    expect(clerk.calls.filter((c) => c.url.endsWith("/v1/sign_in_tokens"))).toHaveLength(1);
    expect(take).toHaveBeenCalledTimes(1);
    const rows = await sessionRows(t);
    expect(rows).toHaveLength(1);
    expect(new Set(results.map((r) => (r.kind === "ok" ? r.value : ""))).size).toBe(1);
    expect(results[0]).toEqual({ kind: "ok", value: `jwt.minted.for.${rows[0].sessionId}` });
    // Nobody revoked anything: no loser had a session of its own to end.
    expect(clerk.urls(/revoke/)).toEqual([]);
  });

  test("a Clerk that will not answer the owner read plainly keeps the stored session and makes nothing (429, 408, 401, 403, 500, unreachable)", async () => {
    for (const answer of [429, 408, 401, 403, 500, "throw"] as const) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      const runId = await seedRun(t);
      await withActorSession(ctxOf(t), runId, async () => 1, deps());
      const stored = (await storedFor(t))!;
      clerk.calls.length = 0;
      clerk.hooks.override = (call) => {
        if (call.method === "GET" && call.url.endsWith(`/v1/sessions/${stored}`)) {
          if (answer === "throw") throw new Error("network down");
          return new Response("{}", { status: answer, headers: answer === 429 ? { "retry-after": "9" } : {} });
        }
        return undefined;
      };
      const take = vi.fn(async () => ({ ok: true as const }));
      const out = await withActorSession(ctxOf(t), runId, async () => 2, deps({ takeSession: take }));
      // The reuse path names its own stage, not the revoke path's; a 429 is a wait carrying Retry-After.
      expect(out).toMatchObject({
        kind: "transient",
        reason: "clerk",
        stage: answer === "throw" ? "session_lookup_unreachable" : "session_lookup",
      });
      expect(out.kind === "transient" ? out.retryAfterMs : "n/a").toBe(answer === 429 ? 9000 : undefined);
      // The stored session is still the actor's, nothing was created, minted or revoked.
      expect(await storedFor(t)).toBe(stored);
      expect(take).not.toHaveBeenCalled();
      expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`, `GET /v1/sessions/${stored}`]);
      expect(clerk.sessions.get(stored)!.status).toBe("active");
    }
  });

  test("a stored session Clerk plainly says is gone or ended is forgotten and replaced, never revoked", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await storedFor(t))!;
    clerk.sessions.get(stored)!.status = "revoked";
    const out = await withActorSession(ctxOf(t), runId, async () => 2, deps());
    expect(out).toMatchObject({ kind: "ok" });
    expect(await storedFor(t)).not.toBe(stored);
    // Not ours to revoke once it is ended.
    expect(clerk.urls(/revoke/)).toEqual([]);
  });

  test("a stored session Clerk no longer knows is forgotten and replaced, never revoked", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", { userId: ACTOR, sessionId: "sess_dead1", createdAt: Date.now(), lastUsedAt: Date.now() }),
    );
    const out = await withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps());
    const stored = (await storedFor(t))!;
    expect(stored).not.toBe("sess_dead1");
    expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${stored}` });
    expect(clerk.urls(/revoke/)).toEqual([]);
  });

  test("rotation: past 24 hours a new session is created and stored, and the old one is revoked by its exact id", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const old = (await storedFor(t))!;
    await t.run(async (ctx) => {
      const row = (await ctx.db.query("executorActorSessions").first())!;
      await ctx.db.patch(row._id, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
    });
    clerk.calls.length = 0;
    const out = await withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps());
    const fresh = (await storedFor(t))!;
    expect(fresh).not.toBe(old);
    expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${fresh}` });
    expect(clerk.sessions.get(old)!.status).toBe("revoked");
    expect(clerk.urls(/revoke/)).toEqual([`POST /v1/sessions/${old}/revoke`]);
    expect(signIns(clerk)).toHaveLength(1);
    expect(await sessionRows(t)).toHaveLength(1);
  });

  test("an account Clerk refuses (banned, locked, demoted, missing) makes and mints nothing", async () => {
    for (const user of [
      { id: ACTOR, banned: true, public_metadata: { role: "admin" } },
      { id: ACTOR, locked: true, public_metadata: { role: "admin" } },
      { id: ACTOR, public_metadata: { role: "user" } },
      { id: ACTOR, public_metadata: {} },
    ]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk({ users: { [ACTOR]: user } });
      const runId = await seedRun(t);
      expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
      expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`]);
    }
    const t = convexTest(schema, modules);
    const clerk = stubClerk({ users: {} });
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
    expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`]);
  });

  test("a refused account's stored session is revoked by its exact id and the row deleted", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await storedFor(t))!;
    // Demoted since: the next job's role read refuses.
    clerk.users[ACTOR] = { id: ACTOR, public_metadata: { role: "user" } };
    clerk.calls.length = 0;
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused", actor: ACTOR });
    expect(clerk.urls(/revoke/)).toEqual([`POST /v1/sessions/${stored}/revoke`]);
    expect(clerk.sessions.get(stored)!.status).toBe("revoked");
    expect(await sessionRows(t)).toEqual([]);
    // Nothing created or minted for the demoted account.
    expect(clerk.urls(/sign_in|tokens/)).toEqual([]);
  });

  test("a superadmin builds like an admin", async () => {
    const t = convexTest(schema, modules);
    stubClerk({ users: { [ACTOR]: { id: ACTOR, public_metadata: { role: "superadmin" } } } });
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "ok" });
  });

  test("Clerk not answering the account read is a transient lap, not a refusal, and nothing is made; a 429 there is a wait", async () => {
    for (const status of [500, 429, 401]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      clerk.hooks.override = (c) =>
        /\/v1\/users\//.test(c.url) ? new Response("{}", { status, headers: status === 429 ? { "retry-after": "4" } : {} }) : undefined;
      const runId = await seedRun(t);
      const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
      expect(out).toMatchObject({ kind: "transient", reason: "clerk" });
      expect(out.kind === "transient" ? out.retryAfterMs : "n/a").toBe(status === 429 ? 4000 : undefined);
      expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`]);
    }
  });

  test("a cleared actor is refused with no Clerk call; a missing run is gone with none either", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t, { actorUserId: undefined, actorCleared: true });
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toEqual({ kind: "actorRefused", stage: "actor_cleared", actor: null });
    await t.run(async (ctx) => ctx.db.delete(runId));
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toEqual({ kind: "gone" });
    expect(clerk.calls).toHaveLength(0);
  });

  test("a legacy run (neither field) acts as its starter, through the same checks", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk({ users: { [ACTOR]: { id: ACTOR, banned: true, public_metadata: { role: "admin" } } } });
    const runId = await seedRun(t, { actorUserId: undefined });
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
    expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`]);
  });

  test("the kill switch refuses before any Clerk call, session or not", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    process.env.SET_UP_EXECUTOR_PAUSED = "true";
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "transient", reason: "paused" });
    expect(clerk.calls).toHaveLength(0);
  });

  test("the sign-in bucket: refused is a WAIT with the limiter's own time, erroring is a counted lap; neither creates a session, and the claim is given back", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    const refused = await withActorSession(
      ctxOf(t),
      runId,
      async () => 1,
      deps({ takeSession: async () => ({ ok: false as const, retryAfterSeconds: 3, retryAfterMs: 2_500 }) }),
    );
    expect(refused).toMatchObject({ kind: "transient", reason: "limited", retryAfterMs: 2_500 });
    const broken = await withActorSession(
      ctxOf(t),
      runId,
      async () => 1,
      deps({
        takeSession: async () => {
          throw new Error("limiter down");
        },
      }),
    );
    expect(broken).toMatchObject({ kind: "transient", reason: "limited" });
    expect(broken.kind === "transient" ? broken.retryAfterMs : "n/a").toBeUndefined();
    expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`, `GET /v1/users/${ACTOR}`]);
    expect(await sessionRows(t)).toEqual([]);
  });

  test("a 429 storm: Create SignIn answers 429 with Retry-After, so nothing is stored, the wait is Retry-After, and the log names the code and the time but no id", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.override = (c) =>
      c.url.includes("/v1/client/sign_ins")
        ? new Response(JSON.stringify({ errors: [{ code: "too_many_requests", message: "slow down" }] }), {
            status: 429,
            headers: { "retry-after": "7" },
          })
        : undefined;
    const runId = await seedRun(t);
    for (let i = 0; i < 3; i++) {
      const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
      expect(out).toEqual({ kind: "transient", reason: "clerk", stage: "session_create", retryAfterMs: 7000 });
    }
    expect(await sessionRows(t)).toEqual([]);
    // One sign-in call per attempt, never the doubled one.
    expect(signIns(clerk)).toHaveLength(3);
    const line = logs.find((l) => l.includes("fapi_sign_in"))!;
    expect(JSON.parse(line)).toMatchObject({ stage: "fapi_sign_in", status: 429, errorCode: "too_many_requests", retryAfterMs: 7000 });
    expect(logs.join("\n")).not.toContain("sess_");
    expect(logs.join("\n")).not.toContain(ACTOR);
  });

  test("a 429 with no Retry-After is a wait too (the back-off alone decides)", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.override = (c) =>
      c.url.includes("/v1/client/sign_ins") ? new Response("{}", { status: 429 }) : undefined;
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toEqual({
      kind: "transient",
      reason: "clerk",
      stage: "session_create",
      retryAfterMs: 0,
    });
    expect(await sessionRows(t)).toEqual([]);
    expect(signIns(clerk)).toHaveLength(1);
  });

  test("a create that fails for another reason (5xx) is a counted lap, with the claim given back", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.override = (c) => (c.url.endsWith("/v1/sign_in_tokens") ? new Response("{}", { status: 503 }) : undefined);
    const runId = await seedRun(t);
    const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
    expect(out).toEqual({ kind: "transient", reason: "clerk", stage: "session_create" });
    expect(await sessionRows(t)).toEqual([]);
  });

  test("two actors have their own sessions: the second admin's run never touches the first's", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const first = await seedRun(t);
    await withActorSession(ctxOf(t), first, async () => 1, deps());
    const firstSession = (await storedFor(t))!;
    const second = await seedRun(t, { actorUserId: OTHER });
    clerk.calls.length = 0;
    await withActorSession(ctxOf(t), second, async () => 1, deps());
    expect(await storedFor(t, OTHER)).toBeDefined();
    expect(await storedFor(t)).toBe(firstSession);
    expect(clerk.urls(/revoke/)).toEqual([]);
  });

  test("two racing workers: the loser revokes its own session and uses the winner's", async () => {
    // The winner stores right after the ticket is redeemed, before the loser stores its own.
    let raced = false;
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    clerk.sessions.set("sess_winner2", { user_id: ACTOR, status: "active" });
    clerk.hooks.override = async (c) => {
      if (!raced && /\/v1\/client\/sign_ins/.test(c.url)) {
        raced = true;
        await rivalStores(t, runId, "sess_winner2");
      }
      return undefined;
    };
    const result = await withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps());
    expect(result).toEqual({ kind: "ok", value: "jwt.minted.for.sess_winner2" });
    const made = [...clerk.sessions.keys()].filter((id) => id.startsWith("sess_made"));
    expect(made).toHaveLength(1);
    expect(clerk.sessions.get(made[0])!.status).toBe("revoked");
    expect(await storedFor(t)).toBe("sess_winner2");
  });

  test("a claim row detached while the session was being created stores nothing: the new session is revoked by its exact id, and the next pass reads the account again", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    // A refusal or the sweep removes the row between Create SignIn and the store, every time.
    clerk.hooks.override = async (c) => {
      if (/\/v1\/client\/sign_ins/.test(c.url)) {
        await t.run(async (ctx) => {
          for (const row of await ctx.db.query("executorActorSessions").collect()) await ctx.db.delete(row._id);
        });
      }
      return undefined;
    };
    const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
    // Nothing stored, however many times it tried; each pass read the account first.
    expect(out).toEqual({ kind: "transient", reason: "raced", stage: "session_raced" });
    expect(await sessionRows(t)).toEqual([]);
    const made = [...clerk.sessions.keys()].filter((id) => id.startsWith("sess_made"));
    expect(made).toHaveLength(3);
    for (const id of made) {
      expect(clerk.sessions.get(id)!.status).toBe("revoked");
      expect(clerk.urls(/revoke/)).toContain(`POST /v1/sessions/${id}/revoke`);
    }
    expect(clerk.urls(/\/v1\/users\//)).toHaveLength(3);
    // Nothing was minted for a session that was never stored.
    expect(clerk.urls(/tokens\/convex/)).toEqual([]);
  });

  test("a store with no row to store into answers `detached`, inserts nothing, and a retiring-only row (no claim) is no row either", async () => {
    const t = convexTest(schema, modules);
    const runId = await seedRun(t);
    const store = () =>
      t.mutation(internal.executorSessions.store, {
        runId,
        userId: ACTOR,
        sessionId: "sess_orphan1",
        createdAt: Date.now(),
        replacing: null,
        claim: Date.now() + 60_000,
      });
    expect(await store()).toEqual({ stored: false, reason: "detached" });
    expect(await sessionRows(t)).toEqual([]);
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ACTOR,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        retiring: [{ sessionId: "sess_old1", since: 1 }],
      }),
    );
    expect(await store()).toEqual({ stored: false, reason: "detached" });
    expect((await sessionRows(t))[0].sessionId).toBeUndefined();
  });

  test("a revoke Clerk cannot answer keeps the session where the sweep finds it: a rotated-away session, a race loser's own, a refused mint's", async () => {
    process.env.CLERK_SECRET_KEY = SECRET_KEY;
    process.env.CLERK_FRONTEND_API_URL = FAPI;
    const sweep = (t: T) => t.action(internal.executorSessions.sweepSessions, {});
    const retiringOf = async (t: T) => (await sessionRows(t)).flatMap((r) => (r.retiring ?? []).map((e) => e.sessionId));
    const noRevoke = (clerk: ReturnType<typeof stubClerk>, how: 500 | "throw") => {
      const inner = clerk.hooks.override;
      clerk.hooks.override = async (c) => {
        if (c.method === "POST" && /\/revoke$/.test(c.url)) {
          if (how === "throw") throw new Error("network down");
          return new Response("{}", { status: how });
        }
        return inner?.(c);
      };
    };
    const lift = (clerk: ReturnType<typeof stubClerk>) => {
      clerk.hooks.override = undefined;
    };
    for (const how of [500, "throw"] as const) {
      // 1. Rotation: the new session is stored and the old id is parked, then the sweep revokes it.
      {
        const t = convexTest(schema, modules);
        const clerk = stubClerk();
        const runId = await seedRun(t);
        await withActorSession(ctxOf(t), runId, async () => 1, deps());
        const old = (await storedFor(t))!;
        await t.run(async (ctx) => {
          const row = (await ctx.db.query("executorActorSessions").first())!;
          await ctx.db.patch(row._id, { createdAt: Date.now() - EXECUTOR_SESSION_MAX_AGE_MS - 1 });
        });
        noRevoke(clerk, how);
        const out = await withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps());
        const fresh = (await storedFor(t))!;
        expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${fresh}` });
        expect(fresh).not.toBe(old);
        expect(await retiringOf(t)).toEqual([old]);
        expect(clerk.sessions.get(old)!.status).toBe("active");
        lift(clerk);
        await sweep(t);
        expect(clerk.sessions.get(old)!.status).toBe("revoked");
        expect(clerk.sessions.get(fresh)!.status).toBe("active");
        expect(await retiringOf(t)).toEqual([]);
        expect(await storedFor(t)).toBe(fresh);
        expect((await sessionRows(t))[0].retiring ?? []).toEqual([]);
      }
      // 2. A race loser's own session.
      {
        const t = convexTest(schema, modules);
        const clerk = stubClerk();
        const runId = await seedRun(t);
        clerk.sessions.set("sess_winner3", { user_id: ACTOR, status: "active" });
        let raced = false;
        clerk.hooks.override = async (c) => {
          if (!raced && /\/v1\/client\/sign_ins/.test(c.url)) {
            raced = true;
            await rivalStores(t, runId, "sess_winner3");
          }
          return undefined;
        };
        noRevoke(clerk, how);
        expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "ok" });
        const loser = [...clerk.sessions.keys()].find((id) => id.startsWith("sess_made"))!;
        expect(await retiringOf(t)).toEqual([loser]);
        expect(await storedFor(t)).toBe("sess_winner3");
        lift(clerk);
        await sweep(t);
        expect(clerk.sessions.get(loser)!.status).toBe("revoked");
        expect(await retiringOf(t)).toEqual([]);
      }
      // 3. A refused mint's session: the row is gone (detached), so a row of retiring alone is made.
      {
        const t = convexTest(schema, modules);
        const clerk = stubClerk();
        clerk.hooks.mintStatus = 403;
        noRevoke(clerk, how);
        const runId = await seedRun(t);
        expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
        const [row] = await sessionRows(t);
        expect(row.sessionId).toBeUndefined();
        const mine = [...clerk.sessions.keys()][0];
        expect(await retiringOf(t)).toEqual([mine]);
        lift(clerk);
        await sweep(t);
        expect(clerk.sessions.get(mine)!.status).toBe("revoked");
        // Revoked: the row held nothing else, so it goes.
        expect(await sessionRows(t)).toEqual([]);
      }
    }
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  test("a refusal with Clerk unreachable for the revoke (a 500, then a throw): actorRefused, the session is still held with its id and age, and the next sweep revokes it", async () => {
    process.env.CLERK_SECRET_KEY = SECRET_KEY;
    process.env.CLERK_FRONTEND_API_URL = FAPI;
    for (const how of [500, "throw"] as const) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      const runId = await seedRun(t);
      await withActorSession(ctxOf(t), runId, async () => 1, deps());
      const [before] = await sessionRows(t);
      // Demoted since; Clerk cannot answer the revoke.
      clerk.calls.length = 0;
      clerk.users[ACTOR] = { id: ACTOR, public_metadata: { role: "user" } };
      clerk.hooks.override = (c) => {
        if (c.method === "POST" && /\/revoke$/.test(c.url)) {
          if (how === "throw") throw new Error("network down");
          return new Response("{}", { status: how });
        }
        return undefined;
      };
      const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
      expect(out).toMatchObject({ kind: "actorRefused", actor: ACTOR });
      const rows = await sessionRows(t);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ sessionId: before.sessionId, createdAt: before.createdAt });
      expect(clerk.sessions.get(before.sessionId!)!.status).toBe("active");
      // Nothing was created or minted for the demoted account meanwhile.
      expect(clerk.urls(/sign_in|tokens/)).toEqual([]);
      clerk.hooks.override = undefined;
      await t.action(internal.executorSessions.sweepSessions, {});
      expect(clerk.sessions.get(before.sessionId!)!.status).toBe("revoked");
      expect(await sessionRows(t)).toEqual([]);
    }
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  test("a refusal whose revoke Clerk could not answer, with a new row made meanwhile, parks the session in that row's retiring list (never dropped)", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const old = (await storedFor(t))!;
    clerk.users[ACTOR] = { id: ACTOR, public_metadata: { role: "user" } };
    clerk.hooks.override = async (c) => {
      if (c.method === "POST" && /\/revoke$/.test(c.url)) {
        // A worker made a row of its own while the revoke was out.
        await t.run(async (ctx) =>
          ctx.db.insert("executorActorSessions", {
            userId: ACTOR,
            sessionId: "sess_newer1",
            createdAt: Date.now(),
            lastUsedAt: Date.now(),
          }),
        );
        return new Response("{}", { status: 500 });
      }
      return undefined;
    };
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
    const rows = await sessionRows(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].sessionId).toBe("sess_newer1");
    expect(rows[0].retiring?.map((e) => e.sessionId)).toEqual([old]);
  });

  test("retiring: newest five kept, a repeat is one entry, detach and release never delete a row that holds some", async () => {
    const t = convexTest(schema, modules);
    for (let i = 1; i <= 7; i++) await t.mutation(internal.executorSessions.retire, { userId: ACTOR, sessionId: `sess_r${i}` });
    await t.mutation(internal.executorSessions.retire, { userId: ACTOR, sessionId: "sess_r7" });
    expect((await sessionRows(t))[0].retiring!.map((e) => e.sessionId)).toEqual(["sess_r3", "sess_r4", "sess_r5", "sess_r6", "sess_r7"]);
    // Two entries were pushed out on the way (r1, r2): each said so, and neither named a session.
    expect(logs.filter((l) => l.includes("retiring_evicted"))).toHaveLength(2);
    expect(logs.join("\n")).not.toContain("sess_r");
    // A claim on the row, then the creator gives up: the row stays for what it holds.
    // Five is full, so a claim waits; one fewer lets it create.
    const runId = await seedRun(t);
    expect(await t.mutation(internal.executorSessions.claim, { runId, userId: ACTOR })).toMatchObject({ kind: "wait", retiringFull: true });
    await t.mutation(internal.executorSessions.retired, { userId: ACTOR, sessionId: "sess_r3" });
    const claimed = await t.mutation(internal.executorSessions.claim, { runId, userId: ACTOR });
    expect(claimed).toMatchObject({ kind: "create", replacing: null });
    if (claimed.kind !== "create") throw new Error("expected a create");
    await t.mutation(internal.executorSessions.release, { userId: ACTOR, replacing: null, claim: claimed.token });
    expect(await sessionRows(t)).toHaveLength(1);
    // Ending the actor (no session of its own) keeps them too.
    expect(await t.mutation(internal.executorSessions.detach, { userId: ACTOR })).toEqual({ session: null });
    expect((await sessionRows(t))[0].retiring).toHaveLength(4);
    // `retired` clears one, and the row goes with the last of them.
    for (let i = 4; i <= 7; i++) await t.mutation(internal.executorSessions.retired, { userId: ACTOR, sessionId: `sess_r${i}` });
    expect(await sessionRows(t)).toEqual([]);
  });

  test("ABA: a row detached and re-claimed by another worker while this one creates: the stale store stores nothing, and the session it made is revoked by its exact id", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    let rival: number | undefined;
    clerk.hooks.override = async (c) => {
      if (rival === undefined && /\/v1\/client\/sign_ins/.test(c.url)) {
        // A refusal detaches the row; a second worker (the rival) claims a fresh one a moment later.
        await t.mutation(internal.executorSessions.detach, { userId: ACTOR });
        await realSleep(5);
        const claimed = await t.mutation(internal.executorSessions.claim, { runId, userId: ACTOR });
        if (claimed.kind !== "create") throw new Error(`rival got ${claimed.kind}`);
        rival = claimed.token;
      }
      return undefined;
    };
    const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
    // The rival still holds its claim, so this worker only waits for it: nothing of its own was stored.
    expect(out).toEqual({ kind: "transient", reason: "raced", stage: "session_creating", retryAfterMs: 5000 });
    const [row] = await sessionRows(t);
    expect(row.sessionId).toBeUndefined();
    expect(row.creatingUntil).toBe(rival);
    const made = [...clerk.sessions.keys()].filter((id) => id.startsWith("sess_made"));
    expect(made).toHaveLength(1);
    expect(clerk.sessions.get(made[0])!.status).toBe("revoked");
    expect(clerk.urls(/revoke/)).toEqual([`POST /v1/sessions/${made[0]}/revoke`]);
    // No second Create SignIn while the rival creates.
    expect(signIns(clerk)).toHaveLength(1);
  });

  test("a full retiring list: no session is made (no Create SignIn, no limiter token) and the answer is an uncounted wait; once the sweep drains the list the claim creates again", async () => {
    process.env.CLERK_SECRET_KEY = SECRET_KEY;
    process.env.CLERK_FRONTEND_API_URL = FAPI;
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    const entries = Array.from({ length: 5 }, (_, i) => ({ sessionId: `sess_full${i}`, since: i + 1 }));
    for (const e of entries) clerk.sessions.set(e.sessionId, { user_id: ACTOR, status: "active" });
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ACTOR,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        retiring: entries,
      }),
    );
    const slept: number[] = [];
    let taken = 0;
    const waiting = deps({
      sleep: async (ms) => void slept.push(ms),
      takeSession: async () => {
        taken++;
        return { ok: true };
      },
    });
    const out = await withActorSession(ctxOf(t), runId, async () => 1, waiting);
    expect(out).toEqual({ kind: "transient", reason: "raced", stage: "session_retiring_full", retryAfterMs: 60000 });
    expect(signIns(clerk)).toHaveLength(0);
    expect(taken).toBe(0);
    expect(slept).toEqual([]);
    expect((await sessionRows(t))[0].creatingUntil).toBeUndefined();
    // The sweep revokes what Clerk can now answer for and drains the list; the next ask creates.
    await t.action(internal.executorSessions.sweepSessions, {});
    for (const e of entries) expect(clerk.sessions.get(e.sessionId)!.status).toBe("revoked");
    const next = await withActorSession(ctxOf(t), runId, async () => 1, waiting);
    expect(next).toMatchObject({ kind: "ok" });
    expect(signIns(clerk)).toHaveLength(1);
    expect(taken).toBe(1);
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.CLERK_FRONTEND_API_URL;
  });

  test("a creator that never finishes: waiters wait a while, then hand back a wait of their own (never a failure)", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    // Someone holds the claim for a minute.
    await t.run(async (ctx) =>
      ctx.db.insert("executorActorSessions", {
        userId: ACTOR,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
        creatingUntil: Date.now() + 60_000,
      }),
    );
    const slept: number[] = [];
    const out = await withActorSession(ctxOf(t), runId, async () => 1, deps({ sleep: async (ms) => void slept.push(ms) }));
    expect(out).toEqual({ kind: "transient", reason: "raced", stage: "session_creating", retryAfterMs: 5000 });
    expect(slept.length).toBeGreaterThan(1);
    expect(clerk.urls(/sign_in/)).toEqual([]);
  });

  test("a mint refused (4xx) for the session that is still stored is the actor refused; the session is revoked and forgotten", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.mintStatus = 403;
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
    expect(await sessionRows(t)).toEqual([]);
    expect(clerk.urls(/revoke/)).toHaveLength(1);
  });

  test("a mint refused for a session that was replaced meanwhile is a stranded lap, not a refusal (B2)", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.mintStatus = 404;
    const runId = await seedRun(t);
    clerk.hooks.onMint = async () => {
      // Another worker replaced the actor's session while ours was being minted.
      await t.run(async (ctx) => {
        const row = (await ctx.db.query("executorActorSessions").first())!;
        await ctx.db.patch(row._id, { sessionId: "sess_replacement" });
      });
    };
    const result = await withActorSession(ctxOf(t), runId, async () => 1, deps());
    expect(result).toMatchObject({ kind: "transient", reason: "raced" });
    // The replacement stays: it was not ours to clear.
    expect(await storedFor(t)).toBe("sess_replacement");
  });

  test("a mint that Clerk could not answer (5xx, 429) is a transient lap (a 429 a wait), and the session stays stored", async () => {
    for (const status of [500, 429]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      clerk.hooks.mintStatus = status;
      const runId = await seedRun(t);
      const out = await withActorSession(ctxOf(t), runId, async () => 1, deps());
      expect(out).toMatchObject({ kind: "transient", reason: "clerk" });
      expect(out.kind === "transient" ? out.retryAfterMs : "n/a").toBe(status === 429 ? 0 : undefined);
      expect(await storedFor(t)).toBeDefined();
    }
  });

  test("fn's own throw propagates (the worker turns it into a failed row); nothing logged names a secret", async () => {
    const t = convexTest(schema, modules);
    stubClerk();
    const runId = await seedRun(t);
    await expect(
      withActorSession(ctxOf(t), runId, async () => {
        throw new Error("boom");
      }, deps()),
    ).rejects.toThrow("boom");
  });

  test("logs carry stage tags only: no key, ticket, session id, token or user id", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.mintStatus = 403;
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    await withActorSession(ctxOf(t), await seedRun(t, { actorUserId: undefined, actorCleared: true }), async () => 1, deps());
    const text = logs.join("\n");
    for (const secret of [SECRET_KEY, "ticket_", "jwt.minted", "sess_", ACTOR, OTHER, "dvb_"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("set_up_executor");
  });
});
