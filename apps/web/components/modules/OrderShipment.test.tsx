import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import OrderShipment from "./OrderShipment";
import { TONE_CLASSES } from "./TrackingStatusPill";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

/** NEO-810 — an order's shipping state on the buyer's page. */

const ORDERED = Date.UTC(2026, 11, 2, 18, 0);
const SHIPPED = Date.UTC(2026, 11, 3, 18, 0);

afterEach(cleanup);

describe("OrderShipment", () => {
  it("wraps a long order number and tracking number instead of clipping them", () => {
    const long = "9".repeat(60);
    render(
      <OrderShipment
        orderNo={long}
        orderDate={ORDERED}
        shipState="shipped"
        shippedAt={SHIPPED}
        tracking={{ number: long, carrier: "usps" }}
      />,
    );
    expect(screen.getByRole("heading", { name: `Order ${long}` }).className).toContain("wrap-anywhere");
    expect(screen.getAllByText(long).find((el) => el.tagName === "SPAN")?.className).toContain("wrap-anywhere");
  });

  it("NEO-903: orders shipped together are named in one heading; a lone order keeps its own", () => {
    const view = render(
      <OrderShipment orderNo="27-1" orderDate={ORDERED} shipState="shipped" groupOrderNos={["27-1", "11-2"]} />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Orders 27-1 and 11-2" })).toBeTruthy();
    view.unmount();
    render(<OrderShipment orderNo="27-1" orderDate={ORDERED} shipState="shipped" groupOrderNos={["27-1", "11-2", "33-3"]} />);
    expect(screen.getByRole("heading", { level: 2, name: "Orders 27-1, 11-2 and 33-3" })).toBeTruthy();
    cleanup();
    // The scanned order is named where Sales puts it, not always first.
    render(<OrderShipment orderNo="11-2" orderDate={ORDERED} shipState="shipped" groupOrderNos={["27-1", "11-2"]} />);
    expect(screen.getByRole("heading", { level: 2, name: "Orders 27-1 and 11-2" })).toBeTruthy();
    cleanup();
    render(<OrderShipment orderNo="27-1" orderDate={ORDERED} shipState="shipped" groupOrderNos={[]} />);
    expect(screen.getByRole("heading", { level: 2, name: "Order 27-1" })).toBeTruthy();
  });

  it("links the carrier's own page for every carrier it names, and says it opens in a new tab", () => {
    const expected = {
      usps: "https://tools.usps.com/go/TrackConfirmAction?tLabels=1234567890",
      ups: "https://www.ups.com/track?tracknum=1234567890",
      fedex: "https://www.fedex.com/fedextrack/?trknbr=1234567890",
      dhl: "https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=1234567890",
    } as const;
    const names = { usps: "USPS", ups: "UPS", fedex: "FedEx", dhl: "DHL" } as const;
    for (const carrier of ["usps", "ups", "fedex", "dhl"] as const) {
      const view = render(
        <OrderShipment orderNo="1" orderDate={ORDERED} shipState="shipped" tracking={{ number: "1234567890", carrier }} />,
      );
      expect(screen.getByRole("link", { name: `Track with ${names[carrier]} (opens in a new tab)` }).getAttribute("href")).toBe(
        expected[carrier],
      );
      view.unmount();
    }
  });

  it("words each state and reuses the status pill's tones, and the carrier link is a 44px target", () => {
    const states = [
      ["preparing", "Not marked shipped yet", TONE_CLASSES.idle],
      ["shipped", "Shipped", TONE_CLASSES.done],
      ["cancelled", "Cancelled", TONE_CLASSES.warn],
    ] as const;
    for (const [shipState, label, tone] of states) {
      const view = render(
        <OrderShipment orderNo="1" orderDate={ORDERED} shipState={shipState} tracking={{ number: "1234567890", carrier: "usps" }} />,
      );
      expect(screen.getByText(label).className).toContain(tone);
      if (shipState === "shipped") {
        expect(screen.getByRole("link", { name: /^Track with USPS/ }).className).toContain("min-h-11");
      }
      view.unmount();
    }
  });

  it("shows the tracking number as selectable text beside a copy button", () => {
    render(<OrderShipment orderNo="1" orderDate={ORDERED} shipState="shipped" tracking={{ number: "1234567890" }} />);
    expect(screen.getByText("1234567890").className).toContain("select-all");
    expect(screen.getByRole("button", { name: "Copy tracking number" })).toBeTruthy();
  });

  it("shows tracking only for a shipped order", () => {
    for (const shipState of ["preparing", "cancelled"] as const) {
      const view = render(
        <OrderShipment
          orderNo="1"
          orderDate={ORDERED}
          shipState={shipState}
          shippedAt={SHIPPED}
          tracking={{ number: "1234567890", carrier: "usps" }}
        />,
      );
      expect(screen.queryByText("Tracking number")).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      view.unmount();
    }
  });

  it("passes axe in light and dark in each state", async () => {
    const states = [
      { shipState: "preparing" as const },
      { shipState: "cancelled" as const },
      { shipState: "shipped" as const, shippedAt: SHIPPED, tracking: { number: "1Z999AA10123456784", carrier: "ups" as const } },
    ];
    for (const state of states) {
      const tree = () => <OrderShipment orderNo="100245" orderDate={ORDERED} {...state} />;
      const view = render(tree());
      await expectAccessibleInBothModes(view.container, { label: `OrderShipment ${state.shipState}`, rerender: () => view.rerender(tree()) });
      view.unmount();
    }
  });
});
