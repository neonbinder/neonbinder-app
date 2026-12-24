/**
 * NEO-481 — the demo's picture for the card photo viewer. The demo has no
 * scanned files (its faces are drawn), so the viewer gets an SVG the size of a
 * card to turn and crop; the tiles draw the same edit over the drawn face.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cards } from "../../prototypes/_shared/catalog";
import { getTeam, leadPlayer, playerInitials } from "../../prototypes/_shared/data";
import type { Details, Item } from "./sim";
import { BandBadge, demoScanUrl, DetailsFields, HomeSelect, ItemBadge, StageBadge } from "./ui";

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
      rescanOf: null,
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
