/**
 * NEO-645 — what a change of the set name in titles does to ONE stored title
 * (the NEO-637 rules, moved server-side):
 *
 *   - a GENERATED title is rebuilt under the new name;
 *   - a HAND EDIT that shows "Left out to fit" gets the new set name swapped in;
 *   - ANY OTHER hand edit is left exactly as typed.
 *
 * Pure, so each case is pinned without a database. The fixture is a set whose
 * description is too long for a title, so the builder cuts words and the short
 * name ("UD Holo") has something to replace.
 */

import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  leftOutOfTitle,
  preNeo693Inputs,
  preNeo1099Inputs,
  titleDescription,
  type ListingCardInputs,
} from "./generateListing";
import { generatedTitleTruncatedFlag, titleCutFields, titleFitsOnShortName } from "./listingInputs";
import {
  oneLine,
  retitleForSetName,
  swapSetNameInTitle,
  titleShowsLeftOut,
  withoutWaitingNames,
} from "./setNameInTitles";

const LONG: ListingCardInputs = {
  cardNumber: "38",
  playerNames: ["Bo Jackson"],
  teamNames: ["Kansas City Royals"],
  year: "1991",
  manufacturer: "Upper Deck",
  setName: "Hologram Collection Extraordinaire Series Nineteen Ninety One Anniversary",
  insertName: "Dugout Collection Deluxe",
  isRookie: true,
};
const SHORT = "UD Holo";
const withShort = (name: string | undefined): ListingCardInputs => ({
  ...LONG,
  setShortName: name,
});

describe("retitleForSetName — a generated title", () => {
  test("is rebuilt under the new set name", () => {
    const stored = assessListingTitle(LONG).title;
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out.kind).toBe("generated");
    if (out.kind !== "generated") return;
    expect(out.title).toBe(assessListingTitle(withShort(SHORT)).title);
    expect(out.title.startsWith(SHORT)).toBe(true);
  });

  test("is rebuilt back to the full description when the short name is cleared", () => {
    const stored = assessListingTitle(withShort(SHORT)).title;
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: LONG,
      oldShortName: SHORT,
      newShortName: undefined,
    });
    expect(out).toMatchObject({ kind: "generated", title: assessListingTitle(LONG).title });
  });

  test("NEO-711: a rebuilt title carries its cut reason, from the same assessment as its flag", () => {
    for (const [storedInputs, after, oldShortName, newShortName] of [
      [withShort(SHORT), LONG, SHORT, undefined],
      [LONG, withShort(SHORT), undefined, SHORT],
    ] as const) {
      const out = retitleForSetName({
        storedTitle: assessListingTitle(storedInputs).title,
        inputsAfter: after,
        oldShortName,
        newShortName,
      });
      if (out.kind !== "generated") throw new Error(`expected a rebuild, got ${out.kind}`);
      const assessment = assessListingTitle(after);
      const cut = titleCutFields(after, assessment, assessment.title);
      expect(out.truncated).toBe(cut.listingTitleTruncated);
      expect(out.reason).toEqual(cut.listingTitleCutReason);
      if (out.reason) expect(out.reason.title).toBe(out.title);
    }
  });

  test("a card with no title yet gets the generated one", () => {
    const out = retitleForSetName({
      storedTitle: undefined,
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out.kind).toBe("generated");
  });

  test("a rebuild that changes nothing is left alone (no write)", () => {
    // A short name the builder never uses (the title fits without it).
    const fits: ListingCardInputs = { ...LONG, setName: "Hologram", insertName: undefined };
    const stored = assessListingTitle(fits).title;
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...fits, setShortName: SHORT },
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out).toEqual({ kind: "leave" });
  });
});

