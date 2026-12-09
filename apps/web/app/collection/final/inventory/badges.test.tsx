import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RULE_FEATURES } from "@/lib/collection/binder-rule";
import { FEATURE_WORDS } from "../data/featureWords";
import type { CardFeature } from "../data/types";
import { FeatureBadges } from "./badges";

const badges = (features: CardFeature[], printRun: number | null = null) =>
  render(<FeatureBadges card={{ features, printRun }} />);

describe("FeatureBadges (NEO-743)", () => {
  it("draws the five it always drew", () => {
    badges(["RC", "AU", "Relic", "SP"], 50);
    expect(screen.getAllByText(/./).map((n) => n.textContent)).toEqual(["RC", "AU", "RELIC", "SP", "#'d"]);
  });

  it("draws a feature the prototype doesn't know as nothing, and never throws", () => {
    expect(() => badges([...RULE_FEATURES], 10)).not.toThrow();
    expect(screen.getAllByText(/./).map((n) => n.textContent)).toEqual(["RC", "AU", "RELIC", "SP", "#'d"]);
    for (const label of ["TC", "LL", "1st", "Prospect", "Case Hit", "VAR", "MGR", "SSP"]) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it("draws nothing for a card whose only features are new chips", () => {
    const { container } = badges(["TC", "SSP", "LL"]);
    expect(container.firstChild).toBeNull();
  });

  it("an SSP card shows the SP badge, as it always did", () => {
    badges(["RC", "SP", "SSP"]);
    expect(screen.getAllByText(/./).map((n) => n.textContent)).toEqual(["RC", "SP"]);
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
});
