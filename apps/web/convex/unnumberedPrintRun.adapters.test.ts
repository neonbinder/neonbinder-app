/**
 * NEO-714 - a trailing "PR25812" / "PR: 25,812" comes off the name at the
 * adapters and rides as `unnumberedPrintRun`, never as a serial /N.
 *
 *   - BSC: `parsePlayersField` (team-card, paren / multi-player and plain
 *     branches) and the card map of `fetchBscChecklist`.
 *   - SportLots: `tokenizeSlDescription`, through `walkSlListcards` (it is
 *     private), with the other markers and a /N around it.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { parsePlayersField as parsePlayersFieldWith } from "./adapters/buysportscards";
import { walkSlListcards } from "./adapters/sportlots";
import { STARTING_STAFF_CODE_SET, type StaffCodeSet } from "../lib/cards/staff-code-tokens";

/** NEO-915: the codes in force are a required argument; these tests read with the starting codes unless one says so. */
const parsePlayersField = (raw: string, staffCodes: StaffCodeSet = STARTING_STAFF_CODE_SET) =>
  parsePlayersFieldWith(raw, staffCodes);

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_unnum_pr_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_unnum_pr_001",
  name: "Admin User",
  role: "admin",
};

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => ({ token: "bsc-token" }),
  });
  return {
    ...actual,
    getSiteToken,
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (getSiteToken as unknown as { _handler: (c: unknown, a: { site: string }) => unknown })._handler(ctx, { site }),
  };
});

// Warm the mocked module once so a concurrent first import cannot fall through
// to the real one (see baseMatchProbe.reauth.test.ts).
await import("./credentials");

