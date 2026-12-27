/**
 * NEO-145 — the binder tab staircase.
 *
 * The stagger used to be a hardcoded `STAGGER_OFFSETS = [0, 6, 12, …]` with one
 * entry per nav item, read positionally with a `?? 0` fallback. A list longer
 * than the array flattened the extra tabs against the edge and nothing failed:
 * no error, no warning, just a nav that stopped looking like a staircase. It is
 * derived from the index now, and these cases are what keeps that true — a
 * regression here is invisible to every other test we have, including Maestro,
 * which reads text and never geometry.
 */

import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

let role: string | undefined;

vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({
    user: { publicMetadata: { role } },
    isLoaded: true,
  }),
}));

import BinderTabs, {
  NAV_ITEMS,
  NavCountBadge,
  navCountDescription,
  navCountText,
  withReview,
  type NavCounts,
} from "./binder-tabs";

/** What a control's aria-describedby points at, as text. */
function described(el: HTMLElement): string | undefined {
  const id = el.getAttribute("aria-describedby");
  return id ? document.getElementById(id)?.textContent ?? undefined : undefined;
}

// The first tab has no offset, and the browser normalises its "-0px" to "0px".
const staircase = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    index === 0 ? "margin-right: 0px;" : `margin-right: -${index * 6}px;`,
  );

function renderTabs(counts?: NavCounts) {
  render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <BinderTabs counts={counts} />
    </MemoryRouter>,
  );
  return screen.getByRole("navigation").querySelectorAll("a");
}

