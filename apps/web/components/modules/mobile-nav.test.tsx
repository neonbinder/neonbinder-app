/**
 * The mobile menu is a modal dialog (ui-audit 2026-10). It used to be a bare
 * fixed `<div>`: focus stayed on the header toggle underneath the panel,
 * Escape did nothing, and Tab walked into the page behind it. These cases pin
 * the keyboard contract the component header describes.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

let role: string | undefined;
vi.mock("@clerk/clerk-react", () => ({
  useUser: () => ({ user: { publicMetadata: { role } }, isLoaded: true }),
}));

import MobileNav from "./mobile-nav";
import type { NavCounts } from "./binder-tabs";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <MemoryRouter initialEntries={["/collection"]}>
      <button type="button" onClick={() => setOpen(true)}>
        Open menu
      </button>
      {open && <MobileNav onClose={() => setOpen(false)} />}
    </MemoryRouter>
  );
}

/** What a control's aria-describedby points at, as text. */
function described(el: HTMLElement): string | undefined {
  const id = el.getAttribute("aria-describedby");
  return id ? document.getElementById(id)?.textContent ?? undefined : undefined;
}

function openMenu() {
  render(<Harness />);
  const toggle = screen.getByRole("button", { name: "Open menu" });
  toggle.focus();
  fireEvent.click(toggle);
  return toggle;
}

describe("MobileNav", () => {
  it("opens as a named modal dialog with focus on the current page's link", () => {
    openMenu();
    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Collection" }),
    );
  });

  it("makes the page behind it inert while open, and releases it on close", () => {
    const toggle = openMenu();
    expect(toggle.closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(toggle.closest("[inert]")).toBeNull();
  });

  it("closes on Escape and returns focus to the toggle", () => {
    const toggle = openMenu();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("traps Tab inside the panel", () => {
    openMenu();
    const dialog = screen.getByRole("dialog");
    const close = screen.getByRole("button", { name: "Close menu" });
    const links = screen.getAllByRole("link");
    const last = links[links.length - 1];

    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });
});

describe("MobileNav count badges (NEO-720)", () => {
  function openWith(counts: NavCounts) {
    render(
      <MemoryRouter initialEntries={["/collection"]}>
        <MobileNav onClose={() => {}} counts={counts} />
      </MemoryRouter>,
    );
  }

  it("shows the unread count on the Requests row without changing its name", () => {
    openWith({ requests: { unread: 5, more: false } });
    const row = screen.getByRole("link", { name: "Requests" });
    expect(row.textContent).toContain("5");
    expect(described(row)).toBe("5 unread");
    expect(screen.getByRole("link", { name: "Collection" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("reads 99+ past the cap, and nothing at zero", () => {
    openWith({ requests: { unread: 99, more: true } });
    expect(described(screen.getByRole("link", { name: "Requests" }))).toBe("99+ unread");
  });

  it("shows the crew's count on the Admin row for an admin, 99+ past the cap, and none on Collection or Inventory", () => {
    role = "admin";
    openWith({ requests: { unread: 0, more: false }, crew: { unread: 99, more: true } });
    const admin = screen.getByRole("link", { name: "Admin" });
    expect(described(admin)).toBe("99+ unread");
    expect(admin.textContent).toContain("99+");
    expect(screen.getByRole("link", { name: "Requests" }).getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByRole("link", { name: "Collection" }).getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByRole("link", { name: "Inventory" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("adds the photos to review to the Admin row's count and says each (NEO-976)", () => {
    role = "admin";
    openWith({ crew: { unread: 3, more: false, review: { count: 12, more: false } } });
    const admin = screen.getByRole("link", { name: "Admin" });
    expect(admin.querySelector(".tab-count")?.firstChild?.textContent).toBe("15");
    expect(described(admin)).toBe("3 unread, 12 to review");
  });

  it("lists Catalog right above Admin for an admin, in lime, with no count (NEO-944)", () => {
    role = "admin";
    openWith({ requests: { unread: 0, more: false }, crew: { unread: 3, more: false } });
    const rows = screen.getAllByRole("link").map((row) => row.getAttribute("href"));
    expect(rows.indexOf("/catalog")).toBe(rows.indexOf("/admin") - 1);
    const catalog = screen.getByRole("link", { name: "Catalog" });
    expect(catalog.className).toContain("tab-hue-lime");
    expect(catalog.getAttribute("aria-describedby")).toBeNull();
  });

  it("lists no Catalog row to a non-admin (NEO-944)", () => {
    role = undefined;
    openWith({ crew: { unread: 4, more: false } });
    expect(screen.queryByRole("link", { name: "Catalog" })).toBeNull();
  });

  it("lists no Admin row to a non-admin, whatever crew count it is handed", () => {
    role = undefined;
    openWith({ crew: { unread: 4, more: false } });
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
  });
});
