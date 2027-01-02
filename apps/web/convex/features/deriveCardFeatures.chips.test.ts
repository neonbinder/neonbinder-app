/**
 * NEO-743 — `isTeamCardShape` and the `teamCard` / `claimedChips` parameters of
 * `bornCardAttributes`.
 */

import { describe, expect, test } from "vitest";
import { bornCardAttributes, isTeamCardShape } from "./deriveCardFeatures";

describe("isTeamCardShape", () => {
  test("a team and no players is a team card", () => {
    expect(isTeamCardShape({ players: [], teams: ["Mets"] })).toBe(true);
  });

  test("a player on the card is never a team card", () => {
    expect(isTeamCardShape({ players: ["Mike Piazza"], teams: ["Mets"] })).toBe(false);
    expect(isTeamCardShape({ players: ["id1"], teams: [] })).toBe(false);
  });

  test("no team is not a team card", () => {
    expect(isTeamCardShape({ players: [], teams: [] })).toBe(false);
  });

  test("a missing list reads as empty", () => {
    expect(isTeamCardShape({ players: undefined, teams: ["Mets"] })).toBe(true);
    expect(isTeamCardShape({ players: null, teams: null })).toBe(false);
    expect(isTeamCardShape({ players: ["x"], teams: undefined })).toBe(false);
  });
});

describe("bornCardAttributes: teamCard and claimedChips", () => {
  test("without the new params the chips are exactly as before", () => {
    expect(
      bornCardAttributes({
        attributes: ["IA"],
        isRookie: true,
        isManager: true,
        inheritedFeatures: { shortPrint: "SP" },
      }),
    ).toEqual(["IA", "RC", "MGR", "SP"]);
    expect(bornCardAttributes({ teamCard: false, claimedChips: [] })).toEqual([]);
    expect(bornCardAttributes({ claimedChips: null })).toEqual([]);
  });

  test("teamCard adds TC, once", () => {
    expect(bornCardAttributes({ teamCard: true })).toEqual(["TC"]);
    expect(bornCardAttributes({ attributes: ["tc"], teamCard: true })).toEqual(["tc"]);
  });

  test("claimedChips are upper-cased and de-duped against what is there", () => {
    expect(
      bornCardAttributes({
        attributes: ["ll"],
        isRookie: true,
        claimedChips: ["LL", "cl", "1st", "CL", "rc", " "],
      }),
    ).toEqual(["ll", "RC", "CL", "1ST"]);
  });

  test("a claimed entry that is not a card-type chip is dropped", () => {
    expect(
      bornCardAttributes({ claimedChips: ["MGR", "num", "relic", "TC", "<b>", "ll"] }),
      // NEO-1109: the code-table letters a name prints are claims; NUM is not.
    ).toEqual(["TC", "LL", "RELIC"]);
  });

  test("a claimed name tag is stored beside the chips, card-type chips first; MGR and an invalid token are not claims (NEO-915)", () => {
    expect(bornCardAttributes({ claimedChips: ["HC", "LL", "MGR", "<b>", "n0pe", "hc"] })).toEqual(["LL", "HC"]);
    // MGR comes through its own door, the manager claim, ahead of the claimed tags.
    expect(bornCardAttributes({ isManager: true, claimedChips: ["HC", "LL", "MGR"] })).toEqual(["MGR", "LL", "HC"]);
  });

  test("teamCard and claimedChips apply to a copy too", () => {
    expect(
      bornCardAttributes({
        attributes: ["RC"],
        copy: true,
        inheritedFeatures: { shortPrint: "SP" },
        teamCard: true,
        claimedChips: ["as"],
      }),
    ).toEqual(["RC", "TC", "AS"]);
  });
});
