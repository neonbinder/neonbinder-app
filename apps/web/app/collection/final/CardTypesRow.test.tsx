import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("convex/react", () => ({}));

import { CardTypesRow } from "./CardDetail";

/** NEO-743 — the collector's card detail says a card's type chips in long form. */
afterEach(cleanup);

describe("CardTypesRow", () => {
  it("renders a Card type term with the long forms joined by a middle dot", () => {
    render(
      <dl>
        <CardTypesRow features={["TC", "LL"]} />
      </dl>,
    );
    expect(screen.getByRole("term").textContent).toBe("Card type");
    expect(screen.getByRole("definition").textContent).toBe("Team Card · League Leaders");
  });

  it("keeps NB's chip order, not the card's, and skips features that are not card types", () => {
    render(
      <dl>
        <CardTypesRow features={["1ST", "RC", "PB", "DP", "AU", "IR", "LL", "TC"]} />
      </dl>,
    );
    expect(screen.getByRole("definition").textContent).toBe(
      "Team Card · League Leaders · Draft Pick · Instant Replay · Pro Bowl · First Card",
    );
  });

  it("renders nothing when the card has no card-type chip", () => {
    const { container } = render(
      <dl>
        <CardTypesRow features={["RC", "AU", "Relic"]} />
      </dl>,
    );
    expect(container.querySelector("dt, dd")).toBeNull();
    expect(screen.queryByText("Card type")).toBeNull();
  });
});
