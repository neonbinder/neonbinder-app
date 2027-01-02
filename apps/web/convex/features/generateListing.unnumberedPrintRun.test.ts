/**
 * NEO-714 (Jason, 2026-12-01) — the print run that is NOT serial numbered
 * ("PR25812" on a BSC card): `unnumberedPrintRun`.
 *
 *   - the title says "PR 25812" where /N goes, right after it when both;
 *   - it is cut at step 11, before part of a team (12), and a cut PR is "left
 *     out" (shows in Left out to fit); it is not a Tidy Up step;
 *   - NEO-1099: one that equals the card's /N is not in the title at all;
 *   - it is never /N: no "/25812", no "Serial numbered", no NUM, no variant
 *     print run, no NEO-710 attention.
 */
import { describe, expect, test } from "vitest";
import { buildCardRowForInsert } from "../../lib/testing/build-card-row";
import { deriveCardAttention } from "./cardAttention";
import {
  assessListingTitle,
  generateListingDescription,
  generateListingTitle,
  leftOutOfTitle,
  preNeo1099Inputs,
  readsAsGeneratedDescription,
  titleUnnumberedPrintRun,
  titleWithPieceBack,
  unnumberedPrintRunText,
  type ListingCardInputs,
} from "./generateListing";
import { listingInputsForCard } from "./listingInputs";

const BASE: ListingCardInputs = {
  year: "2024",
  manufacturer: "Topps",
  setName: "Topps Now",
  cardNumber: "12",
  playerNames: ["Shohei Ohtani"],
  teamNames: ["Los Angeles Dodgers"],
  sport: "Baseball",
};
const PR = { unnumberedPrintRun: 25812 };

/** A card whose title is over 80 by the PR's 9 characters or a little more, with a split team. */
const tight = (pad: number): ListingCardInputs => ({
  year: "2024",
  manufacturer: "Topps",
  setName: `Chrome ${"X".repeat(pad)}`,
  cardNumber: "12",
  playerNames: ["Shohei Ohtani"],
  teamNames: ["Los Angeles Dodgers"],
  teamSplits: [{ location: "Los Angeles", name: "Dodgers" }],
  ...PR,
});

describe("NEO-714 the title token", () => {
  test("the token text is 'PR 25812': no comma, no hash", () => {
    expect(unnumberedPrintRunText(25812)).toBe("PR 25812");
  });

  test("alone, it sits after the number and before the team", () => {
    expect(generateListingTitle({ ...BASE, ...PR })).toBe(
      "2024 Topps Now Shohei Ohtani #12 PR 25812 Los Angeles Dodgers Baseball",
    );
  });

  test("with /N, it sits right after it", () => {
    expect(generateListingTitle({ ...BASE, ...PR, printRun: 99 })).toBe(
      "2024 Topps Now Shohei Ohtani #12 /99 PR 25812 Los Angeles Dodgers Baseball",
    );
  });

  test("a card without one is titled exactly as before", () => {
    expect(generateListingTitle(BASE)).toBe("2024 Topps Now Shohei Ohtani #12 Los Angeles Dodgers Baseball");
  });

  test("a zero or absent value says nothing", () => {
    expect(generateListingTitle({ ...BASE, unnumberedPrintRun: 0 })).toBe(generateListingTitle(BASE));
  });
});

