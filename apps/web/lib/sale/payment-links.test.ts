import { describe, expect, it } from "vitest";
import { paymentLinks } from "./payment-links";

const ALL = { paypalUsername: "jay", paypalEmail: "jay+cards@example.com", venmoUsername: "jay-v", cashAppUsername: "jaycash" };

describe("paymentLinks", () => {
  it("writes every link exactly as the sale page always has, for a whole-dollar total", () => {
    expect(paymentLinks(ALL, 8).map((l) => [l.method, l.label, l.href])).toEqual([
      ["paypal_ff", "PayPal (F&F)", "https://paypal.me/jay/8.00"],
      [
        "paypal_gs",
        "PayPal (G&S)",
        "https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=jay%2Bcards%40example.com&amount=8.00&item_name=Card+Show+Purchase&no_shipping=1",
      ],
      ["venmo", "Venmo", "https://venmo.com/jay-v?txn=pay&amount=8&note=Card+purchase"],
      ["cashapp", "Cash App", "https://cash.app/$jaycash/8"],
    ]);
  });

  it("writes PayPal with two decimals and Venmo and Cash App as the bare number when there are cents", () => {
    const links = paymentLinks(ALL, 8.5);
    expect(links.find((l) => l.method === "paypal_ff")!.href).toBe("https://paypal.me/jay/8.50");
    expect(links.find((l) => l.method === "paypal_gs")!.href).toContain("&amount=8.50&");
    expect(links.find((l) => l.method === "venmo")!.href).toBe("https://venmo.com/jay-v?txn=pay&amount=8.5&note=Card+purchase");
    expect(links.find((l) => l.method === "cashapp")!.href).toBe("https://cash.app/$jaycash/8.5");
  });

  it("keeps a cent-precise total as written (7.99)", () => {
    expect(paymentLinks({ venmoUsername: "v" }, 799 / 100)[0].href).toBe("https://venmo.com/v?txn=pay&amount=7.99&note=Card+purchase");
  });

  it("lists only the handles the seller saved, and nothing when there are none", () => {
    expect(paymentLinks({ venmoUsername: "v", cashAppUsername: null }, 3).map((l) => l.method)).toEqual(["venmo"]);
    expect(paymentLinks({}, 3)).toEqual([]);
  });
});