describe("retitleForSetName — a title written before NEO-693 (Q4: never rewritten, still the builder's)", () => {
  // A variation card: before NEO-693 the name was said verbatim, never cut, and
  // the Base word stayed; today it reads "Variation: <name>" and is cut down.
  const variationCard: ListingCardInputs = {
    ...LONG,
    titleLevels: [{ name: "Base", base: true }],
    cardVariation: "Sliding",
    isVariation: true,
  };

  test("is rebuilt under the new set name, not mistaken for a hand edit", () => {
    const old = assessListingTitle(preNeo693Inputs(variationCard)).title;
    expect(old).not.toBe(assessListingTitle(variationCard).title);
    const out = retitleForSetName({
      storedTitle: old,
      inputsAfter: { ...variationCard, setShortName: SHORT },
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out.kind).toBe("generated");
    if (out.kind !== "generated") return;
    expect(out.title).toBe(assessListingTitle({ ...variationCard, setShortName: SHORT }).title);
  });
});

describe("retitleForSetName — a hand edit that shows 'Left out'", () => {
  test("gets the new name swapped in for the builder's description, the rest kept", () => {
    const stored = `${titleDescription(LONG)} Jackson #38`;
    expect(titleShowsLeftOut(LONG, stored)).toBe(true);
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out).toEqual({ kind: "swapped", title: `${SHORT} Jackson #38` });
  });

  test("swaps the OLD short name for the new one when the title carries it", () => {
    const stored = `${SHORT} Jackson #38`;
    expect(titleShowsLeftOut(withShort(SHORT), stored)).toBe(true);
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: withShort("Holo"),
      oldShortName: SHORT,
      newShortName: "Holo",
    });
    expect(out).toEqual({ kind: "swapped", title: "Holo Jackson #38" });
  });

  test("clearing the short name swaps the builder's description back in", () => {
    const out = retitleForSetName({
      storedTitle: `${SHORT} Jackson #38`,
      inputsAfter: LONG,
      oldShortName: SHORT,
      newShortName: undefined,
    });
    expect(out).toEqual({ kind: "swapped", title: `${titleDescription(LONG)} Jackson #38` });
  });

  test("when the old set name cannot be found the edit is dropped for the generated title", () => {
    const out = retitleForSetName({
      storedTitle: "Jackson #38",
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out).toMatchObject({ kind: "generated", title: assessListingTitle(withShort(SHORT)).title });
  });
});

describe("retitleForSetName — any other hand edit", () => {
  test("a title that shows nothing left out is left exactly as typed", () => {
    const stored = `${titleDescription(LONG)} Bo Jackson #38 RC Kansas City Royals MINT`;
    expect(leftOutOfTitle(LONG, stored)).toEqual([]);
    expect(titleShowsLeftOut(LONG, stored)).toBe(false);
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out).toEqual({ kind: "leave" });
  });

  test("a hand edit is never mistaken for generated by being close to it", () => {
    const generated = assessListingTitle(LONG).title;
    const out = retitleForSetName({
      storedTitle: `${generated}!`,
      inputsAfter: withShort(SHORT),
      oldShortName: undefined,
      newShortName: SHORT,
    });
    // Not the generated title, so it is treated as a hand edit: either left or
    // swapped, never silently rebuilt over the extra character.
    expect(out.kind === "generated" && out.title === generated).toBe(false);
  });
});

describe("swapSetNameInTitle", () => {
  test("is case-insensitive and keeps the rest of the words", () => {
    expect(swapSetNameInTitle("ud holo Bo Jackson", "UD Holo", "Topps Chrome")).toBe(
      "Topps Chrome Bo Jackson",
    );
  });

  test("matches whole words only: Score is not found inside Scorecard", () => {
    expect(swapSetNameInTitle("Scorecard Bo", "Score", "X")).toBeUndefined();
  });

  test("two copies with none at the start is a guess, so it is refused", () => {
    expect(swapSetNameInTitle("a Score b Score", "Score", "X")).toBeUndefined();
  });

  test("the copy at the start wins over a later one", () => {
    expect(swapSetNameInTitle("Score Scorecard Score", "Score", "X")).toBe("X Scorecard Score");
  });

  test("a blank old name finds nothing", () => {
    expect(swapSetNameInTitle("anything", "  ", "X")).toBeUndefined();
  });

  test("the swapped title is one line", () => {
    expect(oneLine(swapSetNameInTitle("Old\nBo", "Old", "New\n\nName")!)).not.toMatch(/[\r\n]/);
  });
});

