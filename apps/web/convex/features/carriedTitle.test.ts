import { describe, expect, test } from "vitest";
import {
  assessParallelCopyTitle,
  carriedTitleRest,
  storedTitleFails,
} from "./carriedTitle";
import { listingInputsForCard } from "./listingInputs";
import { titleChainFacts, type TitleChainRow } from "../listingShortName";
import {
  assessListingTitle,
  leftOutOfTitle,
  preNeo693Inputs,
  preNeo864Inputs,
  preNeo1099Inputs,
  titleDescription,
  titleDescriptionForms,
  type ListingCardInputs,
} from "./generateListing";

/**
 * NEO-535 — a parallel copy's title: the builder's when it fits with full
 * names, else the source card's hand edit re-headed (80 or under), else the
 * builder's flagged result for the Card titles dialog.
 */

/** An insert card whose builder title fits: "2024 Topps Chrome Anime Insert Mike Trout #BA-1 Los Angeles Angels Baseball". */
const SOURCE: ListingCardInputs = {
  cardNumber: "BA-1",
  playerNames: ["Mike Trout"],
  year: "2024",
  manufacturer: "Topps",
  setName: "Topps Chrome",
  insertName: "Anime",
  sport: "Baseball",
  teamNames: ["Los Angeles Angels"],
};

/** The same card on a parallel of that insert. */
const parallel = (parallelName: string, printRun?: number, extra?: Partial<ListingCardInputs>): ListingCardInputs => ({
  ...SOURCE,
  parallelName,
  parallelIsRole: true,
  ...(printRun ? { printRun } : {}),
  ...extra,
});

/** Builder title 77 chars, "Mike" cut: fails on the first-name rule. Description 67. */
const LONG = "Kanji Orange Wave Refractor Sapphire Gold X";
/** Builder title fits with nothing from the Tidy Up line left out (NEO-609). */
const SHORT = "Kanji Gold";

const rest = (sourceTitle: string, sourceInputs: ListingCardInputs = SOURCE, sourceFlagged = false) =>
  carriedTitleRest({ sourceTitle, sourceFlagged, sourceInputs });

describe("titleDescriptionForms", () => {
  test("every form the builder writes, labels on and off, longest first", () => {
    expect(titleDescriptionForms(SOURCE)).toEqual([
      "2024 Topps Chrome Anime Insert",
      "2024 Topps Chrome Anime",
    ]);
  });

  test("a parallel adds its own name; forms never repeat", () => {
    const forms = titleDescriptionForms(parallel("Kanji Gold Refractor", 50));
    expect(forms).toContain("2024 Topps Chrome Anime Kanji Gold Refractor");
    expect(new Set(forms).size).toBe(forms.length);
    for (let i = 1; i < forms.length; i += 1) {
      expect(forms[i - 1].length).toBeGreaterThanOrEqual(forms[i].length);
    }
  });
});

