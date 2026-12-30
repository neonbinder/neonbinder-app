import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "../PublicCollectionDemo";
import { demoVariantId, initialCollectionState, PUBLIC_STORAGE_KEY } from "../store";
import { SET_ID } from "./sim";

/**
 * NEO-844, NEO-975 — the demo's Add cards tab holds a box the way the server
 * does: a variant with no common price shows the note and the quick choices, a
 * card with a price of its own saves all the same, one with neither does not,
 * and setting a common price lifts it. Binders are never held. The set cascade has its own tests, so a stand-in picks the variant here.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }) }));
vi.mock("./SetButton", () => ({
  default: ({
    onPick,
  }: {
    onPick: (pick: { title: string; variant: string | null; checklistId: string | null; wide: boolean } | null) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() =>
          onPick({
            title: "2024 Topps Chrome Refractor",
            variant: "Refractor",
            checklistId: "2024-topps-chrome-baseball|Parallels|Refractor",
            wide: false,
          })
        }
      >
        Pick Refractor
      </button>
      <button
        type="button"
        onClick={() =>
          onPick({ title: "2024 Topps Chrome Base", variant: "Base", checklistId: "2024-topps-chrome-baseball|Base|", wide: false })
        }
      >
        Pick Base
      </button>
      <button type="button" onClick={() => onPick({ title: "2024 Baseball", variant: null, checklistId: null, wide: true })}>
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

const REFRACTOR = demoVariantId(SET_ID, { type: "Parallels", name: "Refractor" });
const BASE_TITLE = "2024 Topps Chrome Base";
const REFRACTOR_TITLE = "2024 Topps Chrome Refractor";
/** The demo seeds 25¢ on every checklist; this leaves Refractor without one, to reach the hold. */
const unpriceRefractor = () => {
  const state = initialCollectionState();
  delete state.commonPrices![REFRACTOR];
  window.sessionStorage.setItem(PUBLIC_STORAGE_KEY, JSON.stringify(state));
};
const prices$ = () => screen.getByRole("region", { name: "Common Prices" });
const commonBox = (title: string) =>
  within(prices$()).getByRole("textbox", { name: `Common price for ${title}` }) as HTMLInputElement;
const quick = (title: string, label: string) => screen.getByRole("button", { name: `Set the common price for ${title} to ${label}` });

