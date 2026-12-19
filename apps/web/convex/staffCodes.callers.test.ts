/**
 * NEO-915 — the adapters' ACTIONS read the staff codes from the table once and
 * parse every row with them: an added code comes off a name, a removed one
 * stays, and an empty table is the starting codes (MGR among them). The pure
 * parsers are pinned beside their own tests; this runs the two fetch actions
 * end to end through `internal.staffCodes.codesInForce`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_user_staff_codes_callers",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_staff_codes_callers",
  name: "Admin",
  role: "admin",
};

/** The credentials layer is not under test: hand both adapters a token. */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => ({ token: "test-token" }),
  });
  return {
    ...actual,
    getSiteToken,
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (getSiteToken as unknown as { _handler: (c: unknown, a: { site: string }) => unknown })._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});

// See fetchBscChecklist.fanOut.test.ts: warm the mocked module before any test.
await import("./credentials");

const live: Array<ReturnType<typeof convexTest>> = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const PRINTED = ["Pete Rose MGR", "Pat Smith TRAINR", "Jacoby Dale HC / TA"];

describe("fetchBscChecklist reads the staff codes from the table", () => {
  const SCOPE = { sport: ["baseball"], year: ["1996"], setName: ["score"], variant: ["insert"] };
  const fetchPlayers = async (t: ReturnType<typeof convexTest>) => {
    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(
          JSON.stringify(PRINTED.map((players, i) => ({ id: `c-${i}`, cardNo: String(i + 1), players, setName: "score" }))),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch,
    );
    const result = await t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
      parentFilters: { sport: "Baseball", year: "1996", setName: "Score", variantType: "insert" },
      facetFilters: { ...SCOPE, variantName: ["dugout"] },
      sourceFacet: "variantName",
    });
    expect(result.success).toBe(true);
    return result.cards.map((c) => [c.cardName, c.players, c.attributes]);
  };

  test("an empty table is the starting codes: MGR, HC and TA come off, a new code does not yet", async () => {
    const t = newT();
    expect(await fetchPlayers(t)).toEqual([
      ["Pete Rose", ["Pete Rose"], undefined],
      ["Pat Smith TRAINR", ["Pat Smith TRAINR"], undefined],
      ["Jacoby Dale", ["Jacoby Dale"], undefined],
    ]);
  });

  test("an added code comes off and a removed one stays", async () => {
    const t = newT();
    await t.withIdentity(ADMIN).mutation(api.staffCodes.add, { code: "TRAINR" });
    await t.withIdentity(ADMIN).mutation(api.staffCodes.remove, { code: "MGR" });
    await t.withIdentity(ADMIN).mutation(api.staffCodes.remove, { code: "HC" });
    expect(await fetchPlayers(t)).toEqual([
      ["Pete Rose MGR", ["Pete Rose MGR"], undefined],
      ["Pat Smith", ["Pat Smith"], undefined],
      ["Jacoby Dale HC", ["Jacoby Dale HC"], undefined],
    ]);
  });
});

describe("fetchSportLotsChecklist reads the staff codes from the table", () => {
  const row = (num: string, desc: string) =>
    `<td class="smallleft">${num}</td>\n<td class="smallleft">${desc}</td>`;
  const fetchCards = async (t: ReturnType<typeof convexTest>) => {
    const html = PRINTED.map((p, i) => row(String(i + 1), `2026 Topps #${i + 1} ${p}`)).join("\n");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const start = Number(new URLSearchParams(String(init.body)).get("start"));
        return new Response(start === 1 ? html : "", { status: 200 });
      }),
    );
    const result = await t.withIdentity(ADMIN).action(api.adapters.sportlots.fetchSportLotsChecklist, {
      parentFilters: {},
      platformFilters: { variantType: "555" },
    });
    expect(result.success).toBe(true);
    return result.cards.map((c) => [c.cardName, c.players]);
  };

  test("an empty table is the starting codes", async () => {
    const t = newT();
    expect(await fetchCards(t)).toEqual([
      ["Pete Rose", ["Pete Rose"]],
      ["Pat Smith TRAINR", ["Pat Smith TRAINR"]],
      ["Jacoby Dale", ["Jacoby Dale"]],
    ]);
  });

  test("an added code comes off and a removed one stays", async () => {
    const t = newT();
    await t.withIdentity(ADMIN).mutation(api.staffCodes.add, { code: "TRAINR" });
    await t.withIdentity(ADMIN).mutation(api.staffCodes.remove, { code: "MGR" });
    await t.withIdentity(ADMIN).mutation(api.staffCodes.remove, { code: "HC" });
    // The card's title keeps a removed code (the table decides that), but SportLots'
    // player list still drops "MGR" and "HC": that is parseSlSubjects' own rule 7, a
    // trailing 2-3 capital letters is SportLots' team abbreviation, and origin/main
    // drops any such token from `players` whether or not it is a staff code. A table
    // edit does not reach it. "Pat Smith TRAINR" (6 letters) is not caught by it, so
    // it follows the table.
    expect(await fetchCards(t)).toEqual([
      ["Pete Rose MGR", ["Pete Rose"]],
      ["Pat Smith", ["Pat Smith"]],
      ["Jacoby Dale HC", ["Jacoby Dale"]],
    ]);
  });
});
