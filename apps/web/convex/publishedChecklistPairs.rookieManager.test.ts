/**
 * NEO-715 — `applyPublishedChecklistPairs` with a rookie or manager row: the
 * answer carries `isRookie` / `isManager` (claims about the card, like
 * `isProspect`) and changes no team and no player. Through the real action, so
 * a hand-kept validator copy that misses a field fails here.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_pairs_rookie_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_pairs_rookie_001",
  role: "admin",
};

type Row = {
  number: string;
  players: string[];
  teams: string[];
  noTeam?: boolean;
  prospect?: boolean;
  rookie?: boolean;
  manager?: boolean;
};

async function answerFor(row: Partial<Row>, cardTeams: string[] = []) {
  const t = convexTest(schema, modules);
  const setId = await t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: 1,
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2026",
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: 1,
    });
    return ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "2026 BBM",
      platformData: {},
      parentId: yearId,
      children: [],
      lastUpdated: 1,
    });
  });
  const [answer] = await t
    .withIdentity(ADMIN)
    .action(api.publishedChecklistPairs.applyPublishedChecklistPairs, {
      selectorOptionId: setId,
      pairs: [
        {
          card: { players: ["Ryuta Inagawa"], teams: cardTeams },
          row: { number: "104", players: ["Ryuta Inagawa"], teams: [], ...row },
        },
      ],
    });
  return answer;
}

describe("applyPublishedChecklistPairs: rookie and manager rows", () => {
  test("a rookie row answers isRookie and nothing else", async () => {
    expect(await answerFor({ rookie: true })).toEqual({ isRookie: true });
  });

  test("a manager row answers isManager and nothing else", async () => {
    expect(await answerFor({ manager: true })).toEqual({ isManager: true });
  });

  test("both claims, with a Prospect claim beside them, ride together", async () => {
    expect(await answerFor({ rookie: true, manager: true, prospect: true, noTeam: true })).toEqual({
      teams: [],
      teamLookup: "checklist",
      isProspect: true,
      isRookie: true,
      isManager: true,
    });
  });

  test("a false claim is no claim", async () => {
    expect(await answerFor({ rookie: false, manager: false })).toEqual({});
  });

  test("the claims ride along a team conflict and never change the card's team", async () => {
    const answer = await answerFor({ rookie: true, teams: ["Tigers"] }, ["Giants"]);
    expect(answer).toEqual({
      checklistConflict: { teams: { marketplace: ["Giants"], checklist: ["Tigers"] } },
      isRookie: true,
    });
    expect(answer).not.toHaveProperty("teams");
  });

  test("a row with neither claim answers neither", async () => {
    const answer = await answerFor({});
    expect(answer).not.toHaveProperty("isRookie");
    expect(answer).not.toHaveProperty("isManager");
  });
});