describe("BinderTabs", () => {
  beforeEach(() => {
    role = "admin";
  });

  it("staggers every tab, however many there are", () => {
    const tabs = renderTabs();
    expect(tabs.length).toBe(NAV_ITEMS.length);
    expect(Array.from(tabs).map((tab) => tab.getAttribute("style"))).toEqual(
      staircase(NAV_ITEMS.length),
    );
  });

  it("keeps the staircase when the list is filtered", () => {
    // A non-admin loses Admin from the MIDDLE of the list. The offsets
    // must follow the rendered position, not the position in NAV_ITEMS, or the
    // staircase gains a gap where the hidden tab used to be.
    role = undefined;
    // DERIVED, not the literal `NAV_ITEMS.length - 1` this used to be: the
    // admin-only tab count has already changed twice (NEO-170 added Pipeline
    // Runs, NEO-155 folded it into Admin), and a hardcoded count has to be
    // edited by hand every time that number changes — the same "keep two
    // things in sync" trap the staircase offsets were pulled out of.
    const adminOnlyCount = NAV_ITEMS.filter((item) => item.requiresAdmin).length;
    expect(adminOnlyCount).toBeGreaterThan(0);
    const tabs = renderTabs();
    expect(tabs.length).toBe(NAV_ITEMS.length - adminOnlyCount);
    expect(Array.from(tabs).map((tab) => tab.getAttribute("style"))).toEqual(
      staircase(tabs.length),
    );
  });

  it("offers Add Cards right after Inventory, to every collector (NEO-931)", () => {
    role = undefined;
    const links = Array.from(renderTabs());
    const names = links.map((a) => a.textContent);
    expect(names.indexOf("Add Cards")).toBe(names.indexOf("Inventory") + 1);
    const add = screen.getByRole("link", { name: "Add Cards" });
    expect(add.getAttribute("href")).toBe("/add-cards");
    expect(add.className).toContain("tab-hue-purple");
  });

  it("tightens the staircase on a short window, keeping every tab 44px tall (NEO-931)", () => {
    role = undefined;
    const tabs = Array.from(renderTabs());
    expect(screen.getByRole("navigation", { name: "Main" }).className).toContain("[@media(max-height:680px)]:gap-1");
    for (const tab of tabs) {
      // 10px above and below the 24px icon and line: 44px.
      expect(tab.className).toContain("[@media(max-height:680px)]:py-2.5");
    }
  });

  it("tightens an admin's longer staircase from a taller window, clear of the header (NEO-944)", () => {
    const tabs = Array.from(renderTabs());
    expect(tabs.length).toBeGreaterThan(8);
    expect(screen.getByRole("navigation", { name: "Main" }).className).toContain("[@media(max-height:740px)]:gap-1");
    for (const tab of tabs) {
      expect(tab.className).toContain("[@media(max-height:740px)]:py-2.5");
    }
  });

  it("tightens an admin's nine tabs again on a very short window, keeping each 40px tall (NEO-944)", () => {
    const tabs = Array.from(renderTabs());
    expect(screen.getByRole("navigation", { name: "Main" }).className).toContain("[@media(max-height:590px)]:gap-0.5!");
    for (const tab of tabs) {
      // 8px above and below the 24px icon and line: 40px.
      expect(tab.className).toContain("[@media(max-height:590px)]:py-2!");
    }
  });

  it("gives a collector's shorter list no 590px step (NEO-944)", () => {
    role = undefined;
    const tabs = Array.from(renderTabs());
    expect(tabs.length).toBeLessThanOrEqual(8);
    const nav = screen.getByRole("navigation", { name: "Main" });
    for (const el of [nav, ...tabs]) {
      expect(el.className).not.toContain("max-height:590px");
      expect(el.className).not.toContain("max-height:740px");
    }
  });

  it("puts Catalog directly above Admin, in its own lime hue, with no count (NEO-944)", () => {
    const labels = NAV_ITEMS.map((item) => item.label);
    expect(labels.indexOf("Catalog")).toBe(labels.indexOf("Admin") - 1);
    const catalog = NAV_ITEMS.find((item) => item.label === "Catalog");
    expect(catalog).toMatchObject({ path: "/catalog", hueClass: "tab-hue-lime", requiresAdmin: true });
    expect(catalog?.badge).toBeUndefined();
    renderTabs({ crew: { unread: 3, more: false }, requests: { unread: 0, more: false } });
    const link = screen.getByRole("link", { name: "Catalog" });
    expect(link.getAttribute("href")).toBe("/catalog");
    expect(link.querySelector(".tab-count")).toBeNull();
    expect(screen.getByRole("link", { name: "Admin" }).querySelector(".tab-count")).not.toBeNull();
  });

  it("hides Catalog from a non-admin (NEO-944)", () => {
    role = undefined;
    const hrefs = Array.from(renderTabs()).map((tab) => tab.getAttribute("href"));
    expect(hrefs).not.toContain("/catalog");
  });

  it("offers Admin to an admin", () => {
    // The nav layer of the admin gate. The route guard
    // (src/layouts/AdminLayout.tsx) and `requireAdmin` on the queries are the
    // real boundary; this is the one that decides whether the door is visible.
    // NEO-170's Pipeline Runs tab folded into this one section tab (NEO-155).
    expect(renderTabs().length).toBe(NAV_ITEMS.length);
    expect(
      screen.getByRole("link", { name: "Admin" }).getAttribute("href"),
    ).toBe("/admin");
  });

  it("hides Admin from a non-admin", () => {
    role = undefined;
    const hrefs = Array.from(renderTabs()).map((tab) =>
      tab.getAttribute("href"),
    );
    expect(hrefs).not.toContain("/admin");
  });

  it("routes the print tools through one Print Shop tab", () => {
    const hrefs = Array.from(renderTabs()).map((tab) =>
      tab.getAttribute("href"),
    );
    // The consolidation itself: /print is a top-level tab, and the two tools it
    // absorbed are not (they are sub-tabs inside it now).
    expect(hrefs).toContain("/print");
    expect(hrefs).not.toContain("/labels");
    expect(hrefs).not.toContain("/qr-code");
  });

  it("puts Requests between Inventory and the admin tabs, in its own magenta hue (NEO-720, NEO-931)", () => {
    const labels = NAV_ITEMS.map((item) => item.label);
    expect(labels.slice(labels.indexOf("Inventory"), labels.indexOf("Admin") + 1)).toEqual([
      "Inventory",
      "Add Cards",
      "Requests",
      "Catalog",
      "Admin",
    ]);
    const requests = NAV_ITEMS.find((item) => item.label === "Requests");
    expect(requests?.path).toBe("/requests");
    expect(requests?.hueClass).toBe("tab-hue-magenta");
    role = undefined;
    renderTabs();
    expect(screen.getByRole("link", { name: "Requests" }).getAttribute("href")).toBe("/requests");
  });

  describe("count badges (NEO-720)", () => {
    it("shows the collector's count beside Requests and the crew's beside Admin, in the link's description not its name", () => {
      renderTabs({ requests: { unread: 3, more: false }, crew: { unread: 12, more: false } });
      const requests = screen.getByRole("link", { name: "Requests" });
      const admin = screen.getByRole("link", { name: "Admin" });
      expect(requests.textContent).toContain("3");
      expect(admin.textContent).toContain("12");
      expect(described(requests)).toBe("3 unread");
      expect(described(admin)).toBe("12 unread");
    });

    it("reads 99+ past the cap", () => {
      renderTabs({ requests: { unread: 99, more: true } });
      expect(described(screen.getByRole("link", { name: "Requests" }))).toBe("99+ unread");
    });

    it("gives Collection and Inventory no badge, and no description for a zero count", () => {
      renderTabs({ requests: { unread: 0, more: false }, crew: { unread: 4, more: false } });
      expect(screen.getByRole("link", { name: "Requests" }).getAttribute("aria-describedby")).toBeNull();
      expect(screen.getByRole("link", { name: "Collection" }).getAttribute("aria-describedby")).toBeNull();
      expect(screen.getByRole("link", { name: "Inventory" }).getAttribute("aria-describedby")).toBeNull();
    });

    it("never shows the crew's count to a non-admin (the layout subscribes for admins only)", () => {
      role = undefined;
      renderTabs({ requests: { unread: 2, more: false } });
      expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
      expect(described(screen.getByRole("link", { name: "Requests" }))).toBe("2 unread");
    });

    it("NavCountBadge shows the number, pink when asked, and is described by what it counts", () => {
      const { container } = render(
        <>
          <NavCountBadge id="a" text="3" description="3 unread" />
          <NavCountBadge id="b" text="99+" description="99+ open" tone="pink" />
        </>,
      );
      const [plain, pink] = Array.from(container.querySelectorAll(".tab-count"));
      expect(plain.firstChild?.textContent).toBe("3");
      expect(plain.getAttribute("aria-hidden")).toBe("true");
      expect(document.getElementById("a")?.textContent).toBe("3 unread");
      expect(plain.classList.contains("tab-count-pink")).toBe(false);
      expect(pink.firstChild?.textContent).toBe("99+");
      expect(document.getElementById("b")?.textContent).toBe("99+ open");
      expect(pink.classList.contains("tab-count-pink")).toBe(true);
    });

    it("adds the photos to review to the crew's count, and says each (NEO-976)", () => {
      renderTabs({ crew: { unread: 3, more: false, review: { count: 12, more: false } } });
      const admin = screen.getByRole("link", { name: "Admin" });
      expect(admin.querySelector(".tab-count")?.firstChild?.textContent).toBe("15");
      expect(described(admin)).toBe("3 unread, 12 to review");
    });

    it("counts the photos to review alone (NEO-976)", () => {
      renderTabs({ crew: { unread: 0, more: false, review: { count: 12, more: false } } });
      const admin = screen.getByRole("link", { name: "Admin" });
      expect(admin.querySelector(".tab-count")?.firstChild?.textContent).toBe("12");
      expect(described(admin)).toBe("12 to review");
    });

    it.each([
      // [unread, more, review, review more, pill, description]
      [50, false, 49, false, "99", "50 unread, 49 to review"],
      [50, false, 50, false, "99+", "50 unread, 50 to review"],
      [99, true, 0, false, "99+", "99+ unread"],
      [2, false, 99, true, "99+", "2 unread, 99+ to review"],
    ])("sums %i (more %s) and %i (more %s) as %s (NEO-976)", (unread, more, reviewed, reviewMore, pill, said) => {
      const count = { unread, more, review: { count: reviewed, more: reviewMore } };
      expect(navCountText(count)).toBe(pill);
      expect(navCountDescription(count)).toBe(said);
    });

    it("shows one of the crew's counts while the other still loads (NEO-976)", () => {
      expect(withReview(undefined, undefined)).toBeUndefined();
      expect(navCountDescription(withReview({ unread: 4, more: false }, undefined))).toBe("4 unread");
      expect(navCountDescription(withReview(undefined, { count: 6, more: false }))).toBe("6 to review");
      expect(navCountText(withReview({ unread: 0, more: false }, { count: 0, more: false }))).toBeNull();
    });

    it("reads nothing for no count", () => {
      expect(navCountText(undefined)).toBeNull();
      expect(navCountText({ unread: 0, more: false })).toBeNull();
      expect(navCountText({ unread: 7, more: false })).toBe("7");
      expect(navCountText({ unread: 99, more: true })).toBe("99+");
    });
  });
});
