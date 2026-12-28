/**
 * NEO-590 — Out the Door and Needs a Look name a sale line NB holds no card
 * for by the sale's own words, never as a problem: all that matters is that
 * it sold. Only an oversold line is a problem.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { getDashboard, type DashboardData, type SaleLine, type UnshippedSale } from "../fake-data";
import DashboardScreen from "./DashboardScreen";
import { inPersonActionText, OutTheDoor, salesTabHref, unitOf } from "./ToDo";

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={["/dashboard"]}>{children}</MemoryRouter>;
}

const demo = getDashboard();
const someCard = demo.sales!.unshipped.flatMap((o) => o.lines).find((l) => l.card)!.card!;

function order(id: string, orderNumber: string, lines: SaleLine[]): UnshippedSale {
  return {
    id,
    marketplace: "ebay",
    orderNumber,
    daysSinceSold: 0,
    lines,
    cardCount: lines.reduce((n, l) => n + l.quantity, 0),
    firstCard: lines.find((l) => l.card)?.card ?? null,
    hasProblem: lines.some((l) => l.problem),
  };
}

function dataWith(orders: UnshippedSale[]): DashboardData {
  return { ...demo, sales: { unshipped: orders }, unlistedBoxes: [] };
}

function drawOut(orders: UnshippedSale[]) {
  return render(<OutTheDoor sales={{ unshipped: orders }} />, { wrapper });
}

describe("NEO-851: Out the Door draws the collector's photo of a sold card", () => {
  const front = { imageUrl: "https://photos.test/sold/image", thumbUrl: "https://photos.test/sold/thumb" };
  const own = { front };
  const drawn = (container: HTMLElement) => Array.from(container.querySelectorAll("img")).map((i) => i.getAttribute("src"));

  it("the order's lead thumb draws the photo, not the drawn card", () => {
    const { container } = drawOut([{ ...order("o1", "11-p1", [{ card: someCard, quantity: 1, photo: own }]), firstCardPhoto: own }]);
    expect(drawn(container)).toContain(front.thumbUrl);
  });

  it("each opened line's thumb draws its own photo", () => {
    const other = { front: { imageUrl: "https://photos.test/other/image", thumbUrl: "https://photos.test/other/thumb" } };
    const { container } = drawOut([
      order("o1", "11-p2", [
        { card: someCard, quantity: 1, photo: own },
        { card: someCard, quantity: 1, photo: other },
      ]),
    ]);
    fireEvent.click(screen.getByRole("button", { name: /Show all 2 cards/ }));
    // The lead has no photo here (the order set none); both lines' thumbs draw theirs.
    expect(drawn(container)).toEqual(expect.arrayContaining([front.thumbUrl, other.front.thumbUrl]));
  });

  it("with no sold-copy photo the drawn card stays", () => {
    const { container } = drawOut([order("o1", "11-p3", [{ card: someCard, quantity: 1 }])]);
    expect(drawn(container)).not.toContain(front.thumbUrl);
    expect(container.querySelector(".nb-card")).not.toBeNull();
  });

  it("a line with no card keeps the empty box, photo or not", () => {
    const { container } = drawOut([order("o1", "11-p4", [{ card: null, quantity: 1, title: "A lot" }])]);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".aspect-\\[5\\/7\\]")).not.toBeNull();
  });
});

describe("Out the Door, a sale NB holds no card for", () => {
  it("a title-only order leads with its title, counts an item, and says nothing about a match", () => {
    drawOut([order("o1", "11-1", [{ card: null, quantity: 1, title: "2023 Topps Chrome #121 Gunnar Henderson RC" }])]);
    expect(screen.getByText("2023 Topps Chrome #121 Gunnar Henderson RC")).toBeTruthy();
    expect(screen.getByText(/1 item\. Sold today\./)).toBeTruthy();
    expect(screen.getByText(/1 order, 1 item\./)).toBeTruthy();
    expect(screen.queryByText(/matched/i)).toBeNull();
    expect(screen.queryByText(/\bcards?\b/)).toBeNull();
  });

  it("a cardless line with no title reads A sale with no title", () => {
    drawOut([order("o1", "11-2", [{ card: null, quantity: 1 }])]);
    expect(screen.getByText("A sale with no title")).toBeTruthy();
    expect(screen.queryByText(/matched/i)).toBeNull();
  });

  it("inside an opened order an untitled line is an item, not a sale; the order's lead keeps A sale with no title", () => {
    drawOut([
      order("o1", "11-2b", [
        { card: null, quantity: 1 },
        { card: null, quantity: 1 },
      ]),
    ]);
    // The lead (the first line, cardless and untitled) names the sale.
    expect(screen.getAllByText("A sale with no title")).toHaveLength(1);
    // Each opened line names an item.
    expect(screen.getAllByText("An item with no title")).toHaveLength(2);
  });

  it("an order of a card and a titled cardless line says items, and the opened line shows its title", () => {
    drawOut([
      order("o1", "11-3", [
        { card: someCard, quantity: 1 },
        { card: null, quantity: 2, title: "Some Rookie Lot" },
      ]),
    ]);
    expect(screen.getByText("and 2 more items")).toBeTruthy();
    const open = screen.getByRole("button", { name: /Show all 3 items/ });
    fireEvent.click(open);
    // The toggle keeps its noun: items when the closed label said items.
    expect(screen.getByRole("button", { name: /Hide the items/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Hide the cards/ })).toBeNull();
    expect(screen.getByText("Some Rookie Lot")).toBeTruthy();
    expect(screen.getByText(/×2/)).toBeTruthy();
    expect(screen.queryByText(/unmatched/i)).toBeNull();
    expect(screen.queryByText(/matched/i)).toBeNull();
  });

  it("an order of cards only keeps the word card", () => {
    drawOut([order("o1", "11-4", [{ card: someCard, quantity: 2 }])]);
    expect(screen.getByText(/2 cards\. Sold today\./)).toBeTruthy();
    expect(screen.getByText(/1 order, 2 cards\./)).toBeTruthy();
  });

  it("the toggle reads cards on both labels when the order is all cards", () => {
    drawOut([order("o1", "11-4b", [{ card: someCard, quantity: 1 }, { card: someCard, quantity: 1 }])]);
    const open = screen.getByRole("button", { name: /Show all 2 cards/ });
    fireEvent.click(open);
    expect(screen.getByRole("button", { name: /Hide the cards/ })).toBeTruthy();
  });

  it("a BuySportsCards order with a cardless line still counts cards, never items", () => {
    const bsc = { ...order("o1", "11-4c", [{ card: someCard, quantity: 1 }, { card: null, quantity: 1, title: "Whatever" }]), marketplace: "bsc" as const };
    expect(unitOf(bsc)).toBe("card");
    expect(unitOf({ ...bsc, marketplace: "ebay" })).toBe("item");
    expect(unitOf({ ...bsc, marketplace: "myslabs" })).toBe("item");
    expect(unitOf({ ...bsc, marketplace: "sportlots" })).toBe("card");
    drawOut([bsc]);
    expect(screen.getByText(/2 cards\. Sold today\./)).toBeTruthy();
    expect(screen.getByText(/1 order, 2 cards\./)).toBeTruthy();
    expect(screen.getByText("and 1 more card")).toBeTruthy();
    expect(screen.queryByText(/\bitems?\b/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show all 2 cards/ }));
    expect(screen.getByRole("button", { name: /Hide the cards/ })).toBeTruthy();
  });

  it("a MySlabs order says items only when a line has no card, cards otherwise", () => {
    const slabs = { ...order("o1", "11-4m", [{ card: someCard, quantity: 1 }]), marketplace: "myslabs" as const };
    expect(unitOf(slabs)).toBe("card");
    const mixed = { ...order("o2", "11-4n", [{ card: someCard, quantity: 1 }, { card: null, quantity: 1, title: "Graded Lot" }]), marketplace: "myslabs" as const };
    expect(unitOf(mixed)).toBe("item");
    drawOut([mixed]);
    expect(screen.getByText(/2 items\. Sold today\./)).toBeTruthy();
  });

  it("a single line of several copies shows x N on the lead, not 'and N more' with nothing to open", () => {
    drawOut([order("o1", "11-4d", [{ card: someCard, quantity: 2 }])]);
    expect(screen.getByText("×2")).toBeTruthy();
    expect(screen.queryByText(/and \d+ more/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
    expect(screen.getByText(/2 cards\. Sold today\./)).toBeTruthy();
  });

  it("a single cardless titled line of several copies does the same", () => {
    drawOut([order("o1", "11-4e", [{ card: null, quantity: 3, title: "Some Rookie Lot" }])]);
    expect(screen.getByText("×3")).toBeTruthy();
    expect(screen.queryByText(/and \d+ more/)).toBeNull();
  });

  it("a single copy shows no x N, and several lines still say 'and N more'", () => {
    drawOut([order("o1", "11-4f", [{ card: someCard, quantity: 1 }])]);
    expect(screen.queryByText(/×/)).toBeNull();
    expect(screen.queryByText(/and \d+ more/)).toBeNull();
  });

  it("the empty sleeve of an order's lead sits at the top of a tall row", () => {
    const { container } = drawOut([order("o1", "11-4g", [{ card: null, quantity: 1, title: "A lot" }])]);
    // Smoke check of the utility class only: jsdom/happy-dom does no layout, so
    // the real top alignment is a visual matter (see the dashboard screenshots).
    const sleeve = container.querySelector(".aspect-\\[5\\/7\\]");
    expect(sleeve?.className).toContain("self-start");
  });

  it("an oversold line still warns, with its sold and held counts", () => {
    drawOut([order("o1", "11-5", [{ card: someCard, quantity: 3, problem: { kind: "oversold", sold: 3, inBoxes: 1 } }])]);
    expect(screen.getAllByText(/Oversold/).length).toBeGreaterThan(0);
    const region = document.body;
    expect(within(region).getByText(/sold 3, your boxes hold 1/)).toBeTruthy();
  });
});

describe("Needs a Look", () => {
  it("a title-only order is no entry: no Jump to order link for it", () => {
    render(
      <DashboardScreen
        data={dataWith([order("o1", "11-6", [{ card: null, quantity: 1, title: "A Listing Title" }])])}
      />,
      { wrapper },
    );
    expect(screen.getByText("A Listing Title")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Jump to order #11-6/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Needs a Look", level: 2 })).toBeNull();
  });

  it("an oversold order is an entry, and the demo still has Needs a Look", () => {
    const over = order("o2", "11-7", [{ card: someCard, quantity: 2, problem: { kind: "oversold", sold: 2, inBoxes: 1 } }]);
    render(<DashboardScreen data={dataWith([over])} />, { wrapper });
    expect(screen.getByRole("heading", { name: "Needs a Look", level: 2 })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Jump to order #11-7/ })).toBeTruthy();
  });

  it("the demo shows Needs a Look and its title-only order, and nothing unmatched", () => {
    render(<DashboardScreen data={demo} />, { wrapper });
    expect(screen.getByRole("heading", { name: "Needs a Look", level: 2 })).toBeTruthy();
    const out = screen.getByRole("region", { name: "Out the Door" });
    expect(within(out).getByText("2023 Topps Chrome #121 Gunnar Henderson RC Orioles")).toBeTruthy();
    expect(within(out).queryByText(/matched/i)).toBeNull();
  });
});

describe("NEO-982: Needs a Look is a full-width section of tiles", () => {
  const look = () => screen.getByRole("region", { name: "Needs a Look" });
  const tiles = () => within(look()).getAllByRole("listitem").filter((li) => li.parentElement?.parentElement === look());

  it("Sync status's shell and heading, edged pink for something wrong, a tile per snag tinted for its kind", () => {
    const over = order("o2", "11-7", [{ card: someCard, quantity: 2, problem: { kind: "oversold", sold: 2, inBoxes: 1 } }]);
    render(<DashboardScreen data={{ ...dataWith([over]), inPersonToConfirm: 2, unlistedBoxes: [{ id: "box-show", name: "Show box", unlisted: 5 }] }} />, { wrapper });
    for (const name of ["rounded-2xl", "bg-raised", "p-4", "shadow-offset", "border-notice-danger-rule"]) {
      expect(look().className, name).toContain(name);
    }
    const title = within(look()).getByRole("heading", { level: 2, name: "Needs a Look" });
    expect(title.id).toBe("cb-look-heading");
    expect(title.className).toContain("text-lg");
    // In order: the sales to confirm (waiting), the oversold order (wrong), the boxes (waiting).
    expect(tiles().map((li) => li.className.match(/bg-notice-(\w+)-bg/)?.[1])).toEqual(["warn", "danger", "warn"]);
  });

  it("with only things waiting, the edge is yellow", () => {
    render(<DashboardScreen data={{ ...dataWith([]), inPersonToConfirm: 1 }} />, { wrapper });
    expect(look().className).toContain("border-notice-warn-rule");
    expect(look().className).not.toContain("border-notice-danger-rule");
  });
});

describe("NEO-831: Needs a Look, in-person sales to confirm", () => {
  it("shows one action that links to the Sales tab, only when sales wait", () => {
    const { rerender } = render(<DashboardScreen data={{ ...dataWith([]), inPersonToConfirm: 3 }} />, { wrapper });
    expect(screen.getByRole("heading", { name: "Needs a Look", level: 2 })).toBeTruthy();
    const link = screen.getByRole("link", { name: "3 in-person sales to confirm" });
    expect(link.getAttribute("href")).toBe("/inventory?tab=sales");
    rerender(<DashboardScreen data={{ ...dataWith([]), inPersonToConfirm: 0 }} />);
    expect(screen.queryByRole("link", { name: /in-person sale/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Needs a Look", level: 2 })).toBeNull();
  });

  it("the demo carries none", () => {
    expect(demo.inPersonToConfirm).toBe(0);
    render(<DashboardScreen data={demo} />, { wrapper });
    expect(screen.queryByRole("link", { name: /in-person sale/ })).toBeNull();
  });

  it("words one, many and the capped count; the demo's Sales link keeps its side", () => {
    expect(inPersonActionText(1)).toBe("1 in-person sale to confirm");
    expect(inPersonActionText(20)).toBe("20 in-person sales to confirm");
    expect(inPersonActionText(21)).toBe("20+ in-person sales to confirm");
    expect(salesTabHref("/dashboard")).toBe("/inventory?tab=sales");
    expect(salesTabHref("/demo/dashboard")).toBe("/demo/inventory?side=inventory&tab=sales");
  });
});