describe("carriedTitleRest", () => {
  test("the builder's own title is not a hand edit, so nothing is carried", () => {
    const unedited = assessListingTitle(SOURCE).title;
    expect(unedited).toBe("2024 Topps Chrome Anime Insert Mike Trout #BA-1 Los Angeles Angels Baseball");
    expect(rest(unedited)).toBeUndefined();
  });

  test("NEO-693: the title the builder wrote before the chips were the record is not a hand edit either", () => {
    // A variation names itself differently now (no Base word, "Variation:"),
    // so the stored title is NOT today's build, only the pre-NEO-693 one.
    const variation: ListingCardInputs = { ...SOURCE, cardVariation: "Sliding", isVariation: true };
    const today = assessListingTitle(variation).title;
    const before = assessListingTitle(preNeo693Inputs(variation)).title;
    expect(before).not.toBe(today);
    // The builder's old title: nothing to carry.
    expect(rest(before, variation)).toBeUndefined();
    // Control: the same title with one word swapped is a hand edit.
    expect(rest(before.replace(" Baseball", " Halos"), variation)).toBeDefined();
  });

  test("the description found once: the rest is everything around it", () => {
    expect(rest("2024 Topps Chrome Anime M. Trout #BA-1 Halos")).toBe("M. Trout #BA-1 Halos");
    expect(rest("M. Trout 2024 Topps Chrome Anime Halos")).toBe("M. Trout Halos");
  });

  test("the match is whole words, case-folded and whitespace-normalised", () => {
    expect(rest("2024  TOPPS chrome   Anime Trout Halos")).toBe("Trout Halos");
  });

  test("the labelled form wins over the bare one (longest first)", () => {
    expect(rest("2024 Topps Chrome Anime Insert Trout Halos")).toBe("Trout Halos");
  });

  test("no description in the title: nothing to carry", () => {
    expect(rest("Topps Anime Trout Halos")).toBeUndefined();
  });

  test("the description twice is ambiguous: nothing to carry", () => {
    expect(rest("2024 Topps Chrome Anime Trout 2024 Topps Chrome Anime")).toBeUndefined();
  });

  test("the box text that applied to the source is a candidate too", () => {
    const boxed = { ...SOURCE, setShortName: "Chrome Anime" };
    expect(rest("Chrome Anime Trout Halos", boxed)).toBe("Trout Halos");
  });

  describe("print run", () => {
    const numbered = { ...SOURCE, printRun: 99 };

    test("the source's own /N stays in the rest, to be swapped later", () => {
      expect(rest("2024 Topps Chrome Anime Trout /99 Halos", numbered)).toBe("Trout /99 Halos");
    });

    test("a /N that is not the source's own is never carried", () => {
      expect(rest("2024 Topps Chrome Anime Trout /25", numbered)).toBeUndefined();
      expect(rest("2024 Topps Chrome Anime Trout /25")).toBeUndefined();
    });

    test("the source's own /N twice is refused", () => {
      expect(rest("2024 Topps Chrome Anime Trout /99 /99", numbered)).toBeUndefined();
    });

    test("a /N beside the source's own is refused", () => {
      expect(rest("2024 Topps Chrome Anime Trout /99 /25", numbered)).toBeUndefined();
    });
  });

  // NEO-714 — "PR 25812" is the source's own unnumbered print run: carried
  // once, like /N, to be swapped for the copy's own at assess time.
  describe("unnumbered print run (NEO-714)", () => {
    const unnumbered = { ...SOURCE, unnumberedPrintRun: 25812 };

    test("the source's own PR stays in the rest, to be swapped later", () => {
      expect(rest("2024 Topps Chrome Anime Trout PR 25812 Halos", unnumbered)).toBe("Trout PR 25812 Halos");
    });

    test("a PR that is not the source's own is never carried", () => {
      expect(rest("2024 Topps Chrome Anime Trout PR 500", unnumbered)).toBeUndefined();
    });

    test("a source without the field reads as before: a typed PR is just words", () => {
      expect(rest("2024 Topps Chrome Anime Trout PR 25812")).toBe("Trout PR 25812");
      expect(rest("2024 Topps Chrome Anime Trout PR 25812 PR 500")).toBe("Trout PR 25812 PR 500");
    });

    test("the source's own PR twice, or beside another, is refused", () => {
      expect(rest("2024 Topps Chrome Anime Trout PR 25812 PR 25812", unnumbered)).toBeUndefined();
      expect(rest("2024 Topps Chrome Anime Trout PR 25812 PR 500", unnumbered)).toBeUndefined();
    });

    test("the word PR without digits after it is just a word", () => {
      expect(rest("2024 Topps Chrome Anime Trout PR Halos", unnumbered)).toBe("Trout PR Halos");
    });
  });

  test("a flagged source is no answer to copy", () => {
    expect(rest("2024 Topps Chrome Anime Trout Halos", SOURCE, true)).toBeUndefined();
  });

  test("a source title over 80 is no answer to copy", () => {
    expect(rest(`2024 Topps Chrome Anime Trout ${"x".repeat(60)}`)).toBeUndefined();
  });

  test("a hand edit without the surname is not carried", () => {
    expect(rest("2024 Topps Chrome Anime Mike #BA-1 Halos")).toBeUndefined();
  });

  test("an old builder title that cut the surname is not carried", () => {
    expect(rest("2024 Topps Chrome Anime Mike T. #BA-1 Angels")).toBeUndefined();
  });

  test("every player's surname must be there; a Jr. is set aside", () => {
    const pair = { ...SOURCE, playerNames: ["Ken Griffey Jr.", "Mike Trout"] };
    expect(rest("2024 Topps Chrome Anime Griffey Trout", pair)).toBe("Griffey Trout");
    expect(rest("2024 Topps Chrome Anime Griffey Jr. Halos", pair)).toBeUndefined();
  });

  test("punctuation around a surname still counts it", () => {
    expect(rest("2024 Topps Chrome Anime (Trout) Halos")).toBe("(Trout) Halos");
  });
});

