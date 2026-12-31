/**
 * NEO-743 - `checkPublishedChecklist` keeps a row's claimed chips (`chips`):
 * the card-type vocabulary in catalogue order, then (NEO-915) the tags a name's
 * end can hold, each once; it refuses the whole upload for a token that is
 * neither or a list longer than the limit, naming the row.
 */
import { ConvexError } from "convex/values";
import { describe, expect, test } from "vitest";
import { CARD_TYPE_CHIP_TOKENS, MAX_CLAIMED_CHIPS, claimedChipTokens } from "./cardAttributes";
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

  test("keeps a tag a name's end can hold after the card-type chips (NEO-915)", () => {
    expect(checkPublishedChecklist(withChips(["trainr", "LL", "HC", "TRAINR"]))!.rows[0].chips).toEqual([
      "LL",
      "TRAINR",
      "HC",
    ]);
  });

  test.each([["NUM"], ["PROSPECT"], ["n0nsense"], [""], ["LL", "MGR"]])("refuses %j and names the row", (...chips) => {
    const call = () =>
      checkPublishedChecklist({
        rows: [{ number: "9", players: ["A Guy"], teams: [] }, ...withChips(chips).rows],
      });
    expect(call).toThrow(ConvexError);
    expect(call).toThrow(/Row 2 .*claims a tag NeonBinder cannot read/);
  });

  test("exactly the limit of distinct claims is kept, and one more is refused (NEO-915)", () => {
    const claims = (n: number) =>
      [...CARD_TYPE_CHIP_TOKENS, ...Array.from({ length: n }, (_, i) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`)].slice(0, n);
    expect(checkPublishedChecklist(withChips(claims(MAX_CLAIMED_CHIPS)))!.rows[0].chips).toHaveLength(MAX_CLAIMED_CHIPS);
    expect(() => checkPublishedChecklist(withChips(claims(MAX_CLAIMED_CHIPS + 1)))).toThrow(
      new RegExp(`Row 1 .*claims ${MAX_CLAIMED_CHIPS + 1} tags; the limit is ${MAX_CLAIMED_CHIPS}`),
    );
  });

  test("refuses a list longer than the limit, even of known chips", () => {
    const tooMany = Array.from({ length: MAX_CLAIMED_CHIPS + 1 }, () => "LL");
    expect(() => checkPublishedChecklist(withChips(tooMany))).toThrow(
      new RegExp(`Row 1 .*claims ${tooMany.length} tags; the limit is ${MAX_CLAIMED_CHIPS}`),
    );
  });
});

describe("claimedChipTokens (NEO-743)", () => {
  test("drops what is neither a card-type chip nor a tag a name's end can hold, and counts it", () => {
    expect(claimedChipTokens(["ll", "NUM", "TC", "x"])).toEqual({ tokens: ["TC", "LL"], unknown: 2 });
    // NEO-1109: the code-table letters a name prints are claims (MGR is not).
    expect(claimedChipTokens(["rc", "SP", "ERR", "RELIC"])).toEqual({
      tokens: ["RC", "SP", "ERR", "RELIC"],
      unknown: 0,
    });
    // NEO-915: the card-type chips first in catalogue order, the tags after, in the order met.
    expect(claimedChipTokens(["hc", "ll", "TA", "N", "MGR", "ta"])).toEqual({
      tokens: ["LL", "HC", "TA", "N"],
      unknown: 1,
    });
    expect(claimedChipTokens(undefined)).toEqual({ tokens: [], unknown: 0 });
  });
});
