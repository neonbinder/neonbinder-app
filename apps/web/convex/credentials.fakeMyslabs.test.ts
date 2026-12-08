/**
 * NEO-749 — `credentials.deleteFakeSessionsFromCli` and MySlabs: on a deployment
 * that asked for the fake MySlabs it deletes that deployment's fake MySlabs keys
 * too (`myslabs-credentials-fake-<slug>-<userId>`), with a per-site count, and
 * nothing outside fake mode. The browser service is stubbed; nothing leaves the
 * process.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { __resetContractCache, credKey, fakeMyslabsCredentialKeyFor } from "./credentials";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const USER = "user_2fakeMyslabsAbc123";
const OTHER_USER = "user_2fakeMyslabsDef456";
const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const FAKE_BASE = "https://neonbinder-fake-bsc-0000-uc.a.run.app";
const HEALTH = { status: "ok", contractVersion: 3, bscTarget: "fake", ebayFake: true, myslabsFake: true };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function armFake(over: Record<string, string> = {}) {
  const env: Record<string, string> = {
    NEONBINDER_BSC_API_BASE: FAKE_BASE,
    NEONBINDER_FAKE_BSC_KEY: "caller-key",
    TESTING_RESET_SECRET: "armed",
    CONVEX_CLOUD_URL: CLOUD_URL,
    EBAY_ENVIRONMENT: "",
    MYSLABS_ENVIRONMENT: "fake",
    ...over,
  };
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

type Asked = { method: string; path: string };
function stubBrowser(health: Record<string, unknown> = HEALTH, deleteStatus = 200) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const method = init?.method ?? "GET";
    if (u.pathname === "/health") return json(health);
    asked.push({ method, path: u.pathname });
    if (method === "DELETE") return deleteStatus === 200 ? json({ success: true }) : json({ error: "nope" }, deleteStatus);
    throw new Error(`unexpected fetch: ${method} ${u.pathname}`);
  }) as typeof fetch);
  return asked;
}

let logs: string[];
beforeEach(() => {
  __resetContractCache();
  logs = [];
  vi.stubEnv("NEONBINDER_BROWSER_URL", "http://localhost:9999");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function seeded(userIds: string[] = [USER]) {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    for (const userId of userIds) {
      await ctx.db.insert("userProfiles", {
        userId,
        siteCredentials: [{ site: "myslabs", hasCredentials: true, lastUpdated: "2020-01-01T00:00:00.000Z" }],
      } as never);
    }
  });
  return t;
}

describe("the fake MySlabs session key", () => {
  test("credKey names it by deployment and user on a deployment that asked for the fake, and bare elsewhere", () => {
    armFake();
    expect(credKey("myslabs", USER)).toBe(fakeMyslabsCredentialKeyFor(USER, CLOUD_URL));
    expect(credKey("myslabs", USER)).toBe(`myslabs-credentials-fake-happy-otter-123-${USER}`);
    vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
    expect(credKey("myslabs", USER)).toBe(`myslabs-credentials-${USER}`);
  });
});

describe("deleteFakeSessionsFromCli (MySlabs)", () => {
  test("deletes this deployment's fake MySlabs keys, one per user, reports counts and clears the flag", async () => {
    armFake();
    const asked = stubBrowser();
    const t = await seeded([USER, OTHER_USER]);

    const result = await t.action(internal.credentials.deleteFakeSessionsFromCli, {});

    expect(result).toMatchObject({ fake: true, myslabs: { users: 2, deleted: 2, failed: 0, truncated: false } });
    expect(asked.every(({ method }) => method === "DELETE")).toBe(true);
    expect(asked.map(({ path }) => path).filter((p) => p.includes("/myslabs-credentials-")).sort()).toEqual(
      [
        `/credentials/myslabs-credentials-fake-happy-otter-123-${USER}`,
        `/credentials/myslabs-credentials-fake-happy-otter-123-${OTHER_USER}`,
      ].sort(),
    );
    const flags = await t.run(async (ctx) =>
      (await ctx.db.query("userProfiles").collect()).flatMap((row) => (row.siteCredentials ?? []).map((c) => c.hasCredentials)),
    );
    expect(flags.every((f) => f === false)).toBe(true);
    const lines = logs.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.msg === "fake_session_cleanup");
    expect(lines.map((l) => l.platform)).toContain("myslabs");
    expect(JSON.stringify(lines)).not.toContain(USER);
  });

  test("beside the fake BSC both sites are cleaned, each under its own key", async () => {
    armFake();
    const asked = stubBrowser();
    const t = await seeded();
    const result = await t.action(internal.credentials.deleteFakeSessionsFromCli, {});
    expect(result).toMatchObject({
      fake: true,
      bsc: { users: 1, deleted: 1, failed: 0 },
      myslabs: { users: 1, deleted: 1, failed: 0 },
    });
    expect(asked.map(({ path }) => path).sort()).toEqual(
      [
        `/credentials/buysportscards-credentials-fake-happy-otter-123-${USER}`,
        `/credentials/myslabs-credentials-fake-happy-otter-123-${USER}`,
      ].sort(),
    );
  });

  test("a user id that would walk the path onto another key sends nothing", async () => {
    armFake();
    const asked = stubBrowser();
    const t = await seeded(["a/../../credentials/x", "user_ok.dot", USER]);
    const result = await t.action(internal.credentials.deleteFakeSessionsFromCli, {});
    expect(result).toMatchObject({ fake: true, myslabs: { users: 3, deleted: 1, failed: 2 } });
    expect(asked.map(({ path }) => path).filter((p) => p.includes("/myslabs-credentials-"))).toEqual([
      `/credentials/myslabs-credentials-fake-happy-otter-123-${USER}`,
    ]);
  });

  test("a failed delete is counted, not thrown, and keeps the flag; an already-gone key (404) counts as deleted", async () => {
    armFake();
    stubBrowser(HEALTH, 500);
    const t = await seeded();
    expect(await t.action(internal.credentials.deleteFakeSessionsFromCli, {})).toMatchObject({
      fake: true,
      myslabs: { users: 1, deleted: 0, failed: 1, truncated: false },
    });
    expect(
      await t.run(async (ctx) => (await ctx.db.query("userProfiles").first())?.siteCredentials?.find((c) => c.site === "myslabs")?.hasCredentials),
    ).toBe(true);
    stubBrowser(HEALTH, 404);
    expect(await (await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {})).toMatchObject({
      myslabs: { users: 1, deleted: 1, failed: 0 },
    });
  });

  test("a browser service that does not say myslabsFake gets no MySlabs delete", async () => {
    armFake();
    const asked = stubBrowser({ status: "ok", contractVersion: 3, bscTarget: "fake", ebayFake: true });
    const result = await (await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {});
    expect(result).toMatchObject({ fake: true, myslabs: { users: 1, deleted: 0, failed: 1 } });
    expect(asked.some(({ path }) => path.includes("myslabs-credentials"))).toBe(false);
  });

  test("MySlabs on production with a fake BSC: no myslabs object, and no bare MySlabs key is ever deleted", async () => {
    armFake({ MYSLABS_ENVIRONMENT: "production" });
    const asked = stubBrowser();
    const result = await (await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {});
    expect(result).toMatchObject({ fake: true, bsc: { users: 1 } });
    expect(result).not.toHaveProperty("myslabs");
    expect(asked.some(({ path }) => path.includes("myslabs-credentials"))).toBe(false);
  });

  test("outside fake mode, or in production (no testing flag): deletes nothing, sends nothing", async () => {
    armFake({ MYSLABS_ENVIRONMENT: "production", NEONBINDER_BSC_API_BASE: "" });
    const asked = stubBrowser();
    expect(await (await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {})).toEqual({ fake: false });
    armFake({ TESTING_RESET_SECRET: "" });
    expect(await (await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {})).toEqual({ fake: false });
    expect(asked).toEqual([]);
  });

  test("a fake deployment with no CONVEX_CLOUD_URL deletes nothing", async () => {
    armFake({ CONVEX_CLOUD_URL: "" });
    const asked = stubBrowser();
    await expect((await seeded()).action(internal.credentials.deleteFakeSessionsFromCli, {})).rejects.toThrow();
    expect(asked).toEqual([]);
  });
});
