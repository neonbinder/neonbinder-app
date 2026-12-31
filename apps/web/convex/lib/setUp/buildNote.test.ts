/** NEO-1107 — the two sentences a built parallel's row carries. */

import { describe, expect, test } from "vitest";
import { MAX_NOTE_CHARS, buildNote, copiedUnlistedText, type BuildNoteSource } from "./buildNote";

const none = { count: 0, cards: [] as string[] };
const list = (cards: string[], count = cards.length) => ({ count, cards });
const sides = (bsc: ReturnType<typeof list> = none, sportlots: ReturnType<typeof list> = none) => ({ bsc, sportlots });
/** A clean rebuild's answer: nothing to say. */
const clean: BuildNoteSource = {
  copied: 100,
  notCopied: 0,
  skippedChangedSource: 0,
  sidesFetched: ["bsc"],
  extraOnMarketplace: sides(),
  cards: { leftOff: [] },
};

describe("buildNote", () => {
  test("a clean build says nothing", () => {
    expect(buildNote(clean)).toEqual({});
    expect(buildNote({})).toEqual({});
  });

  test("cards a rebuild couldn't place: one, then several across both sides", () => {
    expect(buildNote({ ...clean, extraOnMarketplace: sides(list(["#12 Al Ash"])) })).toEqual({
      check: "1 marketplace card couldn't be placed: #12 Al Ash.",
    });
    expect(
      buildNote({ ...clean, extraOnMarketplace: sides(list(["#12 Al Ash"]), list(["#13 Bo Birch"])) }),
    ).toEqual({ check: "2 marketplace cards couldn't be placed: #12 Al Ash; #13 Bo Birch." });
  });

  test("an add-only run's ties read the same way", () => {
    expect(buildNote({ ...clean, ties: sides(list(["#7 Cy Cole"])) })).toEqual({
      check: "1 marketplace card couldn't be placed: #7 Cy Cole.",
    });
  });

  test("copied from the parent because no marketplace lists it: says which, and how many", () => {
    expect(buildNote({ ...clean, copiedUnlisted: true })).toEqual({
      check: "BuySportsCards lists no cards for this parallel, so 100 cards were copied from its parent without marketplace links.",
    });
    expect(buildNote({ ...clean, copied: 1, sidesFetched: ["bsc", "sportlots"], copiedUnlisted: true }).check).toBe(
      "BuySportsCards and SportLots list no cards for this parallel, so 1 card was copied from its parent without marketplace links.",
    );
    expect(buildNote({ copiedUnlisted: true }).check).toBe(
      "The marketplaces list no cards for this parallel, so it was copied from its parent without marketplace links.",
    );
  });

  test("a paused side the parallel has ids on was not read, and the sentence says so", () => {
    expect(
      buildNote({ ...clean, copied: 67, copiedUnlisted: true, sidesPaused: ["sportlots"] }).check,
    ).toBe(
      "BuySportsCards lists no cards for this parallel, so 67 cards were copied from its parent without marketplace links. SportLots is paused and wasn't checked.",
    );
  });

  test("the panel's line is the same sentence, without its full stop", () => {
    const copied = { ...clean, copiedUnlisted: true };
    expect(buildNote(copied).check).toBe(`${copiedUnlistedText(copied)}.`);
  });

  test("parent cards on no list: one, then several, never counting the cards that changed mid-build", () => {
    expect(buildNote({ ...clean, notCopied: 1, cards: { leftOff: ["#16 Di Dale"] } })).toEqual({
      leftOff: "1 card from its parent is on no list for this parallel and was left off: #16 Di Dale.",
    });
    expect(
      buildNote({
        ...clean,
        notCopied: 3,
        skippedChangedSource: 1,
        cards: { leftOff: ["#16 Di Dale", "#17 Ed Elm"] },
      }).leftOff,
    ).toBe("2 cards from its parent are on no list for this parallel and were left off: #16 Di Dale; #17 Ed Elm.");
  });

  test("names are split by semicolons, so a variation's comma stays inside its name", () => {
    expect(
      buildNote({
        ...clean,
        leftOutOnSource: { count: 2, cards: ["#38b Ken Kay, Etch Variation", "#40 Lee Low"] },
      }).leftOff,
    ).toBe(
      "2 cards were left out because its parent left them out: #38b Ken Kay, Etch Variation; #40 Lee Low.",
    );
  });

  test("cards left out because the parent left them out: one, then several", () => {
    expect(buildNote({ ...clean, leftOutOnSource: list(["#5 Fay Fir"]) })).toEqual({
      leftOff: "1 card was left out because its parent left it out: #5 Fay Fir.",
    });
    expect(buildNote({ ...clean, leftOutOnSource: list(["#5 Fay Fir", "#6 Gus Gum"]) }).leftOff).toBe(
      "2 cards were left out because its parent left them out: #5 Fay Fir; #6 Gus Gum.",
    );
  });

  test("both reasons read as one sentence", () => {
    expect(
      buildNote({ ...clean, notCopied: 1, cards: { leftOff: ["#16 Di Dale"] }, leftOutOnSource: list(["#5 Fay Fir"]) })
        .leftOff,
    ).toBe("2 cards were left off, 1 on no list and 1 left out on its parent: #16 Di Dale; #5 Fay Fir.");
  });

  test("a count past the listed names says how many more", () => {
    expect(buildNote({ ...clean, extraOnMarketplace: sides(list(["#1 Al", "#2 Bo"], 60)) }).check).toBe(
      "60 marketplace cards couldn't be placed: #1 Al; #2 Bo and 58 more.",
    );
  });

  test("a long list is cut at 300 characters, on whole names", () => {
    const names = Array.from({ length: 50 }, (_, i) => `#${i + 1} Synthetic Player Number ${i + 1}`);
    const { check } = buildNote({ ...clean, extraOnMarketplace: sides(list(names, 70)) });
    expect(check!.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
    const shown = names.filter((name) => check!.includes(`${name};`) || check!.includes(`${name} and `)).length;
    expect(shown).toBeGreaterThan(0);
    expect(check!.endsWith(` and ${70 - shown} more.`)).toBe(true);
    // One more name would not have fitted.
    expect(check!.length + `; ${names[shown]}`.length).toBeGreaterThan(MAX_NOTE_CHARS);
  });

  test("names are stripped: an emoji cut in half and a zero-width character are dropped", () => {
    // `safeMarketplaceText` cuts at a fixed length, which can leave the first half of an emoji.
    const cut = `#1 Al Ash ${"\u{1F525}".slice(0, 1)}…`;
    const { check } = buildNote({ ...clean, extraOnMarketplace: sides(list([cut])) });
    expect(check).toBe("1 marketplace card couldn't be placed: #1 Al Ash ….");
    expect(check!.isWellFormed()).toBe(true);
    expect(buildNote({ ...clean, notCopied: 1, cards: { leftOff: ["#16 Di\u200B Dale"] } }).leftOff).toBe(
      "1 card from its parent is on no list for this parallel and was left off: #16 Di Dale.",
    );
  });

  test("a name too long to fit leaves the count alone", () => {
    expect(buildNote({ ...clean, extraOnMarketplace: sides(list([`#1 ${"x".repeat(400)}`])) }).check).toBe(
      "1 marketplace card couldn't be placed.",
    );
  });
});
