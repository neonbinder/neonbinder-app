/**
 * NEO-481 — the demo's picture for the card photo viewer. The demo has no
 * scanned files (its faces are drawn), so the viewer gets an SVG the size of a
 * card to turn and crop; the tiles draw the same edit over the drawn face.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type CSSProperties } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cards } from "../../prototypes/_shared/catalog";
import { getTeam, leadPlayer, playerInitials } from "../../prototypes/_shared/data";
import { inBand, viewOf, type Details, type Item } from "./sim";
import {
  BandBadge,
  demoScanUrl,
  DetailsFields,
  HomeSelect,
  ItemBadge,
  PINNED_FOOT,
  StageBadge,
  TwinLine,
  usePinnedFoot,
  useResultsInView,
} from "./ui";

const svgOf = (url: string | undefined) => {
  expect(url?.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
  return decodeURIComponent(url!.slice(url!.indexOf(",") + 1));
};

const card = cards.find((c) => c.teamIds.length > 0)!;
const item = (extra: Partial<Item> = {}): Item =>
  ({
    id: "i1",
    truth: card.id,
    front: { file: "IMG_0001.jpg", rotation: 0, recropping: false, failed: false },
    back: { file: "IMG_0002.jpg", rotation: 0, recropping: false, failed: false },
    ...extra,
  }) as Item;

describe("demoScanUrl", () => {
  it("draws the front the way the tile's CardFace does: livery stripes, initials, number badge, nameplate", () => {
    const svg = svgOf(demoScanUrl(item(), "front"));
    expect(svg).toContain('width="500" height="700"');
    const team = getTeam(card.teamIds[0]);
    expect(svg).toContain(`patternTransform="rotate(45)"><rect width="35" height="45" fill="${team.primary}"/>`);
    expect(svg).toContain(`fill="${team.secondary}"/>`);
    expect(svg).toContain(`>${playerInitials(leadPlayer(card))}</text>`);
    expect(svg).toContain(`>#${card.cardNumber}</text>`);
    expect(svg).toContain(leadPlayer(card).name.replace(/&/g, "&amp;").replace(/'/g, "&apos;").slice(0, 8));
  });

  it("draws the back as a stats panel with the number", () => {
    const svg = svgOf(demoScanUrl(item(), "back"));
    expect(svg).toContain(`#${card.cardNumber}`);
  });

  it("has no picture for a side not scanned yet", () => {
    expect(demoScanUrl(item({ back: null }), "back")).toBeUndefined();
  });

  it("an unknown card's front is drawn as a back with no number, as the tile draws it", () => {
    const svg = svgOf(demoScanUrl(item({ truth: null }), "front"));
    expect(svg).toContain(">#?</text>");
  });
});

describe("HomeSelect", () => {
  afterEach(cleanup);
  const homes = [{ id: "main", name: "Main", kind: "binder" as const }];
  const picker = () => screen.getByRole("combobox", { name: "Put them in" });

  it("is required when it starts on a placeholder, and not otherwise (NEO-931)", () => {
    const { rerender } = render(<HomeSelect value="" homes={homes} onChange={() => {}} placeholder="Pick a binder or box" />);
    expect(picker().getAttribute("aria-required")).toBe("true");
    rerender(<HomeSelect value="main" homes={homes} onChange={() => {}} />);
    expect(picker().hasAttribute("aria-required")).toBe(false);
  });

  it("never outgrows its row, and is 44px tall on a phone (NEO-931)", () => {
    render(<HomeSelect value="main" homes={homes} onChange={() => {}} />);
    for (const name of ["w-full", "min-w-0", "max-sm:min-h-11"]) expect(picker().classList.contains(name)).toBe(true);
    for (const name of ["min-w-0", "max-w-full"]) expect(picker().parentElement!.classList.contains(name)).toBe(true);
  });
});

describe("StageBadge (NEO-943)", () => {
  afterEach(cleanup);

  it("says the card's own step, though pairing and matching share a column", () => {
    render(
      <>
        <StageBadge stage="pairing" />
        <StageBadge stage="matching" />
      </>,
    );
    expect(screen.getByText("Pairing")).toBeTruthy();
    expect(screen.getByText("Matching")).toBeTruthy();
    expect(screen.queryByText("Pairing & matching")).toBeNull();
  });
});

describe("BandBadge (NEO-939)", () => {
  afterEach(cleanup);
  const textOf = (ui: React.ReactElement) => render(ui).container.textContent;

  it("shows the percentage it is given, and the label alone without one", () => {
    expect(textOf(<BandBadge band="matched" percent={93} />)).toBe("Matched 93%");
    cleanup();
    expect(textOf(<BandBadge band="check" percent={54} />)).toBe("Check this 54%");
    cleanup();
    expect(textOf(<BandBadge band="matched" />)).toBe("Matched");
    cleanup();
    expect(textOf(<BandBadge band="likelyBase" />)).toBe("Likely Base");
    cleanup();
    expect(textOf(<BandBadge band="check" />)).toBe("Check this");
  });

  it("never gives No match a percentage, and a hand pick reads You picked", () => {
    expect(textOf(<BandBadge band="none" percent={0} />)).toBe("No match");
    cleanup();
    expect(textOf(<BandBadge band="check" percent={54} byUser />)).toBe("You picked");
  });

  it("a demo card drops its percentage on a wide run only", () => {
    const waiting = item({
      stage: "review",
      likelyBase: true,
      match: { cardId: card.id, confidence: 95, candidates: [], reason: null, suggestion: null, byUser: false },
    });
    expect(textOf(<ItemBadge item={waiting} wide={false} />)).toBe("Matched 95%");
    cleanup();
    expect(textOf(<ItemBadge item={waiting} wide />)).toBe("Likely Base");
  });
});

describe("DetailsFields' serial number (NEO-939)", () => {
  const details = { condition: "Near Mint", grading: null, serial: "", costCents: null } as unknown as Details;
  const HIGHER = "120/99 is higher than its print run. Check the card.";

  it("warns once the field is left, and drops the warning when the value is fine", async () => {
    let value = details;
    const field = () => (
      <DetailsFields
        kind="binder"
        value={value}
        onChange={(patch) => {
          value = { ...value, ...patch };
          view.rerender(field());
        }}
      />
    );
    const view = render(field());
    const serial = screen.getByRole("textbox", { name: "Serial #" });
    fireEvent.focus(serial);
    fireEvent.change(serial, { target: { value: "120/99" } });
    expect(screen.queryByText(HIGHER)).toBeNull();
    fireEvent.blur(serial);
    const line = await screen.findByText(HIGHER);
    expect(serial.getAttribute("aria-describedby")).toBe(line.parentElement!.id);
    expect(serial.getAttribute("aria-invalid")).toBeNull();
    fireEvent.focus(serial);
    fireEvent.change(serial, { target: { value: "12/99" } });
    expect(screen.queryByText(HIGHER)).toBeNull();
    expect(serial.getAttribute("aria-describedby")).toBeNull();
  });
});

describe("the demo's tiles (NEO-1073)", () => {
  const unique = cards.find((c) => c.printRun === 1)!;
  const scan = (id: string, answered: number, extra: Partial<Item> = {}, confidence = 95): Item =>
    item({
      id,
      answered,
      stage: "review",
      split: false,
      typed: null,
      kept: null,
      homeId: "main",
      had: 0,
      qty: 1,
      likelyBase: false,
      details: {},
      match: { cardId: card.id, confidence, candidates: [], reason: null, suggestion: null, byUser: false },
      ...extra,
    });
  const none = () => 0;
  const drawn = (list: Item[], hadOf = none) =>
    viewOf(list, hadOf).map((t) => [t.id, t.qty, (t.scans ?? []).map((s) => s.id)]);

  it("counts what was had plus the scans, on one tile", () => {
    expect(drawn([scan("a", 1), scan("b", 2)], () => 3)).toEqual([["a", 5, ["a", "b"]]]);
  });

  it("keeps the first answered scan as the lead when an earlier scan answers later", () => {
    expect(drawn([scan("a", 2), scan("b", 1)])).toEqual([["b", 2, ["b", "a"]]]);
  });

  it("never joins a serial number or a raw 1/1, and leaves the others their tile", () => {
    const serial = scan("s", 1, { details: { serial: "23/50" } });
    expect(drawn([serial, scan("a", 2), scan("b", 3)])).toEqual([
      ["s", 1, ["s"]],
      ["a", 2, ["a", "b"]],
    ]);
    const one = (id: string, at: number) =>
      scan(id, at, { match: { cardId: unique.id, confidence: 95, candidates: [], reason: null, suggestion: null, byUser: false } });
    expect(drawn([one("x", 1), one("y", 2)])).toHaveLength(2);
  });

  it("keeps split scans apart, and a later unsplit one joins the first tile of the card", () => {
    const split = { split: true };
    expect(drawn([scan("a", 1, split), scan("b", 2, split), scan("c", 3)])).toEqual([
      ["a", 2, ["a", "c"]],
      ["b", 1, ["b"]],
    ]);
  });

  it("holds a typed tile to the scans it had; a newcomer gets its own", () => {
    expect(drawn([scan("a", 1, { kept: ["a", "b"], typed: 7 }), scan("b", 2), scan("c", 3), scan("d", 4)])).toEqual([
      ["a", 7, ["a", "b"]],
      ["c", 2, ["c", "d"]],
    ]);
  });

  it("shows the least sure scan's match, and no bulk button takes a mixed tile", () => {
    const [tile] = viewOf([scan("a", 1), scan("b", 2, {}, 54)], none);
    expect(tile.match.confidence).toBe(54);
    expect(inBand(tile, "matched", false)).toBe(false);
    expect(inBand(tile, "check", false)).toBe(false);
    expect(inBand(viewOf([scan("a", 1), scan("b", 2)], none)[0], "matched", false)).toBe(true);
  });

  it("takes the price of the first scan that has one of its own", () => {
    const [tile] = viewOf([scan("a", 1), scan("b", 2, { details: { priceCents: 300 } }), scan("c", 3, { details: { priceCents: 500 } })], none);
    expect(tile.details.priceCents).toBe(300);
  });
});

describe("NEO-1073: the drawer's pinned row", () => {
  function Scroller({ position }: { position: "sticky" | "static" }) {
    const foot = usePinnedFoot();
    return (
      <div data-testid="scroller">
        <div ref={foot} style={{ position }} className={PINNED_FOOT}>
          <button type="button">Save</button>
        </div>
      </div>
    );
  }
  const room = (position: "sticky" | "static") => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly seen: () => void) {}
        observe() {
          this.seen();
        }
        disconnect() {}
      },
    );
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    render(<Scroller position={position} />);
    height.mockRestore();
    vi.unstubAllGlobals();
    const scroller = screen.getByTestId("scroller");
    // Never scroll-padding: the row's own fields sit inside it (using one would scroll).
    expect(scroller.style.scrollPaddingBottom).toBe("");
    expect(scroller.hasAttribute("data-pinned-scroller")).toBe(true);
    expect(screen.getByRole("button", { name: "Save" }).parentElement!.hasAttribute("data-pinned-foot")).toBe(true);
    return scroller.style.getPropertyValue("--pinned-foot-room");
  };

  it("keeps the row's own height clear below a focused control while it is pinned", () => {
    expect(room("sticky")).toBe("128px");
  });

  it("keeps nothing clear where the row flows with the rest (a short screen)", () => {
    expect(room("static")).toBe("");
  });

  function Search({ room }: { room: string }) {
    const [active, setActive] = useState(0);
    const results = useResultsInView(2, active);
    return (
      <div data-testid="scroller" data-pinned-scroller="" style={{ "--pinned-foot-room": room } as CSSProperties}>
        <div ref={results}>
          <button type="button" onClick={() => setActive(1)}>
            Down
          </button>
          <ul role="listbox" aria-label="Cards">
            {[0, 1].map((n) => (
              <li key={n} role="option" aria-selected={n === active}>
                Card {n}
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }
  /** The highlighted option ends 350px down a 400px drawer; where the drawer is scrolled to after. */
  const arrowedTo = (room: string) => {
    const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { bottom: this.getAttribute("role") === "option" ? 350 : 400 } as DOMRect;
    });
    const into = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    render(<Search room={room} />);
    const scroller = screen.getByTestId("scroller");
    scroller.scrollTop = 0;
    into.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Down" }));
    const seen = { top: scroller.scrollTop, into: into.mock.contexts.map((el) => (el as HTMLElement).textContent) };
    box.mockRestore();
    into.mockRestore();
    return seen;
  };

  it("keeps the highlighted search result in view, above the pinned row, as the arrows move", () => {
    expect(arrowedTo("128px")).toEqual({ top: 78, into: ["Card 1"] });
  });

  it("only brings the result into view where nothing is pinned", () => {
    expect(arrowedTo("")).toEqual({ top: 0, into: ["Card 1"] });
  });

  it("says nothing for a tile with no twin", () => {
    expect(render(<TwinLine which="" />).container.textContent).toBe("");
  });
});