describe("NEO-714 the cut at step 11", () => {
  test("it goes first of the real cuts: the team keeps its location, and the PR is left out", () => {
    const a = assessListingTitle(tight(20));
    expect(a.title).toBe("2024 Topps Chrome XXXXXXXXXXXXXXXXXXXX Shohei Ohtani #12 Los Angeles Dodgers");
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual(["PR 25812"]);
  });

  test("it is not a Tidy Up step: no box, no step number", () => {
    const a = assessListingTitle(tight(20));
    expect(a.tidyUp).toBe(false);
    expect(a.tidyUpSteps).toEqual([]);
    expect(a.coreFits).toBe(true);
  });

  test("a title that fits keeps it, and leaves nothing out", () => {
    const a = assessListingTitle(tight(0));
    expect(a.title).toBe("2024 Topps Chrome Shohei Ohtani #12 PR 25812 Los Angeles Dodgers");
    expect(a.dropped).toEqual([]);
  });

  test("when it is not enough, the team gives up its location (12) and the PR stays out", () => {
    const a = assessListingTitle(tight(30));
    expect(a.title).toBe("2024 Topps Chrome XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX Shohei Ohtani #12 Dodgers");
    expect(a.dropped).toEqual(["PR 25812"]);
    expect(a.tidyUp).toBe(false);
  });

  test("the refill puts it back when the later cut freed room for it", () => {
    // PR (11) and the location (12) both went; the number's "#" went too, and
    // that leaves the 9 characters the PR needs.
    const a = assessListingTitle(tight(28));
    expect(a.title).toBe("2024 Topps Chrome XXXXXXXXXXXXXXXXXXXXXXXXXXXX Shohei Ohtani 12 PR 25812 Dodgers");
    expect(a.title.length).toBeLessThanOrEqual(80);
    expect(a.dropped).toEqual([]);
  });

  test("a card with no PR does not get the extra room: the same card without it is untouched", () => {
    const a = assessListingTitle({ ...tight(20), unnumberedPrintRun: undefined });
    expect(a.title).toBe("2024 Topps Chrome XXXXXXXXXXXXXXXXXXXX Shohei Ohtani #12 Los Angeles Dodgers");
    expect(a.dropped).toEqual([]);
  });
});

/** NEO-1099 (NEO-1028): "PR N" equal to the card's /N says nothing new. */
describe("NEO-1099 a PR that equals /N", () => {
  const equal = { ...BASE, printRun: 50, unnumberedPrintRun: 50 };
  const plain = "2024 Topps Now Shohei Ohtani #12 /50 Los Angeles Dodgers Baseball";

  test("is not printed, and is not listed as left out", () => {
    const a = assessListingTitle(equal);
    expect(a.title).toBe(plain);
    expect(a.dropped).toEqual([]);
    expect(leftOutOfTitle(equal, a.title)).toEqual([]);
    expect(leftOutOfTitle(equal, "2024 Topps Now Shohei Ohtani #12 /50")).not.toContain("PR 50");
    expect(titleUnnumberedPrintRun(equal)).toBeUndefined();
  });

  test("a different value prints as before, after /N", () => {
    const differ = { ...equal, unnumberedPrintRun: 75 };
    expect(generateListingTitle(differ)).toBe(
      "2024 Topps Now Shohei Ohtani #12 /50 PR 75 Los Angeles Dodgers Baseball",
    );
    expect(titleUnnumberedPrintRun(differ)).toBe(75);
    expect(leftOutOfTitle(differ, plain)).toEqual(["PR 75"]);
  });

  test("before NEO-1099 both were printed, and both listed", () => {
    const before = preNeo1099Inputs(equal);
    expect(generateListingTitle(before)).toBe(
      "2024 Topps Now Shohei Ohtani #12 /50 PR 50 Los Angeles Dodgers Baseball",
    );
    expect(leftOutOfTitle(before, plain)).toEqual(["PR 50"]);
    expect(titleUnnumberedPrintRun(before)).toBe(50);
  });
});

describe("NEO-714 left out to fit", () => {
  test("a title without the PR lists it, as real information", () => {
    expect(leftOutOfTitle({ ...BASE, ...PR }, "2024 Topps Now Shohei Ohtani #12 Los Angeles Dodgers Baseball")).toEqual([
      "PR 25812",
    ]);
  });

  test("a title that says it lists nothing", () => {
    expect(
      leftOutOfTitle({ ...BASE, ...PR }, "2024 Topps Now Shohei Ohtani #12 PR 25812 Los Angeles Dodgers Baseball"),
    ).toEqual([]);
  });

  test("a hand-typed '25812' is not the PR: the item stays listed", () => {
    expect(leftOutOfTitle({ ...BASE, ...PR }, "2024 Topps Now Shohei Ohtani #12 25812 Dodgers")).toContain("PR 25812");
  });

  test("a card without one lists no PR", () => {
    expect(leftOutOfTitle(BASE, "2024 Topps Now Shohei Ohtani #12 Los Angeles Dodgers Baseball")).toEqual([]);
  });

  test("putting the item back lands it where /N goes, after the number", () => {
    expect(
      titleWithPieceBack({ ...BASE, ...PR }, "2024 Topps Now Shohei Ohtani #12 Los Angeles Dodgers Baseball", "PR 25812"),
    ).toBe("2024 Topps Now Shohei Ohtani #12 PR 25812 Los Angeles Dodgers Baseball");
  });
});

