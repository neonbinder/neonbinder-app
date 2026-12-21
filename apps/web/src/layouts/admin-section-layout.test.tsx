/**
 * NEO-155 — the Admin section's nav and hub.
 *
 * Same reasoning as print-layout.test.tsx: no Maestro flow exercises this nav.
 * The ~48 set-selector flows deep-link straight to the tool by URL, so nothing
 * else would catch the nav losing a link, forgetting to mark the current tool,
 * or the hub and the sub-tabs drifting out of sync.
 *
 * `aria-current="page"` is the assertion that matters — it is the only thing
 * telling a screen reader user which tool they are on; the colour change
 * carries that for everyone else.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The hub and layout render without Convex, but the Teams page underneath
// needs a provider. These cases stub the sub-routes, so the mock only has to
// satisfy imports.
const openCounts = vi.hoisted(() => ({ answer: undefined as { open: number; more: boolean } | undefined }));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
  // NEO-916: the one query the layout itself reads, the open-request count behind the pink bubble.
  useQuery: (ref: never) => (getFunctionName(ref) === "requests:crewOpenCounts" ? openCounts.answer : undefined),
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  // The hub's "Sets to build" reads once through the client; here it never answers.
  useConvex: () => ({ query: () => new Promise(() => {}) }),
  };
});

vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: true, isLoaded: true }) }));

import AdminSectionLayout from "./admin-section-layout";
import AdminHub from "@/app/admin/page";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin" element={<AdminSectionLayout />}>
          <Route index element={<AdminHub />} />
          <Route path="set-builder" element={<div>set builder tool</div>} />
          <Route path="sets-to-build" element={<div>sets to build tool</div>} />
          <Route path="players" element={<div>players tool</div>} />
          <Route path="teams" element={<div>teams tool</div>} />
          <Route path="leagues" element={<div>leagues tool</div>} />
          <Route path="tags" element={<div>tags tool</div>} />
          <Route path="caption-words" element={<div>caption words tool</div>} />
          <Route path="pipeline-runs" element={<div>pipeline runs tool</div>} />
          <Route path="card-requests" element={<div>card requests tool</div>} />
          <Route path="sync-status" element={<div>sync status tool</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("AdminSectionLayout", () => {
  beforeEach(() => {
    openCounts.answer = undefined;
  });

  it("links to every tool", () => {
    renderAt("/admin");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(
      Array.from(nav.querySelectorAll("a")).map((a) => [
        a.textContent,
        a.getAttribute("href"),
      ]),
    ).toEqual([
      // NEO-780 — first, with the Set Builder it leads to right after it.
      ["Sets to Build", "/admin/sets-to-build"],
      ["Set Builder", "/admin/set-builder"],
      ["Players", "/admin/players"],
      ["Teams", "/admin/teams"],
      // NEO-254 — a lens on team rows, so it sits with Teams rather than
      // further up the pyramid.
      ["Franchises", "/admin/franchises"],
      ["Leagues", "/admin/leagues"],
      // NEO-743.
      ["Tags", "/admin/tags"],
      // NEO-856.
      ["Caption Words", "/admin/caption-words"],
      ["Pipeline Runs", "/admin/pipeline-runs"],
      // NEO-361.
      ["Collector Requests", "/admin/card-requests"],
      // NEO-370.
      ["Sync Status", "/admin/sync-status"],
    ]);
  });

  it.each([
    ["/admin/set-builder", "Set Builder"],
    ["/admin/sets-to-build", "Sets to Build"],
    ["/admin/players", "Players"],
    ["/admin/teams", "Teams"],
    ["/admin/leagues", "Leagues"],
    ["/admin/tags", "Tags"],
    ["/admin/caption-words", "Caption Words"],
    ["/admin/pipeline-runs", "Pipeline Runs"],
    ["/admin/card-requests", "Collector Requests"],
    ["/admin/sync-status", "Sync Status"],
  ])("marks %s as the current page", (path, label) => {
    renderAt(path);
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    expect(
      screen.getByRole("link", { name: label }).getAttribute("aria-current"),
    ).toBe("page");
    // Exactly one — two current tools is as wrong as none.
    expect(nav.querySelectorAll("[aria-current='page']").length).toBe(1);
  });

  describe("the pink count on Collector Requests (NEO-916)", () => {
    const requestsLink = () => screen.getByRole("link", { name: "Collector Requests" });

    it("shows nothing while the count loads and at zero", () => {
      renderAt("/admin/set-builder");
      expect(requestsLink().querySelector(".tab-count")).toBeNull();
      expect(requestsLink().hasAttribute("aria-describedby")).toBe(false);
      cleanup();
      openCounts.answer = { open: 0, more: false };
      renderAt("/admin/set-builder");
      expect(requestsLink().querySelector(".tab-count")).toBeNull();
    });

    it.each([
      [{ open: 7, more: false }, "7"],
      [{ open: 99, more: true }, "99+"],
    ])("shows %j as %s, pink, with the word open as its description and the link's name unchanged", (answer, text) => {
      openCounts.answer = answer;
      renderAt("/admin/set-builder");
      const link = requestsLink();
      const badge = link.querySelector(".tab-count");
      expect(badge?.classList.contains("tab-count-pink")).toBe(true);
      expect(badge?.textContent).toBe(`${text} open`);
      expect(badge?.getAttribute("aria-hidden")).toBe("true");
      // The name is the label alone; the count is the description.
      expect(screen.getByRole("link", { name: "Collector Requests" })).toBe(link);
      expect(link.getAttribute("aria-describedby")).toBe(badge?.id);
    });

    it("sits on the tab whether it is the current page or not, and on no other tab", () => {
      openCounts.answer = { open: 3, more: false };
      renderAt("/admin/card-requests");
      expect(requestsLink().getAttribute("aria-current")).toBe("page");
      expect(requestsLink().querySelector(".tab-count")).not.toBeNull();
      expect(screen.getByRole("navigation", { name: "Admin sections" }).querySelectorAll(".tab-count")).toHaveLength(1);
    });
  });

  it("heads the section with the one h1 on the page", () => {
    renderAt("/admin/set-builder");
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(["Admin"]);
  });

  it("renders only the active tool", () => {
    renderAt("/admin/set-builder");
    expect(screen.queryByText("set builder tool")).not.toBeNull();
    expect(screen.queryByText("teams tool")).toBeNull();
  });
});

describe("AdminHub", () => {
  /**
   * The hub cards and the sub-tabs are both driven by SECTIONS. A tool added to
   * one and missing from the other is the failure this catches — the hub skips
   * any section with no entry in its own TOOL_DETAILS map, so a new section
   * would silently not appear.
   */
  it("gives every section a card", () => {
    renderAt("/admin");
    const nav = screen.getByRole("navigation", { name: "Admin sections" });
    const navLabels = Array.from(nav.querySelectorAll("a")).map(
      (a) => a.textContent,
    );
    const cardLabels = screen
      .getAllByRole("heading", { level: 2 })
      .map((h) => h.textContent);
    expect(cardLabels).toEqual(navLabels);
  });

  it("no longer carries the sets list itself (NEO-780 moved it to its own tab)", () => {
    renderAt("/admin");
    // Only the card's own h2, never the page's heading with a count.
    expect(screen.getAllByRole("heading", { name: /^Sets to Build/, level: 2 })).toHaveLength(1);
    expect(screen.queryByText(/Nothing to build/)).toBeNull();
    expect(screen.queryByRole("link", { name: /^Set up / })).toBeNull();
  });

  it("describes what each tool does", () => {
    renderAt("/admin");
    // The reason the hub exists rather than redirecting to the first tool: the
    // sub-tab strip is names only, with no room to say what a tool is for.
    expect(screen.getByText(/Build set parameters/i)).toBeTruthy();
    // NEO-780. Shares no words with the Set Builder card, so no link on the
    // hub has "Set Builder" in its name twice.
    expect(screen.getByText(/still need building/i)).toBeTruthy();
    expect(screen.getByText(/Search every player we know/i)).toBeTruthy();
    expect(screen.getByText(/Resolve team colors/i)).toBeTruthy();
    // NEO-240. Its own sentence, deliberately sharing no opening words with
    // the Set Builder's or the Teams card's: the admin-section-navigation E2E
    // flow matches these descriptions, and two cards that begin alike make a
    // `assertVisible` ambiguous.
    expect(screen.getByText(/Name the leagues teams play in/i)).toBeTruthy();
    // NEO-743.
    expect(screen.getByText(/Rename the tags Tidy Up learned/i)).toBeTruthy();
    // NEO-856.
    expect(screen.getByText(/abbreviations and droppable words/i)).toBeTruthy();
  });
});
