/**
 * The MCP server (NEO-928): JSON-RPC shapes, scope filtering, the Clerk session
 * behind a call, and the promise that a minted JWT never leaves the process.
 *
 * `handleMcpPost` is called directly with a fake loopback Convex client (the real
 * one would need a live deployment); Clerk is a `fetch` stub, as in
 * machineAuth.test.ts. The route table itself (GET/DELETE 405, the well-known
 * routes, POST wiring) is driven through `t.fetch` so a route that was never
 * registered fails here.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "../schema";
import { MCP_GUIDE } from "./guide";
import { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { handleMcpPost, type McpDeps } from "./server";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const FAPI_URL = "https://clerk.neonbinder.test";
const RESOURCE = "https://mcp.neonbinder.test/mcp";
const METADATA = "https://mcp.neonbinder.test/.well-known/oauth-protected-resource/mcp";
const SUBJECT = "user_2xhFjEI5X2qWRvtV13BzSj8H6Dk";
const OTHER_SUBJECT = "user_9zzZZZI5X2qWRvtV13BzSj8H6Dk";
const KEY = "ak_live_5d41402abc4b2a76b9719d911017c592";
const KEY_ID = "ak_3beecc9c60adb5f9b850e91a8ee1e992";
const OWN_SESSION = "sess_2ownedbythecaller00000000000";
const OTHER_SESSION = "sess_2belongstosomeoneelse000000";
const CREATED_SESSION = "sess_2freshlycreatedbyclerk00000";
const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzIifQ.signature-do-not-log";
const TICKET = "sit_one_time_ticket_secret_do_not_log";
const OAUTH_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzIifQ.c2lnbmF0dXJl";
const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "test", version: "1" },
};

const SETS_RESULT = {
  sets: [{ setId: "k1", label: "2026 Topps Series 1", sportLabel: "Baseball" }],
  total: 1,
  capped: false,
  truncated: false,
  sports: [{ sportId: "s1", label: "Baseball" }],
};

type ClerkOpts = {
  verify?: { status: number; body?: unknown };
  sessions?: Record<string, { user_id: string; status: string }>;
  mint?: { status: number; body?: unknown };
};

function stubClerk(opts: ClerkOpts = {}) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status });
    if (url.includes("/api_keys/verify")) {
      return opts.verify
        ? reply(opts.verify.status, opts.verify.body ?? {})
        : reply(200, {
            id: KEY_ID,
            subject: SUBJECT,
            revoked: false,
            expired: false,
            scopes: [],
          });
    }
    if (url.includes("/sign_in_tokens")) return reply(200, { token: TICKET });
    if (url.includes("/client/sign_ins")) {
      return reply(200, { response: { created_session_id: CREATED_SESSION } });
    }
    if (url.includes("/tokens/")) {
      return opts.mint
        ? reply(opts.mint.status, opts.mint.body ?? {})
        : reply(200, { jwt: JWT });
    }
    if (method === "GET" && url.includes("/sessions/")) {
      const id = url.split("/sessions/")[1];
      const found = opts.sessions?.[id];
      return found ? reply(200, { id, ...found }) : reply(404, {});
    }
    throw new Error(`unexpected upstream call: ${method} ${url}`);
  });
  return calls;
}

function fakeDeps(
  impl: () => Promise<unknown> = async () => SETS_RESULT,
): McpDeps & { clients: string[]; query: ReturnType<typeof vi.fn> } {
  const clients: string[] = [];
  const query = vi.fn(impl);
  return {
    clients,
    query,
    makeConvexClient: (jwt: string) => {
      clients.push(jwt);
      return { query } as unknown as ReturnType<McpDeps["makeConvexClient"]>;
    },
  };
}

function rpc(method: string, params?: unknown, id: number | null = 1) {
  return { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}), ...(id !== null ? { id } : {}) };
}

function post(
  body: unknown,
  opts: { token?: string | null; headers?: Record<string, string>; raw?: string } = {},
): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(opts.token === null ? {} : { authorization: `Bearer ${opts.token ?? KEY}` }),
    ...opts.headers,
  };
  return new Request("https://mcp.neonbinder.test/mcp", {
    method: "POST",
    headers,
    body: opts.raw ?? JSON.stringify(body),
  });
}

async function call(
  body: unknown,
  opts: Parameters<typeof post>[1] = {},
  deps: McpDeps = fakeDeps(),
) {
  const res = await handleMcpPost(post(body, opts), deps);
  const text = await res.text();
  return { res, text, json: text ? (JSON.parse(text) as Record<string, any>) : null };
}

function captureLogs() {
  const lines: string[] = [];
  const collect = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  const spies = (["log", "warn", "error", "info", "debug"] as const).map((c) =>
    vi.spyOn(console, c).mockImplementation(collect),
  );
  return { lines, restore: () => spies.forEach((s) => s.mockRestore()) };
}

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
  process.env.CLERK_FRONTEND_API_URL = FAPI_URL;
  process.env.MCP_RESOURCE_URL = RESOURCE;
  process.env.CLERK_JWT_KEY = "-----BEGIN PUBLIC KEY-----\nexample\n-----END PUBLIC KEY-----";
});

afterEach(() => {
  delete process.env.CLERK_JWT_KEY;
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.MCP_RESOURCE_URL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("JSON-RPC over POST /mcp", () => {
  test("initialize negotiates the protocol version and carries the guide as instructions", async () => {
    stubClerk();
    const { res, json } = await call(
      rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(json).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        serverInfo: { name: "neonbinder" },
        instructions: MCP_GUIDE,
      },
    });
    expect(json?.result.capabilities.tools).toBeDefined();
  });

  test("initialize opens the caller's session and returns Mcp-Session-Id", async () => {
    const calls = stubClerk();
    const { res, json } = await call(rpc("initialize", INIT));
    expect(res.status).toBe(200);
    expect(json?.result.serverInfo.name).toBe("neonbinder");
    expect(res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
    expect(calls.some((c) => c.includes("/sign_in_tokens"))).toBe(true);
  });

  test("initialize that cannot open a session still answers, with no header", async () => {
    stubClerk({ mint: { status: 500, body: {} } });
    const { res, json } = await call(rpc("initialize", INIT));
    expect(res.status).toBe(200);
    expect(json?.result.serverInfo.name).toBe("neonbinder");
    expect(res.headers.get("mcp-session-id")).toBeNull();
  });

  test("the next call echoes the id from initialize and reuses it: no second session is created", async () => {
    const calls = stubClerk({
      sessions: { [CREATED_SESSION]: { user_id: SUBJECT, status: "active" } },
    });
    const init = await call(rpc("initialize", INIT));
    const id = init.res.headers.get("mcp-session-id");
    expect(id).toBe(CREATED_SESSION);
    const ticketsAfterInit = calls.filter((c) => c.includes("/sign_in_tokens")).length;
    const next = await call(rpc("tools/call", { name: "sets_to_build", arguments: {} }), {
      headers: { "mcp-session-id": id! },
    });
    expect(next.json?.result.isError).toBeUndefined();
    expect(calls.filter((c) => c.includes("/sign_in_tokens"))).toHaveLength(ticketsAfterInit);
    expect(next.res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
  });

  test("the tool-call log line says whether the session was reused", async () => {
    stubClerk({ sessions: { [OWN_SESSION]: { user_id: SUBJECT, status: "active" } } });
    const logs = captureLogs();
    try {
      await call(rpc("tools/call", { name: "sets_to_build", arguments: {} }), {
        headers: { "mcp-session-id": OWN_SESSION },
      });
      await call(rpc("tools/call", { name: "sets_to_build", arguments: {} }));
    } finally {
      logs.restore();
    }
    const lines = logs.lines.filter((l) => l.includes("mcp_tool_call")).map((l) => JSON.parse(l));
    expect(lines.map((l) => l.reusedSession)).toEqual([true, false]);
  });

  test("an echoed id that stopped being active or owned is re-checked on initialize too", async () => {
    const calls = stubClerk({
      sessions: { [OTHER_SESSION]: { user_id: OTHER_SUBJECT, status: "active" } },
    });
    const { res } = await call(rpc("initialize", INIT), {
      headers: { "mcp-session-id": OTHER_SESSION },
    });
    expect(calls.some((c) => c.includes(`/sessions/${OTHER_SESSION}/tokens`))).toBe(false);
    expect(res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
  });

  test("an unknown protocol version is answered with one the server supports", async () => {
    stubClerk();
    const { json } = await call(
      rpc("initialize", {
        protocolVersion: "1999-01-01",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      }),
    );
    expect(json?.result.protocolVersion).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(json?.result.protocolVersion).not.toBe("1999-01-01");
  });

  test("ping answers an empty result", async () => {
    stubClerk();
    const { res, json } = await call(rpc("ping"));
    expect(res.status).toBe(200);
    expect(json).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  test("a notification is accepted with 202 and no body", async () => {
    stubClerk();
    const { res, text } = await call(rpc("notifications/initialized", undefined, null));
    expect(res.status).toBe(202);
    expect(text).toBe("");
  });

  test("a batch array is refused", async () => {
    stubClerk();
    const { res, json } = await call([rpc("ping", undefined, 1), rpc("ping", undefined, 2)]);
    expect(res.status).toBe(400);
    expect(json?.error.code).toBe(-32600);
  });

  test("malformed JSON is a parse error, an oversize body is refused", async () => {
    stubClerk();
    const bad = await call(null, { raw: "{not json" });
    expect(bad.res.status).toBe(400);
    expect(bad.json?.error.code).toBe(-32700);

    const big = await call(null, { raw: JSON.stringify({ pad: "x".repeat(70_000) }) });
    expect(big.res.status).toBe(413);
  });

  test("an unsupported MCP-Protocol-Version header is refused", async () => {
    stubClerk();
    const { res } = await call(rpc("ping"), { headers: { "mcp-protocol-version": "1999-01-01" } });
    expect(res.status).toBe(400);
  });

  test("responses are JSON, never an event stream, and never cached", async () => {
    stubClerk();
    const { res } = await call(rpc("tools/list"));
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("content-type")).not.toContain("event-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("tools/list is the registry filtered by scope", () => {
  test("an unscoped key lists both tools, with hints and schemas", async () => {
    stubClerk();
    const { json } = await call(rpc("tools/list"));
    const tools = json?.result.tools as Array<Record<string, any>>;
    expect(tools.map((t) => t.name).sort()).toEqual(["guide", "sets_to_build"]);
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
    }
    expect(tools.find((t) => t.name === "sets_to_build")?.outputSchema).toBeDefined();
  });

  test("a sets:read key lists both reads", async () => {
    stubClerk({
      verify: { status: 200, body: { id: KEY_ID, subject: SUBJECT, revoked: false, expired: false, scopes: ["sets:read"] } },
    });
    const { json } = await call(rpc("tools/list"));
    expect(json?.result.tools).toHaveLength(2);
  });

  test("a sets:build-only key lists none of the read tools", async () => {
    stubClerk({
      verify: { status: 200, body: { id: KEY_ID, subject: SUBJECT, revoked: false, expired: false, scopes: ["sets:build"] } },
    });
    const { res, json } = await call(rpc("tools/list"));
    expect(res.status).toBe(200);
    expect(json?.result.tools).toEqual([]);
  });

  test("calling a tool outside the caller's scopes is a 403 insufficient_scope", async () => {
    stubClerk({
      verify: { status: 200, body: { id: KEY_ID, subject: SUBJECT, revoked: false, expired: false, scopes: ["sets:build"] } },
    });
    const deps = fakeDeps();
    const { res } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      {},
      deps,
    );
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer error="insufficient_scope", scope="sets:read", resource_metadata="${METADATA}"`,
    );
    expect(deps.clients).toHaveLength(0);
  });

  test("a credential with none of this server's scopes is refused outright", async () => {
    stubClerk({
      verify: { status: 200, body: { id: KEY_ID, subject: SUBJECT, revoked: false, expired: false, scopes: ["read:users"] } },
    });
    const { res } = await call(rpc("ping"));
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });
});

describe("authentication answers", () => {
  test("a missing or bad credential is the same 401 with the metadata pointer", async () => {
    stubClerk({ verify: { status: 404, body: {} } });
    const bad = await call(rpc("ping"));
    const missing = await call(rpc("ping"), { token: null });
    for (const out of [bad, missing]) {
      expect(out.res.status).toBe(401);
      expect(out.res.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="${METADATA}"`,
      );
    }
    expect(bad.text).toBe(missing.text);
  });

  test("an OAuth JWT with no CLERK_JWT_KEY is 503, and Clerk is never called", async () => {
    const calls = stubClerk();
    delete process.env.CLERK_JWT_KEY;
    const { res } = await call(rpc("ping"), { token: OAUTH_JWT });
    expect(res.status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  test("Clerk being down is 502, an unconfigured deployment is 503", async () => {
    stubClerk({ verify: { status: 500, body: {} } });
    expect((await call(rpc("ping"))).res.status).toBe(502);
    delete process.env.MCP_RESOURCE_URL;
    const calls = stubClerk();
    expect((await call(rpc("ping"))).res.status).toBe(503);
    expect(calls).toHaveLength(0);
  });
});

describe("tools/call", () => {
  test("guide returns the guide and needs no Convex session at all", async () => {
    const calls = stubClerk();
    const deps = fakeDeps();
    const { json } = await call(rpc("tools/call", { name: "guide", arguments: {} }), {}, deps);
    expect(json?.result.content[0].text).toBe(MCP_GUIDE);
    expect(deps.clients).toHaveLength(0);
    // Only the key was verified: no session, no ticket, no JWT minted.
    expect(calls).toEqual(["POST https://api.clerk.com/v1/api_keys/verify"]);
  });

  test("sets_to_build opens the caller's own session and calls the public function with its JWT", async () => {
    const calls = stubClerk();
    const deps = fakeDeps();
    const { res, json } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: { sportId: "s1" } }),
      {},
      deps,
    );
    expect(json?.result.isError).toBeUndefined();
    expect(json?.result.structuredContent).toEqual(SETS_RESULT);
    expect(deps.clients).toEqual([JWT]);
    expect(deps.query).toHaveBeenCalledTimes(1);
    expect(deps.query.mock.calls[0][1]).toEqual({ sportId: "s1" });
    expect(calls.map((c) => c.replace(/^(\w+) https:\/\/[^/]+/, "$1 ")).sort()).toEqual(
      [
        "POST /v1/api_keys/verify",
        "POST /v1/sign_in_tokens",
        "POST /v1/client/sign_ins?_is_native=1",
        `POST /v1/sessions/${CREATED_SESSION}/tokens/convex`,
      ].sort(),
    );
    // The Clerk session id is handed back for the next call to echo.
    expect(res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
  });

  test("an echoed session the caller owns is reused: no ticket is created", async () => {
    const calls = stubClerk({
      sessions: { [OWN_SESSION]: { user_id: SUBJECT, status: "active" } },
    });
    const deps = fakeDeps();
    const { res } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      { headers: { "mcp-session-id": OWN_SESSION } },
      deps,
    );
    expect(calls.some((c) => c.includes("/sign_in_tokens"))).toBe(false);
    expect(calls).toContain(`POST https://api.clerk.com/v1/sessions/${OWN_SESSION}/tokens/convex`);
    expect(res.headers.get("mcp-session-id")).toBe(OWN_SESSION);
    expect(deps.clients).toEqual([JWT]);
  });

  test("an echoed session someone else owns is ignored: a new session is created, never minted against", async () => {
    const calls = stubClerk({
      sessions: { [OTHER_SESSION]: { user_id: OTHER_SUBJECT, status: "active" } },
    });
    const deps = fakeDeps();
    const { res } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      { headers: { "mcp-session-id": OTHER_SESSION } },
      deps,
    );
    expect(calls.some((c) => c.includes("/sign_in_tokens"))).toBe(true);
    expect(calls.some((c) => c.includes(`/sessions/${OTHER_SESSION}/tokens`))).toBe(false);
    expect(res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
  });

  test("an echoed session that is not active is ignored too", async () => {
    const calls = stubClerk({
      sessions: { [OWN_SESSION]: { user_id: SUBJECT, status: "revoked" } },
    });
    const { res } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      { headers: { "mcp-session-id": OWN_SESSION } },
    );
    expect(calls.some((c) => c.includes("/sign_in_tokens"))).toBe(true);
    expect(res.headers.get("mcp-session-id")).toBe(CREATED_SESSION);
  });

  test("a refusal from Convex (not an admin) becomes a constant tool error, with no upstream text", async () => {
    stubClerk();
    const deps = fakeDeps(async () => {
      throw new Error("Admin access required: internal detail do-not-echo");
    });
    const { res, json } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      {},
      deps,
    );
    expect(res.status).toBe(200);
    expect(json?.result.isError).toBe(true);
    expect(JSON.stringify(json)).not.toContain("do-not-echo");
    expect(JSON.stringify(json)).not.toContain("Admin access required");
  });

  test("Clerk failing to open a session is a tool error, not an auth error", async () => {
    stubClerk({ mint: { status: 500, body: {} } });
    const deps = fakeDeps();
    const { res, json } = await call(
      rpc("tools/call", { name: "sets_to_build", arguments: {} }),
      {},
      deps,
    );
    expect(res.status).toBe(200);
    expect(json?.result.isError).toBe(true);
    expect(deps.clients).toHaveLength(0);
    expect(res.headers.get("mcp-session-id")).toBeNull();
  });

  test("an unknown tool is a JSON-RPC error, not a crash", async () => {
    stubClerk();
    const { json } = await call(rpc("tools/call", { name: "nope", arguments: {} }));
    expect(json?.error ?? json?.result?.isError).toBeTruthy();
  });
});

describe("the minted JWT never leaves the process", () => {
  test("not in any response, header or log line, whole or in part", async () => {
    stubClerk();
    const logs = captureLogs();
    const seenByHandlers: Array<Record<string, string>> = [];
    const original = (Protocol.prototype as any)._onrequest;
    vi.spyOn(Protocol.prototype as any, "_onrequest").mockImplementation(function (
      this: unknown,
      request: unknown,
      extra: { requestInfo?: { headers?: Record<string, string> } },
    ) {
      seenByHandlers.push({ ...(extra?.requestInfo?.headers ?? {}) });
      return original.call(this, request, extra);
    });
    let all = "";
    try {
      for (const body of [
        rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }),
        rpc("tools/list"),
        rpc("tools/call", { name: "sets_to_build", arguments: {} }),
        rpc("tools/call", { name: "guide", arguments: {} }),
      ]) {
        const res = await handleMcpPost(post(body), fakeDeps());
        all += `${await res.text()}\n${[...res.headers.entries()].join("\n")}\n`;
      }
    } finally {
      logs.restore();
    }
    const fragments = [
      JWT,
      JWT.split(".")[0],
      JWT.split(".")[2],
      KEY,
      KEY.slice(0, 12),
      SECRET_KEY,
      SECRET_KEY.slice(0, 12),
      TICKET,
    ];
    for (const fragment of fragments) {
      expect(all).not.toContain(fragment);
      expect(logs.lines.join("\n")).not.toContain(fragment);
    }
    // The bearer credential is not in anything the SDK hands to a handler.
    expect(seenByHandlers.length).toBeGreaterThanOrEqual(4);
    for (const headers of seenByHandlers) {
      expect(headers.authorization).toBeUndefined();
      expect(Object.keys(headers)).not.toContain("authorization");
      expect(JSON.stringify(headers)).not.toContain(KEY);
      // Not every header is stripped: the rest of the request still arrives.
      expect(headers["content-type"]).toBe("application/json");
    }
    // The one line per call names who, the tool and the outcome, nothing else:
    // the public credential id, never the key itself.
    const toolLines = logs.lines.filter((l) => l.includes("mcp_tool_call")).map((l) => JSON.parse(l));
    expect(toolLines).toEqual([
      {
        msg: "mcp_tool_call",
        tool: "sets_to_build",
        via: "key",
        subject: SUBJECT,
        credentialId: KEY_ID,
        reusedSession: false,
        ok: true,
      },
      {
        msg: "mcp_tool_call",
        tool: "guide",
        via: "key",
        subject: SUBJECT,
        credentialId: KEY_ID,
        reusedSession: false,
        ok: true,
      },
    ]);
  });
});

describe("the route table", () => {
  test("GET and DELETE answer 405, with Allow: POST", async () => {
    const t = convexTest(schema, modules);
    for (const method of ["GET", "DELETE"]) {
      const res = await t.fetch("/mcp", { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  test("POST /mcp is wired: no token is the 401 challenge", async () => {
    const t = convexTest(schema, modules);
    const res = await t.fetch("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(rpc("ping")),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${METADATA}"`);
  });

  test("both well-known routes serve the resource metadata, Clerk first", async () => {
    const t = convexTest(schema, modules);
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const res = await t.fetch(path, { method: "GET" });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.resource).toBe(RESOURCE);
      expect(body.authorization_servers[0]).toBe(FAPI_URL);
      expect(body.scopes_supported).toEqual(["sets:read", "sets:build"]);
    }
  });

  test("the metadata route is 503 on a deployment with no MCP_RESOURCE_URL", async () => {
    delete process.env.MCP_RESOURCE_URL;
    const t = convexTest(schema, modules);
    const res = await t.fetch("/.well-known/oauth-protected-resource/mcp", { method: "GET" });
    expect(res.status).toBe(503);
  });
});