// The page loads the tab on first use: load it here, or the first test to open one waits out the load.
beforeAll(async () => {
  await import("./AddCardsTab");
}, 60_000);
beforeEach(() => {
  window.sessionStorage.clear();
  unpriceRefractor();
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("the demo's Add cards tab and the common price (NEO-844, NEO-1098)", () => {
  it("a box's run bar has the Common Prices line of the checklist it opens on: its price, the quick ones, the suggestion", async () => {
    renderTab("inventory");
    await ready();
    expect(commonBox(BASE_TITLE).value).toBe("0.25");
    expect(within(prices$()).getByText("Baseball, Topps")).toBeTruthy();
    const group = within(prices$()).getByRole("group", { name: `Quick common prices for ${BASE_TITLE}` });
    expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["18¢", "25¢", "99¢", "$2", "$5", "$10"]);
    expect(quick(BASE_TITLE, "35¢, the suggested common price")).toBeTruthy();
    expect(screen.queryByText(/Price tag first/)).toBeNull();
  });

  it("a variant with no common price shows the note, whose choices are its line's, and a choice lifts it", async () => {
    renderTab("inventory");
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    const note = screen.getByText(NOTE);
    // The sentence alone: no buttons of its own.
    expect(within(note.closest("div")!.parentElement!).queryAllByRole("button")).toEqual([]);
    expect(commonBox(REFRACTOR_TITLE).value).toBe("");
    expect(commonBox(REFRACTOR_TITLE).getAttribute("aria-describedby")).toBeTruthy();
    await act(async () => void fireEvent.click(quick(REFRACTOR_TITLE, "25¢")));
    expect(screen.queryByText(NOTE)).toBeNull();
    // The line stays once priced.
    expect(commonBox(REFRACTOR_TITLE).value).toBe("0.25");
    await waitFor(() =>
      expect(screen.getAllByRole("status").some((s) => s.textContent === `Common price for ${REFRACTOR_TITLE} is $0.25`)).toBe(
        true,
      ),
    );
    // Picking away and back keeps it: the price is the visitor's for the visit.
    fireEvent.click(screen.getByRole("button", { name: "Pick Base" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("Defaults holds no common price, and neither a pick nor a choice fills the Default Price for Run", async () => {
    renderTab("inventory");
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Pick Refractor" }));
    await act(async () => void fireEvent.click(quick(REFRACTOR_TITLE, "99¢")));
    fireEvent.click(screen.getByRole("button", { name: /^Defaults:/ }));
    // By its name alone: the help is its description, read once.
    const run = screen.getByRole("textbox", { name: "Default Price for Run" }) as HTMLInputElement;
    expect(run.value).toBe("");
    expect(document.getElementById(run.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Leave it blank to use the common price.",
    );
    expect(screen.queryByText(/Your common price for|common card price/)).toBeNull();
  });

  it("a binder run has no Common Prices", async () => {
    renderTab("collection");
    await ready();
    expect(screen.queryByRole("region", { name: "Common Prices" })).toBeNull();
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
  /** Defaults, opened, with its Default Price for Run typed. */
  const minPrice = async (value: string) => {
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Defaults:/ })));
    await act(async () => void fireEvent.change(screen.getByRole("textbox", { name: /^Default Price for Run/ }), { target: { value } }));
  };

  it("NEO-975: with no common price and no price of their own, the matched cards are not saved and the choices take focus", async () => {
    await waiting(async () => {
      const before = matched();
      expect(before).toBeGreaterThan(1);
      await press(screen.getByRole("button", { name: `Save ${before} matched` }));
      expect(matched()).toBe(before);
      expect(said()).toContain(`${before} cards need a price first. Set a common price, or price each one.`);
      expect(document.activeElement).toBe(commonBox(REFRACTOR_TITLE));
    });
  }, 30_000);

  it.each([
    ["Yes", (card: HTMLElement) => press(onTile(card).yes())],
    ["Enter in the quantity", (card: HTMLElement) => enter(onTile(card).qty())],
    [
      "y in the quantity",
      async (card: HTMLElement) => {
        await act(async () => onTile(card).qty().focus());
        await act(async () => void fireEvent.keyDown(onTile(card).qty(), { key: "y" }));
        await aFrame();
      },
    ],
  ])("NEO-975: %s refused keeps focus in Common Prices, and the price set goes back to that card", async (_name, save) => {
    await waiting(async () => {
      const card = tile();
      await save(card);
      await aFrame();
      expect(document.activeElement).toBe(commonBox(REFRACTOR_TITLE));
      await press(quick(REFRACTOR_TITLE, "99¢"));
      await aFrame();
      expect(document.activeElement).toBe(onTile(card).qty());
      expect(card.isConnected).toBe(true);
    });
  }, 30_000);

  it("NEO-975: a price set after the keyboard moved elsewhere leaves it there", async () => {
    await waiting(async () => {
      await press(onTile(tile()).yes());
      const elsewhere = screen.getByRole("button", { name: /^Defaults:/ });
      await act(async () => elsewhere.focus());
      await press(quick(REFRACTOR_TITLE, "99¢"));
      await aFrame();
      expect(document.activeElement).toBe(elsewhere);
    });
  }, 30_000);

  it("NEO-1098: a price landing over a newer one still in its box leaves the keyboard there", async () => {
    await waiting(async () => {
      await press(onTile(tile()).yes());
      const box = commonBox(REFRACTOR_TITLE);
      expect(document.activeElement).toBe(box);
      fireEvent.change(box, { target: { value: "0.5" } });
      // Typed on before the write lands.
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.change(box, { target: { value: "1" } });
      await aFrame();
      await aFrame();
      expect(document.activeElement).toBe(box);
      expect(box.value).toBe("1");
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

  it("NEO-1098: a tile with no price of its own and no run default shows its checklist's common price", async () => {
    await waiting(async () => {
      expect(onTile(tile()).price().value).toBe("");
      await press(quick(REFRACTOR_TITLE, "99¢"));
      const card = tile();
      expect(onTile(card).price().value).toBe("0.99");
      await press(onTile(card).yes());
      expect(card.isConnected).toBe(false);
      expect(said()).not.toContain(HELD_LINE);
    });
  }, 30_000);

  it("NEO-975: the Default Price for Run in Defaults is a price for every card", async () => {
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
  ])("NEO-975: a price blanked on a tile falls back to the Default Price for Run, then %s saves", async (name, save) => {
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
    expect(screen.getByRole("heading", { name: "Reading & matching" })).toBeTruthy();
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
      const lane = screen.getByRole("region", { name: /^Reading & matching, / });
      expect(within(lane).getByRole("heading", { name: /^Waiting for a partner/ }).textContent).toBe("Waiting for a partner (1)");
      // The loose scan's tile and the pairs still in pairing or matching.
      const tiles = within(lane).getAllByRole("listitem").length;
      expect(tiles).toBeGreaterThan(1);
      expect(lane.getAttribute("aria-label")).toBe(`Reading & matching, ${tiles}`);
      expect(screen.getByText("Reading & matching", { selector: "dt" }).parentElement?.querySelector("dd")?.textContent).toBe(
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

      const lane = screen.getByRole("region", { name: /^Reading & matching, / });
      expect(within(lane).getByRole("heading", { name: /^Waiting for a partner/ })).toBeTruthy();
      const tiles = within(lane).getAllByRole("listitem");
      expect(tiles.length).toBeGreaterThan(1);
      // NEO-1098: a photo still being read shares the column, and says its file name.
      // The loose scan and the pairs are those that say theirs to a screen reader.
      const paired = tiles.filter((t) => fileNames(t).some((n) => !n.drawn));
      expect(paired.length).toBeGreaterThan(1);
      for (const tile of paired) {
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

  it("NEO-1098: a box's wide pick lists a Common Prices line for each checklist its waiting cards fall in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab("inventory");
      await ready();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      // One waiting card picked as a parallel, before the pick widens.
      await act(async () =>
        void fireEvent.click(
          within(screen.getByRole("region", { name: /^Needs you/ })).getAllByRole("button", { name: "Review" })[1],
        ),
      );
      const drawer = within(screen.getByRole("dialog"));
      await act(async () => void fireEvent.click(drawer.getByRole("button", { name: "Wrong card? Find it" })));
      await act(async () => void fireEvent.change(drawer.getByRole("combobox", { name: /^Find the card in/ }), { target: { value: "refractor" } }));
      await act(async () => void fireEvent.click(within(drawer.getByRole("listbox", { name: "Cards" })).getAllByRole("option")[0]));
      await act(async () => void fireEvent.click(drawer.getByRole("button", { name: "Close" })));
      const list = () => screen.getByRole("region", { name: "Common Prices" });
      const lines = () => within(list()).getAllByRole("heading", { level: 4 }).map((h) => h.textContent);
      // A single checklist's run has its one line, whatever a card turned out to be.
      expect(lines()).toEqual([BASE_TITLE]);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick 2024" })));
      // A wide pick lists each card's own, the unpriced first.
      expect(lines()).toEqual([REFRACTOR_TITLE, BASE_TITLE]);
      expect(commonBox(REFRACTOR_TITLE).value).toBe("");
      expect(within(list()).getByText("Baseball, Topps · 1 card in this run")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it("NEO-1098: a price set from another checklist's box leaves the keyboard in that box", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab("inventory");
      await ready();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      const needsYou = () => within(screen.getByRole("region", { name: /^Needs you/ }));
      await act(async () => void fireEvent.click(needsYou().getAllByRole("button", { name: "Review" })[1]));
      const drawer = within(screen.getByRole("dialog"));
      await act(async () => void fireEvent.click(drawer.getByRole("button", { name: "Wrong card? Find it" })));
      await act(async () => void fireEvent.change(drawer.getByRole("combobox", { name: /^Find the card in/ }), { target: { value: "refractor" } }));
      await act(async () => void fireEvent.click(within(drawer.getByRole("listbox", { name: "Cards" })).getAllByRole("option")[0]));
      await act(async () => void fireEvent.click(drawer.getByRole("button", { name: "Close" })));
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Pick 2024" })));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      // The one card with no price anywhere: its Yes is refused.
      const unpricedTile = needsYou()
        .getAllByRole("textbox", { name: /^Price, / })
        .find((field) => (field as HTMLInputElement).value === "" && !(field as HTMLInputElement).disabled)!
        .closest("li")!;
      await act(async () => void fireEvent.click(within(unpricedTile).getByRole("button", { name: "Yes" })));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(document.activeElement).toBe(commonBox(REFRACTOR_TITLE));
      const other = commonBox(BASE_TITLE);
      await act(async () => other.focus());
      await act(async () => void fireEvent.click(quick(REFRACTOR_TITLE, "99¢")));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(commonBox(REFRACTOR_TITLE).value).toBe("0.99");
      expect(document.activeElement).toBe(other);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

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

/**
 * NEO-1073 — a card scanned twice is one tile whose count is what was had plus
 * the scans, until "Different Cards". The script's first card (#1 Ohtani)
 * answers by 10.5s and comes through again at 13.5s.
 */
describe("the demo's repeat scans (NEO-1073)", () => {
  const OHTANI = /^Open front of #1 Ohtani/;
  const QTY = /^(Qty|Had \d+ →)$/;

  const review = () => within(screen.getByRole("region", { name: /^Needs you, / }));
  const saved = () => within(screen.getByRole("region", { name: /^Saved, / }));
  const tiles = () => review().queryAllByRole("button", { name: OHTANI }).map((b) => b.closest("li")!);
  /** Each tile once, however many scans it shows. */
  const ohtani = () => Array.from(new Set(tiles()));
  const savedOhtani = () => saved().queryAllByRole("button", { name: OHTANI });
  const qty = (tile: HTMLElement) => within(tile).getByRole("textbox", { name: QTY }) as HTMLInputElement;
  const later = async (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const press = async (element: HTMLElement) => {
    await act(async () => void fireEvent.click(element));
    await later(100);
  };
  const enter = async (field: HTMLElement) => {
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    await later(100);
  };
  /** The tab at `ms` into the script: 10.5s has one Ohtani scan, 45s has both. */
  const at = async (ms: number, run: () => Promise<void>, side: "inventory" | "collection" = "collection") => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab(side);
      await ready();
      await later(ms);
      await run();
    } finally {
      vi.useRealTimers();
    }
  };

  it("shows both scans on one tile, counted and named, with no question to answer", async () => {
    await at(45_000, async () => {
      const [tile, ...rest] = ohtani();
      expect(rest).toHaveLength(0);
      for (const n of [1, 2])
        for (const side of ["front", "back"])
          expect(within(tile).getByRole("button", { name: `Open ${side} of #1 Ohtani, scan ${n} of 2` })).toBeTruthy();
      const count = qty(tile);
      const had = Number(/Had (\d+)/.exec(tile.textContent!)?.[1] ?? 0);
      expect(count.value).toBe(String(had + 2));
      expect(within(tile).getByRole("button", { name: "Different Cards" })).toBeTruthy();
      expect(screen.queryByText(/second copy/i)).toBeNull();
      // Nothing about the repeat opens a drawer: focus goes to the count.
      await act(async () => count.focus());
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(count);
      await enter(count);
      expect(ohtani()).toHaveLength(0);
      expect(savedOhtani()).toHaveLength(1);
      expect(saved().getByRole("button", { name: new RegExp(`qty ${had + 2}$`) })).toBeTruthy();
    });
  }, 30_000);

  it("raises the line the run already saved: Had N → N+1, one saved tile", async () => {
    await at(10_500, async () => {
      const first = qty(ohtani()[0]);
      const line = Number(first.value);
      await enter(first);
      expect(savedOhtani()).toHaveLength(1);
      await later(35_000);
      const [tile] = ohtani();
      expect(within(tile).getByRole("textbox", { name: `Had ${line} →` })).toBeTruthy();
      expect(qty(tile).value).toBe(String(line + 1));
      expect(within(tile).getByRole("button", { name: "Different Cards" })).toBeTruthy();
      await enter(qty(tile));
      expect(savedOhtani()).toHaveLength(1);
      expect(savedOhtani()[0].closest("li")!.textContent).toContain(`qty ${line + 1}`);
    });
  }, 30_000);

  it("Different Cards after a save gives the second scan a line of its own", async () => {
    await at(10_500, async () => {
      await enter(qty(ohtani()[0]));
      await later(35_000);
      const [tile] = ohtani();
      await press(within(tile).getByRole("button", { name: "Different Cards" }));
      expect(document.activeElement).toBe(qty(tile));
      expect(within(tile).queryByRole("button", { name: "Different Cards" })).toBeNull();
      await enter(qty(tile));
      expect(savedOhtani()).toHaveLength(2);
    });
  }, 30_000);

  it("Different Cards splits the scans and puts focus on the count", async () => {
    await at(45_000, async () => {
      const [tile] = ohtani();
      await press(within(tile).getByRole("button", { name: "Different Cards" }));
      const split = ohtani();
      expect(split).toHaveLength(2);
      expect(split[0]).toBe(tile);
      expect(document.activeElement).toBe(qty(tile));
      expect(screen.queryByRole("button", { name: "Different Cards" })).toBeNull();
      // One scan each: the only numbering left says which tile.
      split.forEach((one, at) =>
        expect(within(one).getByRole("button", { name: `Open front of #1 Ohtani, card ${at + 1} of 2` })).toBeTruthy(),
      );
      split.forEach((one, at) => expect(within(one).getByText(`Card ${at + 1} of 2`).getAttribute("aria-hidden")).toBe("true"));
      // Side by side, and Enter on the first goes to the one beside it, which stays first.
      const lane = () => Array.from(screen.getByRole("region", { name: /^Needs you/ }).querySelectorAll("[data-intake-qty]"));
      expect(lane().slice(0, 2)).toEqual(split.map(qty));
      const second = qty(split[1]);
      await enter(qty(split[0]));
      expect(document.activeElement).toBe(second);
      expect(lane()[0]).toBe(second);
    });
  }, 30_000);

  it("a scan arriving on a focused, untouched count selects the new number and says it", async () => {
    await at(10_500, async () => {
      const count = qty(ohtani()[0]);
      const before = Number(count.value);
      await act(async () => count.focus());
      await later(35_000);
      expect(document.activeElement).toBe(count);
      expect(count.value).toBe(String(before + 1));
      expect([count.selectionStart, count.selectionEnd]).toEqual([0, count.value.length]);
      expect(screen.getByText(`Count is now ${before + 1}.`).getAttribute("aria-live")).toBe("polite");
    });
  }, 30_000);

  it("a scan arriving while the count is typed leaves it, takes its own tile, and raises the line later", async () => {
    await at(10_500, async () => {
      const count = qty(ohtani()[0]);
      await act(async () => count.focus());
      await act(async () => void fireEvent.change(count, { target: { value: "7" } }));
      await later(35_000);
      expect(document.activeElement).toBe(count);
      expect(count.value).toBe("7");
      const [typed, newcomer] = [count.closest("li")!, ohtani().find((t) => !t.contains(count))!];
      expect(ohtani()).toHaveLength(2);
      expect(within(typed).queryByRole("button", { name: /scan 2 of/ })).toBeNull();
      await enter(count);
      expect(savedOhtani()[0].closest("li")!.textContent).toContain("qty 7");
      expect(within(newcomer).getByRole("textbox", { name: "Had 7 →" })).toBeTruthy();
      await enter(qty(newcomer));
      expect(savedOhtani()).toHaveLength(1);
      expect(savedOhtani()[0].closest("li")!.textContent).toContain("qty 8");
    });
  }, 30_000);

  it("a box repeat of a card saved at the common price follows that price when it changes", async () => {
    await at(
      10_500,
      async () => {
        const price = (tile: HTMLElement) => within(tile).getByRole("textbox", { name: /^Price, / }) as HTMLInputElement;
        await enter(qty(ohtani()[0]));
        await press(quick(BASE_TITLE, "99¢"));
        await later(35_000);
        const [tile] = ohtani();
        expect(price(tile).value).toBe("0.99");
        expect(within(tile).getByRole("button", { name: "Different Cards" })).toBeTruthy();
        await enter(qty(tile));
        expect(savedOhtani()).toHaveLength(1);
      },
      "inventory",
    );
  }, 30_000);

  const priceOf = (tile: HTMLElement) => within(tile).getByRole("textbox", { name: /^Price, / }) as HTMLInputElement;

  it("NEO-1098: Enter on a price left at the common price keeps none of the card's own", async () => {
    await at(
      10_500,
      async () => {
        expect(priceOf(ohtani()[0]).value).toBe("0.25");
        await enter(priceOf(ohtani()[0]));
        await press(quick(BASE_TITLE, "99¢"));
        await later(35_000);
        expect(priceOf(ohtani()[0]).value).toBe("0.99");
      },
      "inventory",
    );
  }, 30_000);

  it("NEO-1098: a repeat saved by Enter on its untouched price joins the line saved without one", async () => {
    await at(
      10_500,
      async () => {
        await enter(qty(ohtani()[0]));
        await later(35_000);
        await enter(priceOf(ohtani()[0]));
        expect(savedOhtani()).toHaveLength(1);
      },
      "inventory",
    );
  }, 30_000);

  it("NEO-1098: the common price typed into a tile and left is none of the card's own", async () => {
    await at(
      10_500,
      async () => {
        const field = priceOf(ohtani()[0]);
        for (const value of ["0.2", "0.25"]) await act(async () => void fireEvent.change(field, { target: { value } }));
        await act(async () => void fireEvent.blur(field));
        await press(quick(BASE_TITLE, "99¢"));
        expect(priceOf(ohtani()[0]).value).toBe("0.99");
      },
      "inventory",
    );
  }, 30_000);

  it("NEO-1098: a price typed back to the common one is none on any scan of the tile", async () => {
    await at(
      45_000,
      async () => {
        const [tile] = ohtani();
        const type = async (value: string) => {
          await act(async () => void fireEvent.change(priceOf(ohtani()[0]), { target: { value } }));
          await act(async () => void fireEvent.blur(priceOf(ohtani()[0])));
        };
        await type("1.00");
        await press(within(tile).getByRole("button", { name: "Review" }));
        const tools = within(screen.getByRole("dialog")).getByRole("group", { name: "Fix scan 1 of 2" });
        await press(within(tools).getByRole("button", { name: "Re-crop front, scan 1 of 2" }));
        await press(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
        // The scan comes back behind the other one, which now leads the tile.
        await later(10_000);
        expect(ohtani()).toHaveLength(1);
        expect(priceOf(ohtani()[0]).value).toBe("1.00");
        await type("0.25");
        expect(priceOf(ohtani()[0]).value).toBe("0.25");
        // Following the common price, so no price of its own is left.
        await press(quick(BASE_TITLE, "99¢"));
        expect(priceOf(ohtani()[0]).value).toBe("0.99");
      },
      "inventory",
    );
  }, 30_000);

  it("NEO-1098: the common price typed in the drawer is none of the card's own", async () => {
    await at(
      10_500,
      async () => {
        await press(within(ohtani()[0]).getByRole("button", { name: "Review" }));
        const field = within(screen.getByRole("dialog")).getByRole("textbox", { name: "Min price" }) as HTMLInputElement;
        for (const value of ["3", "0.25"]) await act(async () => void fireEvent.change(field, { target: { value } }));
        expect(field.value).toBe("0.25");
        await press(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
        await press(quick(BASE_TITLE, "99¢"));
        expect(priceOf(ohtani()[0]).value).toBe("0.99");
      },
      "inventory",
    );
  }, 30_000);

  it("starts a box repeat at the saved line's price, and a different one starts a new line", async () => {
    await at(
      10_500,
      async () => {
        const price = (tile: HTMLElement) => within(tile).getByRole("textbox", { name: /^Price, / }) as HTMLInputElement;
        await act(async () => void fireEvent.change(price(ohtani()[0]), { target: { value: "3" } }));
        await enter(price(ohtani()[0]));
        await later(35_000);
        const [tile] = ohtani();
        expect(price(tile).value).toBe("3.00");
        expect(within(tile).getByRole("button", { name: "Different Cards" })).toBeTruthy();
        await act(async () => void fireEvent.change(price(tile), { target: { value: "4" } }));
        await act(async () => void fireEvent.blur(price(tile)));
        expect(within(tile).queryByRole("button", { name: "Different Cards" })).toBeNull();
        await enter(price(tile));
        expect(savedOhtani()).toHaveLength(2);
      },
      "inventory",
    );
  }, 30_000);

  it("Different Cards saves nothing, even with a count typed", async () => {
    await at(45_000, async () => {
      const [tile] = ohtani();
      const count = qty(tile);
      const before = count.value;
      await act(async () => count.focus());
      await act(async () => void fireEvent.change(count, { target: { value: "9" } }));
      const button = within(tile).getByRole("button", { name: "Different Cards" });
      // Tabbed to: the field blurs, and keeps the number without saving.
      await act(async () => button.focus());
      expect(count.value).toBe("9");
      expect(savedOhtani()).toHaveLength(0);
      await press(button);
      expect(ohtani()).toHaveLength(2);
      expect(savedOhtani()).toHaveLength(0);
      expect(Number(count.value)).toBe(Number(before) - 1);
      expect(document.activeElement).toBe(count);
    });
  }, 30_000);

  it("a pick that merges two tiles takes the drawer and then focus to the merged one", async () => {
    await at(45_000, async () => {
      const judge = review().getByRole("button", { name: /^Open front of #2 Judge/ }).closest("li")!;
      await press(within(judge).getByRole("button", { name: "Review" }));
      const dialog = () => within(screen.getByRole("dialog"));
      await press(dialog().getByRole("button", { name: "Wrong card? Find it" }));
      await act(async () => void fireEvent.change(dialog().getByRole("combobox", { name: /^Find the card in/ }), { target: { value: "1" } }));
      await press(dialog().getAllByRole("option").find((o) => o.textContent!.endsWith("#1 Ohtani"))!);
      expect(dialog().getByRole("button", { name: "Open front of #1 Ohtani, scan 3 of 3" })).toBeTruthy();
      await press(dialog().getByRole("button", { name: "Close" }));
      await later(100);
      expect(ohtani()).toHaveLength(1);
      expect(document.activeElement).toBe(qty(ohtani()[0]));
    });
  }, 30_000);

  it("swap and unpair open the drawer, where each scan has its own tools; a serial typed there splits it off", async () => {
    await at(45_000, async () => {
      const [tile] = ohtani();
      await act(async () => qty(tile).focus());
      await act(async () => void fireEvent.keyDown(qty(tile), { key: "s" }));
      const dialog = within(screen.getByRole("dialog"));
      for (const n of [1, 2]) {
        const tools = within(dialog.getByRole("group", { name: `Fix scan ${n} of 2` }));
        expect(tools.getByRole("button", { name: `Swap sides, scan ${n} of 2` })).toBeTruthy();
        expect(tools.getByRole("button", { name: `Unpair, scan ${n} of 2` })).toBeTruthy();
        expect(tools.queryByRole("button", { name: /Reject card/ })).toBeNull();
      }
      expect(dialog.getByRole("group", { name: "Fix this card" })).toBeTruthy();
      expect(dialog.getByRole("button", { name: "Different Cards" })).toBeTruthy();
      await act(async () => void fireEvent.change(dialog.getByRole("textbox", { name: "Serial #" }), { target: { value: "3/50" } }));
      expect(dialog.getByRole("group", { name: "Fix this scan" })).toBeTruthy();
      expect(dialog.queryByRole("button", { name: "Different Cards" })).toBeNull();
      expect(ohtani()).toHaveLength(2);
    });
  }, 30_000);

  const description = (el: HTMLElement) =>
    el
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)!.textContent)
      .join(" ");

  it("tiles of one card each say which, on their controls and what describes them", async () => {
    await at(45_000, async () => {
      await press(within(ohtani()[0]).getByRole("button", { name: "Different Cards" }));
      const [one, two, ...rest] = ohtani();
      expect(rest).toHaveLength(0);
      [one, two].forEach((tile, at) => {
        const of = `#1 Ohtani, card ${at + 1} of 2`;
        expect(within(tile).getByRole("button", { name: `Open front of ${of}` })).toBeTruthy();
        expect(within(tile).getByRole("button", { name: `Open back of ${of}` })).toBeTruthy();
        expect(within(tile).getByRole("textbox", { name: `Price, ${of}` })).toBeTruthy();
        expect(description(qty(tile))).toContain(of);
      });
    }, "inventory");
  }, 30_000);

  it("Different Cards is described by the card's title, on the tile and in the drawer", async () => {
    await at(45_000, async () => {
      const [tile] = ohtani();
      const split = within(tile).getByRole("button", { name: "Different Cards" });
      expect(description(split)).toBe("#1 Ohtani");
      expect(split.className).toContain("max-sm:min-h-11");
      // Front and back wrap, as on the signed-in screen.
      const front = within(tile).getByRole("button", { name: "Open front of #1 Ohtani, scan 1 of 2" });
      expect(front.parentElement!.className).toContain("flex-wrap");
      await press(within(tile).getByRole("button", { name: "Review" }));
      const inside = within(screen.getByRole("dialog")).getByRole("button", { name: "Different Cards" });
      expect(description(inside)).toBe("#1 Ohtani");
      expect(inside.className).toContain("max-sm:min-h-11");
    });
  }, 30_000);

  it.each(["Unpair, scan 1 of 2", "Reject front"])("%s in the drawer puts focus on its title", async (name) => {
    await at(45_000, async () => {
      await press(within(ohtani()[0]).getByRole("button", { name: "Review" }));
      const dialog = screen.getByRole("dialog");
      const tools = within(within(dialog).getByRole("group", { name: "Fix scan 1 of 2" }));
      const button = tools.getByRole("button", { name: new RegExp(`^${name}`) });
      await act(async () => button.focus());
      await press(button);
      expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getByRole("heading", { level: 2 }));
    });
  }, 30_000);
});

describe("the demo's seen prices (NEO-1098)", () => {
  const CAVEAT = "Doesn't cover every marketplace.";
  const SEEN = /(last sold|lowest listed), fills /;
  const review = () => within(screen.getByRole("region", { name: /^Needs you, / }));
  /** The tab with the whole script read, so every card waits. */
  const read = async (side: "inventory" | "collection", run: () => Promise<void> | void) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderTab(side);
      await ready();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45_000);
      });
      await run();
    } finally {
      vi.useRealTimers();
    }
  };

  it("a box tile offers both amounts, a press fills its price and saves nothing, and the caveat is said once", async () => {
    await read("inventory", async () => {
      const field = () => review().getAllByRole("textbox", { name: /^Price, / })[0] as HTMLInputElement;
      const tile = field().closest("li")!;
      const buttons = within(tile).getAllByRole("button", { name: SEEN });
      expect(buttons.map((b) => b.textContent)).toEqual(["$0.46", "$0.25"]);
      expect(within(tile).queryByText(/we've seen/)).toBeNull();
      expect(within(tile).queryByText(CAVEAT)).toBeNull();
      // No captions on the tile: the column's key says which colour is which.
      expect(within(tile).queryByText("Last sold")).toBeNull();
      const key = screen.getByRole("region", { name: /^Needs you, / }).querySelector("[data-seen-price-key]")!;
      expect(Array.from(key.children, (el) => el.textContent)).toEqual(["Last sold", "Lowest listed"]);
      expect(key.parentElement!.textContent).toMatch(/^Save \d+ matched/);
      // "×" and "$" to look at; the fields keep their names.
      const count = within(tile).getByRole("textbox", { name: /^(Qty|Had \d+ →)$/ }) as HTMLInputElement;
      expect(count.labels![0].textContent).toMatch(/^(×|Had \d+ →)$/);
      expect(field().labels![0].textContent).toBe("$");
      // NEO-1098: the run bar's suggestion says it too; `price-caveat.css` then shows only that one.
      expect(screen.getAllByText(CAVEAT).map((c) => c.getAttribute("data-price-caveat"))).toEqual(["suggestion", "footnote"]);
      const footnote = review().getByText(CAVEAT);
      // After the last card.
      expect(footnote).toBe(screen.getByRole("region", { name: /^Needs you, / }).lastElementChild);
      const waiting = review().getAllByRole("listitem").length;
      await act(async () => void fireEvent.click(buttons[0]));
      expect(field().value).toBe("0.46");
      expect(document.activeElement).toBe(field());
      expect(review().getAllByRole("listitem")).toHaveLength(waiting);
    });
  });

  it("a binder tile has no price field, so neither amount shows", async () => {
    await read("collection", () => {
      expect(review().getAllByRole("listitem").length).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: SEEN })).toBeNull();
      expect(screen.queryByText(CAVEAT)).toBeNull();
      expect(document.querySelector("[data-seen-price-key]")).toBeNull();
    });
  });
});
