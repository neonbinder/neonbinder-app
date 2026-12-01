/**
 * NEO-711 — `titleCutReasonFor` / `titleCutFields`: why a generated title waits
 * in Tidy Up, written beside the title by every title writer.
 *
 * The fixtures search for a player-name length that gives the cut each case
 * needs, rather than hard-coding a length, so the tests read the generator's
 * own cut order (named by `TIDY_UP_STEP_TEAM` / `TIDY_UP_STEP_NUMBER`) and
 * keep holding when the cut list is renumbered.
 */

import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  TIDY_UP_STEP_NUMBER,
  TIDY_UP_STEP_TEAM,
  type ListingCardInputs,
} from "./generateListing";
import {
  generatedTitleTruncatedFlag,
  NO_TITLE_CUT,
  sameTitleCutReason,
  titleCutFields,
  titleCutReasonFor,
} from "./listingInputs";
import { LISTING_TITLE_MAX } from "./listingLimits";

const inputsFor = (nameLength: number, team: boolean): ListingCardInputs => ({
  cardNumber: "21",
  playerNames: ["Q".repeat(nameLength)],
  ...(team ? { teamNames: ["Mets"] } : { teamNames: [] }),
  manufacturer: "Topps",
  setName: "Topps Chrome",
});

/** The first card whose assessment cuts exactly what `want` says, and nothing else from the Tidy Up line. */
function cardCutting(want: { team: boolean; number: boolean }, team = want.team) {
  for (let n = 30; n <= 90; n++) {
    const inputs = inputsFor(n, team);
    const assessment = assessListingTitle(inputs);
    const steps = assessment.tidyUpSteps;
    if (
      steps.includes(TIDY_UP_STEP_TEAM) === want.team &&
      steps.includes(TIDY_UP_STEP_NUMBER) === want.number &&
      steps.every((s) => s === TIDY_UP_STEP_TEAM || s === TIDY_UP_STEP_NUMBER) &&
      generatedTitleTruncatedFlag(assessment) === true &&
      assessment.title.length <= LISTING_TITLE_MAX
    ) {
      return { inputs, assessment };
    }
  }
  throw new Error(`no fixture length cuts ${JSON.stringify(want)}`);
}

describe("titleCutReasonFor (NEO-711)", () => {
  test("a card that lost only its team: the team chip, released by the team", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: false });
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toEqual({
      title: assessment.title,
      cut: { team: true, number: false },
      releasedBy: { team: true, number: false, both: true },
    });
  });

  test("a card that lost only its number: the number chip, released by the number", () => {
    const { inputs, assessment } = cardCutting({ team: false, number: true });
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toEqual({
      title: assessment.title,
      cut: { team: false, number: true },
      releasedBy: { team: false, number: true, both: true },
    });
  });

  test("a card that lost both: released only by both", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: true });
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toEqual({
      title: assessment.title,
      cut: { team: true, number: true },
      releasedBy: { team: false, number: false, both: true },
    });
  });

  test("the title never depends on the quiet steps", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: true });
    for (const quiet of [{ team: true }, { number: true }, { team: true, number: true }]) {
      expect(assessListingTitle(inputs, { quiet }).title).toBe(assessment.title);
    }
  });

  test("a written title that is not the assessment's own gets no reason", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: false });
    expect(titleCutReasonFor(inputs, assessment, "A title somebody typed #21")).toBeUndefined();
  });

  test("a title that fits whole gets no reason", () => {
    const inputs = inputsFor(10, true);
    const assessment = assessListingTitle(inputs);
    expect(generatedTitleTruncatedFlag(assessment)).toBeUndefined();
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toBeUndefined();
  });

  test("an over-cap title gets no reason (it is a pink stop)", () => {
    const inputs = inputsFor(120, true);
    const assessment = assessListingTitle(inputs);
    expect(assessment.title.length).toBeGreaterThan(LISTING_TITLE_MAX);
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toBeUndefined();
  });

  test("a flagged title that lost neither the team nor the number gets no reason", () => {
    // A box-text title flags whatever it cut: with no team and no number to
    // lose, nothing here can be dropped.
    const inputs: ListingCardInputs = { ...inputsFor(60, false), cardNumber: "" };
    const assessment = { ...assessListingTitle(inputs), coreFits: false, tidyUpSteps: [] };
    expect(generatedTitleTruncatedFlag(assessment)).toBe(true);
    expect(titleCutReasonFor(inputs, assessment, assessment.title)).toBeUndefined();
  });
});

describe("titleCutFields (NEO-711)", () => {
  test("the generator's own title: the flag and its reason together", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: false });
    const fields = titleCutFields(inputs, assessment, assessment.title);
    expect(fields.listingTitleTruncated).toBe(true);
    expect(fields.listingTitleCutReason?.cut).toEqual({ team: true, number: false });
  });

  test("a typed title clears both", () => {
    const { inputs, assessment } = cardCutting({ team: true, number: false });
    expect(titleCutFields(inputs, assessment, "A title somebody typed #21")).toEqual(NO_TITLE_CUT);
  });

  test("a title that fits: no flag, no reason (both keys present, so a patch clears them)", () => {
    const inputs = inputsFor(10, true);
    const assessment = assessListingTitle(inputs);
    const fields = titleCutFields(inputs, assessment, assessment.title);
    expect(Object.keys(fields).sort()).toEqual(["listingTitleCutReason", "listingTitleTruncated"]);
    expect(fields).toEqual(NO_TITLE_CUT);
  });
});

describe("sameTitleCutReason (NEO-711)", () => {
  const r = {
    title: "t",
    cut: { team: true, number: false },
    releasedBy: { team: true, number: false, both: true },
  };
  test("equal by value; absent equals only absent", () => {
    expect(sameTitleCutReason(undefined, undefined)).toBe(true);
    expect(sameTitleCutReason(r, undefined)).toBe(false);
    expect(sameTitleCutReason(r, structuredClone(r))).toBe(true);
    expect(sameTitleCutReason(r, { ...r, title: "u" })).toBe(false);
    expect(sameTitleCutReason(r, { ...r, releasedBy: { ...r.releasedBy, both: false } })).toBe(false);
  });
});
