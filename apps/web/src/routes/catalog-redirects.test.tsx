/**
 * NEO-944 — the catalogue tools moved from /admin/<tool> to /catalog/<tool>.
 * Every old URL forwards with the rest of its path, its query and its hash,
 * and only for an admin.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let admin = true;
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: admin, isLoaded: true }) }));

import AdminLayout from "@/src/layouts/AdminLayout";
import { CATALOG_SECTIONS } from "@/src/layouts/admin-section-layout";
import { catalogRedirectRoutes, MOVED_TOOL_SLUGS } from "./catalog-redirects";

afterEach(cleanup);
beforeEach(() => {
  admin = true;
});

/** Where the router ended up, and how it got there. */
function Landed() {
  const { pathname, search, hash } = useLocation();
  return (
    <p>
      at {pathname + search + hash} by {useNavigationType()}
    </p>
  );
}

function landing(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route element={<AdminLayout />}>
          {catalogRedirectRoutes}
          <Route path="/catalog/*" element={<Landed />} />
          <Route path="/admin/card-requests" element={<Landed />} />
          <Route path="/admin/sync-status" element={<Landed />} />
          <Route path="/admin/pipeline-runs" element={<Landed />} />
        </Route>
        <Route path="/dashboard" element={<Landed />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByText(/^at /).textContent;
}

describe("the old /admin URLs of the catalogue tools (NEO-944)", () => {
  it("covers exactly the tools Catalog carries that ever had an /admin URL", () => {
    // Born under /catalog, so there is no old URL or bookmark to forward:
    // reference-scans (NEO-939) was added after the move.
    const neverUnderAdmin = ["reference-scans"];
    const moved = CATALOG_SECTIONS.map((t) => t.path.replace("/catalog/", "")).filter((s) => !neverUnderAdmin.includes(s));
    expect([...MOVED_TOOL_SLUGS].sort()).toEqual(moved.sort());
  });

  it.each(MOVED_TOOL_SLUGS.map((slug) => [slug]))("forwards /admin/%s, replacing the entry", (slug) => {
    expect(landing(`/admin/${slug}`)).toBe(`at /catalog/${slug} by REPLACE`);
  });

  it.each([
    ["/admin/players?player=p1#career", "/catalog/players?player=p1#career"],
    ["/admin/set-builder?sport=s&year=y&brand=b&set=t#cards", "/catalog/set-builder?sport=s&year=y&brand=b&set=t#cards"],
    ["/admin/set-builder/set-up?set=t&step=base#top", "/catalog/set-builder/set-up?set=t&step=base#top"],
    ["/admin/teams?review=1", "/catalog/teams?review=1"],
    ["/admin/tags#new", "/catalog/tags#new"],
  ])("keeps the rest of the path, the query and the hash: %s", (from, to) => {
    expect(landing(from)).toBe(`at ${to} by REPLACE`);
  });

  // The router matches the DECODED path, so these reach the redirect with a raw
  // pathname that does not spell "/admin/".
  it.each([
    ["/%61dmin/players", "/catalog/players"],
    ["/%61dmin/%70layers", "/catalog/players"],
    ["/%41DMIN/Set-Builder/set-up?set=t#base", "/catalog/set-builder/set-up?set=t#base"],
  ])("forwards an encoded prefix or slug: %s", (from, to) => {
    expect(landing(from)).toBe(`at ${to} by REPLACE`);
  });

  it.each([
    ["/admin/set-builder/set%20up", "/catalog/set-builder/set%20up"],
    ["/admin/players/a%3Fb%23c?q=1#h", "/catalog/players/a%3Fb%23c?q=1#h"],
    ["/admin/players/100%25", "/catalog/players/100%25"],
    ["/admin/players/%", "/catalog/players/%25"],
    ["/%61dmin/teams/Jos%C3%A9?review=%31#top%20row", "/catalog/teams/Jos%C3%A9?review=%31#top%20row"],
  ])("keeps a subpath with encoded characters encoded, with the query and hash: %s", (from, to) => {
    expect(landing(from)).toBe(`at ${to} by REPLACE`);
  });

  it.each([
    ["/admin/players/", "/catalog/players"],
    ["/admin/players/?player=p1#career", "/catalog/players?player=p1#career"],
    ["/admin/set-builder/set-up/", "/catalog/set-builder/set-up"],
  ])("drops a trailing slash: %s", (from, to) => {
    expect(landing(from)).toBe(`at ${to} by REPLACE`);
  });

  it.each([
    ["/admin/players//", "/catalog/players"],
    ["/admin/set-builder//set-up///?step=base", "/catalog/set-builder/set-up?step=base"],
    ["/admin/players//evil.example.com", "/catalog/players/evil.example.com"],
    ["/admin/players/%2F%2Fevil.example.com", "/catalog/players/evil.example.com"],
    ["/admin/players/%5C%5Cevil.example.com", "/catalog/players/%5C%5Cevil.example.com"],
    ["/admin/players/%2E%2E/%2E%2E/evil", "/catalog/players/evil"],
  ])("never leaves /catalog/<slug>, whatever the slashes and dots: %s", (from, to) => {
    expect(landing(from)).toBe(`at ${to} by REPLACE`);
  });

  it.each([["/admin/card-requests"], ["/admin/sync-status"], ["/admin/pipeline-runs"]])(
    "leaves %s where it is",
    (url) => {
      expect(landing(url)).toBe(`at ${url} by POP`);
    },
  );

  it.each([["/admin/players?player=p1#career"], ["/catalog/players"], ["/catalog/set-builder/set-up?set=t"]])(
    "bounces a non-admin at %s to the dashboard",
    (url) => {
      admin = false;
      expect(landing(url)).toBe("at /dashboard by REPLACE");
    },
  );

  // main.tsx boots the whole app at import, so its route table is read as text
  // (the same way the /set-selector and /pipeline-runs redirects are pinned).
  it("sits, with every Catalog route, inside main.tsx's admin gate", () => {
    const main = readFileSync(join(__dirname, "../main.tsx"), "utf8");
    const gate = main.indexOf("<Route element={<AdminLayout />}>");
    const lastInGate = main.indexOf('path="/pipeline-runs"');
    for (const piece of ['<Route path="/catalog" element={<CatalogSectionLayout />}>', "{catalogRedirectRoutes}"]) {
      const at = main.indexOf(piece);
      expect({ piece, inside: at > gate && at < lastInGate }).toEqual({ piece, inside: true });
    }
  });
});
