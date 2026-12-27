/**
 * NEO-522, NEO-598 — the binder frame's width: the Pick List (signed in, or the
 * demo's at /demo/inventory) takes the wide page whatever its row size, so
 * Condensed fits as much text on a line as Spacious; every other page keeps
 * the 6xl column.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { resetPickDensityForTests, setPickDensity } from "@/src/hooks/usePickDensity";

// The header, tabs and phone nav reach Clerk and Convex; the width is all this tests.
vi.mock("@/components/modules/binder-header", () => ({ default: () => null }));
vi.mock("@/components/modules/binder-tabs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: () => null,
}));
vi.mock("@/components/modules/mobile-nav", () => ({ default: () => null }));

// The counts: signed in, not an admin, nothing to read (the width is all this tests).
vi.mock("convex/react", () => ({ useConvexAuth: () => ({ isAuthenticated: false }), useQuery: () => undefined }));
vi.mock("@clerk/clerk-react", () => ({ useUser: () => ({ user: null, isLoaded: true }) }));

import BinderLayout from "./binder-layout";

function renderAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<BinderLayout />}>
          <Route path="/inventory" element={<p>page body</p>} />
          <Route path="/demo/inventory" element={<p>page body</p>} />
          <Route path="/collection" element={<p>page body</p>} />
          <Route path="/catalog/set-builder/set-up" element={<p>page body</p>} />
          <Route path="/catalog/set-builder" element={<p>page body</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  return () => screen.getByText("page body").parentElement!;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  resetPickDensityForTests();
});

describe("BinderLayout's width", () => {
  it.each(["/inventory?tab=pick", "/demo/inventory?tab=pick"])("opens %s to the wide page", (url) => {
    const frame = renderAt(url);
    expect(frame().className).toContain("max-w-[1600px]");
    expect(frame().className).not.toContain("max-w-6xl");
  });

  it("keeps the wide page for a condensed Pick List, as for a spacious one", () => {
    const frame = renderAt("/demo/inventory?tab=pick");
    act(() => setPickDensity("condensed"));
    expect(frame().className).toContain("max-w-[1600px]");
    expect(frame().className).not.toContain("max-w-6xl");
    act(() => setPickDensity("spacious"));
    expect(frame().className).toContain("max-w-[1600px]");
  });

  it("opens the Set Up wizard to the wide page, and keeps the Set Builder's own page at 6xl (NEO-681)", () => {
    const wizard = renderAt("/catalog/set-builder/set-up?set=abc&step=inserts");
    expect(wizard().className).toContain("max-w-[1600px]");
    cleanup();
    const builder = renderAt("/catalog/set-builder");
    expect(builder().className).toContain("max-w-6xl");
  });

  it("leaves the 208px scroll headroom off the Set Up wizard, whose card fills the screen, and on every other page (NEO-724)", () => {
    const headroom = () => document.querySelector("main > div[aria-hidden='true']");
    renderAt("/catalog/set-builder/set-up?set=abc&step=base");
    expect(headroom()).toBeNull();
    cleanup();
    renderAt("/catalog/set-builder");
    expect(headroom()?.className).toContain("h-[208px]");
  });

  it.each(["/inventory?tab=sales", "/collection?tab=pick"])("keeps the 6xl column on %s", (url) => {
    const frame = renderAt(url);
    expect(frame().className).toContain("max-w-6xl");
  });
});
