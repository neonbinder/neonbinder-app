/**
 * NEO-992 — the description path builds no titles. Building a title costs far
 * more than building a description, and Update Cards runs the description check
 * for every card it changes; titles built there and thrown away were taking a
 * page past Convex's per-mutation time.
 */
import { describe, expect, test, vi } from "vitest";
import * as generate from "./features/generateListing";
import {
  generatedDescriptionForms,
  generatedTextForms,
  isGeneratedTitle,
} from "./storedCardTitle";
import { descriptionIsGenerated } from "./cardSecondaryPlayers";
import { patchNamesDescriptionFacts, refreshedListingDescription } from "./cardDescriptionRefresh";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

vi.mock("./features/generateListing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./features/generateListing")>();
  return { ...actual, assessListingTitle: vi.fn(actual.assessListingTitle) };
});

const titleBuilds = vi.mocked(generate.assessListingTitle);

const inputs: generate.ListingCardInputs = {
  year: "2001",
  setName: "Chrome",
  cardNumber: "7",
  playerNames: ["Ichiro"],
  isAutograph: true,
};

describe("the description checks build no title", () => {
  test("generatedDescriptionForms and descriptionIsGenerated", () => {
    titleBuilds.mockClear();
    const [today] = generatedDescriptionForms(inputs);
    expect(descriptionIsGenerated(today, inputs, [])).toBe(true);
    expect(descriptionIsGenerated("Mint condition.", inputs, [])).toBe(false);
    expect(titleBuilds).not.toHaveBeenCalled();
  });

  test("refreshedListingDescription, which Update Cards runs per card", async () => {
    // A card with no chain: every read answers nothing, which is enough to run
    // the whole check on both sides of the patch.
    const parent = "row" as Id<"selectorOptions">;
    const db = {
      get: async (id: string) =>
        id === parent ? { _id: parent, level: "insert", value: "Chrome", platformData: {} } : null,
    } as unknown as QueryCtx["db"];
    const before = {
      _id: "card" as Id<"cardChecklist">,
      selectorOptionId: parent,
      cardNumber: "7",
      cardName: "Ichiro",
      listingTitle: "Anything",
      listingDescription: "Mint condition.",
    } as unknown as Doc<"cardChecklist">;
    const patch = { cardNumber: "8" };
    expect(patchNamesDescriptionFacts(patch)).toBe(true);
    titleBuilds.mockClear();
    await refreshedListingDescription({ db }, before, patch);
    expect(titleBuilds).not.toHaveBeenCalled();
  });

  test("isGeneratedTitle builds one title when today's matches", () => {
    const today = generatedTextForms(inputs).titles[0];
    titleBuilds.mockClear();
    expect(isGeneratedTitle(inputs, today)).toBe(true);
    expect(titleBuilds).toHaveBeenCalledTimes(1);
  });
});
