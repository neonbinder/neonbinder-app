/**
 * NEO-915 - the main BSC and SportLots fetches read the tags a name's end may hold
 * once, from the Tags list. When that read fails the fetch fails: no card comes
 * back, and no other list (the starting tags, an empty one) stands in, because a
 * card parsed with a list nobody chose is stored with the wrong name and tags.
 *
 * Runs both REAL adapter actions with only `fetch`, the credentials layer and the
 * tag read stubbed, as `sportlots.staffCodes.test.ts` does.
 *
 * Lives at the convex/ ROOT for the import.meta.glob reason documented at the
 * top of `convex/sportlots.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_user_871",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_871",
  name: "Admin",
  role: "admin",
};

/** The credentials layer is not under test — hand each adapter a token. */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async (_ctx, { site }: { site: string }) => ({
      token: `test-${site}-token`,
    }),
  });
  return {
    ...actual,
    getSiteToken,
    // NEO-605: the BSC adapter reads the token by calling this directly,
    // not through `runAction(getSiteToken)`; the same stub answers both.
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (getSiteToken as unknown as { _handler: (c: unknown, a: { site: string }) => unknown })._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
    authenticateSportlots: internalAction({
      args: {},
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});

// Warm the mocked module once, before any test runs. The adapters import
// "./credentials" and convex-test's function loader imports it too, and when
// those two first imports overlap (a BSC and a SportLots side fetched together)
// vitest builds the async factory twice, and one importer can fall through to
// the REAL module, so the adapter reads a real token and the sync ends in
// "error". Vitest's own mocker says this does not work for concurrent imports.
// Awaiting it here caches the mocked module before anything can race.
await import("./credentials");

afterEach(() => {
  vi.unstubAllGlobals();
});


const tagRead = vi.hoisted(() => ({ fail: true, calls: 0 }));
vi.mock("./lib/nameTagAction", () => ({
  readNameTagsForAction: async () => {
    tagRead.calls += 1;
    if (tagRead.fail) throw new Error("tags read failed");
    const { STARTING_NAME_TAGS } = await import("../lib/cards/staff-code-tokens");
    return STARTING_NAME_TAGS;
  },
}));

function stubMarketplaces(): void {
  const bscRows = [{ id: "bsc-2", cardNo: "2", players: "Jacoby Dale HC / TA", setName: "topps" }];
  const slHtml = `<table><tr><td class="smallleft">2</td><td class="smallleft">Jacoby Dale HC / TA</td></tr></table>`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const href = String(url instanceof Request ? url.url : url);
      if (href.includes("sportlots")) {
        return new Response(slHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      return new Response(JSON.stringify(bscRows), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}

const bscCall = (t: ReturnType<typeof convexTest>) =>
  t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: { sport: "Baseball", year: "2025", setName: "Topps" },
    facetFilters: { sport: ["baseball"], year: ["2025"], setName: ["topps"], variant: ["base"] },
  });
const slCall = (t: ReturnType<typeof convexTest>) =>
  t.withIdentity(ADMIN).action(api.adapters.sportlots.fetchSportLotsChecklist, {
    parentFilters: { sport: "Baseball", year: "2025", setName: "Topps" },
    platformFilters: { variantType: "12345" },
  });

describe("the main fetches when the Tags list cannot be read (NEO-915)", () => {
  test("BSC fails with no cards, and no list stands in", async () => {
    tagRead.fail = true;
    stubMarketplaces();
    const result = await bscCall(convexTest(schema, modules));
    expect(result.success).toBe(false);
    expect(result.cards).toEqual([]);
  });

  test("SportLots fails with no cards, and no list stands in", async () => {
    tagRead.fail = true;
    stubMarketplaces();
    const result = await slCall(convexTest(schema, modules));
    expect(result.success).toBe(false);
    expect(result.cards).toEqual([]);
  });

  test("the same fetches read the codes off the name once the read works", async () => {
    tagRead.fail = false;
    stubMarketplaces();
    const t = convexTest(schema, modules);
    const bsc = await bscCall(t);
    const sl = await slCall(t);
    expect(bsc.success).toBe(true);
    expect(bsc.cards[0].players).toEqual(["Jacoby Dale"]);
    expect(sl.success).toBe(true);
    expect(sl.cards[0].players).toEqual(["Jacoby Dale"]);
  });
});
