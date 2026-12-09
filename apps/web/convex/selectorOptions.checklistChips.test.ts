/**
 * NEO-743 - the two card shapes built from a checklist row that prints
 * card-type chips (`checklistOnlyCard`, `checklistPairedRow`): the card carries
 * them as `claimedChips`, the paired row keeps them as `chips` so an Unlink
 * lists the same row. A row with none builds exactly what it did before.
 */
import { describe, expect, test } from "vitest";
import { checklistOnlyCard, checklistPairedRow } from "./selectorOptions";

const row = (extra: Record<string, unknown> = {}) => ({
  number: "202",
  players: ["Nolan Ryan"],
  teams: [] as string[],
  ...extra,
});

describe("checklistOnlyCard - chips", () => {
  test("the row's chips are the card's claimedChips", () => {
    expect(checklistOnlyCard(row({ chips: ["CL", "LL"] }), () => null).claimedChips).toEqual(["CL", "LL"]);
  });

  test("a row with none, or an empty list, carries no key", () => {
    expect(checklistOnlyCard(row(), () => null)).not.toHaveProperty("claimedChips");
    expect(checklistOnlyCard(row({ chips: [] }), () => null)).not.toHaveProperty("claimedChips");
  });
});

describe("checklistPairedRow - chips", () => {
  test("the paired row keeps the chips beside its other claims", () => {
    expect(checklistPairedRow(row({ chips: ["CL", "LL"], rookie: true }), () => null)).toMatchObject({
      chips: ["CL", "LL"],
      rookie: true,
    });
  });

  test("a row with none carries no key", () => {
    expect(checklistPairedRow(row(), () => null)).not.toHaveProperty("chips");
  });
});