// ── NEO-645 follow-ups, one fixture: 1996 Score, a long insert, no rookie flag ──
const SCORE: ListingCardInputs = {
  cardNumber: "3",
  playerNames: ["Ryan Klesko"],
  teamNames: ["Atlanta Braves"],
  year: "1996",
  manufacturer: "Score",
  setName: "Score",
  insertName: "Dugout Collection Artists Proofs Hologram Foil Series II",
  sport: "Baseball",
};
const BOX = "1996 Score Dugout Collection Artists Proofs";

describe("a hand edit that lost only the card's own words still shows the line", () => {
  // Typed "Klesko #3" after the description: "Ryan" and the team are out. They
  // are the card's own words, and they are what the "Left out to fit" line lists.
  const typed = `${titleDescription(SCORE)} Klesko #3`;

  test("the title shows the line though every missing entry is a player or team word", () => {
    expect(leftOutOfTitle(SCORE, typed)).toEqual(["Atlanta Braves", "Ryan"]);
    expect(titleShowsLeftOut(SCORE, typed)).toBe(true);
  });

  test("the new set name is swapped in for the description and 'Klesko #3' is kept", () => {
    const out = retitleForSetName({
      storedTitle: typed,
      inputsAfter: { ...SCORE, setShortName: BOX },
      oldShortName: undefined,
      newShortName: BOX,
    });
    expect(out).toEqual({ kind: "swapped", title: `${BOX} Klesko #3` });
  });

  test("a second box edit swaps the first box's text for the second, 'Klesko #3' still kept", () => {
    const next = "1996 Score Dugout Collection";
    const out = retitleForSetName({
      storedTitle: `${BOX} Klesko #3`,
      inputsAfter: { ...SCORE, setShortName: next },
      oldShortName: BOX,
      newShortName: next,
    });
    expect(out).toEqual({ kind: "swapped", title: `${next} Klesko #3` });
  });

  test("a title with every word back, the team before the number, is left exactly as typed", () => {
    const own = `${BOX} Ryan Klesko Atlanta Braves #3`;
    expect(titleShowsLeftOut({ ...SCORE, setShortName: BOX }, own)).toBe(false);
    const out = retitleForSetName({
      storedTitle: own,
      inputsAfter: { ...SCORE, setShortName: "1996 Score Dugout Collection" },
      oldShortName: BOX,
      newShortName: "1996 Score Dugout Collection",
    });
    expect(out).toEqual({ kind: "leave" });
  });

  test("an over-length variation is not a line on its own (it has its own field)", () => {
    const longVariation = "V".repeat(70);
    const inputs = { ...SCORE, setShortName: BOX, cardVariation: longVariation };
    const stored = `${BOX} Ryan Klesko Atlanta Braves #3`;
    expect(titleShowsLeftOut(inputs, stored)).toBe(false);
  });
});

describe("a name still waiting for an answer is not left out", () => {
  const waiting: ListingCardInputs = { ...SCORE, playerNames: ["Dave Stewart"] };

  test("withoutWaitingNames drops a waiting player and a waiting team, case-insensitively", () => {
    const inputs: ListingCardInputs = { ...SCORE, playerNames: ["Dave Stewart", "Bo Jackson"], teamNames: ["Oakland Athletics"] };
    expect(withoutWaitingNames(inputs, [" dave stewart ", "OAKLAND ATHLETICS"])).toMatchObject({
      playerNames: ["Bo Jackson"],
      teamNames: [],
    });
    expect(withoutWaitingNames(inputs, undefined)).toBe(inputs);
    expect(withoutWaitingNames(inputs, [])).toBe(inputs);
  });

  test("a hand edit that omits only the waiting name is left as typed", () => {
    const typed = `${BOX} #3 Atlanta Braves My Own Words`;
    expect(titleShowsLeftOut({ ...waiting, setShortName: BOX }, typed)).toBe(true);
    const out = retitleForSetName({
      storedTitle: typed,
      inputsAfter: { ...waiting, setShortName: "1996 Score Dugout Collection" },
      oldShortName: BOX,
      newShortName: "1996 Score Dugout Collection",
      waitingNames: ["Dave Stewart"],
    });
    expect(out).toEqual({ kind: "leave" });
  });

  test("the title the commit generated (without the waiting name) is rebuilt without it", () => {
    const before: ListingCardInputs = { ...waiting, playerNames: [], setShortName: BOX };
    const stored = assessListingTitle(before).title;
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...waiting, setShortName: "1996 Score Dugout Collection" },
      oldShortName: BOX,
      newShortName: "1996 Score Dugout Collection",
      waitingNames: ["Dave Stewart"],
    });
    expect(out.kind).toBe("generated");
    if (out.kind === "generated") expect(out.title).not.toContain("Stewart");
  });
});

