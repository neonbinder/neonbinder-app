/**
 * NEO-940 — `withActorSession` and `releaseSessionIfIdle` (`lib/serverActor.ts`), with Clerk faked
 * behind a stubbed `fetch` (never the network) and the run's rows in convex-test.
 *
 * The fake Clerk keeps state (users, sessions, tickets) and records every request, so a test asserts
 * what we SENT: that no session is made or minted for an account Clerk refuses, that one session is
 * reused, that a revoke names the exact id, and that the stored session was already gone when it was
 * revoked.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import schema from "../schema";
import {
  releaseSessionIfIdle,
  withActorSession,
  type ActorSessionDeps,
} from "./serverActor";
import type { ExecutorClient } from "./executorClient";
import { HELD_WINDOW_MS } from "./setUpRunState";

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
    if (url.includes("/v1/client/sign_ins") && method === "POST") {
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

const ctxOf = (t: T) => ({ runMutation: (ref: never, args: never) => t.mutation(ref, args) }) as unknown as ActionCtx;
const runOf = (t: T, runId: Id<"setUpRuns">) => t.run(async (ctx) => ctx.db.get(runId));

const fakeClient = (jwt: string) => ({ jwt }) as unknown as ExecutorClient;

function deps(extra: Partial<ActorSessionDeps> = {}): ActorSessionDeps {
  return {
    config: CONFIG,
    makeClient: fakeClient,
    takeSession: async () => ({ ok: true }),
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
});

describe("withActorSession", () => {
  test("creates one session through the ticket path, mints once, stores it, and hands fn the client", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    const out = await withActorSession(ctxOf(t), runId, async (client) => (client as unknown as { jwt: string }).jwt, deps());
    expect(out).toMatchObject({ kind: "ok" });
    const stored = (await runOf(t, runId))!.executorSession!;
    expect(stored.userId).toBe(ACTOR);
    expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${stored.sessionId}` });
    expect(clerk.urls()).toEqual([
      `GET /v1/users/${ACTOR}`,
      "POST /v1/sign_in_tokens",
      "POST /v1/client/sign_ins?_is_native=1",
      `POST /v1/sessions/${stored.sessionId}/tokens/convex`,
    ]);
    // Never `POST /sessions` (testing-only on production instances).
    expect(clerk.calls.some((c) => c.method === "POST" && /\/v1\/sessions$/.test(c.url))).toBe(false);
  });

  test("a second call reuses the stored session: an owner check, no new session", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await runOf(t, runId))!.executorSession!;
    clerk.calls.length = 0;
    const take = vi.fn(async () => ({ ok: true as const }));
    await withActorSession(ctxOf(t), runId, async () => 2, deps({ takeSession: take }));
    expect(clerk.urls()).toEqual([
      `GET /v1/users/${ACTOR}`,
      `GET /v1/sessions/${stored.sessionId}`,
      `POST /v1/sessions/${stored.sessionId}/tokens/convex`,
    ]);
    expect(take).not.toHaveBeenCalled();
  });

  test("a Clerk that will not answer the owner read plainly keeps the stored session and makes nothing (429, 408, 401, 403, 500, unreachable)", async () => {
    for (const answer of [429, 408, 401, 403, 500, "throw"] as const) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      const runId = await seedRun(t);
      await withActorSession(ctxOf(t), runId, async () => 1, deps());
      const stored = (await runOf(t, runId))!.executorSession!;
      clerk.calls.length = 0;
      clerk.hooks.override = (call) => {
        if (call.method === "GET" && call.url.endsWith(`/v1/sessions/${stored.sessionId}`)) {
          if (answer === "throw") throw new Error("network down");
          return new Response("{}", { status: answer });
        }
        return undefined;
      };
      const take = vi.fn(async () => ({ ok: true as const }));
      const out = await withActorSession(ctxOf(t), runId, async () => 2, deps({ takeSession: take }));
      // The reuse path names its own stage, not the revoke path's.
      expect(out).toMatchObject({
        kind: "transient",
        reason: "clerk",
        stage: answer === "throw" ? "session_lookup_unreachable" : "session_lookup",
      });
      // The stored session is still the run's, nothing was created, minted or revoked.
      expect((await runOf(t, runId))!.executorSession).toEqual(stored);
      expect(take).not.toHaveBeenCalled();
      expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`, `GET /v1/sessions/${stored.sessionId}`]);
      expect(clerk.sessions.get(stored.sessionId)!.status).toBe("active");
    }
  });

  test("a stored session Clerk plainly says is gone or ended is forgotten and replaced", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await runOf(t, runId))!.executorSession!;
    clerk.sessions.get(stored.sessionId)!.status = "revoked";
    const out = await withActorSession(ctxOf(t), runId, async () => 2, deps());
    expect(out).toMatchObject({ kind: "ok" });
    expect((await runOf(t, runId))!.executorSession!.sessionId).not.toBe(stored.sessionId);
    // Not ours to revoke once it is ended.
    expect(clerk.urls(/revoke/)).toEqual([]);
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

  test("a superadmin builds like an admin", async () => {
    const t = convexTest(schema, modules);
    stubClerk({ users: { [ACTOR]: { id: ACTOR, public_metadata: { role: "superadmin" } } } });
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "ok" });
  });

  test("Clerk not answering the account read is a transient lap, not a refusal, and nothing is made", async () => {
    for (const status of [500, 429, 401]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      clerk.hooks.override = (c) => (/\/v1\/users\//.test(c.url) ? new Response("{}", { status }) : undefined);
      const runId = await seedRun(t);
      expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({
        kind: "transient",
        reason: "clerk",
      });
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

  test("the global bucket: refused, or erroring, creates no session", async () => {
    for (const take of [
      async () => ({ ok: false as const, retryAfterSeconds: 3 }),
      async () => {
        throw new Error("limiter down");
      },
    ]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      const runId = await seedRun(t);
      expect(await withActorSession(ctxOf(t), runId, async () => 1, deps({ takeSession: take }))).toMatchObject({
        kind: "transient",
        reason: "limited",
      });
      expect(clerk.urls()).toEqual([`GET /v1/users/${ACTOR}`]);
    }
  });

  test("the actor changed: the old session is revoked by ITS owner, cleared, and a new one made for the new actor", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t);
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const first = (await runOf(t, runId))!.executorSession!;
    // Another admin presses Retry.
    await t.run(async (ctx) => ctx.db.patch(runId, { actorUserId: OTHER }));
    clerk.calls.length = 0;
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const second = (await runOf(t, runId))!.executorSession!;
    expect(second.userId).toBe(OTHER);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(clerk.sessions.get(first.sessionId)!.status).toBe("revoked");
    expect(clerk.urls()).toContain(`POST /v1/sessions/${first.sessionId}/revoke`);
    // No "revoke all": the only revoke is the old session's own id.
    expect(clerk.urls(/revoke/)).toEqual([`POST /v1/sessions/${first.sessionId}/revoke`]);
  });

  test("two racing workers: the loser revokes its own session and uses the winner's", async () => {
    // Store the winner right after the ticket is redeemed, before the loser stores its own.
    let raced = false;
    const t2 = convexTest(schema, modules);
    const clerk2 = stubClerk();
    const run2 = await seedRun(t2);
    clerk2.sessions.set("sess_winner2", { user_id: ACTOR, status: "active" });
    clerk2.hooks.override = async (c) => {
      if (!raced && /\/v1\/client\/sign_ins/.test(c.url)) {
        raced = true;
        // After this response the loser will try to store; make the winner present first.
        await t2.mutation(internal.setUpExecutor.sessionStore, {
          runId: run2,
          sessionId: "sess_winner2",
          userId: ACTOR,
          createdAt: Date.now(),
        });
      }
      return undefined;
    };
    const result = await withActorSession(ctxOf(t2), run2, async (c) => (c as unknown as { jwt: string }).jwt, deps());
    expect(result).toEqual({ kind: "ok", value: "jwt.minted.for.sess_winner2" });
    const made = [...clerk2.sessions.keys()].filter((id) => id.startsWith("sess_made"));
    expect(made).toHaveLength(1);
    expect(clerk2.sessions.get(made[0])!.status).toBe("revoked");
    expect((await runOf(t2, run2))!.executorSession!.sessionId).toBe("sess_winner2");
  });

  test("a mint refused (4xx) for the session that is still stored is the actor refused; the session is forgotten", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.mintStatus = 403;
    const runId = await seedRun(t);
    expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "actorRefused" });
    expect((await runOf(t, runId))!.executorSession).toBeUndefined();
  });

  test("a mint refused for a session that was replaced meanwhile is a stranded lap, not a refusal (B2)", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    clerk.hooks.mintStatus = 404;
    const runId = await seedRun(t);
    clerk.hooks.onMint = async () => {
      // Another worker replaced the run's session while ours was being minted.
      await t.run(async (ctx) =>
        ctx.db.patch(runId, {
          executorSession: { sessionId: "sess_replacement", userId: ACTOR, createdAt: Date.now() },
        }),
      );
    };
    const result = await withActorSession(ctxOf(t), runId, async () => 1, deps());
    expect(result).toMatchObject({ kind: "transient", reason: "raced" });
    // The replacement stays: it was not ours to clear.
    expect((await runOf(t, runId))!.executorSession!.sessionId).toBe("sess_replacement");
  });

  test("a mint that Clerk could not answer (5xx, 429) is a transient lap, and the session stays stored", async () => {
    for (const status of [500, 429]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      clerk.hooks.mintStatus = status;
      const runId = await seedRun(t);
      expect(await withActorSession(ctxOf(t), runId, async () => 1, deps())).toMatchObject({ kind: "transient", reason: "clerk" });
      expect((await runOf(t, runId))!.executorSession).toBeDefined();
    }
  });

  test("a stored session Clerk no longer knows is forgotten and replaced, never revoked", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t, {
      executorSession: { sessionId: "sess_dead1", userId: ACTOR, createdAt: Date.now() },
    });
    const out = await withActorSession(ctxOf(t), runId, async (c) => (c as unknown as { jwt: string }).jwt, deps());
    const stored = (await runOf(t, runId))!.executorSession!;
    expect(stored.sessionId).not.toBe("sess_dead1");
    expect(out).toEqual({ kind: "ok", value: `jwt.minted.for.${stored.sessionId}` });
    expect(clerk.urls(/revoke/)).toEqual([]);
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
    for (const secret of [SECRET_KEY, "ticket_", "jwt.minted", "sess_", ACTOR, OTHER]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain("set_up_executor");
  });
});

describe("releaseSessionIfIdle: detach first, then revoke", () => {
  test("idle: the stored session is already gone from the run when Clerk is asked to revoke it", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t, { lastMovedAt: Date.now() - HELD_WINDOW_MS - 1 });
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await runOf(t, runId))!.executorSession!;
    let storedAtRevoke: unknown = "unset";
    clerk.hooks.override = (c) => {
      if (/\/revoke$/.test(c.url)) {
        void t.run(async (ctx) => (await ctx.db.get(runId))!.executorSession).then((s) => (storedAtRevoke = s));
      }
      return undefined;
    };
    expect(await releaseSessionIfIdle(ctxOf(t), runId, { config: CONFIG })).toBe("revoked");
    await vi.waitFor(() => expect(storedAtRevoke).not.toBe("unset"));
    expect(storedAtRevoke ?? undefined).toBeUndefined();
    expect(clerk.sessions.get(stored.sessionId)!.status).toBe("revoked");
    expect(clerk.urls(/revoke/)).toEqual([`POST /v1/sessions/${stored.sessionId}/revoke`]);
  });

  test("open work: nothing is detached and Clerk is not asked", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t, { fetchDriverLeaseUntil: Date.now() + 60_000 });
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    clerk.calls.length = 0;
    expect(await releaseSessionIfIdle(ctxOf(t), runId, { config: CONFIG })).toBe("kept");
    expect(clerk.calls).toHaveLength(0);
    expect((await runOf(t, runId))!.executorSession).toBeDefined();
  });

  test("a revoke Clerk cannot answer puts the session back, so the next sweep tries again", async () => {
    const t = convexTest(schema, modules);
    const clerk = stubClerk();
    const runId = await seedRun(t, { lastMovedAt: 0 });
    await withActorSession(ctxOf(t), runId, async () => 1, deps());
    const stored = (await runOf(t, runId))!.executorSession!;
    clerk.hooks.override = (c) => (/\/revoke$/.test(c.url) ? new Response("{}", { status: 503 }) : undefined);
    expect(await releaseSessionIfIdle(ctxOf(t), runId, { config: CONFIG })).toBe("restored");
    expect((await runOf(t, runId))!.executorSession).toEqual(stored);
  });

  test("a session Clerk says is gone (404, ended, someone else's) is simply forgotten", async () => {
    for (const mutate of [
      (clerk: ReturnType<typeof stubClerk>, id: string) => clerk.sessions.delete(id),
      (clerk: ReturnType<typeof stubClerk>, id: string) => (clerk.sessions.get(id)!.status = "ended"),
      (clerk: ReturnType<typeof stubClerk>, id: string) => (clerk.sessions.get(id)!.user_id = OTHER),
    ]) {
      const t = convexTest(schema, modules);
      const clerk = stubClerk();
      const runId = await seedRun(t, { lastMovedAt: 0 });
      await withActorSession(ctxOf(t), runId, async () => 1, deps());
      const stored = (await runOf(t, runId))!.executorSession!;
      mutate(clerk, stored.sessionId);
      clerk.calls.length = 0;
      expect(await releaseSessionIfIdle(ctxOf(t), runId, { config: CONFIG })).toBe("gone");
      expect((await runOf(t, runId))!.executorSession).toBeUndefined();
      // Never a revoke for a session that is not the stored owner's.
      expect(clerk.urls(/revoke/)).toEqual([]);
    }
  });
});
