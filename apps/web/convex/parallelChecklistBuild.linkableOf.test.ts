/**
 * NEO-743 - `linkableOf` reads a stored card's team-card flag through
 * `isTeamCardShape`: a team (an id or a name waiting for review) and no player
 * (a linked name, a pending name or a player id). Same answer as the inline
 * boolean it replaced.
 */
import { describe, expect, test } from "vitest";
import type { Doc, Id } from "./_generated/dataModel";
import { linkableOf } from "./parallelChecklistBuild";

const row = (fields: Record<string, unknown>) =>
  ({ _id: "c1", cardNumber: "1", cardName: "Card 1", ...fields }) as unknown as Doc<"cardChecklist">;
const team = "t1" as Id<"teams">;
const player = "p1" as Id<"players">;

describe("linkableOf.isTeamCard (NEO-743)", () => {
  test.each([
    ["a team id, no player", { teamOnCardIds: [team] }, true],
    ["a pending team name, no player", { pendingTeamNames: ["Cubs"] }, true],
    ["a team id and a player id", { teamOnCardIds: [team], playerIds: [player] }, false],
    [
      "a team id and a printed name",
      { teamOnCardIds: [team], playerLinks: [{ playerId: player, nameOnCard: "A Guy" }] },
      false,
    ],
    ["a team id and a pending player name", { teamOnCardIds: [team], pendingPlayerNames: ["A Guy"] }, false],
    ["a player and no team", { playerIds: [player] }, false],
    ["nothing at all", {}, false],
    ["empty lists", { teamOnCardIds: [], pendingTeamNames: [], playerIds: [] }, false],
  ])("%s", (_label, fields, expected) => {
    expect(linkableOf(row(fields)).isTeamCard).toBe(expected);
  });
});
