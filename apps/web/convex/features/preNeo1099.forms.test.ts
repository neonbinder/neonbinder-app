/**
 * NEO-1099 (existing text is never rewritten): a title production wrote before
 * the new cut order and title rules is still the builder's own after them.
 *
 * Every `old` string below is what the generator at the branch's base
 * (b64fd4a4) builds for the inputs beside it, pinned as text rather than
 * rebuilt through `preNeo1099Inputs`, so a drift in the frozen old rules fails
 * here. Modelled on `preNeo864.forms.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { assessListingTitle, type ListingCardInputs } from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { generatedTextForms } from "../storedCardTitle";

const football = (inputs: ListingCardInputs): ListingCardInputs => ({
  sport: "Football",
  subjectName: (inputs.playerNames ?? []).join(" & "),
  ...inputs,
});
const level = (name: string, typeName = "Inserts") => ({ name, typeName });
const parallel = (name: string) => ({ name, typeName: "Parallel" });
const pro = (location: string, name: string) => ({
  teamNames: [`${location} ${name}`],
  teamSplits: [{ location, name }],
});
const college = (location: string, name: string) => ({
  teamNames: [`${location} ${name}`],
  teamSplits: [{ location, name, college: true }],
});
const HOLIDAY = { year: "2026", manufacturer: "Topps", setName: "Topps Holiday" };

type Case = {
  rule: string;
  inputs: ListingCardInputs;
  /** The title production wrote. */
  old: string;
  /** `old` with one word changed by hand. */
  edited: string;
};

