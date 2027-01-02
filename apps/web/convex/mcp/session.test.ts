/**
 * The MCP's one Clerk session per user (NEO-1185): `openSession` and the route
 * over the REAL `mcpSessions` table and rate limiter, with Clerk a stateful
 * `fetch` stub. The clock is held still (only `Date` is faked), so a bucket
 * never refills by accident.
 */

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "../_generated/api";
import schema from "../schema";
import type { McpConfig } from "./auth";
import { takeClerkSignIn, takeMcpSession } from "./limits";
import { openSession, sessionStoreOf, type McpSession, type McpSessionStore } from "./session";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const T0 = Date.parse("2027-01-01T12:00:00Z");
const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const FAPI_URL = "https://clerk.neonbinder.test";
const CLOUD_URL = "https://quiet-heron-1.convex.cloud";
const CONFIG = { secretKey: SECRET_KEY, fapiOrigin: FAPI_URL } as McpConfig;
const ALICE = "user_2aliceEI5X2qWRvtV13BzSj8H6D";
const BOB = "user_2bobZZZI5X2qWRvtV13BzSj8H6Dk";
const CAROL = "user_2carolYYI5X2qWRvtV13BzSj8H6D";
const JWT_PREFIX = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.do-not-log-";
const TICKET_PREFIX = "sit_do_not_log_";

/** API keys the fake Clerk verifies: two of Alice's (one read-only), one each for the others. */
const KEYS = {
  alice: { key: "ak_live_alice_full_000000000000000", id: "ak_alicefull", subject: ALICE, scopes: [] as string[] },
  aliceRead: { key: "ak_live_alice_read_000000000000000", id: "ak_aliceread", subject: ALICE, scopes: ["sets:read"] },
  bob: { key: "ak_live_bob_0000000000000000000000", id: "ak_bob", subject: BOB, scopes: [] as string[] },
  carol: { key: "ak_live_carol_00000000000000000000", id: "ak_carol", subject: CAROL, scopes: [] as string[] },
};
type Key = (typeof KEYS)[keyof typeof KEYS];

const SETS_RESULT = {
  sets: [{ setId: "k1", label: "2026 Topps Series 1", sportLabel: "Baseball" }],
  total: 1,
  capped: false,
  truncated: false,
  sports: [{ sportId: "s1", label: "Baseball" }],
  years: { oldest: 2026, newest: 2027, options: [2027, 2026] },
};

type Step = "read" | "signIn" | "mint" | "revoke";

/** A Clerk that remembers its sessions. `override[step]` answers instead of it when it returns a Response. */
function fakeClerk() {
  const sessions = new Map<string, { user_id: string; status: string }>();
  const tickets = new Map<string, string>();
  const calls: string[] = [];
  /** Loopback Convex calls a tool made, by endpoint. */
  const loopback: string[] = [];
  const override: Partial<Record<Step, (id: string) => Response | undefined | Promise<Response | undefined>>> = {};
  let created = 0;
  let ticketed = 0;
  let minted = 0;
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers });

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    if (url.startsWith(CLOUD_URL)) {
      loopback.push(url.slice(CLOUD_URL.length));
      return reply(200, { status: "success", value: SETS_RESULT, logLines: [] });
    }
    if (url.includes("/api_keys/verify")) {
      const found = Object.values(KEYS).find((k) => String(init?.body).includes(k.key));
      return found
        ? reply(200, { id: found.id, subject: found.subject, scopes: found.scopes, revoked: false, expired: false })
        : reply(404, {});
    }
    if (url.includes("/sign_in_tokens")) {
      const ticket = `${TICKET_PREFIX}${++ticketed}`;
      tickets.set(ticket, JSON.parse(String(init?.body)).user_id);
      return reply(200, { token: ticket });
    }
    if (url.endsWith("/v1/dev_browser")) return reply(200, { token: "dvb_not_a_secret" });
    if (url.includes("/client/sign_ins")) {
      const answer = await override.signIn?.("");
      if (answer) return answer;
      const ticket = new URLSearchParams(String(init?.body)).get("ticket") ?? "";
      const id = `sess_2fake${String(++created).padStart(20, "0")}`;
      sessions.set(id, { user_id: tickets.get(ticket)!, status: "active" });
      return reply(200, { response: { created_session_id: id } });
    }
    const id = url.match(/\/sessions\/([^/?]+)/)?.[1];
    if (id && url.includes("/tokens/")) {
      return (await override.mint?.(id)) ?? reply(200, { jwt: `${JWT_PREFIX}${++minted}` });
    }
    if (id && url.endsWith("/revoke")) {
      const answer = await override.revoke?.(id);
      if (answer) return answer;
      sessions.get(id)!.status = "revoked";
      return reply(200, {});
    }
    if (id && method === "GET") {
      const answer = await override.read?.(id);
      if (answer) return answer;
      const found = sessions.get(id);
      return found ? reply(200, { id, ...found }) : reply(404, {});
    }
    throw new Error(`unexpected upstream call: ${method} ${url}`);
  });

  return {
    sessions,
    calls,
    loopback,
    override,
    tickets,
    /** Create SignIn calls made, whatever Clerk answered. */
    signIns: () => calls.filter((c) => c.includes("/client/sign_ins")).length,
    mintedAgainst: (id: string) => calls.filter((c) => c.includes(`/sessions/${id}/tokens/`)).length,
    readsOf: (id: string) => calls.filter((c) => c.startsWith("GET ") && c.endsWith(`/sessions/${id}`)).length,
    revoked: () => [...sessions].filter(([, s]) => s.status === "revoked").map(([id]) => id),
    reply,
  };
}

