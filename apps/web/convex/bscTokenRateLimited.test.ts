/**
 * NEO-754 — a 429 on the browser service's token READ is its own limiter, not
 * "no cached token". `siteTokenFor` used to take the `null` for a miss and mint
 * a token (a real BSC sign-in) into the same exhausted bucket, on every read.
 *
 * Runs the REAL credentials module (no `./credentials` stub) under
 * `fetchBscChecklist`, with a browser-service stub:
 *   - 429 on `/token`: N fetches make N reads, no `/login`, no
 *     `authenticateBsc`, no `needsReauth` write, and each line fails
 *     `no_sign_in`;
 *   - any other non-OK status (here 404 "No token available" and 500) still
 *     mints, exactly as before.
 *
 * Lives at the convex/ root: convex-test's `import.meta.glob` registry breaks
 * when invoked from inside adapters/.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import * as credentials from "./credentials";
import { __resetContractCache } from "./credentials";
import { resetBscInflightForTests } from "./lib/bscCallTelemetry";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

vi.mock("./bscCallGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./bscCallGate")>();
  const { openBscCallGate } = await import("../lib/testing/bsc-open-gate");
  return { ...actual, bscCallGateFor: () => openBscCallGate() };
});

const USER = "user_neo754_aaaa1111";
const BROWSER_URL = "http://localhost:9999";
const TOKEN = "tok-neo754-0123456789abcdef";
const IDENTITY = { subject: USER, issuer: "https://clerk.example.com", tokenIdentifier: `clerk|${USER}`, role: "admin" };

const SCOPE = { sport: ["baseball"], year: ["1996"], setName: ["score"], variant: ["insert"] };
const card = (n: number) => ({ id: `bsc-${n}`, cardNo: String(n), players: `Player ${n}`, setName: "score" });

type Handler = { _handler: (...a: unknown[]) => unknown };
let authSpy: ReturnType<typeof vi.spyOn>;
let counts: { reads: number; logins: number; bsc: number };

function stubBrowser(tokenRead: () => Response): void {
  vi.stubGlobal("fetch", (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.endsWith("/health")) return Response.json({ status: "ok", contractVersion: 1 });
    if (u.includes("/token")) {
      counts.reads++;
      return tokenRead();
    }
    if (u.includes("/login")) {
      counts.logins++;
      return Response.json({ success: true });
    }
    counts.bsc++;
    return Response.json([card(1)]);
  }) as unknown as typeof fetch);
}

beforeEach(() => {
  process.env.NEONBINDER_BROWSER_URL = BROWSER_URL;
  __resetContractCache();
  resetBscInflightForTests();
  counts = { reads: 0, logins: 0, bsc: 0 };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  authSpy = vi.spyOn(credentials.authenticateBsc as unknown as Handler, "_handler");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.NEONBINDER_BROWSER_URL;
});

const fetchChecklist = (t: ReturnType<typeof convexTest>) =>
  t.withIdentity(IDENTITY).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: {},
    facetFilters: { ...SCOPE, variantName: ["s-1"] },
    sourceFacet: "variantName",
  });

async function seedProfile(t: ReturnType<typeof convexTest>): Promise<void> {
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", {
      userId: USER,
      siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
    });
  });
}

async function siteFlags(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const rows = await ctx.db.query("userProfiles").collect();
    return rows.flatMap((r) => r.siteCredentials ?? []).map((c) => ({
      site: c.site,
      hasCredentials: c.hasCredentials,
      needsReauth: c.needsReauth ?? false,
      needsReauthSince: c.needsReauthSince ?? null,
    }));
  });
}

describe("a 429 on the token read", () => {
  test("N checklist fetches make N reads, no login, no authenticateBsc, no needsReauth", async () => {
    const t = convexTest(schema, modules);
    await seedProfile(t);
    stubBrowser(() => Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "5" } }));

    const N = 3;
    const results = [];
    for (let i = 0; i < N; i++) results.push(await fetchChecklist(t));

    expect(counts.reads).toBe(N);
    expect(counts.logins).toBe(0);
    expect(counts.bsc).toBe(0);
    expect(authSpy).not.toHaveBeenCalled();
    for (const r of results) {
      expect(r.success).toBe(false);
      expect(r).toMatchObject({ failure: { kind: "no_sign_in" } });
    }
    expect(await siteFlags(t)).toEqual([
      { site: "buysportscards", hasCredentials: true, needsReauth: false, needsReauthSince: null },
    ]);
  });
});

describe("any other non-OK status on the token read still mints", () => {
  test.each([
    ["404 'No token available'", () => Response.json({ error: "No token available" }, { status: 404 })],
    ["204", () => new Response(null, { status: 204 })],
    ["500", () => new Response("boom", { status: 500 })],
  ])("%s -> one mint (authenticateBsc + /login)", async (_name, read) => {
    const t = convexTest(schema, modules);
    await seedProfile(t);
    let reads = 0;
    stubBrowser(() => {
      reads++;
      // The first read finds nothing; once the login has run the token is there.
      return reads === 1 ? read() : Response.json({ token: TOKEN, expiresAt: Date.now() + 3_600_000 });
    });

    const r = await fetchChecklist(t);

    expect(authSpy).toHaveBeenCalledTimes(1);
    expect(counts.logins).toBe(1);
    expect(r.success).toBe(true);
  });
});

void internal;