describe("assessParallelCopyTitle", () => {
  test("the long parallel's builder title loses a first name", () => {
    const builder = assessListingTitle(parallel(LONG, 25));
    expect(builder.title).toBe("2024 Topps Chrome Anime Kanji Orange Wave Refractor Sapphire Gold X Trout /25");
    expect(builder.firstNameLost).toBe(true);
    expect(titleDescription(parallel(LONG, 25))).toHaveLength(67);
  });

  test("step 1: the builder wins when it fits with nothing in Tidy Up, hand edit or not", () => {
    const inputs = parallel(SHORT, 50);
    const outcome = assessParallelCopyTitle(inputs, "Trout Halos");
    expect(outcome.title).toBe(assessListingTitle(inputs).title);
    expect(outcome.tidyUp).toBe(false);
    expect(outcome.carried).toBeUndefined();
    expect(outcome.failing).toBe(false);
  });

  test("step 1 reads fits && !tidyUp: a title that fits but dropped a whole team does not win (NEO-609)", () => {
    // "Kanji Gold Refractor" fits in 80 but gives up the Angels (the whole-team step).
    const inputs = parallel("Kanji Gold Refractor", 50);
    const builder = assessListingTitle(inputs);
    expect(builder).toMatchObject({ fits: true, tidyUp: true, firstNameLost: false });
    const outcome = assessParallelCopyTitle(inputs, "Trout Halos");
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe("2024 Topps Chrome Anime Kanji Gold Refractor Trout Halos /50");
    expect(outcome.failing).toBe(false);
    // With no hand edit to carry the builder's flagged result goes to the dialog.
    const flagged = assessParallelCopyTitle(inputs);
    expect(flagged.title).toBe(builder.title);
    expect(flagged.failing).toBe(true);
    expect(flagged.tidyUp).toBe(true);
  });

  test("step 2: the hand edit, re-headed with the parallel's description and its /N", () => {
    const outcome = assessParallelCopyTitle(parallel(LONG, 25), rest("2024 Topps Chrome Anime Trout"));
    expect(outcome).toMatchObject({
      title: "2024 Topps Chrome Anime Kanji Orange Wave Refractor Sapphire Gold X Trout /25",
      fits: true,
      firstNameLost: false,
      tidyUp: false,
      coreFits: true,
      carried: true,
      failing: false,
    });
  });

  test("step 2 at exactly 80 is carried; at 81 the builder's result fails", () => {
    const at80 = assessParallelCopyTitle(parallel(LONG, 25), "Trout Up");
    expect(at80.title).toHaveLength(80);
    expect(at80.carried).toBe(true);
    expect(at80.failing).toBe(false);

    const at81 = assessParallelCopyTitle(parallel(LONG, 25), "Trout Fly");
    expect(at81.carried).toBeUndefined();
    expect(at81.failing).toBe(true);
    expect(at81.title).toBe(assessListingTitle(parallel(LONG, 25)).title);
  });

  test("the source's /N is swapped in place", () => {
    const outcome = assessParallelCopyTitle(parallel(LONG, 25), "Trout /99 GO");
    expect(outcome.title.endsWith(" Trout /25 GO")).toBe(true);
  });

  test("the /N is appended when the hand edit had none", () => {
    const outcome = assessParallelCopyTitle(parallel(LONG, 25), "Trout");
    expect(outcome.title.endsWith(" Trout /25")).toBe(true);
  });

  test("the /N is dropped on an unnumbered parallel", () => {
    const inputs = parallel(`${LONG}YZW`);
    expect(assessListingTitle(inputs).firstNameLost).toBe(true);
    const outcome = assessParallelCopyTitle(inputs, "Trout /99");
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${titleDescription(inputs)} Trout`);
  });

  test("without a hand edit the builder's result is stored and fails", () => {
    const outcome = assessParallelCopyTitle(parallel(LONG, 25));
    expect(outcome.failing).toBe(true);
    expect(outcome.carried).toBeUndefined();
  });

  test("a box-built title that fits with full names is not failing", () => {
    const inputs = parallel(LONG, 25, { setShortName: "Anime Kanji Sapphire" });
    const outcome = assessParallelCopyTitle(inputs);
    expect(outcome.shortNameUsed).toBe(true);
    expect(outcome.fits && !outcome.firstNameLost).toBe(true);
    expect(outcome.failing).toBe(false);
  });

  test("NEO-618 step 2: a Tidy Up source that fits still heads the carried rest with the box when the box-headed title fits", () => {
    // A box long enough that its own builder title still gives up the Angels.
    const box = "Anime Kanji Gold Refractor Sapphire Orange Wave";
    const inputs = parallel("Kanji Gold Refractor", 50, { setShortName: box });
    expect(assessListingTitle({ ...inputs, setShortName: undefined })).toMatchObject({ fits: true, tidyUp: true });
    expect(assessListingTitle(inputs)).toMatchObject({ fits: true, tidyUp: true, shortNameUsed: true });
    // The builder's own description would also fit with the rest.
    expect(`${titleDescription(inputs)} Trout Halos /50`.length).toBeLessThanOrEqual(80);
    const outcome = assessParallelCopyTitle(inputs, "Trout Halos");
    expect(outcome.title).toBe(`${box} Trout Halos /50`);
    expect(outcome).toMatchObject({ carried: true, fits: true, tidyUp: false, failing: false });
  });

  test("NEO-637 step 2: a carried title that left something out is headed by the box even when that runs over 80", () => {
    const box = "Anime Kanji Gold Refractor Sapphire Orange Wave Padparadscha Superfractor Edition";
    const inputs = parallel("Kanji Gold Refractor", 50, { setShortName: box });
    expect(assessListingTitle({ ...inputs, setShortName: undefined })).toMatchObject({ fits: true, tidyUp: true });
    // The builder-headed carried title fits but says nothing of the team or number.
    const builderHeaded = `${titleDescription(inputs)} Trout Halos /50`;
    expect(builderHeaded.length).toBeLessThanOrEqual(80);
    expect(leftOutOfTitle(inputs, builderHeaded).length).toBeGreaterThan(0);
    expect(`${box} Trout Halos /50`.length).toBeGreaterThan(80);
    const outcome = assessParallelCopyTitle(inputs, "Trout Halos");
    // Box-headed, over 80: no carried answer, the builder's flagged result is stored.
    expect(outcome.carried).toBeUndefined();
    expect(outcome.failing).toBe(true);
  });

  test("NEO-637 step 2: a carried title that leaves nothing out keeps the builder's description, whatever the box", () => {
    const box = "Anime Kanji Gold Refractor Sapphire Orange Wave Padparadscha Superfractor Edition";
    const inputs = parallel("Kanji Gold Refractor", 50, { setShortName: box });
    const carried = "Mike Trout #BA-1 Angels /50";
    const builderHeaded = `${titleDescription(inputs)} ${carried}`;
    expect(builderHeaded.length).toBeLessThanOrEqual(80);
    expect(leftOutOfTitle(inputs, builderHeaded)).toEqual([]);
    const outcome = assessParallelCopyTitle(inputs, carried.replace(" /50", ""));
    expect(outcome.title).toBe(builderHeaded);
    expect(outcome).toMatchObject({ carried: true, failing: false });
  });

  test("NEO-637 step 2: a carried title over 80 with nothing left out is headed by the box", () => {
    // The box is long enough that its own builder title gives up the Angels
    // (step 2 is reached), short enough that the carried words, which say
    // "Angels" and the number, fit under it.
    const box = "Anime Kanji Orange Wave Sapphire Gold Rainbow";
    const inputs = parallel("Kanji Orange Wave Refractor Sapphire Padparadscha Superfractor", 50, { setShortName: box });
    const carried = "Mike Trout #BA-1 Angels /50";
    expect(assessListingTitle(inputs)).toMatchObject({ tidyUp: true, shortNameUsed: true });
    const builderHeaded = `${titleDescription(inputs)} ${carried}`;
    expect(builderHeaded.length).toBeGreaterThan(80);
    expect(leftOutOfTitle(inputs, builderHeaded)).toEqual([]);
    const outcome = assessParallelCopyTitle(inputs, carried);
    expect(outcome.title).toBe(`${box} ${carried}`);
    expect(outcome).toMatchObject({ carried: true, failing: false });
  });

  test("NEO-637 step 2: with no box text the carried title is headed by the builder's description, line or no line", () => {
    const inputs = parallel("Kanji Gold Refractor", 50);
    const builderHeaded = `${titleDescription(inputs)} Trout Halos /50`;
    expect(leftOutOfTitle(inputs, builderHeaded).length).toBeGreaterThan(0);
    const outcome = assessParallelCopyTitle(inputs, "Trout Halos");
    expect(outcome.title).toBe(builderHeaded);
    expect(outcome).toMatchObject({ carried: true, failing: false });
  });

  test("NEO-618 step 2: a blank box leaves the builder's description heading the rest", () => {
    const outcome = assessParallelCopyTitle(parallel("Kanji Gold Refractor", 50, { setShortName: "   " }), "Trout Halos");
    expect(outcome.title).toBe("2024 Topps Chrome Anime Kanji Gold Refractor Trout Halos /50");
  });

  test("step 2 re-heads with the box text when the description runs long", () => {
    // A box the builder will not take: its own title loses Mike as well.
    const box = "Anime Kanji Orange Wave Refractor Sapphire Padparadscha Superfractor";
    const inputs = parallel("Kanji Orange Wave Refractor Sapphire Padparadscha", 25, { setShortName: box });
    const builder = assessListingTitle(inputs);
    expect(builder.firstNameLost).toBe(true);
    expect(`${titleDescription(inputs)} Trout /25`.length).toBeGreaterThan(80);

    const outcome = assessParallelCopyTitle(inputs, "Trout");
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${box} Trout /25`);
  });

  describe("TRItanium: parallel names lengthen the description, so few are rescued", () => {
    const trit: ListingCardInputs = {
      cardNumber: "TA-AJ",
      playerNames: ["Aaron Judge"],
      year: "2025",
      manufacturer: "Topps",
      setName: "Topps Chrome Update",
      insertName: "TRItanium Autographs",
      sport: "Baseball",
      teamNames: ["New York Yankees"],
      autographed: "On Card",
    };
    const carried = carriedTitleRest({
      sourceTitle: "2025 Topps Chrome Update TRItanium Autographs Judge AUTO Yankees",
      sourceFlagged: false,
      sourceInputs: trit,
    });
    const on = (name: string, printRun: number, extra?: Partial<ListingCardInputs>) =>
      assessParallelCopyTitle({ ...trit, parallelName: name, parallelIsRole: true, printRun, ...extra }, carried);

    test("the hand edit reads as its rest", () => {
      expect(carried).toBe("Judge AUTO Yankees");
    });

    test("a short parallel name that costs a whole team goes to the dialog (Tidy Up, NEO-609)", () => {
      // NEO-904: the hand edit's AUTO is a second autograph word behind "Autographs", so
      // the carried words go without it; a parallel name one word longer still costs the
      // Yankees and goes to the dialog.
      expect(on("Gold Refractor Sapphire", 50)).toMatchObject({
        failing: true,
        tidyUp: true,
        title: "2025 Topps Chrome Update TRItanium Autographs Gold Refractor Sapphire Judge /50",
      });
    });

    test("a hand edit is carried where the builder would sit in Tidy Up and the re-head fits", () => {
      expect(on("Gold", 50)).toMatchObject({
        failing: false,
        carried: true,
        // NEO-904: the carried AUTO is a second autograph word and does not come along.
        title: "2025 Topps Chrome Update TRItanium Autographs Gold Judge Yankees /50",
      });
      expect(on("SuperFractor", 1)).toMatchObject({ failing: false });
    });

    test("long parallel names run past 80 re-headed (89 and 97 here), so they go to the dialog", () => {
      for (const [name, printRun] of [
        ["Orange Wave Refractor", 25],
        ["Black Mini-Diamond Refractor", 10],
      ] as const) {
        const inputs = { ...trit, parallelName: name, parallelIsRole: true, printRun };
        const reheaded = `${titleDescription(inputs)} Judge AUTO Yankees /${printRun}`.length;
        expect(reheaded).toBeGreaterThan(80);
        expect(on(name, printRun).failing).toBe(true);
      }
    });

    test("longer still fails the same way", () => {
      expect(on("Rose Gold Mini-Diamond Refractor", 15).failing).toBe(true);
    });

    test("one box on the parallel fixes them", () => {
      expect(on("Rose Gold Mini-Diamond Refractor", 15, { setShortName: "Chrome Update TRItanium" })).toMatchObject({
        failing: false,
        fits: true,
        firstNameLost: false,
      });
    });
  });
});

