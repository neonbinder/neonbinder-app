/**
 * NEO-681 — the real Set Up wizard's page: no set in the URL sends the admin
 * back to the Set Builder; the credentials gate is the Set Builder's own; the
 * title names the year once.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import SetUpPage from "./page";
import { setUpTitle } from "./set-up-facts";

const state = vi.hoisted(() => ({
  profile: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useQuery: () => state.profile,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => ({ query: vi.fn() }),
}));
vi.mock("@/src/hooks/usePausedPlatforms", () => ({ usePausedPlatforms: () => new Set<string>() }));

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SetUpPage />
    </MemoryRouter>,
  );
}

describe("Set Up page", () => {
  it("asks for the marketplace sign-ins the Set Builder asks for", () => {
    state.profile = { siteCredentials: [] };
    renderAt("/catalog/set-builder/set-up?set=abc");
    expect(screen.getByRole("alert").textContent).toContain("BuySportsCards and SportLots");
  });

  it("sends an admin who has not picked a set back to the Set Builder", () => {
    state.profile = {
      siteCredentials: [
        { site: "buysportscards", hasCredentials: true },
        { site: "sportlots", hasCredentials: true },
      ],
    };
    renderAt("/catalog/set-builder/set-up");
    expect(screen.getByText("Pick a set in the Set Builder, then press Set up this set.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to the Set Builder" }).getAttribute("href")).toBe("/catalog/set-builder");
  });
});

describe("setUpTitle", () => {
  it("names the year and the set", () => {
    expect(setUpTitle("2026", "Bowman Chrome")).toBe("Set up 2026 Bowman Chrome");
  });

  it("does not say the year twice when the set's own name opens with it", () => {
    expect(setUpTitle("2026", "2026 Bowman Chrome")).toBe("Set up 2026 Bowman Chrome");
  });

  it("falls back while the names are still loading", () => {
    expect(setUpTitle(null, "")).toBe("Set up this set");
  });
});
