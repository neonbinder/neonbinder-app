/**
 * NEO-155, NEO-944 — the Catalog and Admin sections' navs and hubs.
 *
 * Same reasoning as print-layout.test.tsx: no flow walks every sub-tab. The
 * set-builder flows deep-link straight to the tool by URL, so nothing else
 * would catch a nav losing a link, forgetting to mark the current tool, or a
 * hub and its sub-tabs drifting out of sync.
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
const openCounts = vi.hoisted(() => ({
  answer: undefined as { open: number; more: boolean } | undefined,
  // NEO-976: the shared photos to review.
  review: undefined as { count: number; more: boolean } | undefined,
  asked: [] as string[],
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
  // NEO-916: the one query the Admin layout itself reads, the open-request count behind the pink bubble.
  useQuery: (ref: never) => {
    openCounts.asked.push(getFunctionName(ref));
    if (getFunctionName(ref) === "catalogPhotos:reviewCount") return openCounts.review;
    return getFunctionName(ref) === "requests:crewOpenCounts" ? openCounts.answer : undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  // The hub's "Sets to build" reads once through the client; here it never answers.
  useConvex: () => ({ query: () => new Promise(() => {}) }),
  };
});

vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: true, isLoaded: true }) }));

import AdminSectionLayout, { CatalogSectionLayout } from "./admin-section-layout";
import AdminHub from "@/app/admin/page";
import CatalogHub from "@/app/catalog/page";

const CATALOG_TOOLS = [
  // NEO-780 — first, with the Set Builder it leads to right after it.
  ["Sets to Build", "/catalog/sets-to-build"],
  ["Set Builder", "/catalog/set-builder"],
  ["Players", "/catalog/players"],
  ["Teams", "/catalog/teams"],
  // NEO-254 — a lens on team rows, so it sits with Teams rather than
  // further up the pyramid.
  ["Franchises", "/catalog/franchises"],
  ["Leagues", "/catalog/leagues"],
  // NEO-743.
  ["Tags", "/catalog/tags"],
  // NEO-856.
  ["Caption Words", "/catalog/caption-words"],
  // NEO-939.
  ["Photos", "/catalog/reference-scans"],
];

const ADMIN_TOOLS = [
  // NEO-361.
  ["Collector Requests", "/admin/card-requests"],
  // NEO-370.
  ["Sync Status", "/admin/sync-status"],
  ["Pipeline Runs", "/admin/pipeline-runs"],
  // NEO-972.
  ["Build sets with AI", "/admin/build-with-ai"],
];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/catalog" element={<CatalogSectionLayout />}>
          <Route index element={<CatalogHub />} />
          {CATALOG_TOOLS.map(([label, to]) => (
            <Route key={to} path={to} element={<div>{label} tool</div>} />
          ))}
        </Route>
        <Route path="/admin" element={<AdminSectionLayout />}>
          <Route index element={<AdminHub />} />
          {ADMIN_TOOLS.map(([label, to]) => (
            <Route key={to} path={to} element={<div>{label} tool</div>} />
          ))}
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const SECTIONS = [
  { root: "/catalog", title: "Catalog", nav: "Catalog sections", tools: CATALOG_TOOLS, lit: "text-neon-lime-text" },
  { root: "/admin", title: "Admin", nav: "Admin sections", tools: ADMIN_TOOLS, lit: "text-neon-orange-text" },
];

const links = (nav: HTMLElement) =>
  Array.from(nav.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);

beforeEach(() => {
  openCounts.answer = undefined;
  openCounts.review = undefined;
  openCounts.asked = [];
});

describe.each(SECTIONS)("the $title section", ({ root, title, nav: navName, tools, lit }) => {
  it("links to its own tools, in order", () => {
    renderAt(root);
    expect(links(screen.getByRole("navigation", { name: navName }))).toEqual(tools);
  });

  it.each(tools)("marks %s as the current page, lit in the section's hue", (label, path) => {
    renderAt(path);
    const nav = screen.getByRole("navigation", { name: navName });
    const link = screen.getByRole("link", { name: label });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.className).toContain(lit);
    // Exactly one — two current tools is as wrong as none.
    expect(nav.querySelectorAll("[aria-current='page']").length).toBe(1);
    expect(screen.queryByText(`${label} tool`)).not.toBeNull();
    const [other] = tools.find(([name]) => name !== label)!;
    expect(screen.queryByText(`${other} tool`)).toBeNull();
  });

  it("spaces its tabs: Catalog tight at every width, Admin wider from sm up", () => {
    renderAt(root);
    const list = screen.getByRole("navigation", { name: navName }).querySelector("ul")!;
    expect(list.classList.contains("gap-x-4")).toBe(true);
    expect(list.classList.contains("sm:gap-x-6")).toBe(title === "Admin");
  });

  it("heads the section with the one h1 on the page", () => {
    renderAt(tools[0][1]);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([title]);
  });

  /**
   * The hub cards and the sub-tabs are both driven by one array. A tool added
   * to it with no entry in ToolHub's TOOL_DETAILS map is skipped by the hub,
   * which is what this catches.
   */
  it("gives every tool of the section a card, and no other", () => {
    renderAt(root);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(
      tools.map(([label]) => label),
    );
  });
});

