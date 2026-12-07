import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { RULE_FEATURES, type RuleFeature } from "@/lib/collection/binder-rule";
import type { SmartRule } from "../data/types";

vi.mock("../data/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../data/store")>()),
  searchable: () => false,
  useDrill: () => [],
  useRuleBrands: () => [],
  useSuggestions: () => [],
}));

vi.mock("../catalog/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../catalog/search")>()),
  useSearchText: (q: string) => q,
}));

import RuleBuilder, { describeSmartRule, FEATURE_WORDS } from "./RuleBuilder";
import { featurePickerLabel } from "../data/featureWords";

afterEach(cleanup);

const featureRule = (feature: RuleFeature): SmartRule => ({
  version: 1,
  match: "all",
  terms: [{ test: { kind: "feature", feature } }],
});

describe("the feature picker and its words (NEO-743)", () => {
  it("has a word for every feature a rule can name, and for nothing else", () => {
    expect(Object.keys(FEATURE_WORDS).sort()).toEqual([...RULE_FEATURES].sort());
    for (const f of RULE_FEATURES) expect(FEATURE_WORDS[f].trim().length, f).toBeGreaterThan(0);
  });

  it("lists exactly the rule's features in order, each worded by FEATURE_WORDS", () => {
    render(
      <Theme>
        <RuleBuilder rule={featureRule("TC")} names={{}} onChange={() => undefined} showProblems={false} />
      </Theme>,
    );
    const select = screen.getAllByRole("combobox").find((s) => (s as HTMLSelectElement).value === "TC") as HTMLSelectElement;
    const options = [...select.querySelectorAll("option")];
    expect(options.map((o) => o.value)).toEqual([...RULE_FEATURES]);
    expect(options.map((o) => o.textContent)).toEqual(RULE_FEATURES.map((f) => featurePickerLabel(f)));
  });

  it("groups the picker as What's on it, then Card type, without changing order or values", () => {
    render(
      <Theme>
        <RuleBuilder rule={featureRule("TC")} names={{}} onChange={() => undefined} showProblems={false} />
      </Theme>,
    );
    const select = screen.getAllByRole("combobox").find((s) => (s as HTMLSelectElement).value === "TC") as HTMLSelectElement;
    const groups = [...select.querySelectorAll("optgroup")];
    expect(groups.map((g) => g.label)).toEqual(["What's on it", "Card type"]);
    expect([...groups[0].querySelectorAll("option")].map((o) => o.value)).toEqual([
      "RC", "AU", "Relic", "SP", "SSP", "PROSPECT", "MGR", "VAR", "ERR", "UER", "FY", "CASEHIT", "REPRINT",
    ]);
    expect([...groups[1].querySelectorAll("option")].map((o) => o.value)).toEqual([
      "TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST",
    ]);
    expect(FEATURE_WORDS.FY).toBe("First Year cards");
  });

  it("words 1ST longer in the picker than in the rule's sentence", () => {
    render(
      <Theme>
        <RuleBuilder rule={featureRule("1ST")} names={{}} onChange={() => undefined} showProblems={false} />
      </Theme>,
    );
    expect(screen.getByRole("option", { name: "1st cards (first card)" })).toBeTruthy();
    expect(FEATURE_WORDS["1ST"]).toBe("1st cards");
    expect(describeSmartRule(featureRule("1ST"))).toBe("1st cards");
    // Every other option reads as its sentence word.
    for (const f of RULE_FEATURES.filter((x) => x !== "1ST")) expect(featurePickerLabel(f)).toBe(FEATURE_WORDS[f]);
  });

  it.each(RULE_FEATURES)("%s is said in words in the rule's sentence", (feature) => {
    expect(describeSmartRule(featureRule(feature))).toBe(FEATURE_WORDS[feature].toLowerCase());
  });
});
