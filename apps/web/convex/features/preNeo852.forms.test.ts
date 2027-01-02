/**
 * NEO-852 (existing text is never rewritten) — a title the generator wrote
 * BEFORE a team row carried `titleShortNames` is still the builder's own once
 * the list is saved: `preNeo852Inputs` leaves the lists out of every split,
 * `earlierBuildInputs` derives every earlier form from that, and the helpers
 * built on it (`generatedTextForms`, `retitleForSetName`, `carriedTitleRest`)
 * refresh it, while a real hand edit stays a hand edit. The same paths through
 * the real Convex functions are in `../preNeo852.refresh.test.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  leftOutOfTitle,
  preNeo1099Inputs,
  preNeo852Inputs,
  type ListingCardInputs,
} from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { retitleForSetName } from "./setNameInTitles";
import { generatedTextForms } from "../storedCardTitle";

const EAGLES = "Tohoku Rakuten Golden Eagles";
const LIST = ["Rakuten Eagles", "Eagles"];

const WITH_LIST: ListingCardInputs = {
  year: "2026",
  manufacturer: "Bandai",
  setName: "Fan Stars League PL Promo V1",
  playerNames: ["Naoto Nishiguchi"],
  printedPlayerNames: ["Naoto Nishiguchi"],
  cardNumber: "BBP01-074",
  sport: "Baseball",
  teamNames: [EAGLES],
  teamSplits: [{ location: "", name: EAGLES, titleShortNames: LIST }],
};

// What the generator wrote for the card before the list was saved.
const BEFORE = "2026 Bandai Fan Stars League PL Promo V1 Naoto Nishiguchi #BBP01-074 Baseball";
const TODAY = "2026 Bandai Fan Stars League PL Promo V1 Naoto Nishiguchi #BBP01-074 Eagles";

describe("preNeo852Inputs", () => {
  test("every split loses its list and keeps its other fields, in order", () => {
    const inputs: ListingCardInputs = {
      ...WITH_LIST,
      teamNames: [EAGLES, "Michigan Wolverines", "Yomiuri Giants"],
      teamSplits: [
        { location: "", name: EAGLES, titleShortNames: LIST },
        { location: "Michigan", name: "Wolverines", college: true, titleShortNames: ["UM"] },
        { location: "", name: "Yomiuri Giants", titleShortNames: [] },
      ],
    };
    const pre = preNeo852Inputs(inputs);
    expect(pre.teamSplits).toEqual([
      { location: "", name: EAGLES },
      { location: "Michigan", name: "Wolverines", college: true },
      { location: "", name: "Yomiuri Giants" },
    ]);
    expect(pre.teamSplits!.every((s) => !("titleShortNames" in s))).toBe(true);
  });

  test("it never mutates the caller's inputs", () => {
    const pre = preNeo852Inputs(WITH_LIST);
    expect(pre).not.toBe(WITH_LIST);
    expect(WITH_LIST.teamSplits![0].titleShortNames).toEqual(LIST);
  });

  test("with no list on any split (or no splits) it returns the inputs themselves", () => {
    const plain: ListingCardInputs = { ...WITH_LIST, teamSplits: [{ location: "", name: EAGLES }] };
    expect(preNeo852Inputs(plain)).toBe(plain);
    const none: ListingCardInputs = { ...WITH_LIST, teamSplits: undefined };
    expect(preNeo852Inputs(none)).toBe(none);
  });

  test("it builds the title main wrote, not today's", () => {
    expect(assessListingTitle(WITH_LIST).title).toBe(TODAY);
    expect(assessListingTitle(preNeo852Inputs(WITH_LIST)).title).toBe(BEFORE);
  });
});

describe("earlierBuildInputs derives every older form without the list", () => {
  // NEO-1099: the one form that keeps the list is the build before that ticket,
  // which already had NEO-852's short names.
  const hasList = (build: ListingCardInputs) =>
    build.teamSplits?.some((s) => "titleShortNames" in s) === true;

  test("only the pre-NEO-1099 form carries a list on any split", () => {
    const builds = earlierBuildInputs(WITH_LIST);
    expect(builds.length).toBeGreaterThan(1);
    expect(builds.filter(hasList)).toEqual([preNeo1099Inputs(WITH_LIST)]);
  });

  test("so each form from before the list builds the title written before it", () => {
    const titles = earlierBuildInputs(WITH_LIST)
      .filter((b) => !hasList(b))
      .map((b) => assessListingTitle(b).title);
    expect(titles).toContain(BEFORE);
    expect(titles).not.toContain(TODAY);
  });
});

describe("a title written before the list is still the generator's own", () => {
  test("generatedTextForms lists it after today's, and not a hand edit of it", () => {
    const forms = generatedTextForms(WITH_LIST);
    expect(forms.titles[0]).toBe(TODAY);
    expect(forms.titles).toContain(BEFORE);
    expect(forms.titles).not.toContain(`${BEFORE} Signed`);
    expect(forms.titles).not.toContain("Nishiguchi Eagles");
    expect(new Set(forms.titles).size).toBe(forms.titles.length);
  });

  test("a card with no list on any team has the forms it always had", () => {
    const plain: ListingCardInputs = { ...WITH_LIST, teamSplits: [{ location: "", name: EAGLES }] };
    expect(generatedTextForms(plain).titles).toEqual([BEFORE]);
  });

  test("a set rename refreshes it to today's title, with the list", () => {
    const out = retitleForSetName({
      storedTitle: BEFORE,
      inputsAfter: { ...WITH_LIST, setShortName: "FSL" },
      oldShortName: undefined,
      newShortName: "FSL",
    });
    expect(out.kind).toBe("generated");
    if (out.kind !== "generated") return;
    expect(out.title).toBe(assessListingTitle({ ...WITH_LIST, setShortName: "FSL" }).title);
    expect(out.title).toBe(TODAY);
  });

  test("a set rename leaves a real hand edit alone", () => {
    const out = retitleForSetName({
      storedTitle: `Wow ${TODAY}`,
      inputsAfter: { ...WITH_LIST, setShortName: "FSL" },
      oldShortName: undefined,
      newShortName: "FSL",
    });
    expect(out.kind).toBe("leave");
  });

  test("the title written before the list names the team as left out, today's does not", () => {
    expect(leftOutOfTitle(WITH_LIST, TODAY)).toEqual([]);
    expect(leftOutOfTitle(WITH_LIST, BEFORE)).toEqual([EAGLES]);
  });
});

describe("a parallel carry reads the title written before the list", () => {
  // No sport word, so the title written before the list is the bare head: the
  // team was dropped with nothing in its place.
  const HEAD = "2026 Bandai Fan Stars League PL Promo V1 Naoto Nishiguchi #BBP01-074";
  const NO_SPORT: ListingCardInputs = { ...WITH_LIST, sport: undefined };

  test("today's build says the team, the stored head does not", () => {
    expect(assessListingTitle(NO_SPORT).title).toBe(`${HEAD} Eagles`);
    expect(assessListingTitle(preNeo852Inputs(NO_SPORT)).title).toBe(HEAD);
  });

  test("the builder's own earlier title is no hand edit", () => {
    expect(
      carriedTitleRest({ sourceTitle: HEAD, sourceFlagged: false, sourceInputs: NO_SPORT }),
    ).toBeUndefined();
  });

  test("a hand edit of it is still carried", () => {
    expect(
      carriedTitleRest({ sourceTitle: `Signed ${HEAD}`, sourceFlagged: false, sourceInputs: NO_SPORT }),
    ).toBeDefined();
  });
});
