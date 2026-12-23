/**
 * `verifyCaller` with the REAL Clerk verifier (NEO-928, security S1): an OAuth
 * JWT is verified against the instance's PEM public key and never causes an
 * outbound request. auth.test.ts mocks the SDK, so it cannot prove this; here a
 * JWT is signed locally and the global `fetch` is a stub that records calls.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { verifyCaller } from "./auth";

const SECRET_KEY = "sk_test_deployment_secret_do_not_log";
const FAPI_URL = "https://clerk.neonbinder.test";
const RESOURCE = "https://mcp.neonbinder.test/mcp";
const SUBJECT = "user_2xhFjEI5X2qWRvtV13BzSj8H6Dk";

function b64url(input: ArrayBuffer | string): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makeKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  const base64 = btoa(String.fromCharCode(...new Uint8Array(spki)));
  const pem = `-----BEGIN PUBLIC KEY-----\n${base64.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----`;
  return { privateKey: pair.privateKey, pem };
}

async function signJwt(
  privateKey: CryptoKey,
  payload: Record<string, unknown>,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "at+jwt", kid: "ins_test" };
  const body = { iat: now, nbf: now - 5, exp: now + 600, ...payload };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${b64url(signature)}`;
}

function req(token: string): Request {
  return new Request("https://mcp.neonbinder.test/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
}

let fetchCalls: string[];

beforeEach(() => {
  process.env.CLERK_SECRET_KEY = SECRET_KEY;
  process.env.CLERK_FRONTEND_API_URL = FAPI_URL;
  process.env.MCP_RESOURCE_URL = RESOURCE;
  fetchCalls = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    fetchCalls.push(String(input));
    throw new Error("no outbound fetch is allowed while verifying a JWT");
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.CLERK_SECRET_KEY;
  delete process.env.CLERK_FRONTEND_API_URL;
  delete process.env.MCP_RESOURCE_URL;
  delete process.env.CLERK_JWT_KEY;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("OAuth JWT verification is networkless", () => {
  test("a JWT signed by the instance key is accepted with zero fetches", async () => {
    const { privateKey, pem } = await makeKeyPair();
    process.env.CLERK_JWT_KEY = pem;
    const token = await signJwt(privateKey, {
      sub: SUBJECT,
      jti: "oat_2abc",
      aud: [RESOURCE],
      scope: "sets:read",
    });
    const result = await verifyCaller(req(token));
    expect(result).toMatchObject({ ok: true, caller: { subject: SUBJECT, via: "oauth" } });
    expect(fetchCalls).toEqual([]);
  });

  test("a JWT signed by another key is refused, still with zero fetches", async () => {
    const mine = await makeKeyPair();
    const theirs = await makeKeyPair();
    process.env.CLERK_JWT_KEY = mine.pem;
    const token = await signJwt(theirs.privateKey, {
      sub: SUBJECT,
      aud: [RESOURCE],
      scope: "sets:read",
    });
    await expect(verifyCaller(req(token))).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
    });
    expect(fetchCalls).toEqual([]);
  });

  test("with no CLERK_JWT_KEY a JWT is not configured, and nothing is fetched", async () => {
    const { privateKey } = await makeKeyPair();
    const token = await signJwt(privateKey, { sub: SUBJECT, aud: [RESOURCE] });
    await expect(verifyCaller(req(token))).resolves.toEqual({
      ok: false,
      reason: "unconfigured",
    });
    expect(fetchCalls).toEqual([]);
  });
});