describe("storedTitleFails", () => {
  test("over 80, or flagged cut short", () => {
    expect(storedTitleFails({ listingTitle: "x".repeat(80) })).toBe(false);
    expect(storedTitleFails({ listingTitle: "x".repeat(81) })).toBe(true);
    expect(storedTitleFails({ listingTitle: "short", listingTitleTruncated: true })).toBe(true);
    expect(storedTitleFails({ listingTitle: "short", listingTitleTruncated: false })).toBe(false);
    expect(storedTitleFails({})).toBe(false);
  });
});

/**
 * NEO-619 — "Parallels name themselves": the insert card's hand edit is
 * re-headed onto a switched parallel with the parallel's own description, so
 * the insert's name does not travel with it. Invented words throughout.
 */
describe("NEO-619: a hand edit re-headed onto a parallel that names itself", () => {
  const row = (level: string, value: string, metadata?: TitleChainRow["metadata"]): TitleChainRow => ({
    level,
    value,
    ...(metadata ? { metadata } : {}),
  });
  const inputsFor = (chain: TitleChainRow[], printRun?: number) =>
    listingInputsForCard(
      { cardNumber: "7", ...(printRun ? { printRun } : {}) },
      {
        sportValue: "Baseball",
        setNameValue: "Pulse",
        inheritedFeatures: { manufacturer: "Leaf", season: "2026" },
        ...titleChainFacts(chain),
      },
      { playerNames: ["Bartholomew Carlon"], teamNames: ["Long Island Sea Wolves"] },
    );
  const insertChain = (on: boolean) => [
    row("insert", "Zorbo Special Purple", on ? { parallelsNameThemselves: true } : undefined),
    row("variantType", "Inserts"),
    row("setName", "Pulse"),
  ];
  const goldChain = (on: boolean) => [row("parallel", "Zorbo Special Gold"), ...insertChain(on)];

  // The operator's hand edit on the insert card: the description, then their words.
  const handEdit = (source: ListingCardInputs) => `${titleDescription(source)} Carlon Wolves`;

  test("the Purple is dropped and the rest is kept", () => {
    const source = inputsFor(insertChain(true));
    const carried = carriedTitleRest({
      sourceTitle: handEdit(source),
      sourceFlagged: false,
      sourceInputs: source,
    });
    expect(carried).toBe("Carlon Wolves");

    const target = inputsFor(goldChain(true), 25);
    // The fixture is what it claims: the builder needs Tidy Up, so step 2 runs.
    expect(assessListingTitle(target).tidyUp).toBe(true);
    const outcome = assessParallelCopyTitle(target, carried);
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toContain("Zorbo Special Gold");
    expect(outcome.title).not.toContain("Purple");
    expect(outcome.title.endsWith(" Carlon Wolves /25")).toBe(true);
  });

  test("switch off: the same re-heading keeps the insert's name in the description", () => {
    const source = inputsFor(insertChain(false));
    const carried = carriedTitleRest({
      sourceTitle: handEdit(source),
      sourceFlagged: false,
      sourceInputs: source,
    });
    const outcome = assessParallelCopyTitle(inputsFor(goldChain(false), 25), carried);
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toContain("Purple");
  });
});