describe("a rebuilt title is flagged as every generated title is", () => {
  const daulton: ListingCardInputs = {
    cardNumber: "12",
    playerNames: ["Darren Daulton"],
    teamNames: ["Philadelphia Phillies"],
    teamSplits: [{ location: "Philadelphia", name: "Phillies" }],
    year: "1996",
    manufacturer: "Score",
    setName: "Score",
    insertName: "Dugout Collection Artists Proofs Hologram Foil Series II",
    sport: "Baseball",
  };

  test("a rebuilt title the box brought whole (first name back, team as its nickname) is not flagged (Jason, 2026-11-23)", () => {
    const before = assessListingTitle(daulton);
    expect(before.dropped).toEqual(["Philadelphia Phillies", "Darren"]);
    const after = assessListingTitle({ ...daulton, setShortName: BOX });
    expect(after.coreFits).toBe(false);
    expect(after).toMatchObject({ shortNameUsed: true, fits: true, tidyUp: false, dropped: [] });
    const out = retitleForSetName({
      storedTitle: before.title,
      inputsAfter: { ...daulton, setShortName: BOX },
      oldShortName: undefined,
      newShortName: BOX,
    });
    expect(out).toMatchObject({
      kind: "generated",
      title: "1996 Score Dugout Collection Artists Proofs Darren Daulton #12 Phillies Baseball",
      truncated: generatedTitleTruncatedFlag(after),
    });
    expect((out as { truncated: true | undefined }).truncated).toBeUndefined();
  });

  test("a rebuilt title that fits whole is not flagged", () => {
    const small: ListingCardInputs = {
      cardNumber: "38",
      playerNames: ["Bo Jackson"],
      teamNames: ["Kansas City Royals"],
      year: "1991",
      manufacturer: "Upper Deck",
      setName: "Upper Deck",
      setShortName: "UD",
    };
    const after = assessListingTitle({ ...small, setShortName: "UD Base" });
    expect(after.coreFits).toBe(true);
    const out = retitleForSetName({
      storedTitle: undefined,
      inputsAfter: { ...small, setShortName: "UD Base" },
      oldShortName: "UD",
      newShortName: "UD Base",
    });
    expect(out).toMatchObject({ kind: "generated" });
    expect((out as { truncated: true | undefined }).truncated).toBeUndefined();
  });
});

describe("a title that fits because the set name was shortened is not flagged cut short (Jason, 2026-11-23)", () => {
  test("built from the box, fits, nothing left out: no flag, whatever the builder did without it", () => {
    const without = assessListingTitle(LONG);
    expect(without.fits).toBe(false);
    const after = assessListingTitle({ ...LONG, setShortName: SHORT });
    expect(after).toMatchObject({ shortNameUsed: true, fits: true, tidyUp: false, dropped: [], coreFits: false });
    expect(titleFitsOnShortName(after)).toBe(true);
    expect(generatedTitleTruncatedFlag(after)).toBeUndefined();
  });

  test("a rebuild for a set-name change stores no flag for it", () => {
    const out = retitleForSetName({
      storedTitle: undefined,
      inputsAfter: { ...LONG, setShortName: SHORT },
      oldShortName: undefined,
      newShortName: SHORT,
    });
    expect(out).toMatchObject({ kind: "generated", title: "UD Holo Bo Jackson #38 RC Kansas City Royals Rookie" });
    expect((out as { truncated: true | undefined }).truncated).toBeUndefined();
  });

  test("a box version that still leaves something out, or runs over the cap, keeps the flag", () => {
    const base = { shortNameUsed: true as const, coreFits: false };
    expect(generatedTitleTruncatedFlag({ ...base, fits: true, tidyUp: false, dropped: ["Kansas City Royals"] })).toBe(true);
    expect(generatedTitleTruncatedFlag({ ...base, fits: true, tidyUp: true, dropped: [] })).toBe(true);
    expect(generatedTitleTruncatedFlag({ ...base, fits: false, tidyUp: false, dropped: [] })).toBe(true);
  });

  test("a Tidy Up cut with no box is flagged as ever, and a bare coreFits says nothing about the box", () => {
    const cut = assessListingTitle(LONG);
    expect(titleFitsOnShortName(cut)).toBe(false);
    expect(generatedTitleTruncatedFlag(cut)).toBe(true);
    expect(generatedTitleTruncatedFlag({ coreFits: false })).toBe(true);
  });
});