describe("the pink count on Collector Requests (NEO-916)", () => {
  const requestsLink = () => screen.getByRole("link", { name: "Collector Requests" });
  const described = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent;

  it("shows nothing while the count loads and at zero", () => {
    renderAt("/admin/sync-status");
    expect(requestsLink().querySelector(".tab-count")).toBeNull();
    expect(requestsLink().hasAttribute("aria-describedby")).toBe(false);
    cleanup();
    openCounts.answer = { open: 0, more: false };
    openCounts.review = { count: 0, more: false };
    renderAt("/admin/sync-status");
    expect(requestsLink().querySelector(".tab-count")).toBeNull();
  });

  it.each([
    [{ open: 7, more: false }, "7"],
    [{ open: 99, more: true }, "99+"],
  ])("shows %j as %s, pink, with the word open as its description and the link's name unchanged", (answer, text) => {
    openCounts.answer = answer;
    renderAt("/admin/sync-status");
    const link = requestsLink();
    const badge = link.querySelector(".tab-count");
    expect(badge?.classList.contains("tab-count-pink")).toBe(true);
    expect(badge?.firstChild?.textContent).toBe(text);
    expect(badge?.getAttribute("aria-hidden")).toBe("true");
    // The name is the label alone; the count is the description.
    expect(screen.getByRole("link", { name: "Collector Requests" })).toBe(link);
    expect(described(link)).toBe(`${text} open`);
  });

  it.each([
    ["both", { open: 3, more: false }, { count: 12, more: false }, "15", "3 open, 12 to review"],
    ["photos alone", { open: 0, more: false }, { count: 12, more: false }, "12", "12 to review"],
    ["photos, the requests still loading", undefined, { count: 5, more: false }, "5", "5 to review"],
    ["past the cap together", { open: 60, more: false }, { count: 60, more: false }, "99+", "60 open, 60 to review"],
  ])("adds the shared photos to review: %s (NEO-976)", (_name, answer, review, pill, said) => {
    openCounts.answer = answer;
    openCounts.review = review;
    renderAt("/admin/sync-status");
    const link = requestsLink();
    expect(link.querySelector(".tab-count")?.firstChild?.textContent).toBe(pill);
    expect(described(link)).toBe(said);
  });

  it("sits on the tab whether it is the current page or not, and on no other tab", () => {
    openCounts.answer = { open: 3, more: false };
    renderAt("/admin/card-requests");
    expect(requestsLink().getAttribute("aria-current")).toBe("page");
    expect(requestsLink().querySelector(".tab-count")).not.toBeNull();
    expect(screen.getByRole("navigation", { name: "Admin sections" }).querySelectorAll(".tab-count")).toHaveLength(1);
  });

  it("is not on Catalog, which never reads it (NEO-944)", () => {
    openCounts.answer = { open: 3, more: false };
    renderAt("/catalog/players");
    expect(document.querySelector(".tab-count")).toBeNull();
    expect(openCounts.asked).not.toContain("requests:crewOpenCounts");
    expect(openCounts.asked).not.toContain("catalogPhotos:reviewCount");
  });
});

describe("the hubs", () => {
  it("no longer carries the sets list itself (NEO-780 moved it to its own tab)", () => {
    renderAt("/catalog");
    // Only the card's own h2, never the page's heading with a count.
    expect(screen.getAllByRole("heading", { name: /^Sets to Build/, level: 2 })).toHaveLength(1);
    expect(screen.queryByText(/Nothing to build/)).toBeNull();
    expect(screen.queryByRole("link", { name: /^Set up / })).toBeNull();
  });

  it("describes what each catalog tool does", () => {
    renderAt("/catalog");
    // The reason the hub exists rather than redirecting to the first tool: the
    // sub-tab strip is names only, with no room to say what a tool is for.
    expect(screen.getByText(/Build set parameters/i)).toBeTruthy();
    // NEO-780. Shares no words with the Set Builder card, so no link on the
    // hub has "Set Builder" in its name twice.
    expect(screen.getByText(/still need building/i)).toBeTruthy();
    expect(screen.getByText(/Search every player we know/i)).toBeTruthy();
    expect(screen.getByText(/Resolve team colors/i)).toBeTruthy();
    // NEO-240. Its own sentence, deliberately sharing no opening words with
    // the Set Builder's or the Teams card's: the section-navigation E2E
    // flow matches these descriptions, and two cards that begin alike make a
    // `assertVisible` ambiguous.
    expect(screen.getByText(/Name the leagues teams play in/i)).toBeTruthy();
    // NEO-743.
    expect(screen.getByText(/Rename the tags Tidy Up learned/i)).toBeTruthy();
    // NEO-856.
    expect(screen.getByText(/abbreviations and droppable words/i)).toBeTruthy();
    // NEO-939.
    expect(screen.getByText(/stock photos NB matches a checklist against/i)).toBeTruthy();
  });
});
