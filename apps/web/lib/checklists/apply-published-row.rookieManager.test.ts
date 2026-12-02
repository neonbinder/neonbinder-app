/**
 * NEO-715 — `applyChecklistRow` with a rookie or manager row. Both are claims
 * about the card, like Prospect: they ride with every outcome (a team conflict
 * included), change no team and no player, and the matcher never keys on them.
 */
import { describe, expect, test } from "vitest";
import { applyChecklistRow } from "./apply-published-row";

const noResolve = () => null;
const row = (extra: { teams?: string[]; rookie?: boolean; manager?: boolean; noTeam?: boolean } = {}) => ({
  players: ["Ryuta Inagawa"],
  teams: [] as string[],
  ...extra,
});
const card = (teams: string[] = []) => ({ players: ["Ryuta Inagawa"], teams });

describe("applyChecklistRow: rookie and manager claims", () => {
  test("a rookie row marks isRookie and nothing else", () => {
    expect(applyChecklistRow(card(), row({ rookie: true }), noResolve)).toEqual({
      teams: [],
      answered: false,
      isRookie: true,
    });
  });

  test("a manager row marks isManager, beside a team the row names", () => {
    expect(applyChecklistRow(card(), row({ manager: true, teams: ["Hanshin Tigers"] }), noResolve)).toEqual({
      teams: ["Hanshin Tigers"],
      answered: true,
      isManager: true,
    });
  });

  test("both claims ride along a team conflict, which still keeps the card's own team", () => {
    const r = applyChecklistRow(card(["Giants"]), row({ rookie: true, manager: true, teams: ["Tigers"] }), noResolve);
    expect(r.conflict?.teams).toBeDefined();
    expect(r.answered).toBe(false);
    expect(r.isRookie).toBe(true);
    expect(r.isManager).toBe(true);
  });

  test("a false or absent claim marks nothing", () => {
    const r = applyChecklistRow(card(), row({ rookie: false, manager: false }), noResolve);
    expect(r).not.toHaveProperty("isRookie");
    expect(r).not.toHaveProperty("isManager");
  });
});