beforeEach(() => {
  for (const m of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parsePlayersField - unnumbered print run (NEO-714)", () => {
  test("a plain name loses the run and reports it", () => {
    expect(parsePlayersField("Shohei Ohtani PR25812")).toEqual({
      players: ["Shohei Ohtani"],
      teams: [],
      unnumberedPrintRun: 25812,
    });
  });

  test.each(["PR: 25,812", "PR 25812", "PR:25812", "pr25812"])("variant %j parses", (marker) => {
    expect(parsePlayersField(`Shohei Ohtani ${marker}`)).toEqual({
      players: ["Shohei Ohtani"],
      teams: [],
      unnumberedPrintRun: 25812,
    });
  });

  test("a multi-player list takes it off the last name only", () => {
    expect(parsePlayersField("Mike Trout, Shohei Ohtani PR500")).toEqual({
      players: ["Mike Trout", "Shohei Ohtani"],
      teams: [],
      unnumberedPrintRun: 500,
    });
  });

  test("a team card keeps the team and takes the run off before the TC suffix is read", () => {
    expect(parsePlayersField("Kansas City Royals TC PR500")).toEqual({
      players: ["Kansas City Royals"],
      teams: ["Kansas City Royals"],
      unnumberedPrintRun: 500,
    });
  });

  test("a parenthetical player list with a trailing tag takes the run too", () => {
    const out = parsePlayersField(
      "National League Leaders RBI (Kyle Schwarber, Pete Alonso, Juan Soto) LL PR500",
    );
    expect(out.players).toEqual(["Kyle Schwarber", "Pete Alonso", "Juan Soto"]);
    expect(out.unnumberedPrintRun).toBe(500);
    expect(out.namePrefix).toBeDefined();
  });

  test("NEO-790: the token is read mid-name and leaves the name", () => {
    expect(parsePlayersField("Darian PR5493 Mensah")).toMatchObject({
      players: ["Darian Mensah"],
      unnumberedPrintRun: 5493,
    });
    expect(parsePlayersField("Darian Mensah PR: 5,493")).toMatchObject({
      players: ["Darian Mensah"],
      unnumberedPrintRun: 5493,
    });
    // Two different runs: the last is the run; the earlier token stays in the name.
    expect(parsePlayersField("Darian PR100 Mensah PR200")).toMatchObject({
      players: ["Darian PR100 Mensah"],
      unnumberedPrintRun: 200,
    });
  });

  test("no marker means no key, and the old shape is unchanged", () => {
    const out = parsePlayersField("Jonah Tong");
    expect(out).toEqual({ players: ["Jonah Tong"], teams: [] });
    expect("unnumberedPrintRun" in out).toBe(false);
  });

  test.each(["Mike SPR12", "PR12", "Mike Trout PR0", "Mike Trout PR1000001"])(
    "%j is not a run: nothing is reported",
    (raw) => {
      expect(parsePlayersField(raw).unnumberedPrintRun).toBeUndefined();
    },
  );
});

describe("parsePlayersField - a bracketed PR token (NEO-790)", () => {
  test.each(["(PR5493)", "[PR 5493]", "(PR: 5,493)"])("%s is the run and is not a paren list", (marker) => {
    expect(parsePlayersField(`Darian Mensah ${marker}`)).toEqual({
      players: ["Darian Mensah"],
      teams: [],
      unnumberedPrintRun: 5493,
    });
  });

  test("beside a real paren list, only the lone token is the run", () => {
    expect(parsePlayersField("League Leaders (Kyle Schwarber, Pete Alonso) (PR5493)")).toEqual({
      players: ["Kyle Schwarber", "Pete Alonso"],
      teams: [],
      namePrefix: "League Leaders",
      unnumberedPrintRun: 5493,
    });
  });

  test("'(Gold PR500)' is a note with a word in it: no run", () => {
    const out = parsePlayersField("Darian Mensah (Gold PR500)");
    expect(out.unnumberedPrintRun).toBeUndefined();
  });
});

describe("fetchBscChecklist card map - unnumbered print run (NEO-714)", () => {
  async function seedParallel(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const ins = (f: Record<string, unknown>) =>
        ctx.db.insert("selectorOptions", {
          platformData: {},
          children: [],
          lastUpdated: 1,
          ...f,
        } as never);
      const sport = await ins({ level: "sport", value: "Baseball", platformData: { bsc: { b0: "baseball" } } });
      const year = await ins({ level: "year", value: "2024", parentId: sport, platformData: { bsc: { b0: "2024" } } });
      const brand = await ins({ level: "manufacturer", value: "Topps", parentId: year });
      const set = await ins({
        level: "setName",
        value: "Topps Chrome",
        parentId: brand,
        platformData: { bsc: { b0: "topps-chrome" } },
      });
      await ins({
        level: "variantType",
        value: "Parallel",
        parentId: set,
        platformData: { bsc: { b0: "parallel" } },
        platformFacets: { bsc: { b0: "variant" } },
      });
    });
  }

  test("a card whose players end in PR25812 carries it, and the name is clean; a /N card keeps its serial run apart", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify([
            { id: "r-1", cardNo: "1", players: "Shohei Ohtani PR: 25,812" },
            { id: "r-2", cardNo: "2", players: "Mike Trout" },
            { id: "r-3", cardNo: "3", players: "Juan Soto", printRun: 99 },
          ]),
          { status: 200 },
        ),
      ),
    );
    const t = convexTest(schema, modules);
    await seedParallel(t);

    const res = await t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
      parentFilters: {},
      facetFilters: {
        sport: ["baseball"],
        year: ["2024"],
        setName: ["topps-chrome"],
        variant: ["parallel"],
        variantName: ["gold"],
      },
    });

    expect(res.success).toBe(true);
    const cards = res.cards as Array<Record<string, unknown>>;
    const byNo = (n: string) => cards.find((c) => c.cardNumber === n)!;
    expect(byNo("1")).toMatchObject({ players: ["Shohei Ohtani"], unnumberedPrintRun: 25812 });
    expect(byNo("1").printRun).toBeUndefined();
    expect(byNo("1").cardName).not.toMatch(/PR/);
    expect("unnumberedPrintRun" in byNo("2")).toBe(false);
    expect(byNo("2").players).toEqual(["Mike Trout"]);
  });

  test("NEO-790: a PR attribute token is the card's run and leaves attributes; a name run wins; SN stays serial", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify([
            { id: "a-1", cardNo: "1", players: "Darian Mensah", playerAttribute: "PR5493" },
            { id: "a-2", cardNo: "2", players: "Mike Trout", playerAttribute: "AU, PR500" },
            { id: "a-3", cardNo: "3", players: "Juan Soto PR: 25,812", playerAttribute: "PR5493" },
            { id: "a-4", cardNo: "4", players: "Bo Bichette", playerAttribute: "RC, SN25" },
            { id: "a-5", cardNo: "5", players: "Cal Raleigh", playerAttribute: "PR" },
          ]),
          { status: 200 },
        ),
      ),
    );
    const t = convexTest(schema, modules);
    await seedParallel(t);

    const res = await t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
      parentFilters: {},
      facetFilters: {
        sport: ["baseball"],
        year: ["2024"],
        setName: ["topps-chrome"],
        variant: ["parallel"],
        variantName: ["gold"],
      },
    });

    expect(res.success).toBe(true);
    const cards = res.cards as Array<Record<string, unknown>>;
    const byNo = (n: string) => cards.find((c) => c.cardNumber === n)!;
    expect(byNo("1").unnumberedPrintRun).toBe(5493);
    expect(byNo("1").attributes ?? []).toEqual([]);
    expect(byNo("1").printRun).toBeUndefined();
    expect(byNo("2").unnumberedPrintRun).toBe(500);
    expect(byNo("2").attributes).toEqual(["AU"]);
    expect(byNo("3").unnumberedPrintRun).toBe(25812);
    expect(byNo("3").players).toEqual(["Juan Soto"]);
    expect(byNo("3").attributes ?? []).toEqual([]);
    expect(byNo("4").printRun).toBe(25);
    expect("unnumberedPrintRun" in byNo("4")).toBe(false);
    expect(byNo("4").attributes).toEqual(["RC", "NUM"]);
    expect("unnumberedPrintRun" in byNo("5")).toBe(false);
    expect(byNo("5").attributes).toEqual(["PR"]);
  });
});

