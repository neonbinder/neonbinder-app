import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RULE_FEATURES } from "@/lib/collection/binder-rule";
import { FEATURE_WORDS } from "../data/featureWords";
import type { CardFeature } from "../data/types";
import type { Copy } from "../data/types";
import { FeatureBadges, noteChips } from "./badges";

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

describe("the chips line (NEO-844)", () => {
  const copy = (over: Partial<Copy> = {}): Copy => ({
    id: "c1",
    cardId: "k1",
    variantId: "v1",
    setId: "s1",
    homeId: "box",
    homeKind: "box",
    homeName: "Unsorted",
    upForTrade: false,
    quantity: 1,
    acquiredAt: "2026-10-01",
    notes: "",
    ...over,
  });

  it("noteChips draws nothing without a note, for no copies, or for a noted copy that is gone", () => {
    expect(noteChips(undefined)).toEqual([]);
    expect(noteChips([])).toEqual([]);
    expect(noteChips([copy({ notes: "   " })])).toEqual([]);
    expect(noteChips([copy({ notes: "ding", quantity: 0 })])).toEqual([]);
  });

  it("noteChips draws one icon-only chip that a reader hears as 'Has a note', its notes one per line in the title", () => {
    const chips = noteChips([copy({ notes: " ding " }), copy({ id: "c2", notes: "" }), copy({ id: "c3", notes: "crease" })]);
    expect(chips).toHaveLength(1);
    render(<FeatureBadges card={{ features: [], printRun: null }} chips={chips} />);
    expect(screen.getByText("Has a note").className).toContain("sr-only");
    expect(screen.getByText("Has a note").parentElement?.getAttribute("title")).toBe("ding\ncrease");
  });

  it("chips draw after the badges, and a card with only a chip still draws its line", () => {
    const chips = noteChips([copy({ notes: "ding" })]);
    const { container } = render(<FeatureBadges card={{ features: ["RC"], printRun: null }} chips={chips} />);
    expect(Array.from(container.querySelectorAll("span")).filter((n) => n.children.length === 0).map((n) => n.textContent)).toEqual(["RC", "Has a note"]);
    cleanup();
    const only = render(<FeatureBadges card={{ features: [], printRun: null }} chips={chips} />);
    expect(only.container.firstChild).not.toBeNull();
    expect(screen.getByText("Has a note")).toBeTruthy();
  });
});