const busy = (retryAfter?: string) =>
  new Response(JSON.stringify({ errors: [{ code: "too_many_requests" }] }), {
    status: 429,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });

function newT() {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  return t;
}
type T = ReturnType<typeof newT>;

const storeOf = (t: T): McpSessionStore =>
  sessionStoreOf({
    runMutation: ((ref: never, args: never) => t.mutation(ref, args)) as never,
  });

const rows = (t: T) => t.run((ctx) => ctx.db.query("mcpSessions").collect());

/** Puts `sessionId` in the table as the user's stored session, through the real claim and store. */
async function seedStored(t: T, userId: string, sessionId: string) {
  const claim = await t.mutation(internal.mcpSessions.claim, { userId });
  if (claim.kind !== "create") throw new Error("expected to create");
  await t.mutation(internal.mcpSessions.store, { userId, sessionId, claim: claim.token });
}

/** `openSession` with the real store and limiter; `taken` records every budget answer. */
function opener(t: T) {
  const store = storeOf(t);
  const taken: boolean[] = [];
  const takeSession = async (subject: string) => {
    const take = await t.run((ctx) => takeMcpSession(ctx as never, subject));
    taken.push(take.ok);
    return take;
  };
  const open = (
    subject = ALICE,
    extra: { echoed?: string; store?: McpSessionStore; sleep?: (ms: number) => Promise<void> } = {},
  ) =>
    openSession(CONFIG, subject, extra.echoed, {
      store: extra.store ?? store,
      takeSession: () => takeSession(subject),
      ...(extra.sleep ? { sleep: extra.sleep } : {}),
    });
  return { open, store, taken };
}

const idOf = (session: McpSession) => (session.ok ? session.sessionId : undefined);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const INIT = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } };

/** One POST to the real `/mcp` route, so `productionDeps` does the wiring. */
async function send(
  t: T,
  key: Key,
  method: string,
  params?: unknown,
  opts: { session?: string; notification?: boolean } = {},
) {
  const res = await t.fetch("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key.key}`,
      ...(opts.session ? { "mcp-session-id": opts.session } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method,
      ...(params === undefined ? {} : { params }),
      ...(opts.notification ? {} : { id: 1 }),
    }),
  });
  const text = await res.text();
  return {
    status: res.status,
    sessionId: res.headers.get("mcp-session-id"),
    retryAfter: res.headers.get("retry-after"),
    json: text ? (JSON.parse(text) as Record<string, any>) : null,
  };
}

const callTool = (t: T, key: Key, name = "sets_to_build", args: unknown = {}, session?: string) =>
  send(t, key, "tools/call", { name, arguments: args }, { session });