// ── NEO-1099: the set's year inside an insert's name, stripped before it ──
const YEAR_INSIDE: ListingCardInputs = {
  cardNumber: "3",
  playerNames: ["Ryan Klesko"],
  teamNames: ["Atlanta Braves"],
  year: "1996",
  manufacturer: "Score",
  setName: "Score Select Update",
  insertName: "Update Dugout Collection Artists Proofs of 1996",
  sport: "Baseball",
};

describe("retitleForSetName — a title written around the description before NEO-1099", () => {
  const before = titleDescription(preNeo1099Inputs(YEAR_INSIDE));

  test("the fixture is what it claims", () => {
    expect(before).toBe("1996 Score Select Update Dugout Collection Artists Proofs of");
    expect(titleDescription(YEAR_INSIDE)).toBe(
      "1996 Score Select Update Dugout Collection Artists Proofs of 1996",
    );
    expect(titleShowsLeftOut(YEAR_INSIDE, `${before} Klesko #3`)).toBe(true);
  });

  test("the new set name is swapped in for it and the rest kept", () => {
    const out = retitleForSetName({
      storedTitle: `${before} Klesko #3`,
      inputsAfter: { ...YEAR_INSIDE, setShortName: "Select Proofs" },
      oldShortName: undefined,
      newShortName: "Select Proofs",
    });
    expect(out).toEqual({ kind: "swapped", title: "Select Proofs Klesko #3" });
  });

  test("on a split season, today's description with the season's end cut is swapped whole", () => {
    const split = { ...YEAR_INSIDE, splitSeason: true };
    expect(titleDescription(split)).toMatch(/^1996-97 /);
    const out = retitleForSetName({
      storedTitle: `${titleDescription(YEAR_INSIDE)} Klesko #3`,
      inputsAfter: { ...split, setShortName: "Select Proofs" },
      oldShortName: undefined,
      newShortName: "Select Proofs",
    });
    expect(out).toEqual({ kind: "swapped", title: "Select Proofs Klesko #3" });
  });

  test("the title the builder wrote then is rebuilt, not read as a hand edit", () => {
    const after = { ...YEAR_INSIDE, setShortName: "Select Proofs" };
    const out = retitleForSetName({
      storedTitle: assessListingTitle(preNeo1099Inputs(YEAR_INSIDE)).title,
      inputsAfter: after,
      oldShortName: undefined,
      newShortName: "Select Proofs",
    });
    expect(out).toMatchObject({ kind: "generated", title: assessListingTitle(after).title });
  });
});

// ── NEO-1099: words the set already says, printed only when they fit ──
const HELD: Array<[string, ListingCardInputs, string, string]> = [
  [
    "a maker's word inside the insert's name",
    {
      year: "2026",
      manufacturer: "Finest",
      setName: "Finest",
      titleLevels: [{ name: "Team Finest", typeName: "Insert" }],
      playerNames: ["Ja'Marr Chase"],
      teamNames: ["Cincinnati Bengals"],
      cardNumber: "TF-7",
      sport: "Football",
    },
    "2026 Finest Team Finest Insert Chase #TF-7",
    "Short Box Insert Chase #TF-7",
  ],
  [
    "a parallel named like its set",
    {
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Inception",
      titleLevels: [{ name: "Inception", typeName: "Parallel" }],
      playerNames: ["Trey McBride"],
      teamNames: ["Arizona Cardinals"],
      cardNumber: "4",
      printRun: 1,
      sport: "Football",
    },
    "2026 Topps Inception Inception McBride #4 /1",
    "Short Box McBride #4 /1",
  ],
];