/**
 * NEO-637 — one box rule. The builder (`assessListingTitle`) and a parallel
 * copy (`assessParallelCopyTitle`) take the box on the same inputs for the
 * same reason: the title leaves something out, or runs over 80.
 */
describe("NEO-637 the builder and the parallel copy make the same box decision", () => {
  const BOX = "Anime Kanji Gold";
  const cases: Array<[string, ListingCardInputs]> = [
    ["nothing left out, fits", parallel("Kanji Gold", undefined, { setShortName: BOX })],
    ["a team left out", parallel("Kanji Gold Refractor", 50, { setShortName: BOX })],
    ["a first name left out", parallel("Kanji Orange Wave Refractor Sapphire Gold X", 25, { setShortName: BOX })],
    ["over 80 with nothing to cut", { ...parallel("Kanji Gold", undefined, { setShortName: BOX }), setName: `S${"x".repeat(89)}`, teamNames: [], cardNumber: "", playerNames: ["Ichiro"] }],
    // NEO-713: with plain "Refractor" the refill puts the "Insert" label back
    // (the "#" is trimmed to make room), so the title no longer begins with the
    // description this test carries from. "Refractor X" keeps the label out and
    // the team out, as the case was meant to.
    ["no box text", parallel("Kanji Gold Refractor X", 50)],
    ["a blank box", parallel("Kanji Gold Refractor X", 50, { setShortName: "  " })],
  ];

  test.each(cases)("%s: same decision, same title, with no hand edit to carry", (_name, inputs) => {
    const builder = assessListingTitle(inputs);
    const copy = assessParallelCopyTitle(inputs);
    expect(copy.shortNameUsed).toBe(builder.shortNameUsed);
    expect(copy.title).toBe(builder.title);
    // The decision itself is the one rule.
    const box = inputs.setShortName?.trim();
    const own = assessListingTitle({ ...inputs, setShortName: undefined });
    const expected = !!box && (!own.fits || leftOutOfTitle(inputs, own.title).length > 0);
    expect(builder.shortNameUsed === true).toBe(expected);
  });

  test("a hand edit whose words are the builder's own title decides the same way", () => {
    let compared = 0;
    for (const [, inputs] of cases) {
      const builder = assessListingTitle({ ...inputs, setShortName: undefined });
      const asCarried = builder.title.slice(titleDescription(inputs).length).trim();
      if (!builder.title.startsWith(titleDescription(inputs)) || !asCarried) continue;
      const outcome = assessParallelCopyTitle(inputs, asCarried.replace(/\s*\/\d+$/, ""));
      if (!outcome.carried) continue;
      const boxHeaded = !!inputs.setShortName?.trim() && outcome.title.startsWith(inputs.setShortName.trim());
      expect(boxHeaded).toBe(assessListingTitle(inputs).shortNameUsed === true);
      compared += 1;
    }
    // Never vacuous: at least one case reached a carried title.
    expect(compared).toBeGreaterThan(0);
  });
});


