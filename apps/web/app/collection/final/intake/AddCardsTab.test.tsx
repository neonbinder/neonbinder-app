import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "../PublicCollectionDemo";

/**
 * NEO-844, NEO-975 — the demo's Add cards tab holds a box the way the server
 * does: a variant with no common price shows the note and the quick choices, a
 * card with a price of its own saves all the same, one with neither does not,
 * and setting a common price lifts it. Binders are never held. The set cascade has its own tests, so a stand-in picks the variant here.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }) }));
// The demo seeds 25¢ on every checklist; this stand-in leaves Refractor unpriced, to reach the hold.
vi.mock("./sim", async (importActual) => {
  const actual = await importActual<typeof import("./sim")>();
  return { ...actual, COMMON_PRICES: { ...actual.COMMON_PRICES, Refractor: null } };
});
vi.mock("./SetButton", () => ({
  default: ({ onPick }: { onPick: (pick: { title: string; variant: string | null; wide: boolean } | null) => void }) => (
    <>
      <button type="button" onClick={() => onPick({ title: "2024 Topps Chrome Refractor", variant: "Refractor", wide: false })}>
        Pick Refractor
      </button>
      <button type="button" onClick={() => onPick({ title: "2024 Topps Chrome Base", variant: "Base", wide: false })}>
        Pick Base
      </button>
      <button type="button" onClick={() => onPick({ title: "2024 Baseball", variant: null, wide: true })}>
        Pick 2024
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

const NOTE = /^Price tag first! Refractor has no common price yet\. Set one, or price each card as you go\.$/;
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

  /** Refractor picked in a box, with the scripted cards read and waiting. */
  const waiting = async (run: () => Promise<void>) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab("inventory");
      await ready();
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" })));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      await run();
    } finally {
      vi.useRealTimers();
    }
  };
  const matched = () => Number(screen.getByRole("button", { name: /^Save \d+ matched$/ }).textContent!.match(/\d+/)![0]);
  const prices = () =>
    within(screen.getByRole("region", { name: /^Needs you/ })).getAllByRole("textbox", { name: /^Price, / }) as HTMLInputElement[];
  const said = () => screen.getAllByRole("status").map((s) => s.textContent ?? "");
  /** The status line is given its words a frame after they change. */
  const aFrame = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  /** The first tile in Needs you with a card to save. Saving takes the whole tile away. */
  const tile = () => prices().find((p) => !p.disabled)!.closest("li")!;
  const onTile = (card: HTMLElement) => ({
    yes: () => within(card).getByRole("button", { name: "Yes" }),
    qty: () => within(card).getByRole("textbox", { name: /^(Qty|Had \d+ →)$/ }),
    price: () => within(card).getByRole("textbox", { name: /^Price, / }) as HTMLInputElement,
  });
  const press = async (element: HTMLElement) => {
    await act(async () => void fireEvent.click(element));
    await aFrame();
  };
  const enter = async (field: HTMLElement, value?: string) => {
    if (value !== undefined) fireEvent.change(field, { target: { value } });
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    await aFrame();
  };
  const HELD_LINE = "Set a common price for Refractor, or price this card, first.";
  /** Defaults, opened, with its Min price typed. */
  const minPrice = async (value: string) => {
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Defaults:/ })));
    await act(async () => void fireEvent.change(screen.getByRole("textbox", { name: /^Min price/ }), { target: { value } }));
  };

  it("NEO-975: with no common price and no price of their own, the matched cards are not saved and the choices take focus", async () => {
    await waiting(async () => {
      const before = matched();
      expect(before).toBeGreaterThan(1);
      await press(screen.getByRole("button", { name: `Save ${before} matched` }));
      expect(matched()).toBe(before);
      expect(said()).toContain(`${before} cards need a price first. Set a common price, or price each one.`);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Set the common price for Refractor to 18¢" }));
    });
  }, 30_000);

  it("NEO-975: a card with a price of its own saves, the rest are said once, and no common price is written", async () => {
    await waiting(async () => {
      const before = matched();
      const field = prices()[0];
      fireEvent.change(field, { target: { value: "3" } });
      await act(async () => void fireEvent.blur(field));
      await press(screen.getByRole("button", { name: `Save ${before} matched` }));
      expect(matched()).toBe(before - 1);
      const left = before - 1;
      expect(said()).toContain(
        left === 1
          ? "1 card needs a price first. Set a common price, or price that card."
          : `${left} cards need a price first. Set a common price, or price each one.`,
      );
      // The note stays: the card's price is not the set's common price.
      expect(screen.getByText(NOTE)).toBeTruthy();
    });
  }, 30_000);

  it.each([
    ["Yes", (card: HTMLElement) => press(onTile(card).yes())],
    ["Enter in the quantity", (card: HTMLElement) => enter(onTile(card).qty())],
  ])("NEO-975: %s on a card with no price anywhere saves nothing and says why", async (_name, save) => {
    await waiting(async () => {
      const card = tile();
      await save(card);
      expect(card.isConnected).toBe(true);
      expect(said()).toContain(HELD_LINE);
    });
  }, 30_000);

  it("NEO-975: a quantity above 0 is refused with no price; 0 puts no card in, so it is allowed", async () => {
    await waiting(async () => {
      const card = tile();
      await enter(onTile(card).qty(), "2");
      expect(card.isConnected).toBe(true);
      expect(said()).toContain(HELD_LINE);
      await enter(onTile(card).qty(), "0");
      expect(card.isConnected).toBe(false);
    });
  }, 30_000);

  it("NEO-975: Enter in a price saves the card at it", async () => {
    await waiting(async () => {
      const card = tile();
      await enter(onTile(card).price(), "3");
      expect(card.isConnected).toBe(false);
      expect(said()).not.toContain(HELD_LINE);
    });
  }, 30_000);

  it("NEO-975: the Min price in Defaults is a price for every card", async () => {
    await waiting(async () => {
      await minPrice("2");
      const card = tile();
      expect(onTile(card).price().value).toBe("2.00");
      await press(onTile(card).yes());
      expect(card.isConnected).toBe(false);
      expect(said()).not.toContain(HELD_LINE);
    });
  }, 30_000);

  it.each([
    ["Yes", (card: HTMLElement) => press(onTile(card).yes())],
    ["Enter on the blank", (card: HTMLElement) => enter(onTile(card).price(), "")],
  ])("NEO-975: a price blanked on a tile falls back to the Min price, then %s saves", async (name, save) => {
    await waiting(async () => {
      await minPrice("2");
      const card = tile();
      if (name === "Yes") {
        const field = onTile(card).price();
        fireEvent.change(field, { target: { value: "" } });
        await act(async () => void fireEvent.blur(field));
        expect(field.value).toBe("2.00");
      }
      await save(card);
      expect(card.isConnected).toBe(false);
      expect(said()).not.toContain(HELD_LINE);
    });
  }, 30_000);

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