const CASES: Case[] = [
  {
    rule: "RC and SP were cut before the card number",
    inputs: football({
      ...HOLIDAY,
      titleLevels: [level("Stocking Stuffer Gingerbread Man")],
      playerNames: ["Fernando Mendoza"],
      cardNumber: "151",
      shortPrint: "SSP",
      isRookie: true,
      ...pro("Las Vegas", "Raiders"),
    }),
    old: "2026 Topps Holiday Stocking Stuffer Gingerbread Man Fernando Mendoza 151 Raiders",
    edited: "2026 Topps Holiday Stocking Stuffer Gingerbread Man Fernando Mendoza 151 Vegas",
  },
  {
    rule: '"Rookie" became "RC" before the team was cut',
    inputs: football({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Midnight",
      titleLevels: [level("Rookie Horizon Signatures")],
      playerNames: ["Fernando Mendoza"],
      cardNumber: "RHS-FM",
      isAutograph: true,
      isRookie: true,
      ...pro("Las Vegas", "Raiders"),
    }),
    old: "2026 Topps Midnight RC Horizon Signatures Fernando Mendoza #RHS-FM AUTO Raiders",
    edited: "2026 Topps Midnight RC Horizon Autographs Fernando Mendoza #RHS-FM AUTO Raiders",
  },
  {
    rule: "AUTO was cut before a first name",
    inputs: football({
      year: "2026",
      manufacturer: "Bowman",
      setName: "Bowman University Signature",
      setShortName: "2026 Bowman U Signature Chrome Orange Refractor",
      titleLevels: [level("Chrome Autographs"), parallel("Orange Refractor")],
      playerNames: ["Jaron-Keawe Sagapolutele"],
      cardNumber: "BCA-JKS",
      printRun: 25,
      isAutograph: true,
      ...college("California", "Golden Bears"),
    }),
    old: "2026 Bowman U Signature Chrome Orange Refractor Jaron-Keawe Sagapolutele /25",
    edited: "2026 Bowman U Signature Chrome Gold Refractor Jaron-Keawe Sagapolutele /25",
  },
  {
    rule: "the maker's name counted as the autograph word, and NNO was said",
    inputs: {
      year: "2026",
      manufacturer: "Historic Autographs",
      setName: "Historic Autographs 1963",
      titleLevels: [level("Cut Autographs")],
      subjectName: "Hank Aaron",
      playerNames: ["Hank Aaron"],
      cardNumber: "NNO",
      printRun: 3,
      isAutograph: true,
      sport: "Non Sport",
    },
    old: "2026 Historic Autographs 1963 Cut Insert Hank Aaron #NNO /3 Non Sport",
    edited: "2026 Historic Autographs 1963 Cut Insert Henry Aaron #NNO /3 Non Sport",
  },
  {
    rule: "initials lost one period and kept the other",
    inputs: football({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Inception",
      titleLevels: [level("Aqua", "Parallels")],
      playerNames: ["T.J. Watt"],
      cardNumber: "129",
      printRun: 75,
      ...pro("Pittsburgh", "Steelers"),
    }),
    old: "2026 Topps Inception Aqua Parallel TJ. Watt 129 /75 Pittsburgh Steelers Football",
    edited: "2026 Topps Inception Aqua Parallel TJ. Watt 129 /75 Pittsburgh Steelers NFL",
  },
  {
    rule: "PR N was printed beside an equal /N",
    inputs: football({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Flagship",
      titleLevels: [level("Flagship First Signatures"), parallel("Gold Ink")],
      playerNames: ["Denzel Boston"],
      cardNumber: "FFS-DB",
      printRun: 50,
      unnumberedPrintRun: 50,
      isAutograph: true,
      ...pro("Cleveland", "Browns"),
    }),
    old: "2026 Topps Flagship First Signature Gold Ink Denzel Boston FFS-DB AUTO /50 PR 50",
    edited: "2026 Topps Flagship First Signature Silver Ink Denzel Boston FFS-DB AUTO /50 PR 50",
  },
  {
    rule: 'a variation that says "Variation" was labelled too',
    inputs: football({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      titleLevels: [{ name: "Base", base: true }],
      playerNames: ["Bo Nix"],
      cardNumber: "30",
      isVariation: true,
      cardVariation: "Image Variation",
      ...pro("Denver", "Broncos"),
    }),
    old: "2026 Topps Chrome Bo Nix #30 Variation: Image Variation Denver Broncos Football",
    edited: "2026 Topps Chrome Bo Nix #30 Variation: Photo Variation Denver Broncos Football",
  },
  {
    rule: "the set's year was dropped from inside an insert's name",
    inputs: football({
      year: "2026",
      manufacturer: "Bowman",
      setName: "Bowman University Best",
      titleLevels: [level("Best of 2026 Autographs")],
      playerNames: ["Dylan Lonergan"],
      cardNumber: "BOA-DL",
      isAutograph: true,
      ...college("Rutgers", "Scarlet Knights"),
    }),
    old: "2026 Bowman University Best of Autographs Dylan Lonergan BOA-DL Rutgers Football",
    edited: "2026 Bowman University Top of Autographs Dylan Lonergan BOA-DL Rutgers Football",
  },
  {
    rule: "a parallel named like its set was left unsaid",
    inputs: football({
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Inception",
      titleLevels: [level("Inception", "Parallels")],
      playerNames: ["Trey McBride"],
      cardNumber: "4",
      printRun: 1,
      ...pro("Arizona", "Cardinals"),
    }),
    old: "2026 Topps Inception Parallel Trey McBride #4 /1 Arizona Cardinals Football",
    edited: "2026 Topps Inception Variant Trey McBride #4 /1 Arizona Cardinals Football",
  },
  {
    rule: "a repeated maker word was left unsaid",
    inputs: football({
      year: "2026",
      manufacturer: "Finest",
      setName: "Finest",
      titleLevels: [level("Team Finest")],
      playerNames: ["Ja'Marr Chase"],
      cardNumber: "TF-7",
      ...pro("Cincinnati", "Bengals"),
    }),
    old: "2026 Finest Team Insert Ja'Marr Chase #TF-7 Cincinnati Bengals Football",
    edited: "2026 Finest Club Insert Ja'Marr Chase #TF-7 Cincinnati Bengals Football",
  },
  {
    rule: "the card's spelling of the player was kept over the player's",
    inputs: {
      year: "2026",
      manufacturer: "Panini",
      setName: "Panini Prizm WNBA",
      titleLevels: [{ name: "Base", base: true }],
      subjectName: "Ta''Niya Latson",
      playerNames: ["Ta'Niya Latson"],
      cardNumber: "127",
      isRookie: true,
      sport: "Basketball",
      ...pro("Los Angeles", "Sparks"),
    },
    old: "2026 Panini Prizm WNBA Base Ta''Niya Latson #127 RC Los Angeles Sparks Rookie",
    edited: "2026 Panini Prizm WNBA Base Ta''Niya Latson #127 RC Los Angeles Sparks Debut",
  },
];

describe("a title written before NEO-1099 is still the generator's own", () => {
  test.each(CASES)("when $rule", ({ inputs, old }) => {
    // The rule really changed this card's title...
    expect(assessListingTitle(inputs).title).not.toBe(old);
    // ...and the old one is still recognised, so no carry reads it as typed.
    expect(generatedTextForms(inputs).titles).toContain(old);
    expect(
      carriedTitleRest({ sourceTitle: old, sourceFlagged: false, sourceInputs: inputs }),
    ).toBeUndefined();
  });
});

describe("a hand edit of a title written before NEO-1099 stays a hand edit", () => {
  test.each(CASES)("one changed word, when $rule", ({ inputs, old, edited }) => {
    const before = old.split(" ");
    const after = edited.split(" ");
    expect(after).toHaveLength(before.length);
    expect(after.filter((word, i) => word !== before[i])).toHaveLength(1);
    expect(generatedTextForms(inputs).titles).not.toContain(edited);
  });
});
