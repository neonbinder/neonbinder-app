/**
 * NEO-906 — `careerGapPairs` / `careerGapsByCardFrom`, the pure half moved out
 * of the web hook `useLeafCareerGaps` so the web and the server build the same
 * questions. Expectations are written by hand from the rules: a card with
 * exactly ONE player asks one (set, player, team) question per team it
 * carries; pairs are de-duplicated and sorted; the answer maps back onto the
 * cards that asked it.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  CAREER_GAPS_MAX_LEAVES,
  CAREER_GAPS_MAX_PAIRS,
  careerGapPairs,
  careerGapsByCardFrom,
  type CareerGapCard,
  type CareerGapPair,
} from "./careerGapPairs";

const leaf = (n: string) => `leaf_${n}` as Id<"selectorOptions">;
const player = (n: string) => `player_${n}` as Id<"players">;
// Zero-padded so the hand-written order below is the string order the helper sorts by.
const team = (n: number) => `team_${String(n).padStart(5, "0")}` as Id<"teams">;
const card = (id: string, extra: Partial<CareerGapCard> = {}): CareerGapCard => ({
  _id: id as Id<"cardChecklist">,
  selectorOptionId: leaf("home"),
  ...extra,
});

describe("careerGapPairs", () => {
  test("one single-player card with two teams asks one pair per team", () => {
    const cards = [card("c1", { playerIds: [player("a")], teamOnCardIds: [team(2), team(1)] })];
    expect(careerGapPairs(cards)).toEqual([
      { selectorOptionId: leaf("home"), playerId: player("a"), teamId: team(1) },
      { selectorOptionId: leaf("home"), playerId: player("a"), teamId: team(2) },
    ]);
  });

  test("the same player and team on several cards is asked once", () => {
    const cards = [
      card("c1", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("c2", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("c3", { playerIds: [player("a")], teamOnCardIds: [team(1), team(1)] }),
    ];
    expect(careerGapPairs(cards)).toEqual([
      { selectorOptionId: leaf("home"), playerId: player("a"), teamId: team(1) },
    ]);
  });

  test("a card with two players, or none, asks nothing", () => {
    const cards = [
      card("two", { playerIds: [player("a"), player("b")], teamOnCardIds: [team(1)] }),
      card("none", { teamOnCardIds: [team(1)] }),
      card("empty", { playerIds: [], teamOnCardIds: [team(1)] }),
    ];
    expect(careerGapPairs(cards)).toEqual([]);
  });

  test("a single-player card with no team asks nothing, and no cards is no pairs", () => {
    expect(careerGapPairs([card("c1", { playerIds: [player("a")] })])).toEqual([]);
    expect(careerGapPairs([])).toEqual([]);
    expect(careerGapPairs(undefined)).toEqual([]);
  });

  test("a card with the MGR chip asks the manager question, which is a different pair from the player's", () => {
    const cards = [
      card("p", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("m", { playerIds: [player("a")], teamOnCardIds: [team(1)], attributes: ["MGR"] }),
    ];
    expect(careerGapPairs(cards)).toEqual([
      { selectorOptionId: leaf("home"), playerId: player("a"), teamId: team(1) },
      { selectorOptionId: leaf("home"), playerId: player("a"), teamId: team(1), role: "manager" },
    ]);
  });

  test("a guest card is asked in its own HOME set, not the leaf it is listed in", () => {
    const cards = [
      card("home", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("guest", { selectorOptionId: leaf("elsewhere"), playerIds: [player("a")], teamOnCardIds: [team(1)] }),
    ];
    expect(careerGapPairs(cards).map((p) => p.selectorOptionId)).toEqual([leaf("elsewhere"), leaf("home")]);
  });

  test("a reordered list is the same question", () => {
    const a = card("a", { playerIds: [player("a")], teamOnCardIds: [team(1)] });
    const b = card("b", { playerIds: [player("b")], teamOnCardIds: [team(2)] });
    expect(careerGapPairs([a, b])).toEqual(careerGapPairs([b, a]));
  });

  test("the caps are 1,024 pairs and 64 leaves", () => {
    expect(CAREER_GAPS_MAX_PAIRS).toBe(1024);
    expect(CAREER_GAPS_MAX_LEAVES).toBe(64);
  });

  test("exactly 1,024 distinct pairs are all kept", () => {
    const teams = Array.from({ length: 1024 }, (_, i) => team(i));
    const out = careerGapPairs([card("c", { playerIds: [player("a")], teamOnCardIds: teams })]);
    expect(out).toHaveLength(1024);
    expect(out[0].teamId).toBe(team(0));
    expect(out[1023].teamId).toBe(team(1023));
  });

  test("one over 1,024 drops the last pair in sorted order and keeps the rest", () => {
    // Listed in reverse, so a cut by arrival order would drop the wrong one.
    const teams = Array.from({ length: 1025 }, (_, i) => team(1024 - i));
    const out = careerGapPairs([card("c", { playerIds: [player("a")], teamOnCardIds: teams })]);
    expect(out).toHaveLength(1024);
    expect(out[0].teamId).toBe(team(0));
    expect(out[1023].teamId).toBe(team(1023));
    expect(out.some((p) => p.teamId === team(1024))).toBe(false);
  });

  test("pairs across more leaves than the leaf cap are all returned: the query, not the helper, refuses them", () => {
    const cards = Array.from({ length: CAREER_GAPS_MAX_LEAVES + 1 }, (_, i) =>
      card(`c${i}`, { selectorOptionId: leaf(String(i)), playerIds: [player("a")], teamOnCardIds: [team(1)] }),
    );
    const out = careerGapPairs(cards);
    expect(out).toHaveLength(65);
    expect(new Set(out.map((p) => p.selectorOptionId)).size).toBe(65);
  });
});

describe("careerGapsByCardFrom", () => {
  const pair = (
    leafId: Id<"selectorOptions">,
    playerId: Id<"players">,
    teamId: Id<"teams">,
    role?: "manager",
  ): CareerGapPair => ({ selectorOptionId: leafId, playerId, teamId, ...(role ? { role } : {}) });

  test("a held pair lands on every card that asked it, and cards with no gap are absent", () => {
    const cards = [
      card("c1", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("c2", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("c3", { playerIds: [player("a")], teamOnCardIds: [team(2)] }),
      card("c4", { playerIds: [player("b")], teamOnCardIds: [team(1)] }),
    ];
    const out = careerGapsByCardFrom(cards, [pair(leaf("home"), player("a"), team(1))]);
    expect([...out.keys()].sort()).toEqual(["c1", "c2"]);
    expect(out.get("c1")).toEqual([{ playerId: "player_a", teamId: "team_00001" }]);
    expect(out.get("c2")).toEqual([{ playerId: "player_a", teamId: "team_00001" }]);
  });

  test("a card with two teams gets only the held one, and a repeated team on it is one gap", () => {
    const cards = [card("c1", { playerIds: [player("a")], teamOnCardIds: [team(1), team(2), team(2)] })];
    const out = careerGapsByCardFrom(cards, [pair(leaf("home"), player("a"), team(2))]);
    expect(out.get("c1")).toEqual([{ playerId: "player_a", teamId: "team_00002" }]);
  });

  test("a manager gap maps to the MGR card only, and a player gap does not reach it", () => {
    const cards = [
      card("p", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("m", { playerIds: [player("a")], teamOnCardIds: [team(1)], attributes: ["MGR"] }),
    ];
    const managerHeld = careerGapsByCardFrom(cards, [pair(leaf("home"), player("a"), team(1), "manager")]);
    expect([...managerHeld.keys()]).toEqual(["m"]);
    const playerHeld = careerGapsByCardFrom(cards, [pair(leaf("home"), player("a"), team(1))]);
    expect([...playerHeld.keys()]).toEqual(["p"]);
  });

  test("a guest card matches by its home set's pair, not the host leaf's", () => {
    const cards = [
      card("home", { playerIds: [player("a")], teamOnCardIds: [team(1)] }),
      card("guest", { selectorOptionId: leaf("elsewhere"), playerIds: [player("a")], teamOnCardIds: [team(1)] }),
    ];
    const out = careerGapsByCardFrom(cards, [pair(leaf("elsewhere"), player("a"), team(1))]);
    expect([...out.keys()]).toEqual(["guest"]);
  });

  test("a multi-player or playerless card never gets a gap, even for a pair that names its team", () => {
    const cards = [
      card("two", { playerIds: [player("a"), player("b")], teamOnCardIds: [team(1)] }),
      card("none", { teamOnCardIds: [team(1)] }),
    ];
    const held = [pair(leaf("home"), player("a"), team(1)), pair(leaf("home"), player("b"), team(1))];
    expect(careerGapsByCardFrom(cards, held).size).toBe(0);
  });

  test("nothing held, or no cards, is an empty map", () => {
    const cards = [card("c1", { playerIds: [player("a")], teamOnCardIds: [team(1)] })];
    expect(careerGapsByCardFrom(cards, []).size).toBe(0);
    expect(careerGapsByCardFrom(undefined, [pair(leaf("home"), player("a"), team(1))]).size).toBe(0);
  });
});