describe("the demo's wide pick (NEO-939)", () => {
  // Every scripted card has landed and waits well before this.
  const whenRead = async (run: () => Promise<void> | void) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab("collection");
      await ready();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      await run();
    } finally {
      vi.useRealTimers();
    }
  };
  const review = () => within(screen.getByRole("region", { name: /^Needs you/ }));
  const countOf = (name: RegExp) => Number(screen.getByRole("button", { name }).textContent!.match(/\d+/)![0]);
  const MATCHED = /^Save \d+ matched$/;
  const LIKELY = /^Save \d+ Likely Base$/;

  it("a single checklist keeps the percentage and has no Likely Base button", async () => {
    await whenRead(() => {
      expect(review().getAllByText(/^Matched \d+%$/).length).toBeGreaterThan(0);
      expect(review().queryByText("Likely Base")).toBeNull();
      expect(screen.queryByRole("button", { name: LIKELY })).toBeNull();
    });
  });

  it("names the checklist on each tile of a wide pick, and on none of a single checklist's", async () => {
    await whenRead(async () => {
      expect(review().queryAllByText("2024 Topps Chrome Base")).toHaveLength(0);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick 2024" })));
      const lines = review().getAllByText("2024 Topps Chrome Base");
      expect(lines.length).toBeGreaterThan(0);
      for (const name of ["text-xs", "text-ink-2", "wrap-anywhere"]) expect(lines[0].classList.contains(name)).toBe(true);
    });
  }, 30_000);

  it("names the checklist on a wide pick's saved tiles and wraps the name; a single checklist's stay as they were", async () => {
    await whenRead(async () => {
      const savedTiles = () => within(screen.getByRole("region", { name: /^Saved/ })).getAllByRole("button", { name: /qty \d/ });
      const title = () => savedTiles()[0].querySelector("span")!;
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: MATCHED })));
      expect(savedTiles()[0].textContent).not.toContain("2024 Topps Chrome");
      expect(title().classList.contains("truncate")).toBe(true);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick 2024" })));
      expect(savedTiles()[0].textContent).toContain("2024 Topps Chrome");
      expect(title().classList.contains("wrap-anywhere")).toBe(true);
      expect(title().classList.contains("truncate")).toBe(false);
    });
  }, 30_000);

  it("scrolls the drawer under its title and Close, which stay put", async () => {
    await whenRead(async () => {
      await act(async () => void fireEvent.click(review().getAllByRole("button", { name: "Review" })[0]));
      const dialog = screen.getByRole("dialog");
      const scroller = dialog.querySelector<HTMLElement>(".overflow-y-auto")!;
      expect(scroller.contains(within(dialog).getByRole("button", { name: "Save this card" }))).toBe(true);
      expect(scroller.contains(within(dialog).getByRole("button", { name: "Close" }))).toBe(false);
      expect(scroller.contains(within(dialog).getByRole("heading", { level: 2 }))).toBe(false);
    });
  }, 30_000);

  it("shows labels with no percentage, and each bulk button saves only its own band", async () => {
    await whenRead(async () => {
      const singleMatched = countOf(MATCHED);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick 2024" })));
      expect(review().queryByText(/\d+%/)).toBeNull();
      expect(review().getAllByText("Matched").length).toBeGreaterThan(0);
      expect(review().getAllByText("Check this").length).toBeGreaterThan(0);
      const likely = review().getAllByText("Likely Base").length;
      expect(likely).toBe(3);
      expect(countOf(LIKELY)).toBe(3);
      expect(countOf(MATCHED)).toBe(singleMatched - 3);

      await act(async () => void fireEvent.click(screen.getByRole("button", { name: MATCHED })));
      expect(review().getAllByText("Likely Base").length).toBe(3);
      expect((screen.getByRole("button", { name: "Save 0 matched" }) as HTMLButtonElement).disabled).toBe(true);

      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save 3 Likely Base" })));
      expect(review().queryByText("Likely Base")).toBeNull();
      // Still drawn at 0, so the cards below it stay put.
      expect((screen.getByRole("button", { name: "Save 0 Likely Base" }) as HTMLButtonElement).disabled).toBe(true);
      expect(review().getAllByText("Check this").length).toBeGreaterThan(0);
    });
  }, 30_000);

  it("the numbered card's serial is filled in and can be edited", async () => {
    await whenRead(async () => {
      const gold = review()
        .getAllByRole("listitem")
        .find((li) => li.textContent!.includes("looks like the Gold Refractor"))!;
      await act(async () => void fireEvent.click(within(gold).getByRole("button", { name: "Review" })));
      const serial = within(screen.getByRole("dialog")).getByRole("textbox", { name: "Serial #" }) as HTMLInputElement;
      expect(serial.value).toBe("23/50");
      fireEvent.change(serial, { target: { value: "24/50" } });
      expect(serial.value).toBe("24/50");
    });
  }, 30_000);
});
