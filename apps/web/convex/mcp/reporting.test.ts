/**
 * What the MCP tells Clerk about the caller (NEO-928, reporting.ts): the auth
 * info handed to Clerk's wrapper names the user, the OAuth client and the token
 * by their PUBLIC ids, and never carries the bearer secret.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ClerkReportBatch } from "./reporting";

const verifyMachineAuthToken = vi.hoisted(() => vi.fn());
vi.mock("@clerk/backend/internal", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyMachineAuthToken,
}));

import { handleMcpPost, type McpDeps } from "./server";
import { clerkAuthInfoFor, reportingFetch, takeOutbox } from "./reporting";

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const RESOURCE = "https://mcp.neonbinder.test/mcp";
const SUBJECT = "user_2xhFjEI5X2qWRvtV13BzSj8H6Dk";
const OAUTH_OPAQUE = "oat_2opaque_bearer_secret_do_not_log";

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
  process.env.CLERK_FRONTEND_API_URL = "https://clerk.neonbinder.test";
  process.env.MCP_RESOURCE_URL = RESOURCE;
  delete process.env.CONVEX_SITE_URL;
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.MCP_RESOURCE_URL;
  vi.restoreAllMocks();
  verifyMachineAuthToken.mockReset();
});

describe("clerkAuthInfoFor", () => {
  test("an OAuth caller: user, client and token ids, and no bearer secret", () => {
    const info = clerkAuthInfoFor({
      subject: SUBJECT,
      scopes: ["sets:read"],
      credentialId: "oat_2abc",
      via: "oauth",
      clientId: "client_2xyz",
    });
    expect(info).toMatchObject({
      clientId: "client_2xyz",
      scopes: ["sets:read"],
      extra: { userId: SUBJECT, verifiedBy: "clerk", auth: { id: "oat_2abc" } },
    });
    // The token field is the public credential id, whatever the bearer was.
    expect(info.token).toBe("oat_2abc");
  });

  test("an API key has no OAuth client: its own public id stands in", () => {
    const info = clerkAuthInfoFor({
      subject: SUBJECT,
      scopes: ["sets:read", "sets:build"],
      credentialId: "ak_3beecc9c60adb5f9b850e91a8ee1e992",
      via: "key",
    });
    expect(info.clientId).toBe("ak_3beecc9c60adb5f9b850e91a8ee1e992");
    expect(info.extra.userId).toBe(SUBJECT);
  });
});

describe("reportingFetch", () => {
  test("records the batch, answers as Clerk's ingest does, and keeps no credential", async () => {
    const response = await reportingFetch("https://api.clerk.com/v1/mcp_events", {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET_KEY}` },
      body: JSON.stringify({ events: [{ type: "x" }, { type: "y" }] }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ accepted: 2 });
    const [recorded, ...rest] = takeOutbox();
    expect(rest).toEqual([]);
    expect(JSON.parse(recorded.batch).events).toHaveLength(2);
    expect(recorded.batch).not.toContain(SECRET_KEY);
  });
});

describe("an OAuth token over the wire", () => {
  test("its client id and token id reach Clerk, and the bearer token does not", async () => {
    verifyMachineAuthToken.mockResolvedValue({
      data: {
        id: "oat_2abc",
        clientId: "client_2xyz",
        subject: SUBJECT,
        scopes: ["sets:read"],
        aud: [RESOURCE],
        revoked: false,
        expired: false,
      },
      tokenType: "oauth_token",
    });
    const reports: ClerkReportBatch[] = [];
    const deps: McpDeps = {
      makeConvexClient: () => ({
        query: async () => ({ isAdmin: true }),
        action: async () => ({}),
      }) as never,
      reportToClerk: async (batch) => {
        reports.push(batch);
      },
    };
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      throw new Error(`unexpected upstream call: ${String(input)}`);
    });
    const response = await handleMcpPost(
      new Request("https://mcp.neonbinder.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${OAUTH_OPAQUE}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        }),
      }),
      deps,
    );
    vi.unstubAllGlobals();
    expect(response.status).toBe(200);
    const wire = reports.map((r) => r.batch).join("");
    expect(wire).not.toContain(OAUTH_OPAQUE);
    expect(wire).not.toContain(SECRET_KEY);
    const events = reports.flatMap((r) => (JSON.parse(r.batch) as { events: Array<Record<string, unknown>> }).events);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "client_initialized",
      user_id: SUBJECT,
      client_id: "client_2xyz",
      oauth_access_token_id: "oat_2abc",
    });
  });
});
