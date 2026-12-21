/**
 * NEO-743 — `applyPublishedChecklistPairs` with a row that prints card-type
 * chips: the answer carries them as `claimedChips` (a claim about the card,
 * like `isManager`) and changes no team and no player. Through the real action,
 * so a hand-kept validator copy that misses `chips` fails here.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_pairs_chips_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_pairs_chips_001",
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
  chips?: string[];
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

describe("applyPublishedChecklistPairs: card-type chip rows", () => {
  test("a row's chips answer claimedChips and nothing else", async () => {
    expect(await answerFor({ chips: ["LL", "CL"] })).toEqual({ claimedChips: ["CL", "LL"] });
  });

  test("they ride beside the other claims", async () => {
    expect(await answerFor({ chips: ["AS"], rookie: true, manager: true })).toEqual({
      isRookie: true,
      isManager: true,
      claimedChips: ["AS"],
    });
  });

  test("they ride along a team conflict and never change the card's team", async () => {
    const answer = await answerFor({ chips: ["LL"], teams: ["Tigers"] }, ["Giants"]);
    expect(answer).toEqual({
      checklistConflict: { teams: { marketplace: ["Giants"], checklist: ["Tigers"] } },
      claimedChips: ["LL"],
    });
    expect(answer).not.toHaveProperty("teams");
  });

  test("a row with no chips, or an empty list, answers none", async () => {
    expect(await answerFor({})).not.toHaveProperty("claimedChips");
    expect(await answerFor({ chips: [] })).not.toHaveProperty("claimedChips");
  });

  test("a token that is not a tag NeonBinder can read refuses the link, as the upload does", async () => {
    await expect(answerFor({ chips: ["SSP"] })).rejects.toThrow(/claims a tag NeonBinder cannot read/);
  });
});