describe("NEO-714 the description line", () => {
  test("a non-serial line follows the player line", () => {
    expect(generateListingDescription({ ...BASE, ...PR })).toBe(
      "2024 Topps Now card of Shohei Ohtani, #12.\n" +
        "Print run: 25,812 (not serial numbered).\n" +
        "Team: Los Angeles Dodgers.\n" +
        "Sport: Baseball.",
    );
  });

  test("with /N both lines are said, the serial one first", () => {
    const lines = generateListingDescription({ ...BASE, ...PR, printRun: 99 }).split("\n");
    const serial = lines.indexOf("Serial numbered to 99 (/99).");
    expect(serial).toBeGreaterThan(-1);
    expect(lines[serial + 1]).toBe("Print run: 25,812 (not serial numbered).");
  });

  test("the generated description reads as the generator's own (never mistaken for a hand edit)", () => {
    expect(readsAsGeneratedDescription(generateListingDescription({ ...BASE, ...PR }))).toBe(true);
    expect(readsAsGeneratedDescription(generateListingDescription({ ...BASE, ...PR, printRun: 99 }))).toBe(true);
  });

  test("the earlier wording of the line still reads as generated", () => {
    const old = generateListingDescription({ ...BASE, ...PR }).replace(
      "Print run: 25,812 (not serial numbered).",
      "Print run: 25812 (PR 25812), not serial numbered.",
    );
    expect(old).toContain("(PR 25812)");
    expect(readsAsGeneratedDescription(old)).toBe(true);
  });
});

describe("NEO-714 pin: it is never /N", () => {
  const withRun = { ...BASE, ...PR };

  test("the title has no slash and no NUM; the description no 'Serial numbered'", () => {
    const title = generateListingTitle(withRun);
    expect(title).not.toContain("/");
    expect(title).not.toMatch(/\bNUM\b/);
    const description = generateListingDescription(withRun);
    expect(description).not.toContain("Serial numbered");
    expect(description).not.toContain("/25812");
    expect(description).toContain("not serial numbered");
  });

  test("the title stays free of /25812 at every length: cut or not", () => {
    for (const pad of [0, 15, 18, 20, 25, 28, 30, 40]) {
      expect(generateListingTitle(tight(pad))).not.toContain("/");
    }
  });

  test("the title inputs carry it as its own field and leave printRun empty", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "12", unnumberedPrintRun: 25812 },
      { sportValue: "Baseball", setNameValue: "Topps Now", inheritedFeatures: { manufacturer: "Topps", season: "2024" } },
      { playerNames: ["Shohei Ohtani"] },
      {},
    );
    expect(inputs.unnumberedPrintRun).toBe(25812);
    expect(inputs.printRun).toBeUndefined();
  });

  test("a card without one carries no key at all", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "12" },
      { sportValue: "Baseball", setNameValue: "Topps Now" },
      { playerNames: ["Shohei Ohtani"] },
      {},
    );
    expect(inputs).not.toHaveProperty("unnumberedPrintRun");
  });

  test("a born card has no variant print run and no printRun", () => {
    const built = buildCardRowForInsert(
      {
        selectorOptionId: "s" as never,
        cardNumber: "12",
        cardName: "Shohei Ohtani",
        playerIds: [],
        playerLinks: [],
        teamOnCardIds: [],
        attributes: [],
        platformData: {},
        pendingPlayerNames: [],
        pendingTeamNames: [],
        sortOrder: 0,
        playerNames: ["Shohei Ohtani"],
        printedNames: [],
        unnumberedPrintRun: 25812,
      },
      { sportValue: "Baseball", setNameValue: "Topps Now" },
      1_700_000_000_000,
    );
    expect(built.row.printRun).toBeUndefined();
    expect(built.row).not.toHaveProperty("variantPrintRun");
    expect(built.row.attributes ?? []).toEqual([]);
  });

  test("NEO-710 attention: a row's default Print run raises no printRun item for a card with only a PR", () => {
    const row = { teamOnCardIds: ["t"], unnumberedPrintRun: 25812 };
    const att = deriveCardAttention(row, { rowPrintRun: 99 });
    expect(att.items.some((i) => i.kind === "printRun")).toBe(false);
  });

  test("control: a real /N that differs from the row's does raise it", () => {
    const att = deriveCardAttention({ teamOnCardIds: ["t"], printRun: 25 }, { rowPrintRun: 99 });
    expect(att.items.some((i) => i.kind === "printRun")).toBe(true);
  });
});
