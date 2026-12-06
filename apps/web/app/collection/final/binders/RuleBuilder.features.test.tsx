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
    expect(options.map((o) => o.textContent)).toEqual(RULE_FEATURES.map((f) => FEATURE_WORDS[f]));
  });

  it.each(RULE_FEATURES)("%s is said in words in the rule's sentence", (feature) => {
    expect(describeSmartRule(featureRule(feature))).toBe(FEATURE_WORDS[feature].toLowerCase());
  });
});
