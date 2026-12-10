/**
 * NEO-780 — the Sets to Build page (/admin/sets-to-build): one row per set
 * with the one link its Base calls for, "357" exact, "357+" only when the walk
 * stopped early. Its h2 is always drawn; an empty list and a failed read each
 * get one short line, and the read is still out or not for an admin gets none.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { sets: Array<{ setId: string; label: string; sportLabel: string }>; total: number; capped: boolean; truncated: boolean };

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return { admin: true, query, client: { query } };
});

vi.mock("convex/react", () => ({ useConvex: () => mocks.client }));
vi.mock("@/convex/_generated/api", () => ({
  api: { setsToBuild: { setsToBuild: "setsToBuild:setsToBuild", setsToBuildDoor: "setsToBuild:setsToBuildDoor" } },
}));
vi.mock("@/src/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: mocks.admin, isLoaded: true }) }));

import SetsToBuild from "./SetsToBuild";

const list = (over: Partial<Answer> = {}): Answer => ({
  sets: [
    { setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" },
    { setId: "s2", label: "2026 Prizm Draft Picks", sportLabel: "Football" },
  ],
  total: 2,
  capped: false,
  truncated: false,
  ...over,
});

/** The list answers `answer`; each row's door answers from `doors` (default: s1 setUp, everything else sync). */
function answer(value: Answer, doors: Record<string, "setUp" | "sync" | Error> = { s1: "setUp", s2: "sync" }) {
  mocks.query.mockImplementation((ref: string, args: { setId?: string }) => {
    if (ref === "setsToBuild:setsToBuild") return Promise.resolve(value);
    const door = doors[args.setId ?? ""] ?? "sync";
    return door instanceof Error ? Promise.reject(door) : Promise.resolve(door);
  });
}

function draw() {
  return render(
    <MemoryRouter>
      <SetsToBuild />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.admin = true;
  mocks.query.mockReset();
});
afterEach(cleanup);

describe("the Sets to Build page", () => {
  it("lists each set with the sport and the one link its Base calls for", async () => {
    answer(list());
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*2$/ })).toBeTruthy();
    expect(screen.getByText("Baseball")).toBeTruthy();
    expect(screen.getByText("Football")).toBeTruthy();

    const setUp = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    expect(setUp.getAttribute("href")).toBe("/admin/set-builder/set-up?set=s1");
    expect(setUp.textContent).toBe("Set up");

    const sync = await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(sync.getAttribute("href")).toBe("/admin/set-builder?set=s2");
    expect(sync.textContent).toBe("Sync");
  });

  it("reads the sport as each link's description, and keeps the link names", async () => {
    answer(list());
    draw();
    const setUp = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    const sync = screen.getByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(setUp.getAttribute("aria-label")).toBe("Set up 2026 Topps Chrome");
    expect(sync.getAttribute("aria-label")).toBe("Sync 2026 Prizm Draft Picks");
    expect(document.getElementById(setUp.getAttribute("aria-describedby")!)?.textContent).toBe("Baseball");
    expect(document.getElementById(sync.getAttribute("aria-describedby")!)?.textContent).toBe("Football");
  });

  it("separates the heading's label from its count for a screen reader", async () => {
    answer(list());
    draw();
    const h2 = await screen.findByRole("heading", { name: /Sets to Build/ });
    const hidden = h2.querySelector(".sr-only");
    expect(hidden?.textContent).toBe(",");
  });

  it("never puts the words Set Builder in a link's name", async () => {
    answer(list());
    draw();
    await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    expect(screen.queryAllByRole("link", { name: /Set Builder/i })).toHaveLength(0);
  });

  it("reads the list once on mount, with no arguments, and each row's door once", async () => {
    answer(list());
    const { rerender } = draw();
    await screen.findByRole("link", { name: "Sync 2026 Prizm Draft Picks" });
    rerender(
      <MemoryRouter>
        <SetsToBuild />
      </MemoryRouter>,
    );
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.query).toHaveBeenCalledWith("setsToBuild:setsToBuild", {});
    expect(mocks.query).toHaveBeenCalledWith("setsToBuild:setsToBuildDoor", { setId: "s1" });
    expect(mocks.query).toHaveBeenCalledWith("setsToBuild:setsToBuildDoor", { setId: "s2" });
  });

  it("shows each row's label and sport with no link until its door answers, then the link", async () => {
    let resolveDoor: (door: "setUp" | "sync") => void = () => {};
    mocks.query.mockImplementation((ref: string) =>
      ref === "setsToBuild:setsToBuild"
        ? Promise.resolve(list({ sets: [{ setId: "s1", label: "2026 Topps Chrome", sportLabel: "Baseball" }], total: 1 }))
        : new Promise((resolve) => {
            resolveDoor = resolve;
          }),
    );
    draw();
    expect(await screen.findByText("2026 Topps Chrome")).toBeTruthy();
    expect(screen.getByText("Baseball")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => resolveDoor("setUp"));
    const link = await screen.findByRole("link", { name: "Set up 2026 Topps Chrome" });
    expect(link.getAttribute("href")).toBe("/admin/set-builder/set-up?set=s1");
  });

  it("falls back to the Sync link for a row whose door read fails, and warns to the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    answer(list(), { s1: new Error("boom"), s2: "sync" });
    draw();
    const sync = await screen.findByRole("link", { name: "Sync 2026 Topps Chrome" });
    expect(sync.getAttribute("href")).toBe("/admin/set-builder?set=s1");
    expect(screen.queryByRole("link", { name: /^Set up/ })).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("shows the exact total, no plus, when the list was capped but the walk finished", async () => {
    answer(list({ total: 357, capped: true }));
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*357$/ })).toBeTruthy();
  });

  it("adds a plus only when the walk stopped early", async () => {
    answer(list({ total: 357, capped: true, truncated: true }));
    draw();
    expect(await screen.findByRole("heading", { name: /^Sets to Build\s*,\s*357\+$/ })).toBeTruthy();
  });

  it("says so in one line for an empty list, with no count", async () => {
    answer(list({ sets: [], total: 0 }));
    draw();
    expect((await screen.findByText("Nothing to build. Totally caught up.")).getAttribute("role")).toBe("status");
    expect(screen.getByRole("heading", { name: "Sets to Build" })).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Couldn/)).toBeNull();
  });

  it("draws only the heading while the read is out", () => {
    mocks.query.mockReturnValue(new Promise(() => {}));
    draw();
    expect(screen.getByRole("heading", { name: "Sets to Build" })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says the list did not load in one line, naming no marketplace, and warns to the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.query.mockRejectedValue(new Error("boom"));
    draw();
    const line = await screen.findByText("Couldn\u2019t load the list. Refresh to try again.");
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).not.toMatch(/BSC|BuySportsCards|SportLots/i);
    expect(screen.queryByText(/Nothing to build/)).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not read for anyone who is not an admin", () => {
    mocks.admin = false;
    draw();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
