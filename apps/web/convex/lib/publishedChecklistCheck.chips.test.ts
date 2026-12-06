/**
 * NEO-743 - `checkPublishedChecklist` keeps a row's claimed card-type chips
 * (`chips`) only from the card-type vocabulary, in catalogue order, each once,
 * and refuses the whole upload for an unknown token or a list longer than the
 * vocabulary, naming the row.
 */
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { CARD_TYPE_CHIP_TOKENS, claimedChipTokens } from "./cardAttributes";
import { checkPublishedChecklist } from "./publishedChecklistCheck";

const withChips = (chips: string[]) => ({
  rows: [{ number: "1", players: ["Mike Trout"], teams: [], chips }],
});

describe("checkPublishedChecklist - chips (NEO-743)", () => {
  test("keeps the claimed chips on the stored row", () => {
    expect(checkPublishedChecklist(withChips(["LL"]))!.rows[0].chips).toEqual(["LL"]);
  });

  test("keeps every card-type chip at once, in catalogue order, each once", () => {
    const all = [...CARD_TYPE_CHIP_TOKENS].reverse();
    expect(checkPublishedChecklist(withChips(all))!.rows[0].chips).toEqual([...CARD_TYPE_CHIP_TOKENS]);
    expect(checkPublishedChecklist(withChips(["CL", "LL", "CL"]))!.rows[0].chips).toEqual(["CL", "LL"]);
  });

  test("upper-cases and trims what was sent", () => {
    expect(checkPublishedChecklist(withChips([" ll ", "1st"]))!.rows[0].chips).toEqual(["LL", "1ST"]);
  });

  test("a row with no chips, or an empty list, stores no key", () => {
    const none = checkPublishedChecklist({ rows: [{ number: "1", players: ["A Guy"], teams: [] }] })!;
    expect("chips" in none.rows[0]).toBe(false);
    expect("chips" in checkPublishedChecklist(withChips([]))!.rows[0]).toBe(false);
  });

  test.each([["SSP"], ["RC"], ["nonsense"], [""], ["LL", "MGR"]])("refuses %j and names the row", (...chips) => {
    const call = () =>
      checkPublishedChecklist({
        rows: [{ number: "9", players: ["A Guy"], teams: [] }, ...withChips(chips).rows],
      });
    expect(call).toThrow(ConvexError);
    expect(call).toThrow(/Row 2 .*card-type chip NeonBinder does not have/);
  });

  test("refuses a list longer than the vocabulary, even of known chips", () => {
    const tooMany = Array.from({ length: CARD_TYPE_CHIP_TOKENS.length + 1 }, () => "LL");
    expect(() => checkPublishedChecklist(withChips(tooMany))).toThrow(
      new RegExp(`Row 1 .*claims ${tooMany.length} card-type chips; the limit is ${CARD_TYPE_CHIP_TOKENS.length}`),
    );
  });
});

describe("claimedChipTokens (NEO-743)", () => {
  test("drops what is not a card-type chip and counts it", () => {
    expect(claimedChipTokens(["ll", "SSP", "TC", "x"])).toEqual({ tokens: ["TC", "LL"], unknown: 2 });
    expect(claimedChipTokens(undefined)).toEqual({ tokens: [], unknown: 0 });
  });
});
