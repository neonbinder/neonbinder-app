/**
 * NEO-790 - BSC's `teamName` is read for attributes the way its player name is.
 * Jason: "this is true of all attributes not just Print Run". A "PR5493" (any
 * form, bracketed too) and the TRAILING chip letters come off the team value
 * and ride as the card's attribute tokens; a value that is nothing but tokens
 * is no team; a club whose name merely holds the letters stays whole.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { takeBscTeamAttributeTokens } from "./adapters/buysportscards";
import { STARTING_NAME_TAGS } from "../lib/cards/staff-code-tokens";
import { normalizeBscAttributeTokens } from "./lib/bscAttributeTokens";
import { resetBscInflightForTests } from "./lib/bscCallTelemetry";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

describe("takeBscTeamAttributeTokens", () => {
  test("only a chip on the list comes off a team text (NEO-915)", () => {
    const noLl = new Set([...STARTING_NAME_TAGS].filter((token) => token !== "LL"));
    expect(takeBscTeamAttributeTokens("Seattle Mariners LL", noLl)).toEqual({ team: "Seattle Mariners LL", tokens: [] });
    expect(takeBscTeamAttributeTokens("Seattle Mariners LL", STARTING_NAME_TAGS)).toEqual({
      team: "Seattle Mariners",
      tokens: ["LL"],
    });
  });

  test.each([
    ["Seattle Mariners PR5493", "Seattle Mariners", ["PR5493"]],
    ["Seattle Mariners PR: 5,493", "Seattle Mariners", ["PR5493"]],
    ["Seattle Mariners (PR5493)", "Seattle Mariners", ["PR5493"]],
    ["Seattle Mariners [PR 5493]", "Seattle Mariners", ["PR5493"]],
    ["Seattle Mariners LL", "Seattle Mariners", ["LL"]],
    ["Seattle Mariners AS TC", "Seattle Mariners", ["TC", "AS"]],
    ["Seattle Mariners PR5493 LL", "Seattle Mariners", ["PR5493", "LL"]],
  ])("%j", (input, team, tokens) => {
    expect(takeBscTeamAttributeTokens(input, STARTING_NAME_TAGS)).toEqual({ team, tokens });
  });

  test.each(["PR5493", "(PR 5493)", "LL", "PR5493 LL"])("a value that is only tokens (%j) is no team", (input) => {
    expect(takeBscTeamAttributeTokens(input, STARTING_NAME_TAGS).team).toBe("");
  });

  test.each(["Seattle Mariners", "AS Roma", "AS Monaco", "CO Smith", "Miami Hurricanes", "Prince Rupert Rampage"])(
    "a team that must stay whole: %j",
    (input) => {
      expect(takeBscTeamAttributeTokens(input, STARTING_NAME_TAGS)).toEqual({ team: input, tokens: [] });
    },
  );

  test("a PR in brackets with other words is not read: '(Gold PR500)' stays", () => {
    expect(takeBscTeamAttributeTokens("Seattle Mariners (Gold PR500)", STARTING_NAME_TAGS)).toEqual({
      team: "Seattle Mariners (Gold PR500)",
      tokens: [],
    });
  });

  test("two different runs: the last is the run, the earlier token stays in the team text", () => {
    expect(takeBscTeamAttributeTokens("Seattle PR100 Mariners PR200", STARTING_NAME_TAGS)).toEqual({
      team: "Seattle PR100 Mariners",
      tokens: ["PR200"],
    });
  });

  test("the tokens normalise to the card's NB attributes: the run is unnumbered, a chip is a chip", () => {
    const { tokens } = takeBscTeamAttributeTokens("Seattle Mariners PR5493 LL", STARTING_NAME_TAGS);
    expect(normalizeBscAttributeTokens(tokens)).toEqual({
      attributes: ["LL"],
      unnumberedPrintRun: 5493,
    });
  });
});

describe("fetchBscCardTeamNames reads the team value's attribute tokens", () => {
  beforeEach(() => {
    resetBscInflightForTests();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function lookup(payload: { teamName: string; playerAttribute?: string }) {
    vi.stubEnv("CONVEX_CLOUD_URL", "https://happy-otter-123.convex.cloud");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(payload)));
    const t = convexTest(schema, modules);
    const [answer] = await t.action(internal.adapters.buysportscards.fetchBscCardTeamNames, {
      bscCardIds: ["1"],
    });
    return answer;
  }

  test("'Seattle Mariners PR5493' is the team Seattle Mariners and a PR token", async () => {
    expect(await lookup({ teamName: "Seattle Mariners PR5493" })).toMatchObject({
      success: true,
      rawTeamName: "Seattle Mariners",
      teamNames: ["Seattle Mariners"],
      attributeTokens: ["PR5493"],
    });
  });

  test("a trailing chip and a bracketed run, beside BSC's own attribute tokens", async () => {
    expect(await lookup({ teamName: "Seattle Mariners (PR5493) LL", playerAttribute: "RC, SP" })).toMatchObject({
      rawTeamName: "Seattle Mariners",
      teamNames: ["Seattle Mariners"],
      attributeTokens: ["RC", "SP", "PR5493", "LL"],
    });
  });

  test.each(["No Team", "No NFL Team", "N/A", "No NFL Team PR5493"])(
    "NEO-1109: a placeholder (%j) names no team",
    async (teamName) => {
      const answer = await lookup({ teamName });
      expect(answer).toMatchObject({ success: true, rawTeamName: "", teamNames: [] });
    },
  );

  test.each(["All Star Team", "Gatorade", "No. 1 Team"])("NEO-1109: %j is not a placeholder", async (teamName) => {
    expect(await lookup({ teamName })).toMatchObject({ rawTeamName: teamName, teamNames: [teamName] });
  });

  test("a value that is only a PR token is no team (and 'PR 5493' with a space too)", async () => {
    for (const teamName of ["PR5493", "PR 5493", "[PR: 5,493]"]) {
      expect(await lookup({ teamName })).toMatchObject({
        success: true,
        rawTeamName: "",
        teamNames: [],
        attributeTokens: ["PR5493"],
      });
    }
  });

  test("the attribute-label case still works: 'AU  SN1' is no team, its tokens are the card's", async () => {
    expect(await lookup({ teamName: "AU  SN1" })).toMatchObject({
      rawTeamName: "",
      teamNames: [],
      attributeTokens: ["AU", "SN1"],
    });
  });

  test("a club whose name holds chip letters stays whole", async () => {
    expect(await lookup({ teamName: "AS Roma" })).toMatchObject({
      rawTeamName: "AS Roma",
      teamNames: ["AS Roma"],
      attributeTokens: [],
    });
  });

  test("a run on the team and a different run in BSC's tokens: the team's token comes last, so its run wins and the other stays raw", async () => {
    const answer = await lookup({ teamName: "Seattle Mariners PR200", playerAttribute: "PR100" });
    expect(normalizeBscAttributeTokens(answer.attributeTokens)).toEqual({
      attributes: ["PR100"],
      unnumberedPrintRun: 200,
    });
    expect(answer.teamNames).toEqual(["Seattle Mariners"]);
  });

  test("teamAttributeTokens holds only what the team text carried, never the card listing's own tokens", async () => {
    expect(await lookup({ teamName: "Seattle Mariners PR5493 LL", playerAttribute: "AU, RC" })).toMatchObject({
      attributeTokens: ["AU", "RC", "PR5493", "LL"],
      teamAttributeTokens: ["PR5493", "LL"],
    });
    expect(await lookup({ teamName: "Seattle Mariners", playerAttribute: "AU" })).toMatchObject({
      attributeTokens: ["AU"],
      teamAttributeTokens: [],
    });
    // The attribute label in the team slot is no team text: its tokens are the card listing's.
    expect(await lookup({ teamName: "AU  SN1" })).toMatchObject({
      attributeTokens: ["AU", "SN1"],
      teamAttributeTokens: [],
    });
  });
});