let lines: string[] = [];
const logged = (msg: string) =>
  lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((l) => l.msg === msg);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
  process.env.CLERK_FRONTEND_API_URL = FAPI_URL;
  process.env.MCP_RESOURCE_URL = "https://mcp.neonbinder.test/mcp";
  process.env.CONVEX_CLOUD_URL = CLOUD_URL;
  delete process.env.MCP_CLERK_REPORTING;
  delete process.env.POSTHOG_API_KEY;
  lines = [];
  const collect = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  for (const level of ["log", "warn", "error", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation(collect);
  }
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.MCP_RESOURCE_URL;
  delete process.env.CONVEX_CLOUD_URL;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a client that reconnects around every call (the route, production wiring)", () => {
  /** initialize, initialized, tools/call, never echoing a session id. */
  async function reconnectRounds(t: T, rounds: number) {
    const answers: Array<{ status: number; sessionId: string | null }> = [];
    for (let round = 0; round < rounds; round += 1) {
      answers.push(await send(t, KEYS.alice, "initialize", INIT));
      answers.push(await send(t, KEYS.alice, "notifications/initialized", undefined, { notification: true }));
      answers.push(await callTool(t, KEYS.alice));
    }
    return answers;
  }

  test("twenty rounds cost one Create SignIn and one session token, and none is refused", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const answers = await reconnectRounds(t, 20);
    expect(answers.filter((a) => a.status === 429)).toEqual([]);
    expect(new Set(answers.map((a) => a.status))).toEqual(new Set([200, 202]));
    expect(clerk.signIns()).toBe(1);
    expect(clerk.loopback).toHaveLength(20);
    // One of Alice's six was spent: five are left, then the sixth is refused.
    const left: boolean[] = [];
    for (let i = 0; i < 6; i += 1) {
      left.push(
        await t.run(async (ctx) => {
          const take = await takeMcpSession(ctx as never, ALICE);
          return take.ok || take.budget !== "mcpSessions";
        }),
      );
    }
    expect(left).toEqual([true, true, true, true, true, false]);
  });

  test("production logs show one opened session and every later initialize served from the store", async () => {
    fakeClerk();
    const t = newT();
    await reconnectRounds(t, 3);
    expect(logged("mcp_session_opened")).toEqual([{ msg: "mcp_session_opened", subject: ALICE }]);
    expect(logged("mcp_initialize").map((l) => l.from)).toEqual(["created", "stored", "stored"]);
    expect(logged("mcp_tool_call").map((l) => [l.from, l.reusedSession])).toEqual(
      Array(3).fill(["stored", true]),
    );
  });

  test("two API keys of one user share the session", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const first = await send(t, KEYS.alice, "initialize", INIT);
    const second = await send(t, KEYS.aliceRead, "initialize", INIT);
    expect(second.sessionId).toBe(first.sessionId);
    expect(clerk.signIns()).toBe(1);
  });

  test("two users never share a session", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const alice = await send(t, KEYS.alice, "initialize", INIT);
    const bob = await send(t, KEYS.bob, "initialize", INIT);
    const aliceAgain = await send(t, KEYS.alice, "initialize", INIT);
    expect(bob.sessionId).not.toBe(alice.sessionId);
    expect(aliceAgain.sessionId).toBe(alice.sessionId);
    expect(clerk.sessions.get(bob.sessionId!)?.user_id).toBe(BOB);
    expect(clerk.sessions.get(alice.sessionId!)?.user_id).toBe(ALICE);
  });

  test("a sets:read key on the shared session still cannot write", async () => {
    const clerk = fakeClerk();
    const t = newT();
    await send(t, KEYS.alice, "initialize", INIT);
    const write = await callTool(t, KEYS.aliceRead, "set_build", { setId: "k1" });
    expect(write.status).toBe(403);
    expect(clerk.loopback).toEqual([]);
  });

  test("a client echoing a session the sweep revoked gets a new one on its next call", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const first = await send(t, KEYS.alice, "initialize", INIT);
    vi.setSystemTime(T0 + 25 * 60 * 60 * 1000);
    await t.action(internal.mcpSessions.sweep, {});
    expect(clerk.revoked()).toEqual([first.sessionId]);

    const next = await callTool(t, KEYS.alice, "sets_to_build", {}, first.sessionId!);

    expect(next.status).toBe(200);
    expect(next.json?.result.isError).toBeUndefined();
    expect(next.sessionId).not.toBe(first.sessionId);
    expect(clerk.sessions.get(next.sessionId!)?.status).toBe("active");
    expect(clerk.mintedAgainst(first.sessionId!)).toBe(1); // only the initialize's own
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([next.sessionId]);
  });
});

