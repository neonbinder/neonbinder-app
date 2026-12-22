/**
 * `verifyCaller` (NEO-928): both credential branches, with Clerk mocked.
 *
 * The key branch runs the real `lib/clerkMachine` against a `fetch` stub (as
 * machineAuth.test.ts does); the OAuth branch mocks `@clerk/backend/internal`'s
 * `verifyMachineAuthToken`, because the SDK's own JWKS/signature work is Clerk's
 * to test and the property under test here is what WE accept from its verdict
 * (audience, subject, revoked, upstream vs refused).
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const verifyMachineAuthToken = vi.fn();
vi.mock("@clerk/backend/internal", () => ({
  verifyMachineAuthToken: (...args: unknown[]) => verifyMachineAuthToken(...args),
}));

import { MCP_SCOPES, metadataUrlFor, readMcpConfig, verifyCaller } from "./auth";

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const FAPI_URL = "https://clerk.neonbinder.test";
const RESOURCE = "https://mcp.neonbinder.test/mcp";
const SUBJECT = "user_2xhFjEI5X2qWRvtV13BzSj8H6Dk";
const KEY = "ak_live_5d41402abc4b2a76b9719d911017c592";
const KEY_ID = "ak_3beecc9c60adb5f9b850e91a8ee1e992";
const JWT_KEY = "-----BEGIN PUBLIC KEY-----\nMIIBIjANexample\n-----END PUBLIC KEY-----";
// Three base64url segments: the shape of a JWT, so it takes the OAuth branch.
const OAUTH_JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzIifQ.c2lnbmF0dXJl";

function req(token?: string): Request {
  return new Request("https://mcp.neonbinder.test/mcp", {
    method: "POST",
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
}

function stubVerify(
  reply: { status: number; body?: unknown } | "throw",
): Array<{ url: string; body: unknown }> {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
    if (reply === "throw") throw new TypeError("network down");
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
  return calls;
}

function apiKey(overrides: Record<string, unknown> = {}) {
  return {
    object: "api_key",
    id: KEY_ID,
    subject: SUBJECT,
    revoked: false,
    expired: false,
    scopes: [],
    ...overrides,
  };
}

function oauthToken(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: "oat_2abc",
      subject: SUBJECT,
      scopes: ["sets:read"],
      aud: [RESOURCE],
      revoked: false,
      expired: false,
      ...overrides,
    },
    tokenType: "oauth_token",
  };
}

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
  process.env.CLERK_FRONTEND_API_URL = FAPI_URL;
  process.env.MCP_RESOURCE_URL = RESOURCE;
  // The fallback is tested on its own; Convex sets this on a real deployment.
  delete process.env.CONVEX_SITE_URL;
  process.env.CLERK_JWT_KEY = JWT_KEY;
  verifyMachineAuthToken.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.MCP_RESOURCE_URL;
  delete process.env.CLERK_JWT_KEY;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("config", () => {
  test("derives the metadata URL from the resource URL", () => {
    expect(metadataUrlFor(RESOURCE)).toBe(
      "https://mcp.neonbinder.test/.well-known/oauth-protected-resource/mcp",
    );
    expect(metadataUrlFor("https://mcp.neonbinder.test/")).toBe(
      "https://mcp.neonbinder.test/.well-known/oauth-protected-resource",
    );
    expect(metadataUrlFor("http://mcp.neonbinder.test/mcp")).toBeNull();
    expect(metadataUrlFor("not a url")).toBeNull();
  });

  test("reads every value from env and is null when any is missing or unusable", () => {
    expect(readMcpConfig()).toMatchObject({
      resourceUrl: RESOURCE,
      fapiOrigin: FAPI_URL,
    });
    for (const name of ["CLERK_SECRET_KEY", "CLERK_FRONTEND_API_URL", "MCP_RESOURCE_URL"]) {
      const saved = process.env[name];
      delete process.env[name];
      expect(readMcpConfig()).toBeNull();
      process.env[name] = saved;
    }
    process.env.CLERK_FRONTEND_API_URL = "http://clerk.neonbinder.test";
    expect(readMcpConfig()).toBeNull();
  });

  test("MCP_RESOURCE_URL unset falls back to this deployment's site URL on a non-production deployment, and neither set is not configured", () => {
    delete process.env.MCP_RESOURCE_URL;
    process.env.CONVEX_SITE_URL = "https://calm-otter-123.convex.site/";
    process.env.TESTING_RESET_SECRET = "preview-or-dev";
    try {
      expect(readMcpConfig()).toMatchObject({
        resourceUrl: "https://calm-otter-123.convex.site/mcp",
        metadataUrl: "https://calm-otter-123.convex.site/.well-known/oauth-protected-resource/mcp",
      });
      // An explicit MCP_RESOURCE_URL always wins.
      process.env.MCP_RESOURCE_URL = RESOURCE;
      expect(readMcpConfig()).toMatchObject({ resourceUrl: RESOURCE });
      delete process.env.MCP_RESOURCE_URL;
      delete process.env.CONVEX_SITE_URL;
      expect(readMcpConfig()).toBeNull();
    } finally {
      delete process.env.CONVEX_SITE_URL;
      delete process.env.TESTING_RESET_SECRET;
    }
  });

  test("production (no TESTING_RESET_SECRET) never falls back: unset MCP_RESOURCE_URL stays dark, an explicit one still works", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    delete process.env.MCP_RESOURCE_URL;
    delete process.env.TESTING_RESET_SECRET;
    process.env.CONVEX_SITE_URL = "https://calm-otter-123.convex.site";
    try {
      expect(readMcpConfig()).toBeNull();
      await expect(verifyCaller(req(KEY))).resolves.toEqual({ ok: false, reason: "unconfigured" });
      expect(calls).toHaveLength(0);
      process.env.MCP_RESOURCE_URL = RESOURCE;
      expect(readMcpConfig()).toMatchObject({ resourceUrl: RESOURCE });
    } finally {
      delete process.env.CONVEX_SITE_URL;
    }
  });

  test("an unconfigured deployment is its own answer, and calls nothing", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    delete process.env.MCP_RESOURCE_URL;
    await expect(verifyCaller(req(KEY))).resolves.toEqual({
      ok: false,
      reason: "unconfigured",
    });
    expect(calls).toHaveLength(0);
  });
});

describe("key branch", () => {
  test("an unscoped key is the owner's full access, and is reported as every scope", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    const result = await verifyCaller(req(KEY));
    expect(result).toEqual({
      ok: true,
      caller: {
        subject: SUBJECT,
        scopes: [...MCP_SCOPES],
        credentialId: KEY_ID,
        via: "key",
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.clerk.com/v1/api_keys/verify");
    expect(calls[0].body).toEqual({ secret: KEY });
  });

  test("a scoped key keeps exactly the scopes it carries", async () => {
    stubVerify({ status: 200, body: apiKey({ scopes: ["sets:read"] }) });
    const result = await verifyCaller(req(KEY));
    expect(result).toMatchObject({ ok: true, caller: { scopes: ["sets:read"] } });
  });

  test("non-string scope entries are dropped, never widened", async () => {
    stubVerify({ status: 200, body: apiKey({ scopes: ["sets:read", 7, null] }) });
    const result = await verifyCaller(req(KEY));
    expect(result).toMatchObject({ ok: true, caller: { scopes: ["sets:read"] } });
  });

  test.each([
    ["revoked", apiKey({ revoked: true })],
    ["expired", apiKey({ expired: true })],
    ["org subject", apiKey({ subject: "org_2xhFjEI5X2qWRvt" })],
    ["machine subject", apiKey({ subject: "mch_2xhFjEI5X2qWRvt" })],
  ])("a %s key is refused", async (_name, body) => {
    stubVerify({ status: 200, body });
    await expect(verifyCaller(req(KEY))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  test("an unknown key (4xx) is refused", async () => {
    stubVerify({ status: 404, body: {} });
    await expect(verifyCaller(req(KEY))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  test("an oversize key is refused WITHOUT calling Clerk", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    await expect(verifyCaller(req("a".repeat(513)))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      noClerkCall: true,
    });
    expect(calls).toHaveLength(0);
  });

  test("a missing or non-bearer header is refused", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    await expect(verifyCaller(req())).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    const basic = new Request("https://mcp.neonbinder.test/mcp", {
      method: "POST",
      headers: { authorization: `Basic ${KEY}` },
    });
    await expect(verifyCaller(basic)).resolves.toMatchObject({ ok: false, reason: "unauthorized" });
    expect(calls).toHaveLength(0);
  });

  test.each([
    ["rate limited", { status: 429 }],
    ["timed out", { status: 408 }],
    ["Clerk 500", { status: 500 }],
    ["unreachable", "throw" as const],
  ])("%s is upstream, not a verdict on the key", async (_name, reply) => {
    stubVerify(reply);
    await expect(verifyCaller(req(KEY))).resolves.toEqual({ ok: false, reason: "upstream" });
  });
});

describe("OAuth branch", () => {
  test("a token whose aud is this resource is accepted, with its consented scopes", async () => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken({ scopes: ["sets:read", "sets:build"] }));
    const result = await verifyCaller(req(OAUTH_JWT));
    expect(result).toEqual({
      ok: true,
      caller: {
        subject: SUBJECT,
        scopes: ["sets:read", "sets:build"],
        credentialId: "oat_2abc",
        via: "oauth",
      },
    });
    // The verifier is told the audience, the secret key and the PEM public key
    // (so it verifies the signature without a JWKS fetch); nothing else.
    expect(verifyMachineAuthToken).toHaveBeenCalledWith(OAUTH_JWT, {
      secretKey: SECRET_KEY,
      jwtKey: JWT_KEY,
      audience: RESOURCE,
    });
  });

  test("a JWT makes no outbound fetch of its own", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    verifyMachineAuthToken.mockResolvedValue(oauthToken());
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toMatchObject({ ok: true });
    expect(calls).toHaveLength(0);
  });

  test("a JWT with no CLERK_JWT_KEY fails closed as not configured: never verified remotely", async () => {
    const calls = stubVerify({ status: 200, body: apiKey() });
    verifyMachineAuthToken.mockResolvedValue(oauthToken());
    delete process.env.CLERK_JWT_KEY;
    expect(readMcpConfig()).not.toBeNull();
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toEqual({
      ok: false,
      reason: "unconfigured",
    });
    expect(verifyMachineAuthToken).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    // The key branch does not need the PEM key.
    await expect(verifyCaller(req(KEY))).resolves.toMatchObject({ ok: true });
  });

  test("an opaque oat_ token takes the OAuth branch too", async () => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken());
    const result = await verifyCaller(req("oat_abcdef123456"));
    expect(result).toMatchObject({ ok: true, caller: { via: "oauth" } });
  });

  test("an OAuth token with no scopes grants none (it is not an unscoped key)", async () => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken({ scopes: [] }));
    const result = await verifyCaller(req(OAUTH_JWT));
    expect(result).toMatchObject({ ok: true, caller: { scopes: [] } });
  });

  test.each([
    ["another resource", [`${RESOURCE}x`]],
    ["a trailing slash", [`${RESOURCE}/`]],
    ["the convex template audience", ["convex"]],
    ["a different host", ["https://other.neonbinder.test/mcp"]],
    ["no audience", []],
  ])("wrong aud (%s) is refused even if the verifier accepted it", async (_name, aud) => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken({ aud }));
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  test("an aud list that includes the resource is accepted", async () => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken({ aud: ["other", RESOURCE] }));
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toMatchObject({ ok: true });
  });

  test.each([
    ["revoked", { revoked: true }],
    ["expired", { expired: true }],
    ["an org subject", { subject: "org_2xhFjEI5X2qWRvt" }],
    ["a machine subject", { subject: "mch_2xhFjEI5X2qWRvt" }],
  ])("%s is refused", async (_name, overrides) => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken(overrides));
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
    });
  });

  test("a verifier that returns errors, or the wrong token type, is refused", async () => {
    verifyMachineAuthToken.mockResolvedValue({
      data: undefined,
      tokenType: "oauth_token",
      errors: [{ message: "bad signature" }],
    });
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toMatchObject({ reason: "unauthorized" });

    verifyMachineAuthToken.mockResolvedValue({ ...oauthToken(), tokenType: "api_key" });
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toMatchObject({ reason: "unauthorized" });
  });

  test("a verifier that throws is refused", async () => {
    verifyMachineAuthToken.mockRejectedValue(new Error("Unknown machine token type"));
    await expect(verifyCaller(req(OAUTH_JWT))).resolves.toMatchObject({ reason: "unauthorized" });
  });

  test("a Backend API 5xx/429 behind the verifier is upstream", async () => {
    for (const status of [500, 429, 408]) {
      verifyMachineAuthToken.mockResolvedValue({
        data: undefined,
        tokenType: "oauth_token",
        errors: [{ message: "upstream", status }],
      });
      await expect(verifyCaller(req(OAUTH_JWT))).resolves.toEqual({
        ok: false,
        reason: "upstream",
      });
    }
  });

  test("an oversize token is refused without reaching the verifier", async () => {
    const huge = `${"a".repeat(9000)}.b.c`;
    await expect(verifyCaller(req(huge))).resolves.toMatchObject({ reason: "unauthorized" });
    expect(verifyMachineAuthToken).not.toHaveBeenCalled();
  });

  test("an opaque oat_ token is capped at the key length; a JWT keeps the larger cap", async () => {
    verifyMachineAuthToken.mockResolvedValue(oauthToken());
    const opaque = `oat_${"a".repeat(509)}`;
    expect(opaque).toHaveLength(513);
    await expect(verifyCaller(req(opaque))).resolves.toMatchObject({ reason: "unauthorized" });
    expect(verifyMachineAuthToken).not.toHaveBeenCalled();
    await expect(verifyCaller(req(`oat_${"a".repeat(508)}`))).resolves.toMatchObject({
      ok: true,
    });

    const bigJwt = `${"a".repeat(2000)}.${"b".repeat(2000)}.${"c".repeat(2000)}`;
    await expect(verifyCaller(req(bigJwt))).resolves.toMatchObject({ ok: true });
  });
});
