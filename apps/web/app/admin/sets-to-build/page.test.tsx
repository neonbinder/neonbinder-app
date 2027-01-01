/**
 * NEO-780 — /catalog/sets-to-build is a page inside the Catalog shell: the section
 * layout's one h1, the Sets to Build tab lit, and the list under it.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

// The layout around the page reads the open-request count (NEO-916); it never answers here.
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: mocks.query }),
  useQuery: () => undefined,
  useMutation: () => () => Promise.resolve(null),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    setsToBuild: {
      setsToBuild: "setsToBuild:setsToBuild",
      setsToBuildDoor: "setsToBuild:setsToBuildDoor",
      setOldestYear: "setsToBuild:setOldestYear",
    },
    requests: { crewOpenCounts: "requests:crewOpenCounts" },
  },
}));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: true, isLoaded: true }) }));

import { CatalogSectionLayout } from "@/src/layouts/admin-section-layout";
import AdminSetsToBuildPage from "./page";

afterEach(cleanup);

function draw() {
  return render(
    <MemoryRouter initialEntries={["/catalog/sets-to-build"]}>
      <Routes>
        <Route path="/catalog" element={<CatalogSectionLayout />}>
          <Route path="sets-to-build" element={<AdminSetsToBuildPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("the Sets to Build catalog page", () => {
  it("sits under the Catalog h1 with its own tab current and the list as the h2", async () => {
    mocks.query.mockImplementation((ref: string) =>
      Promise.resolve(
        ref === "setsToBuild:setsToBuildDoor"
          ? "setUp"
          : {
              sets: [{ setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" }],
              total: 1,
              capped: false,
              truncated: false,
            },
      ),
    );
    draw();
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Catalog"]);
    expect(screen.getByRole("link", { name: "Sets to Build" }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByRole("heading", { level: 2, name: /^Sets to Build\s*,\s*1$/ })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" })).toBeTruthy();
  });

  it("says nothing is left to build when the list is empty", async () => {
    mocks.query.mockResolvedValue({ sets: [], total: 0, capped: false, truncated: false });
    draw();
    expect(await screen.findByText("Nothing to build. Totally caught up.")).toBeTruthy();
  });
});
