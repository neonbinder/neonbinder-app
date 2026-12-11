import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import MarketplaceChips, { MARKETPLACE_SITES, type MarketplaceChipState } from "./MarketplaceChips";

afterEach(cleanup);

const items = (states: [MarketplaceChipState, MarketplaceChipState, MarketplaceChipState]) =>
  MARKETPLACE_SITES.map((site, i) => ({ ...site, state: states[i] }));

describe("MarketplaceChips", () => {
  it("is a list named by its label, one item per site, in order", () => {
    render(<MarketplaceChips label="Listed on" items={items(["on", "on", "on"])} />);
    const list = screen.getByRole("list", { name: "Listed on" });
    expect(within(list).getAllByRole("listitem").map((i) => i.getAttribute("title"))).toEqual([
      "BuySportsCards",
      "eBay",
      "MySlabs",
    ]);
  });

  it("says each state in words a screen reader reads after the name and long form", () => {
    render(<MarketplaceChips label="Listed on" items={items(["on", "queued", "off"])} />);
    expect(screen.getAllByRole("listitem").map((i) => i.textContent)).toEqual([
      "BSC (BuySportsCards), on",
      "eBay, queued",
      "MySlabs, off",
    ]);
    const bsc = screen.getAllByRole("listitem")[0];
    expect([...bsc.querySelectorAll(".sr-only")].map((e) => e.textContent)).toEqual([" (BuySportsCards)", ", on"]);
    expect(screen.getAllByRole("listitem")[1].querySelector(".sr-only")?.textContent).toBe(", queued");
  });

  it("on is green, queued is blue, off is an unfilled dashed grey chip", () => {
    render(<MarketplaceChips label="Listed on" items={items(["on", "queued", "off"])} />);
    const [on, queued, off] = screen.getAllByRole("listitem");
    for (const c of ["border-neon-green-text", "bg-neon-green/15", "text-neon-green-text"]) expect(on.className).toContain(c);
    for (const c of ["border-neon-blue-text", "bg-neon-blue/15", "text-neon-blue-text"]) expect(queued.className).toContain(c);
    expect(queued.className).not.toContain("neon-green");
    expect(off.className).toContain("border-dashed");
    expect(off.className).toContain("text-ink-3");
    expect(off.className).not.toMatch(/bg-neon|text-neon/);
  });

  it("leads on and queued with an aria-hidden glyph (check, clock) that adds no text; off has none", () => {
    render(<MarketplaceChips label="Listed on" items={items(["on", "queued", "off"])} />);
    const [on, queued, off] = screen.getAllByRole("listitem");
    for (const chip of [on, queued]) {
      const svg = chip.querySelector("svg")!;
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.textContent).toBe("");
      expect(chip.firstElementChild).toBe(svg);
    }
    expect(on.querySelector("svg")!.innerHTML).not.toBe(queued.querySelector("svg")!.innerHTML);
    expect(off.querySelector("svg")).toBeNull();
    expect([on, queued, off].map((i) => i.textContent)).toEqual(["BSC (BuySportsCards), on", "eBay, queued", "MySlabs, off"]);
  });

  it("has the same classes the admin drawer's chips always had", () => {
    render(<MarketplaceChips label="Listable" items={items(["on", "off", "on"])} />);
    expect(screen.getByRole("list").className).toBe("m-0 flex list-none flex-wrap gap-1.5 p-0");
    expect(screen.getAllByRole("listitem")[0].className).toBe(
      "inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded border cursor-default border-neon-green-text bg-neon-green/15 text-neon-green-text",
    );
    expect(screen.getAllByRole("listitem")[1].className).toBe(
      "inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded border cursor-default border-dashed border-control text-ink-3",
    );
  });
});