describe("a refused session says which budget refused (mcp_session_refused)", () => {
  async function expectRefused(
    t: T,
    key: Key,
    budget: string,
    retryAfterSeconds?: number,
    method: "initialize" | "tools/call" = "initialize",
  ) {
    const res = method === "initialize" ? await send(t, key, method, INIT) : await callTool(t, key);
    expect(res.status).toBe(429);
    const line = logged("mcp_session_refused");
    expect(line).toEqual([
      {
        msg: "mcp_session_refused",
        budget,
        retryAfterSeconds: retryAfterSeconds ?? Number(res.retryAfter),
        method,
        via: "key",
        subject: key.subject,
        credentialId: key.id,
      },
    ]);
    expect(res.retryAfter).toBe(String(line[0].retryAfterSeconds));
  }

  test("the user's own six a minute: mcpSessions", async () => {
    fakeClerk();
    const t = newT();
    for (let i = 0; i < 6; i += 1) await t.run((ctx) => takeMcpSession(ctx as never, ALICE));
    await expectRefused(t, KEYS.alice, "mcpSessions");
  });

  test("a refused tools/call is logged once too", async () => {
    fakeClerk();
    const t = newT();
    for (let i = 0; i < 6; i += 1) await t.run((ctx) => takeMcpSession(ctx as never, ALICE));
    await expectRefused(t, KEYS.alice, "mcpSessions", undefined, "tools/call");
  });

  test("the MCP-wide two per 10 s: mcpSignIn", async () => {
    const clerk = fakeClerk();
    const t = newT();
    await send(t, KEYS.alice, "initialize", INIT);
    await send(t, KEYS.bob, "initialize", INIT);
    lines = [];
    await expectRefused(t, KEYS.carol, "mcpSignIn");
    expect(clerk.signIns()).toBe(2);
    // Carol's claim stays held for the wait, with no session.
    const carols = (await rows(t)).find((r) => r.userId === CAROL);
    expect(carols).toMatchObject({ heldAfterRefusal: true });
    expect(carols?.sessionId).toBeUndefined();
  });

  test("the deployment's shared sign-in bucket: clerkSignIn", async () => {
    const clerk = fakeClerk();
    const t = newT();
    for (let i = 0; i < 4; i += 1) await t.run((ctx) => takeClerkSignIn(ctx as never));
    await expectRefused(t, KEYS.alice, "clerkSignIn");
    expect(clerk.signIns()).toBe(0);
    const [held] = await rows(t);
    expect(held).toMatchObject({ userId: ALICE, heldAfterRefusal: true });
    expect(held.creatingUntil).toBeGreaterThan(T0);
    expect(held.creatingUntil).toBeLessThanOrEqual(T0 + 10_000);
  });

  test.each([
    ["with its Retry-After", "7", 7],
    ["with no Retry-After, Clerk's 10 s window", undefined, 10],
  ])("Clerk's 429 on the read of the stored session, %s: nothing is created and the row stays", async (_n, header, wait) => {
    const clerk = fakeClerk();
    const t = newT();
    const first = await send(t, KEYS.alice, "initialize", INIT);
    lines = [];
    clerk.override.read = () => busy(header);
    await expectRefused(t, KEYS.alice, "clerk", wait);
    expect(clerk.signIns()).toBe(1);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([first.sessionId]);
  });

  test("Clerk's 429 on the create: one sign-in, no session, and the claim held for the wait", async () => {
    const clerk = fakeClerk();
    const t = newT();
    clerk.override.signIn = () => busy();
    await expectRefused(t, KEYS.alice, "clerk", 10);
    expect(clerk.signIns()).toBe(1);
    expect(clerk.sessions.size).toBe(0);
    const held = await rows(t);
    expect(held).toMatchObject([{ userId: ALICE, creatingUntil: T0 + 10_000, heldAfterRefusal: true }]);
    expect(held[0].sessionId).toBeUndefined();
  });

  test("Clerk's 429 on the mint of a stored session: nothing is created and the row stays", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const first = await send(t, KEYS.alice, "initialize", INIT);
    lines = [];
    clerk.override.mint = () => busy("4");
    await expectRefused(t, KEYS.alice, "clerk", 4);
    expect(clerk.signIns()).toBe(1);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([first.sessionId]);
  });

  test("Clerk's 429 on the mint of a session just created keeps it, and the next call reuses it", async () => {
    const clerk = fakeClerk();
    clerk.override.mint = () => busy("4");
    const t = newT();
    const { open } = opener(t);

    expect(await open()).toEqual({ ok: false, refused: { budget: "clerk", retryAfterSeconds: 4 } });
    const [kept] = await rows(t);
    expect(kept.sessionId).toBeDefined();

    clerk.override.mint = undefined;
    expect(await open()).toMatchObject({ ok: true, from: "stored", sessionId: kept.sessionId });
    expect(clerk.signIns()).toBe(1);
  });
});

