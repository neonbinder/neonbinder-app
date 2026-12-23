import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "../PublicCollectionDemo";

/**
 * NEO-844 — the demo's Add cards tab holds a box the way the server does: a
 * variant with no common price (a price on the card is no stand-in) shows the
 * note and the quick choices, and setting one lifts it. Binders are never held.
 * The set cascade has its own tests, so a stand-in picks the variant here.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }) }));
// The demo seeds 25¢ on every checklist; this stand-in leaves Refractor unpriced, to reach the hold.
vi.mock("./sim", async (importActual) => {
  const actual = await importActual<typeof import("./sim")>();
  return { ...actual, COMMON_PRICES: { ...actual.COMMON_PRICES, Refractor: null } };
});
vi.mock("./SetButton", () => ({
  default: ({ onPick }: { onPick: (pick: { title: string; variant: string } | null) => void }) => (
    <>
      <button type="button" onClick={() => onPick({ title: "2024 Topps Chrome Refractor", variant: "Refractor" })}>
        Pick Refractor
      </button>
      <button type="button" onClick={() => onPick({ title: "2024 Topps Chrome Base", variant: "Base" })}>
        Pick Base
      </button>
    </>
  ),
}));

const renderTab = (side: "inventory" | "collection") =>
  render(
    <Theme>
      <MemoryRouter initialEntries={[`/binder-tracking?demo=on&tab=add&side=${side}`]}>
        <Routes>
          <Route path="/binder-tracking" element={<PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );

const NOTE = /^Price tag first! Refractor has no common price yet\. Set one before you save these cards\.$/;
const ready = async () => {
  await screen.findByRole("button", { name: "Pick Refractor" });
  await act(async () => {});
};

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("the demo's Add cards tab and the common price (NEO-844)", () => {
  it("the demo seeds 25¢ on every checklist", async () => {
    const actual = await vi.importActual<typeof import("./sim")>("./sim");
    expect(Object.keys(actual.COMMON_PRICES)).toEqual(["Base", "Refractor", "Gold Refractor", "Chrome Rookie Autographs"]);
    expect(Object.values(actual.COMMON_PRICES)).toEqual([25, 25, 25, 25]);
  });

  it("a box with a common price for the picked variant shows no note", async () => {
    renderTab("inventory");
    await ready();
    expect(screen.queryByText(/Price tag first/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pick Base" }));
    expect(screen.queryByText(/Price tag first/)).toBeNull();
  });

  it("a variant with no common price shows the note and the three quick prices, and a choice lifts it", async () => {
    renderTab("inventory");
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    const note = screen.getByText(NOTE);
    expect(note).toBeTruthy();
    const choices = within(note.closest("div")!.parentElement!);
    expect(choices.getByRole("button", { name: "Set the common price for Refractor to 18¢" })).toBeTruthy();
    expect(choices.getByRole("button", { name: "Set the common price for Refractor to 99¢" })).toBeTruthy();
    fireEvent.click(choices.getByRole("button", { name: "Set the common price for Refractor to 25¢" }));
    expect(screen.queryByText(NOTE)).toBeNull();
    await waitFor(() =>
      expect(screen.getAllByRole("status").some((s) => s.textContent === "Common price for Refractor is $0.25")).toBe(true),
    );
    // Picking away and back keeps it: the price is the visitor's for the visit.
    fireEvent.click(screen.getByRole("button", { name: "Pick Base" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("a binder is never held, whatever the variant", async () => {
    renderTab("collection");
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    expect(screen.queryByText(/Price tag first/)).toBeNull();
  });
});

describe("the demo's lanes (NEO-943)", () => {
  it("draws pairing and matching as one column", async () => {
    renderTab("collection");
    await ready();
    expect(screen.getByRole("heading", { name: "Pairing & matching" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Pairing" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Matching" })).toBeNull();
  });

  // The demo script runs on an interval; the tenth front lands without its back at 9s.
  const at10s = async (check: () => void) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab("collection");
      await ready();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_500);
      });
      check();
    } finally {
      vi.useRealTimers();
    }
  };

  it("counts a loose scan in the lane and the counter strip", async () => {
    await at10s(() => {
      const lane = screen.getByRole("region", { name: /^Pairing & matching, / });
      expect(within(lane).getByRole("heading", { name: /^Waiting for a partner/ }).textContent).toBe("Waiting for a partner (1)");
      // The loose scan's tile and the pairs still in pairing or matching.
      const tiles = within(lane).getAllByRole("listitem").length;
      expect(tiles).toBeGreaterThan(1);
      expect(lane.getAttribute("aria-label")).toBe(`Pairing & matching, ${tiles}`);
      expect(screen.getByText("Pairing & matching", { selector: "dt" }).parentElement?.querySelector("dd")?.textContent).toBe(
        String(tiles),
      );
    });
  });

  it("says a scan's file name to a screen reader only, except on a card that needs you", async () => {
    await at10s(() => {
      // Each element holding a file name of its own, and whether it is drawn.
      const fileNames = (within_: HTMLElement) =>
        Array.from(within_.querySelectorAll<HTMLElement>("*"))
          .filter((el) => Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && /scan_\d{4}[ab]\.jpg/.test(n.textContent!)))
          .map((el) => ({ drawn: el.closest(".sr-only") === null }));

      const lane = screen.getByRole("region", { name: /^Pairing & matching, / });
      expect(within(lane).getByRole("heading", { name: /^Waiting for a partner/ })).toBeTruthy();
      const tiles = within(lane).getAllByRole("listitem");
      expect(tiles.length).toBeGreaterThan(1);
      for (const tile of tiles) {
        const names = fileNames(tile);
        expect(names.length).toBeGreaterThan(0);
        expect(names.filter((n) => n.drawn)).toEqual([]);
      }

      const needsYou = within(screen.getByRole("region", { name: /^Needs you, / })).getAllByRole("listitem");
      expect(fileNames(needsYou[0]).some((n) => n.drawn)).toBe(true);
    });
  });
});