describe("walkSlListcards - unnumbered print run (NEO-714)", () => {
  const row = (num: string, desc: string) =>
    `<td class="smallleft">${num}</td>\n<td class="smallleft">${desc}</td>`;

  async function walk(...rows: string[]) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const start = Number(new URLSearchParams(String(init.body)).get("start"));
        return new Response(start === 1 ? rows.join("\n") : "", { status: 200 });
      }),
    );
    const walked = await walkSlListcards("PHPSESSID=x", "555", { staffCodes: STARTING_STAFF_CODE_SET, maxPages: 5 });
    if (!("cards" in walked)) throw new Error("expected a successful walk");
    return walked.cards;
  }

  test("a trailing PR run leaves the name and is no /N", async () => {
    const [card] = await walk(row("11", "2021 Topps Heritage #11 Shohei Ohtani PR25812"));
    expect(card).toMatchObject({ players: ["Shohei Ohtani"], unnumberedPrintRun: 25812 });
    expect(card.printRun).toBeUndefined();
    expect(card.attributes ?? []).not.toContain("NUM");
    expect(card.cardName).not.toMatch(/PR/);
  });

  test.each(["PR: 25,812", "PR 25812", "pr25812"])("variant %j parses", async (marker) => {
    const [card] = await walk(row("11", `#11 Shohei Ohtani ${marker}`));
    expect(card).toMatchObject({ players: ["Shohei Ohtani"], unnumberedPrintRun: 25812 });
  });

  test("RC after the run still lets the run be the last token of the name", async () => {
    const [card] = await walk(row("11", "#11 Shohei Ohtani PR25812 RC"));
    expect(card).toMatchObject({ players: ["Shohei Ohtani"], unnumberedPrintRun: 25812 });
    expect(card.attributes).toContain("RC");
  });

  test("RC before the run parses the same", async () => {
    const [card] = await walk(row("11", "#11 Shohei Ohtani RC PR25812"));
    expect(card).toMatchObject({ players: ["Shohei Ohtani"], unnumberedPrintRun: 25812 });
    expect(card.attributes).toContain("RC");
  });

  test("a card with a /N and a PR run keeps both, each in its own field", async () => {
    const [card] = await walk(row("11", "#11 Shohei Ohtani /99 PR25812"));
    expect(card).toMatchObject({ players: ["Shohei Ohtani"], printRun: 99, unnumberedPrintRun: 25812 });
    expect(card.attributes).toContain("NUM");
  });

  test("NEO-790: the token is read mid-description, with the markers around it", async () => {
    const [card] = await walk(row("11", "#11 Darian PR: 5,493 Mensah RC"));
    expect(card).toMatchObject({ players: ["Darian Mensah"], unnumberedPrintRun: 5493 });
    expect(card.attributes).toContain("RC");
    expect(card.attributes ?? []).not.toContain("NUM");
    expect(card.printRun).toBeUndefined();
  });

  test.each(["(PR5493)", "[PR 5493]", "(PR: 5,493)"])("NEO-790: a bracketed %s is the run and leaves with its brackets", async (marker) => {
    const [card] = await walk(row("11", `#11 Darian Mensah ${marker} RC`));
    expect(card).toMatchObject({ players: ["Darian Mensah"], unnumberedPrintRun: 5493 });
    expect(card.attributes).toContain("RC");
    expect(card.cardName).not.toMatch(/PR|[()[\]]/);
  });

  // SportLots prints no team, only a 2-3 letter code glued on. The code is
  // dropped as it always was; the run beside it is still read.
  test("NEO-790: a team code beside the run does not hide it", async () => {
    const [card] = await walk(row("11", "#11 Darian Mensah MIA PR5493"));
    expect(card).toMatchObject({ players: ["Darian Mensah"], unnumberedPrintRun: 5493 });
    expect(card.teams ?? []).toEqual([]);
  });

  test("NEO-790: '(Gold PR500)' is not read", async () => {
    const [card] = await walk(row("11", "#11 Darian Mensah (Gold PR500)"));
    expect(card.unnumberedPrintRun).toBeUndefined();
  });

  test("a plain card carries no unnumberedPrintRun key", async () => {
    const [card] = await walk(row("11", "#11 Mike Trout"));
    expect("unnumberedPrintRun" in card).toBe(false);
  });

  test.each(["Mike SPR12", "Mike Trout PR0", "Mike Trout PR1000001"])("%j is not a run", async (desc) => {
    const [card] = await walk(row("11", `#11 ${desc}`));
    expect(card.unnumberedPrintRun).toBeUndefined();
  });
});
