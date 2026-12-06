import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RULE_FEATURES } from "@/lib/collection/binder-rule";
import { FEATURE_WORDS, featureSearchText } from "../data/featureWords";
import type { CardFeature } from "../data/types";
import { FeatureBadges } from "./badges";

const badges = (features: CardFeature[], printRun: number | null = null) =>
  render(<FeatureBadges card={{ features, printRun }} />);

describe("FeatureBadges (NEO-743)", () => {
  it("draws the five it always drew", () => {
    badges(["RC", "AU", "Relic", "SP"], 50);
    expect(screen.getAllByText(/./).map((n) => n.textContent)).toEqual(["RC", "AU", "RELIC", "SP", "#'d"]);
  });

  it("draws every feature without throwing", () => {
    expect(() => badges([...RULE_FEATURES], 10)).not.toThrow();
    for (const label of ["TC", "LL", "1st", "Prospect", "Case Hit", "VAR", "MGR", "SSP"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("hides SP beside SSP, keeps SP alone", () => {
    const { unmount } = badges(["RC", "SP", "SSP"]);
    expect(screen.queryByText("SP")).toBeNull();
    expect(screen.getByText("SSP")).toBeTruthy();
    unmount();
    badges(["SP"]);
    expect(screen.getByText("SP")).toBeTruthy();
  });

  it("draws nothing for a card with no features and no print run", () => {
    const { container } = badges([]);
    expect(container.firstChild).toBeNull();
  });
});

describe("feature words (NEO-743)", () => {
  it("has words for every feature a rule can name", () => {
    for (const f of RULE_FEATURES) expect(FEATURE_WORDS[f].length).toBeGreaterThan(0);
  });

  it("a checklist search reads the token and its words", () => {
    expect(featureSearchText(["TC", "1ST"])).toBe("TC Team cards 1ST First cards");
    expect(featureSearchText([])).toBe("");
  });
});
