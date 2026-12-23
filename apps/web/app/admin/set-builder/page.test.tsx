/**
 * NEO-287 — /catalog/set-builder's credential GATE, and where the pause switch
 * sits relative to it.
 *
 * `MissingCredentialsBanner` used to block the whole builder behind BOTH
 * marketplaces' credentials, unconditionally. A paused marketplace is not
 * something an admin can fix by signing in — the server refuses the login —
 * so requiring it here would strand the builder on a state nobody can clear.
 * The fix: a paused site is filtered out of `REQUIRED_SITES` before the gate
 * runs, and `PausedNotice` renders the strip in its place once the builder is
 * open.
 *
 * `SetSelector` (the actual cascade) is heavy and unrelated to this gate, so
 * it is stubbed to a marker div — this file is about the gate and the strip,
 * not the columns beneath them.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useSearchParams } from "react-router";
import { describe, expect, it, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  profile: undefined as { siteCredentials?: unknown[] } | undefined,
  paused: [] as string[],
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    userProfile: { getUserProfile: "userProfile:getUserProfile" },
    marketplacePause: {
      getPausedPlatforms: "marketplacePause:getPausedPlatforms",
    },
  },
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "marketplacePause:getPausedPlatforms" ? mocks.paused : mocks.profile,
}));

vi.mock("@/components/modules/SetSelector", () => ({
  default: () => <div data-testid="set-selector-stub" />,
}));

// NEO-780: the resolver has its own tests; here only WHEN the page mounts it.
vi.mock("@/components/SetSelector/SetDeepLinkResolver", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/SetSelector/SetDeepLinkResolver")>()),
  default: ({ setId, onResult }: { setId: string; onResult?: (found: boolean) => void }) => (
    <div data-testid="deep-link-stub">
      {setId}
      <button type="button" onClick={() => onResult?.(false)}>
        stub: set not found
      </button>
      <button type="button" onClick={() => onResult?.(true)}>
        stub: set found
      </button>
    </div>
  ),
}));

import AdminSetBuilderPage from "./page";

function renderPage(url = "/catalog/set-builder") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AdminSetBuilderPage />
    </MemoryRouter>,
  );
}

function setProfile(siteCredentials: Array<{ site: string; hasCredentials: boolean }>) {
  mocks.profile = { siteCredentials };
}

function setPaused(sites: string[]) {
  mocks.paused = sites;
}

const BSC = "buysportscards";
const SL = "sportlots";

beforeEach(() => {
  setProfile([]);
  setPaused([]);
});

describe("AdminSetBuilderPage — credential gate", () => {
  it("gates on BOTH marketplaces when nothing is paused and neither is connected", () => {
    renderPage();
    expect(screen.queryByTestId("set-selector-stub")).toBeNull();
  });

  it("a PAUSED marketplace is not required — the builder opens with only the other connected", () => {
    setPaused([SL]);
    setProfile([{ site: BSC, hasCredentials: true }]);

    renderPage();

    expect(screen.getByTestId("set-selector-stub")).not.toBeNull();
  });

  it("still gates on the UNPAUSED marketplace even if the other is paused", () => {
    setPaused([SL]);
    setProfile([]); // BSC not connected either

    renderPage();

    expect(screen.queryByTestId("set-selector-stub")).toBeNull();
  });

  it("both marketplaces paused: the builder opens with neither connected", () => {
    setPaused([BSC, SL]);
    setProfile([]);

    renderPage();

    expect(screen.getByTestId("set-selector-stub")).not.toBeNull();
  });

  it("renders the paused strip above the heading once the builder is open", () => {
    setPaused([SL]);
    setProfile([{ site: BSC, hasCredentials: true }]);

    renderPage();

    expect(screen.getByRole("status").textContent).toContain(
      "SportLots is on pause.",
    );
  });

  it("renders nothing from PausedNotice when nothing is paused", () => {
    setProfile([
      { site: BSC, hasCredentials: true },
      { site: SL, hasCredentials: true },
    ]);

    renderPage();

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("NEO-780: ?set=<id> alone resolves the chain before the cascade mounts", () => {
    setProfile([
      { site: BSC, hasCredentials: true },
      { site: SL, hasCredentials: true },
    ]);

    renderPage("/catalog/set-builder?set=abc");

    expect(screen.getByTestId("deep-link-stub").textContent).toContain("abc");
    expect(screen.queryByTestId("set-selector-stub")).toBeNull();
  });

  describe("the deep link's live region", () => {
    const both = [
      { site: BSC, hasCredentials: true },
      { site: SL, hasCredentials: true },
    ];

    // Stands in for the resolver's `replace`: drops `set` from the URL.
    function Drop() {
      const [, setParams] = useSearchParams();
      return (
        <button type="button" onClick={() => setParams({}, { replace: true })}>
          drop set
        </button>
      );
    }

    function renderWithDrop(url: string) {
      return render(
        <MemoryRouter initialEntries={[url]}>
          <AdminSetBuilderPage />
          <Drop />
        </MemoryRouter>,
      );
    }

    it("is mounted, empty, around the resolver for a bare ?set=", () => {
      setProfile(both);
      renderPage("/catalog/set-builder?set=abc");
      const status = screen.getByRole("status");
      expect(status.contains(screen.getByTestId("deep-link-stub"))).toBe(true);
    });

    it("has no live region for an ordinary visit", () => {
      setProfile(both);
      renderPage("/catalog/set-builder");
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("stays mounted through to the Set Builder, with no line, once the set is found", () => {
      setProfile(both);
      const { container } = renderWithDrop("/catalog/set-builder?set=abc");
      const status = screen.getByRole("status");
      fireEvent.click(screen.getByRole("button", { name: "stub: set found" }));
      fireEvent.click(screen.getByRole("button", { name: "drop set" }));
      expect(screen.getByTestId("set-selector-stub")).not.toBeNull();
      expect(container.contains(status)).toBe(true);
      expect(screen.getByRole("status").textContent).toBe("");
    });

    it("says the set is gone, in the same live region, after a failed deep link", () => {
      setProfile(both);
      renderWithDrop("/catalog/set-builder?set=abc");
      const status = screen.getByRole("status");
      fireEvent.click(screen.getByRole("button", { name: "stub: set not found" }));
      fireEvent.click(screen.getByRole("button", { name: "drop set" }));
      expect(screen.getByTestId("set-selector-stub")).not.toBeNull();
      expect(screen.getByRole("status")).toBe(status);
      expect(status.textContent).toBe("That set isn't around anymore. Pick one below.");
    });
  });

  it("NEO-780: a full drill (sport above the set) opens the cascade as before", () => {
    setProfile([
      { site: BSC, hasCredentials: true },
      { site: SL, hasCredentials: true },
    ]);

    renderPage("/catalog/set-builder?sport=sp&year=yr&brand=br&set=abc");

    expect(screen.getByTestId("set-selector-stub")).not.toBeNull();
    expect(screen.queryByTestId("deep-link-stub")).toBeNull();
  });
});