describe("assessParallelCopyTitle: the unnumbered print run (NEO-714)", () => {
  // "Kanji Gold Refractor" fits in 80 but gives up the Angels (a Tidy Up cut),
  // so the carried words are re-headed; the PR in them is the copy's own.
  const copy = (run?: number, printRun = 50) =>
    parallel("Kanji Gold Refractor", printRun, run ? { unnumberedPrintRun: run } : {});
  const HEAD = "2024 Topps Chrome Anime Kanji Gold Refractor";

  test("the fixture is what it claims: the builder is in Tidy Up, so the carried words are used", () => {
    expect(assessListingTitle(copy()).tidyUp).toBe(true);
    expect(assessParallelCopyTitle(copy(), "Trout Halos").carried).toBe(true);
  });

  test("a carried PR is swapped for the copy's own value, in place", () => {
    const outcome = assessParallelCopyTitle(copy(500), "Trout PR 25812 Halos /50", 25812);
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${HEAD} Trout PR 500 Halos /50`);
  });

  test("a carried PR is dropped when the copy has none", () => {
    const outcome = assessParallelCopyTitle(copy(), "Trout PR 25812 Halos", 25812);
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${HEAD} Trout Halos /50`);
  });

  test("a copy with its own PR and none carried gets it appended, after /N", () => {
    const outcome = assessParallelCopyTitle(copy(500), "Trout Halos");
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${HEAD} Trout Halos /50 PR 500`);
  });

  test("with both, /N and PR are each swapped on their own", () => {
    const outcome = assessParallelCopyTitle(copy(500, 25), "Trout /99 PR 25812", 25812);
    expect(outcome.title).toBe(`${HEAD} Trout /25 PR 500`);
  });

  test("a source and a copy that both lack the field leave the carried words alone", () => {
    const outcome = assessParallelCopyTitle(copy(), "Trout PR 25812 Halos");
    expect(outcome.carried).toBe(true);
    expect(outcome.title).toBe(`${HEAD} Trout PR 25812 Halos /50`);
  });
});

describe("assessParallelCopyTitle: a PR that equals /N (NEO-1099)", () => {
  const HEAD = "2024 Topps Chrome Anime Kanji Gold Refractor";
  const copy = (run: number) => parallel("Kanji Gold Refractor", 50, { unnumberedPrintRun: run });

  test("is not added to a carried title, and a carried one is taken out", () => {
    for (const carried of ["Trout Halos", "Trout PR 25812 Halos"]) {
      const outcome = assessParallelCopyTitle(copy(50), carried, 25812);
      expect(outcome.carried).toBe(true);
      expect(outcome.title).toBe(`${HEAD} Trout Halos /50`);
    }
  });

  test("one that differs from /N is still added", () => {
    expect(assessParallelCopyTitle(copy(51), "Trout Halos").title).toBe(`${HEAD} Trout Halos /50 PR 51`);
  });
});

/**
 * A card whose description before NEO-1099 differs from both today's and the
 * one before NEO-864: the set's last word is said once, and the year inside the
 * insert's name was stripped then and stays now.
 */
const YEAR_INSIDE: ListingCardInputs = {
  ...SOURCE,
  setName: "Topps Chrome Update",
  insertName: "Update Best of 2024",
};

describe("carriedTitleRest: the description before NEO-1099", () => {
  const before = titleDescription(preNeo1099Inputs(YEAR_INSIDE));

  test("the fixture is what it claims", () => {
    expect(before).toBe("2024 Topps Chrome Update Best of");
    expect(titleDescription(YEAR_INSIDE)).toBe("2024 Topps Chrome Update Best of 2024");
    expect(titleDescription(preNeo864Inputs(YEAR_INSIDE))).toBe("2024 Topps Chrome Update Update Best of");
  });

  test("a hand edit written around it is still read", () => {
    expect(rest(`${before} Trout Halos`, YEAR_INSIDE)).toBe("Trout Halos");
  });

  test("the title the builder wrote then is not a hand edit", () => {
    const written = assessListingTitle(preNeo1099Inputs(YEAR_INSIDE)).title;
    expect(rest(written, YEAR_INSIDE)).toBeUndefined();
  });
});

// NEO-1099 (ruling 7): "-27" is dropped when it does not fit, carried words
// included.
describe("assessParallelCopyTitle on a split season", () => {
  const split = parallel(LONG, undefined, { splitSeason: true });
  const plain = parallel(LONG);

  test("words that fit only behind the plain year are kept", () => {
    const words = "Trout Halos";
    const seasoned = `${titleDescription(split)} ${words}`;
    const unseasoned = `${titleDescription(plain)} ${words}`;
    expect(seasoned).toMatch(/^2024-25 /);
    expect(seasoned.length).toBeGreaterThan(80);
    expect(unseasoned.length).toBeLessThanOrEqual(80);

    const out = assessParallelCopyTitle(split, words);

    expect(out.title).toBe(unseasoned);
    expect(out.carried).toBe(true);
    expect(out.failing).toBe(false);
  });

  test("the season's end stays when the carried words fit behind it", () => {
    const words = "Trout";
    expect(assessParallelCopyTitle(split, words).title).toBe(`${titleDescription(split)} ${words}`);
  });

  test("words that fit behind neither year go to the builder's title", () => {
    const words = `Trout ${"x".repeat(20)}`;
    const out = assessParallelCopyTitle(split, words);
    expect(out.carried).toBeUndefined();
    expect(out.failing).toBe(true);
  });
});
