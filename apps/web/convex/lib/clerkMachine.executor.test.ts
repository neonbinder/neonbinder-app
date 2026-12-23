/**
 * NEO-940 — `readClerkUserRole` and `revokeSession` (`lib/clerkMachine.ts`), the two Clerk calls the
 * server executor adds. Clerk is a stubbed `fetch`; the tests assert what was SENT as well as how the
 * answer was classified, since "which id was revoked" and "was a revoke sent at all" are invisible
 * from the return value.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { readClerkUserRole, revokeSession } from "./clerkMachine";

const KEY = "sk_test_do_not_log";
const USER = "user_2abcDEF123";
const SESSION = "sess_2xyz";

type Call = { method: string; url: string };

function stub(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const call = { method: init?.method ?? "GET", url: String(input) };
    calls.push(call);
    return handler(call);
  });
  return calls;
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const path = (c: Call) => c.url.replace(/^https:\/\/[^/]+/, "");

afterEach(() => vi.unstubAllGlobals());

describe("readClerkUserRole", () => {
  test.each(["admin", "superadmin"])("a %s is admin, and the read is one GET of that user", async (role) => {
    const calls = stub(() => json(200, { id: USER, public_metadata: { role } }));
    expect(await readClerkUserRole(KEY, USER)).toEqual({ kind: "admin" });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([`GET /v1/users/${USER}`]);
  });

  test.each([
    ["a member", { public_metadata: { role: "user" } }, "role_not_admin"],
    ["no role", { public_metadata: {} }, "role_not_admin"],
    ["no metadata", {}, "role_not_admin"],
    ["banned", { banned: true, public_metadata: { role: "admin" } }, "role_banned"],
    ["locked", { locked: true, public_metadata: { role: "admin" } }, "role_banned"],
  ])("%s is refused (%s)", async (_name, body, stage) => {
    stub(() => json(200, { id: USER, ...body }));
    expect(await readClerkUserRole(KEY, USER)).toEqual({ kind: "refused", stage });
  });

  test("a deleted account (404) is refused", async () => {
    stub(() => json(404, {}));
    expect(await readClerkUserRole(KEY, USER)).toMatchObject({ kind: "refused", stage: "role_missing" });
  });

  test.each([500, 502, 429, 408, 401, 403])("Clerk answering %s is upstream, never a refusal", async (status) => {
    stub(() => json(status, {}));
    expect(await readClerkUserRole(KEY, USER)).toMatchObject({ kind: "upstream", status });
  });

  test("an unreadable body and a network failure are upstream", async () => {
    stub(() => new Response("<html>", { status: 200 }));
    expect(await readClerkUserRole(KEY, USER)).toMatchObject({ kind: "upstream" });
    vi.stubGlobal("fetch", async () => {
      throw new Error("down");
    });
    expect(await readClerkUserRole(KEY, USER)).toMatchObject({ kind: "upstream", stage: "role_unreachable" });
  });

  test("a subject that is not a Clerk user id never reaches Clerk (no path injection)", async () => {
    const calls = stub(() => json(200, {}));
    for (const bad of ["", "../sessions", "user_1/../x", "sess_2abc", "user_ 1", "user_1?x=1"]) {
      expect(await readClerkUserRole(KEY, bad)).toMatchObject({ kind: "refused" });
    }
    expect(calls).toHaveLength(0);
  });
});

describe("revokeSession", () => {
  const owned = { id: SESSION, user_id: USER, status: "active" };

  test("an owned active session is looked up, then that one id revoked, and nothing else", async () => {
    const calls = stub((c) => (c.method === "GET" ? json(200, owned) : json(200, {})));
    expect(await revokeSession(KEY, SESSION, USER)).toEqual({ kind: "revoked" });
    expect(calls.map((c) => `${c.method} ${path(c)}`)).toEqual([
      `GET /v1/sessions/${SESSION}`,
      `POST /v1/sessions/${SESSION}/revoke`,
    ]);
  });

  test.each([
    ["someone else's", { ...owned, user_id: "user_2other" }],
    ["already ended", { ...owned, status: "ended" }],
    ["already revoked", { ...owned, status: "revoked" }],
  ])("a session that is %s is gone and is NOT revoked", async (_name, body) => {
    const calls = stub(() => json(200, body));
    expect(await revokeSession(KEY, SESSION, USER)).toEqual({ kind: "gone" });
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  test("404 on the lookup or on the revoke is gone", async () => {
    stub(() => json(404, {}));
    expect(await revokeSession(KEY, SESSION, USER)).toEqual({ kind: "gone" });
    stub((c) => (c.method === "GET" ? json(200, owned) : json(404, {})));
    expect(await revokeSession(KEY, SESSION, USER)).toEqual({ kind: "gone" });
  });

  test.each([429, 408, 500])("a busy Clerk (%s) on the lookup is upstream, not gone", async (status) => {
    stub(() => json(status, {}));
    expect(await revokeSession(KEY, SESSION, USER)).toMatchObject({ kind: "upstream", status });
  });

  test("a revoke Clerk cannot answer is upstream", async () => {
    stub((c) => (c.method === "GET" ? json(200, owned) : json(503, {})));
    expect(await revokeSession(KEY, SESSION, USER)).toMatchObject({ kind: "upstream", stage: "revoke", status: 503 });
  });

  test("a session id that is not a Clerk session id never reaches Clerk", async () => {
    const calls = stub(() => json(200, owned));
    expect(await revokeSession(KEY, "sess_1/../../users/user_1", USER)).toEqual({ kind: "gone" });
    expect(await revokeSession(KEY, "", USER)).toEqual({ kind: "gone" });
    expect(calls).toHaveLength(0);
  });
});