describe("a stored session is checked before it is used", () => {
  const STALE = "sess_2staleAAAAAAAAAAAAAAAAAAAAA";

  test.each([
    ["has ended", { user_id: ALICE, status: "ended" }],
    ["belongs to someone else", { user_id: BOB, status: "active" }],
    ["Clerk no longer knows", undefined],
  ])("one that %s is replaced and never minted against", async (_name, found) => {
    const clerk = fakeClerk();
    if (found) clerk.sessions.set(STALE, { ...found });
    const t = newT();
    await seedStored(t, ALICE, STALE);

    const session = await opener(t).open();

    expect(session).toMatchObject({ ok: true, from: "created" });
    expect(clerk.mintedAgainst(STALE)).toBe(0);
    expect(clerk.revoked()).toEqual([]);
    expect(clerk.readsOf(STALE)).toBe(1); // no revoke is attempted for one that is already gone
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([idOf(session)]);
  });

  test.each([401, 403, 404])("one Clerk refuses to mint for (%i) is forgotten, revoked and replaced", async (status) => {
    const clerk = fakeClerk();
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => (id === STALE ? clerk.reply(status, {}) : undefined);
    const t = newT();
    await seedStored(t, ALICE, STALE);

    const session = await opener(t).open();

    expect(session).toMatchObject({ ok: true, from: "created" });
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([idOf(session)]);
    expect(clerk.revoked()).toEqual([STALE]);
  });

  test("a revoke that fails is logged without ids and the request still gets a new session", async () => {
    const clerk = fakeClerk();
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => (id === STALE ? clerk.reply(404, {}) : undefined);
    clerk.override.revoke = () => clerk.reply(500, {});
    const t = newT();
    await seedStored(t, ALICE, STALE);

    expect(await opener(t).open()).toMatchObject({ ok: true, from: "created" });

    expect(logged("mcp_session_failed")).toContainEqual({ msg: "mcp_session_failed", stage: "revoke", status: 500 });
    expect(lines.join("\n")).not.toContain("sess_");
  });

  test("the revoke is owner-checked: one that is no longer the user's is left alone", async () => {
    const clerk = fakeClerk();
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => {
      if (id !== STALE) return undefined;
      clerk.sessions.set(STALE, { user_id: BOB, status: "active" });
      return clerk.reply(403, {});
    };
    const t = newT();
    await seedStored(t, ALICE, STALE);

    expect(await opener(t).open()).toMatchObject({ ok: true, from: "created" });

    expect(clerk.revoked()).toEqual([]);
  });

  test.each([408, 500])("a mint that only failed to answer (%i) keeps the stored session and creates nothing", async (status) => {
    const clerk = fakeClerk();
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = () => clerk.reply(status, {});
    const t = newT();
    await seedStored(t, ALICE, STALE);
    const { open, taken } = opener(t);

    expect(await open()).toEqual({ ok: false });

    expect(taken).toEqual([]);
    expect(clerk.signIns()).toBe(0);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([STALE]);
  });

  test("a read that only failed to answer keeps the stored session and creates nothing", async () => {
    const clerk = fakeClerk();
    clerk.override.read = () => clerk.reply(503, {});
    const t = newT();
    await seedStored(t, ALICE, STALE);

    expect(await opener(t).open()).toEqual({ ok: false });

    expect(clerk.signIns()).toBe(0);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([STALE]);
  });

  test("an echoed id the user owns is used but never stored: the sweep must not end their browser session", async () => {
    const clerk = fakeClerk();
    const browser = "sess_2browserAAAAAAAAAAAAAAAAAAA";
    clerk.sessions.set(browser, { user_id: ALICE, status: "active" });
    const t = newT();

    const session = await opener(t).open(ALICE, { echoed: browser });

    expect(session).toMatchObject({ ok: true, from: "echoed", sessionId: browser });
    expect(await rows(t)).toEqual([]);
  });

  const BROWSER = "sess_2browserAAAAAAAAAAAAAAAAAAA";

  test.each([401, 403, 404])("an echoed id Clerk refuses to mint for (%i) falls back to the stored session and is left alone", async (status) => {
    const clerk = fakeClerk();
    clerk.sessions.set(BROWSER, { user_id: ALICE, status: "active" });
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => (id === BROWSER ? clerk.reply(status, {}) : undefined);
    const t = newT();
    await seedStored(t, ALICE, STALE);

    const session = await opener(t).open(ALICE, { echoed: BROWSER });

    expect(session).toMatchObject({ ok: true, from: "stored", sessionId: STALE });
    expect(clerk.revoked()).toEqual([]);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([STALE]);
  });

  test("with nothing stored, a refused echoed id is replaced by a new session and never revoked", async () => {
    const clerk = fakeClerk();
    clerk.sessions.set(BROWSER, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => (id === BROWSER ? clerk.reply(403, {}) : undefined);
    const t = newT();

    const session = await opener(t).open(ALICE, { echoed: BROWSER });

    expect(session).toMatchObject({ ok: true, from: "created" });
    expect(clerk.revoked()).toEqual([]);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([idOf(session)]);
  });

  test("a refused echoed id that is also the stored one is tried once more there, then forgotten and replaced", async () => {
    const clerk = fakeClerk();
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    clerk.override.mint = (id) => (id === STALE ? clerk.reply(404, {}) : undefined);
    const t = newT();
    await seedStored(t, ALICE, STALE);

    const session = await opener(t).open(ALICE, { echoed: STALE });

    expect(session).toMatchObject({ ok: true, from: "created" });
    expect(clerk.mintedAgainst(STALE)).toBe(2);
    expect(clerk.revoked()).toEqual([STALE]);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([idOf(session)]);
  });

  test.each([
    [408, { ok: false }],
    [429, { ok: false, refused: { budget: "clerk", retryAfterSeconds: 10 } }],
    [500, { ok: false }],
  ])("an echoed id's mint that only failed to answer (%i) does not fall back", async (status, answer) => {
    const clerk = fakeClerk();
    clerk.sessions.set(BROWSER, { user_id: ALICE, status: "active" });
    clerk.override.mint = () => clerk.reply(status, {});
    const t = newT();

    expect(await opener(t).open(ALICE, { echoed: BROWSER })).toEqual(answer);

    expect(clerk.signIns()).toBe(0);
    expect(await rows(t)).toEqual([]);
  });

  test.each([
    [429, { ok: false, refused: { budget: "clerk", retryAfterSeconds: 10 } }],
    [500, { ok: false }],
  ])("an echoed id whose owner read answers %i makes no session", async (status, answer) => {
    const clerk = fakeClerk();
    clerk.override.read = () => clerk.reply(status, {});
    const t = newT();

    expect(await opener(t).open(ALICE, { echoed: BROWSER })).toEqual(answer);

    expect(clerk.signIns()).toBe(0);
    expect(await rows(t)).toEqual([]);
  });

  test("a stale stored session that cannot be forgotten ends the request with no sign-in", async () => {
    const clerk = fakeClerk();
    const t = newT();
    await seedStored(t, ALICE, STALE);
    const { open, store, taken } = opener(t);
    const forget = vi.fn(async () => Promise.reject(new Error("store down")));

    expect(await open(ALICE, { store: { ...store, forget } })).toEqual({ ok: false });

    expect(forget).toHaveBeenCalledTimes(1);
    expect(taken).toEqual([]);
    expect(clerk.signIns()).toBe(0);
  });

  test("an echoed id that is someone else's falls back to the user's stored session", async () => {
    const clerk = fakeClerk();
    const bobs = "sess_2bobsAAAAAAAAAAAAAAAAAAAAAA";
    clerk.sessions.set(bobs, { user_id: BOB, status: "active" });
    clerk.sessions.set(STALE, { user_id: ALICE, status: "active" });
    const t = newT();
    await seedStored(t, ALICE, STALE);

    const session = await opener(t).open(ALICE, { echoed: bobs });

    expect(session).toMatchObject({ ok: true, from: "stored", sessionId: STALE });
    expect(clerk.mintedAgainst(bobs)).toBe(0);
  });
});

describe("one creator at a time", () => {
  /** Holds the first sign-in until the other request is found waiting, and that one until the store is done. */
  function holdCreator(clerk: ReturnType<typeof fakeClerk>, store: McpSessionStore, until: "store" | "release") {
    const waiting = deferred();
    const done = deferred();
    let first = true;
    clerk.override.signIn = async () => {
      if (first) {
        first = false;
        await waiting.promise;
      }
      return undefined;
    };
    const held: McpSessionStore = {
      ...store,
      [until]: async (...args: [string, never, never]) => {
        const answer = await (store[until] as (...a: unknown[]) => Promise<unknown>)(...args);
        done.resolve();
        return answer;
      },
    };
    const sleep = async () => {
      waiting.resolve();
      await done.promise;
    };
    return { store: held, sleep };
  }

  test("two first requests at once: one sign-in, one token, the same session for both", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open, store, taken } = opener(t);
    const held = holdCreator(clerk, store, "store");

    const [a, b] = await Promise.all([open(ALICE, held), open(ALICE, held)]);

    expect(clerk.signIns()).toBe(1);
    expect(taken).toEqual([true]);
    expect(idOf(a)).toBeDefined();
    expect(idOf(b)).toBe(idOf(a));
    expect([a, b].map((s) => s.ok && s.from).sort()).toEqual(["created", "stored"]);
  });

  test("a creator Clerk answers 429: the waiter does not sign in too, and is told the same wait", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open, store, taken } = opener(t);
    const held = holdCreator(clerk, store, "release");
    const hold = clerk.override.signIn!;
    clerk.override.signIn = async (id) => {
      await hold(id);
      return busy("6");
    };

    const answers = await Promise.all([open(ALICE, held), open(ALICE, held)]);

    expect(answers).toHaveLength(2);
    expect(answers).toContainEqual({ ok: false, refused: { budget: "clerk", retryAfterSeconds: 6 } });
    expect(answers).toContainEqual({ ok: false, refused: { budget: "creating", retryAfterSeconds: 6 } });
    expect(taken).toEqual([true]);
    expect(clerk.signIns()).toBe(1);
  });

  test("a hold that outlasts the 5 s poll is refused with no sleep, saying what is left, and spends nothing", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open, taken } = opener(t);
    clerk.override.signIn = () => busy("30");
    await open();
    vi.setSystemTime(T0 + 3_000);
    const slept: number[] = [];

    expect(await open(ALICE, { sleep: async (ms) => void slept.push(ms) })).toEqual({
      ok: false,
      refused: { budget: "creating", retryAfterSeconds: 27 },
    });

    expect(slept).toEqual([]);
    expect(taken).toEqual([true]);
    expect(clerk.signIns()).toBe(1);
  });

  test("a hold under 5 s is waited out, and the waiting request claims it", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open } = opener(t);
    clerk.override.signIn = () => busy("2");
    await open();
    clerk.override.signIn = undefined;

    const slept: number[] = [];

    const session = await open(ALICE, {
      sleep: async (ms) => {
        slept.push(ms);
        vi.setSystemTime(Date.now() + ms);
      },
    });

    expect(slept).toEqual(Array(8).fill(250));
    expect(session).toMatchObject({ ok: true, from: "created" });
    expect(Date.now()).toBe(T0 + 2_000);
    expect(clerk.signIns()).toBe(2);
  });

  test("a wait over a minute holds the claim for a minute only", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open } = opener(t);
    clerk.override.signIn = () => busy("300");

    expect(await open()).toEqual({ ok: false, refused: { budget: "clerk", retryAfterSeconds: 300 } });

    expect(await rows(t)).toMatchObject([{ creatingUntil: T0 + 60_000 }]);
  });

  test("a refusal of one of our budgets holds the claim for that budget's wait", async () => {
    fakeClerk();
    const t = newT();
    for (let i = 0; i < 6; i += 1) await t.run((ctx) => takeMcpSession(ctx as never, ALICE));

    const session = await opener(t).open();

    expect(session).toMatchObject({ ok: false, refused: { budget: "mcpSessions" } });
    const wait = session.ok ? 0 : (session.refused?.retryAfterSeconds ?? 0);
    expect(wait).toBeGreaterThan(0);
    expect(await rows(t)).toMatchObject([{ creatingUntil: T0 + wait * 1000, heldAfterRefusal: true }]);
  });

  test("a limiter that cannot answer gives the claim back at once", async () => {
    fakeClerk();
    const t = newT();

    const session = await openSession(CONFIG, ALICE, undefined, {
      store: storeOf(t),
      takeSession: async () => Promise.reject(new Error("limiter down")),
    });

    expect(session).toEqual({ ok: false });
    expect(await rows(t)).toEqual([]);
  });

  test("a claim that stays held is waited on for 5 s, then refused as creating, spending nothing", async () => {
    const clerk = fakeClerk();
    const t = newT();
    await t.mutation(internal.mcpSessions.claim, { userId: ALICE });
    const { open, taken } = opener(t);
    const slept: number[] = [];

    const session = await open(ALICE, { sleep: async (ms) => void slept.push(ms) });

    expect(session).toEqual({ ok: false, refused: { budget: "creating", retryAfterSeconds: 5 } });
    expect(slept).toEqual(Array(20).fill(250));
    expect(taken).toEqual([]);
    expect(clerk.signIns()).toBe(0);
  });

  test("a creator that died holds the row only until its claim runs out", async () => {
    const clerk = fakeClerk();
    const t = newT();
    await t.mutation(internal.mcpSessions.claim, { userId: ALICE });
    vi.setSystemTime(T0 + 60_000);

    expect(await opener(t).open()).toMatchObject({ ok: true, from: "created" });
    expect(clerk.signIns()).toBe(1);
  });

  test("a creator that outlived its claim revokes its own session and uses the other's", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open } = opener(t);
    let winner: McpSession | undefined;
    let slowTurn = true;
    clerk.override.signIn = async () => {
      if (!slowTurn) return undefined;
      slowTurn = false;
      vi.setSystemTime(T0 + 61_000);
      winner = await open();
      return undefined;
    };

    const slow = await open();

    expect(winner).toMatchObject({ ok: true, from: "created" });
    expect(slow).toMatchObject({ ok: true, from: "stored", sessionId: idOf(winner!) });
    expect(clerk.revoked()).toHaveLength(1);
    expect(clerk.revoked()).not.toContain(idOf(winner!));
    expect(clerk.mintedAgainst(clerk.revoked()[0])).toBe(0);
    expect((await rows(t)).map((r) => r.sessionId)).toEqual([idOf(winner!)]);
  });

  test("a create that fails gives the claim back, so the next request creates at once", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open } = opener(t);
    clerk.override.signIn = () => clerk.reply(500, {});
    expect(await open()).toEqual({ ok: false });
    expect(await rows(t)).toEqual([]);

    clerk.override.signIn = undefined;
    expect(await open()).toMatchObject({ ok: true, from: "created" });
  });

  test("a store that cannot be read means no token is taken and no session is made", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open, store, taken } = opener(t);

    const session = await open(ALICE, {
      store: { ...store, claim: async () => Promise.reject(new Error("store down")) },
    });

    expect(session).toEqual({ ok: false });
    expect(taken).toEqual([]);
    expect(clerk.calls).toEqual([]);
  });

  test("a store that never takes the session stops after three, each one revoked", async () => {
    const clerk = fakeClerk();
    const t = newT();

    // No `takeSession`: the MCP-wide two per 10 s would refuse the third.
    const session = await openSession(CONFIG, ALICE, undefined, {
      store: { ...storeOf(t), store: async () => false },
    });

    expect(session).toEqual({ ok: false });
    expect(clerk.signIns()).toBe(3);
    expect(clerk.revoked()).toHaveLength(3);
    expect(logged("mcp_session_failed")).toEqual([{ msg: "mcp_session_failed", stage: "session_raced" }]);
    expect(await rows(t)).toEqual([]);
  });

  test("a failed create whose claim cannot be given back still answers, and says so", async () => {
    const clerk = fakeClerk();
    clerk.override.signIn = () => clerk.reply(500, {});
    const t = newT();

    const session = await openSession(CONFIG, ALICE, undefined, {
      store: { ...storeOf(t), release: async () => Promise.reject(new Error("store down")) },
    });

    expect(session).toEqual({ ok: false });
    expect(logged("mcp_session_failed")).toContainEqual({ msg: "mcp_session_failed", stage: "session_release" });
  });

  test("a session that cannot be stored is revoked and the claim given back", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const { open, store } = opener(t);

    const session = await open(ALICE, {
      store: { ...store, store: async () => Promise.reject(new Error("store down")) },
    });

    expect(session).toEqual({ ok: false });
    expect(clerk.revoked()).toEqual([...clerk.sessions.keys()]);
    expect(clerk.revoked()).toHaveLength(1);
    expect(await rows(t)).toEqual([]);
  });
});

