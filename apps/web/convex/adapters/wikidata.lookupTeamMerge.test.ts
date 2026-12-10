/**
 * NEO-91: unit tests for `lookupTeamEnrichment`'s multi-source merge
 * (convex/adapters/wikidata.ts) — ESPN (adapters/espn.ts, current-team
 * location/colors/league) tried first, Wikidata always also queried (only
 * source for yearsActive/wikidataId, and the fallback source for league when
 * ESPN has no match for a defunct/historical team).
 *
 * NEO-771: these cases used to drive `enrichTeam`, the work item behind Team
 * Management's "Discover" button, which was removed (Jason, 2026-12-09). The
 * lookup is still live for Tidy Up and the New team form, so the merge rules
 * are pinned directly on the function, with no Convex runtime.
 *
 * Fetch mocking follows the `vi.stubGlobal("fetch", ...)` convention, routing
 * by URL substring to distinguish ESPN's teams-list endpoint from Wikidata's
 * two distinct SPARQL calls (entity search vs. detail query) on the same
 * `query.wikidata.org` host — the detail query is identified by its unique
 * `wdt:P118`/`wdt:P571` predicates, which the search query never contains.
 */

import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { __resetEspnTeamListCache } from "./espn";
import {
  __setEmptySearchReaskBackoffForTests,
  lookupTeamEnrichment,
} from "./wikidata";

// NEO-413: no real 1.5 s pause before an empty search is re-asked.
beforeAll(() => __setEmptySearchReaskBackoffForTests(0));
afterAll(() => __setEmptySearchReaskBackoffForTests(undefined));

const BASEBALL = {
  label: "Baseball",
  wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
  espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
};

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

type EspnFixtureTeam = {
  id?: string;
  displayName?: string;
  location?: string;
  color?: string;
  alternateColor?: string;
};

function makeEspnListBody(teams: EspnFixtureTeam[]) {
  return { sports: [{ leagues: [{ teams: teams.map((team) => ({ team })) }] }] };
}

type SparqlBindingFixture = { type: string; value: string };

function uriBinding(qid: string): SparqlBindingFixture {
  return { type: "uri", value: `http://www.wikidata.org/entity/${qid}` };
}
function literalBinding(value: string): SparqlBindingFixture {
  return { type: "literal", value };
}

function makeSparqlSearchBody(qid: string | null) {
  return { results: { bindings: qid ? [{ team: uriBinding(qid) }] : [] } };
}

/**
 * NEO-236: the detail query no longer ASKS for P159/P276 — Wikidata's
 * headquarters is not the place part of a team name ("Nishi-Shinjuku" for the
 * Chiba Lotte Marines), and this fixture offers no way to pretend otherwise.
 * `location` comes from ESPN or nowhere.
 */
function makeSparqlDetailBody(opts: {
  league?: string;
  inceptionYear?: number;
  dissolvedYear?: number;
}) {
  const row: Record<string, SparqlBindingFixture> = {};
  if (opts.league !== undefined) row.leagueLabel = literalBinding(opts.league);
  if (opts.inceptionYear !== undefined) {
    row.inception = literalBinding(`${opts.inceptionYear}-01-01T00:00:00Z`);
  }
  if (opts.dissolvedYear !== undefined) {
    row.dissolved = literalBinding(`${opts.dissolvedYear}-01-01T00:00:00Z`);
  }
  return { results: { bindings: Object.keys(row).length ? [row] : [] } };
}

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

/**
 * Routes a stubbed global `fetch` by URL substring:
 *  - `site.web.api.espn.com` → the ESPN current-teams-list response
 *  - `query.wikidata.org` with `wdt:P118`/`wdt:P571` in the decoded query
 *    string → the Wikidata *detail* query
 *  - any other `query.wikidata.org` call → the Wikidata *search* query
 *    (findTeamQid's EntitySearch lookup)
 */
function makeFetchStub(opts: {
  espnTeams: EspnFixtureTeam[];
  wikidataQid: string | null;
  wikidataDetail?: Parameters<typeof makeSparqlDetailBody>[0];
  onSparql?: (decoded: string) => void;
}): typeof fetch {
  return (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("site.web.api.espn.com")) {
      return jsonResponse(makeEspnListBody(opts.espnTeams));
    }
    if (u.includes("query.wikidata.org")) {
      const decoded = decodeURIComponent(u);
      opts.onSparql?.(decoded);
      const isDetailQuery = decoded.includes("wdt:P118") || decoded.includes("wdt:P571");
      if (isDetailQuery) {
        return jsonResponse(makeSparqlDetailBody(opts.wikidataDetail ?? {}));
      }
      return jsonResponse(makeSparqlSearchBody(opts.wikidataQid));
    }
    throw new Error(`unexpected fetch url in lookupTeamEnrichment test: ${u}`);
  }) as unknown as typeof fetch;
}