describe("retitleForSetName — a hand edit holding held-back words", () => {
  test.each(HELD)("%s is replaced with the rest of the description", (_name, inputs, stored, title) => {
    expect(assessListingTitle(inputs).title.startsWith(stored.split(" ").slice(0, 4).join(" "))).toBe(true);
    expect(titleShowsLeftOut(inputs, stored)).toBe(true);
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...inputs, setShortName: "Short Box" },
      oldShortName: undefined,
      newShortName: "Short Box",
    });
    expect(out).toEqual({ kind: "swapped", title });
  });

  test("the Base word is not part of the description and stays", () => {
    const inputs: ListingCardInputs = { ...SCORE, insertName: undefined, titleLevels: [{ name: "Base", base: true }] };
    const out = retitleForSetName({
      storedTitle: `${titleDescription(inputs)} Base Klesko #3`,
      inputsAfter: { ...inputs, setShortName: "Short Box" },
      oldShortName: undefined,
      newShortName: "Short Box",
    });
    expect(out).toEqual({ kind: "swapped", title: "Short Box Base Klesko #3" });
  });
});

// ── NEO-1099 (audit): what a hand edit is given when the set name changes ──
describe("retitleForSetName — the text swapped into a hand edit", () => {
  const SPLIT: ListingCardInputs = {
    cardNumber: "BA-1",
    playerNames: ["Mike Trout"],
    teamNames: ["Los Angeles Angels"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    insertName: "Anime Dugout Collection Extraordinaire Series Deluxe Edition",
    sport: "Baseball",
    splitSeason: true,
  };

  test("clearing the set name on a split season puts the plain year in", () => {
    expect(titleDescription(SPLIT)).toMatch(/^2024-25 /);
    const out = retitleForSetName({
      storedTitle: "UD Holo Trout HOT",
      inputsAfter: SPLIT,
      oldShortName: "UD Holo",
      newShortName: undefined,
    });
    const production = titleDescription(preNeo1099Inputs(SPLIT));
    expect(production).toMatch(/^2024 /);
    expect(out).toEqual({ kind: "swapped", title: `${production} Trout HOT` });
  });

  test.each([
    [
      "the year inside an insert's name",
      YEAR_INSIDE,
    ],
    [
      "a maker's autograph word",
      {
        ...YEAR_INSIDE,
        year: "2026",
        manufacturer: "Historic Autographs",
        setName: "Historic Autographs",
        insertName: "1963 Cut Autographs",
      },
    ],
  ])("never longer than the text production would put in: %s", (_name, inputs) => {
    const production = titleDescription(preNeo1099Inputs(inputs));
    expect(titleDescription(inputs).length).toBeGreaterThan(production.length);
    const out = retitleForSetName({
      storedTitle: "UD Holo Klesko HOT",
      inputsAfter: inputs,
      oldShortName: "UD Holo",
      newShortName: undefined,
    });
    expect(out).toEqual({ kind: "swapped", title: `${production} Klesko HOT` });
  });

  // "RC" standing for a level's "Rookie" is read as part of the description,
  // so the operator's own words survive the change. Unread, the description is
  // not found and the edit is dropped for the generated title.
  test("a hand edit that wrote RC for Rookie keeps its own words", () => {
    const inputs: ListingCardInputs = {
      cardNumber: "3",
      playerNames: ["Ryan Klesko"],
      teamNames: ["Atlanta Braves"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      titleLevels: [{ name: "Rookie Debut", typeName: "Insert" }],
      sport: "Baseball",
    };
    const stored = "2024 Topps Chrome RC Debut Klesko SUPER RARE";
    const out = retitleForSetName({
      storedTitle: stored,
      inputsAfter: { ...inputs, setShortName: "Short Box" },
      oldShortName: undefined,
      newShortName: "Short Box",
    });
    expect(out).toEqual({ kind: "swapped", title: "Short Box Klesko SUPER RARE" });
  });
});
