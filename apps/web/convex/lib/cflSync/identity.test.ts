import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { planCflPlayerLinks, type RosterLinkResult } from "./identity";

const id = (s: string) => s as Id<"players">;

describe("planCflPlayerLinks", () => {
  test("a row found by its cfl.ca id is already linked, so it is not counted as a new link", () => {
    const results: RosterLinkResult[] = [
      { key: "99000001", playerId: id("p1"), status: "would-adopt", matchedBy: "cflPlayerId" },
      { key: "99000002", playerId: id("p2"), status: "would-adopt", matchedBy: "name" },
    ];
    const plan = planCflPlayerLinks(results);
    expect(plan.send.map((s) => [s.key, s.how])).toEqual([
      ["99000001", "adopt"],
      ["99000002", "adopt"],
    ]);
    // Only the name match is a link the night would newly make.
    expect(plan.targets).toEqual([{ id: id("p2"), key: "99000002" }]);
  });

  test("a player the night already saw two people aim at is asked about", () => {
    const plan = planCflPlayerLinks(
      [{ key: "99000002", playerId: id("p2"), status: "would-adopt", matchedBy: "name" }],
      new Set(["p2"]),
    );
    expect(plan.send).toEqual([]);
    expect(plan.shared).toEqual([[id("p2"), ["99000002"]]]);
  });
});