// NEO-236: `fetchEspnTeamList` memoises per league path for the life of the
// module, and every case here stubs a different ESPN body for "baseball/mlb".
beforeEach(() => {
  __resetEspnTeamListCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lookupTeamEnrichment: merging ESPN and Wikidata", () => {
  test("ESPN matches AND Wikidata matches: location/league/colors from ESPN, yearsActive/wikidataId from Wikidata, espnId carried", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchStub({
        espnTeams: [
          {
            id: "20",
            displayName: "Washington Nationals",
            location: "Washington",
            color: "0d2340",
            alternateColor: "ba122b",
          },
        ],
        wikidataQid: "Q1421",
        wikidataDetail: { league: "National League", inceptionYear: 1969 },
      }),
    );

    const result = await lookupTeamEnrichment("Washington Nationals", BASEBALL);

    // ESPN wins for league; NEO-236 makes it the ONLY source for location.
    expect(result!.league).toBe("Major League Baseball");
    expect(result!.location).toBe("Washington");
    expect(result!.colors).toEqual({ primary: "#0d2340", secondary: "#ba122b" });
    // Wikidata is the only source for yearsActive/wikidataId.
    expect(result!.yearsActive?.from).toBe(1969);
    expect(result!.yearsActive?.to).toBeUndefined();
    expect(result!.wikidataId).toBe("Q1421");
    expect(result!.espnId).toBe("20");
  });

  test("ESPN matches, Wikidata has no QID at all: ESPN's location/league/espnId, no wikidataId, no yearsActive", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchStub({
        espnTeams: [
          {
            id: "20",
            displayName: "Washington Nationals",
            location: "Washington",
            color: "0d2340",
            alternateColor: "ba122b",
          },
        ],
        wikidataQid: null,
      }),
    );

    const result = await lookupTeamEnrichment("Washington Nationals", BASEBALL);

    expect(result!.league).toBe("Major League Baseball");
    expect(result!.location).toBe("Washington");
    expect(result!.colors).toEqual({ primary: "#0d2340", secondary: "#ba122b" });
    expect(result!.espnId).toBe("20");
    expect(result!.wikidataId).toBeUndefined();
    expect(result!.yearsActive).toBeUndefined();
  });

  test("ESPN has no match (defunct-team-shaped), Wikidata resolves: league and years from Wikidata, NO location, no colors", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchStub({
        // ESPN's current MLB roster simply doesn't contain this defunct
        // franchise — an empty list is a legitimate "no match" response.
        espnTeams: [],
        wikidataQid: "Q1130155",
        wikidataDetail: {
          league: "National League",
          inceptionYear: 1969,
          dissolvedYear: 2004,
        },
      }),
    );

    const result = await lookupTeamEnrichment("Montreal Expos", BASEBALL);

    expect(result!.league).toBe("National League");
    // NEO-236: no ESPN match means no location. Wikidata is not consulted for
    // it — see the P159/P276 test below.
    expect(result!.location).toBeUndefined();
    expect(result!.yearsActive).toEqual({ from: 1969, to: 2004 });
    expect(result!.wikidataId).toBe("Q1130155");
    expect(result!.espnId).toBeUndefined();
    expect(result!.colors).toBeUndefined();
  });

  test("neither source matches: no answer at all", async () => {
    vi.stubGlobal(
      "fetch",
      makeFetchStub({ espnTeams: [], wikidataQid: null }),
    );

    await expect(
      lookupTeamEnrichment("Some Unresolvable Team", BASEBALL),
    ).resolves.toBeNull();
  });

  /**
   * NEO-236 — Wikidata is not a location source, and the query no longer even
   * asks.
   *
   * P159 (headquarters), falling back to P276, used to become
   * `teams.location`. The dev data showed what that produced — "Nishi-Shinjuku"
   * for the Chiba Lotte Marines, "Aichi Prefecture" for the Chunichi Dragons,
   * "Tokorozawa" for the Saitama Seibu Lions. None of those is the word at the
   * front of the team's name, which is the only thing `location` means.
   *
   * Asserting on the outgoing SPARQL rather than on the absent value, because
   * removing the properties from the query is the durable version of the
   * decision: a value nothing asks for cannot be reintroduced by a later edit
   * that "just wires up the binding we already fetch".
   */
  test("the detail SPARQL does not ask for P159/P276 at all", async () => {
    const sparqlQueries: string[] = [];
    vi.stubGlobal(
      "fetch",
      makeFetchStub({
        espnTeams: [],
        wikidataQid: "Q1130155",
        wikidataDetail: { league: "National League", inceptionYear: 1969 },
        onSparql: (decoded) => sparqlQueries.push(decoded),
      }),
    );

    const result = await lookupTeamEnrichment("Montreal Expos", BASEBALL);

    expect(sparqlQueries.length).toBeGreaterThan(0);
    for (const query of sparqlQueries) {
      expect(query).not.toContain("P159");
      expect(query).not.toContain("P276");
    }
    expect(result!.location).toBeUndefined();
  });
});