describe("what the session log lines carry", () => {
  test("no session id, JWT, ticket or secret, through create, reuse, replacement, sweep and refusals", async () => {
    const clerk = fakeClerk();
    const t = newT();
    const first = await send(t, KEYS.alice, "initialize", INIT);
    await callTool(t, KEYS.alice);
    clerk.sessions.get(first.sessionId!)!.status = "ended";
    await callTool(t, KEYS.alice);
    await callTool(t, KEYS.alice, "sets_to_build", {}, first.sessionId!);
    clerk.override.mint = () => busy("3");
    await send(t, KEYS.alice, "initialize", INIT);
    clerk.override.mint = () => clerk.reply(404, {});
    await send(t, KEYS.alice, "initialize", INIT);
    clerk.override.mint = undefined;

    // The sweep, over two users' idle stored sessions: Alice's revoke succeeds, Bob's throws out of
    // `revokeSession` into the sweep's own catch.
    const aliceIdle = "sess_2idleAliceAAAAAAAAAAAAAAA";
    const bobIdle = "sess_2idleBobBBBBBBBBBBBBBBBBB";
    clerk.sessions.set(aliceIdle, { user_id: ALICE, status: "active" });
    clerk.sessions.set(bobIdle, { user_id: BOB, status: "active" });
    vi.setSystemTime(T0 + 60_000); // the refused create's hold has lapsed
    await seedStored(t, ALICE, aliceIdle);
    vi.setSystemTime(T0 + 61_000);
    await seedStored(t, BOB, bobIdle);
    const revokeAsked: string[] = [];
    clerk.override.revoke = (id) => {
      revokeAsked.push(id);
      if (id !== bobIdle) return undefined;
      // An answer whose status cannot be read, with an error that names the user and the session.
      return {
        get status(): number {
          throw new Error(`${BOB} ${bobIdle}`);
        },
      } as unknown as Response;
    };
    vi.setSystemTime(T0 + 25 * 60 * 60 * 1000);
    const beforeSweep = lines.length;
    await t.action(internal.mcpSessions.sweep, {});

    expect(revokeAsked).toEqual([aliceIdle, bobIdle]);
    expect(clerk.sessions.get(aliceIdle)?.status).toBe("revoked");
    // A revoke that succeeds logs nothing; the one that threw logs its stage and no id.
    expect(lines.slice(beforeSweep)).toEqual([JSON.stringify({ msg: "mcp_session_failed", stage: "sweep_row" })]);

    // The flow did log what it should.
    expect(logged("mcp_session_opened").length).toBeGreaterThan(1);
    expect(logged("mcp_session_refused").length).toBeGreaterThan(0);
    expect(logged("mcp_session_failed").length).toBeGreaterThan(0);
    const all = lines.join("\n");
    for (const secret of ["sess_", JWT_PREFIX, "do-not-log", TICKET_PREFIX, SECRET_KEY, KEYS.alice.key]) {
      expect(all).not.toContain(secret);
    }
  });
});
