import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { qrModuleCount } from "@/components/modules/QrCode/qr-code-svg";
import QrCodePage from "./page";

/**
 * NEO-810 — the order sticker moved to error correction Q; the in-person sale
 * QR on /print/qr did not. It is drawn at level H (QrCodeSvg's default, which
 * the page leaves alone) so the amount in its centre never costs a scan. This
 * renders the page itself, generates a code the way a seller does, and counts
 * the modules the SVG draws.
 */
vi.mock("convex/react", () => ({ useQuery: () => ({ username: "cardshop" }) }));

/** The sale link the page makes for "cardshop" at $12.50: 45 modules a side at H (margin included), 41 at Q. */
const SALE_URL = "https://neonbinder.io/u/cardshop/sale?amt=12.50";

afterEach(cleanup);

describe("/print/qr's sale QR", () => {
  it("stays at error correction H: 45 modules for the test link, not Q's 41", () => {
    expect(qrModuleCount({ data: SALE_URL, errorCorrectionLevel: "H" })).toBe(45);
    expect(qrModuleCount({ data: SALE_URL, errorCorrectionLevel: "Q" })).toBe(41);

    const { container } = render(
      <Theme>
        <QrCodePage />
      </Theme>,
    );
    fireEvent.change(screen.getByLabelText("Sale Amount"), { target: { value: "12.50" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate QR Code" }));
    expect(screen.getByText(SALE_URL)).toBeTruthy();

    // Modules drawn = the viewBox side over one module; the top-left binder finder's body is a square
    // #00D558 rect 7 modules a side (its rings are not square).
    const markup = container.innerHTML;
    // The page's icons are SVGs too: the code is the one with the binder finders in it.
    const svg = [...markup.matchAll(/<svg\b[^>]*viewBox="0 0 (\d+) \1"[^>]*>[\s\S]*?<\/svg>/g)].find((m) => m[0].includes('fill="#00D558"'));
    expect(svg, "the page draws the sale QR as an SVG").toBeDefined();
    const side = Number(svg![1]);
    const bodies = [...svg![0].matchAll(/<rect\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => tag.includes('fill="#00D558"'))
      .map((tag) => ({ w: Number(/\swidth="([^"]*)"/.exec(tag)?.[1]), h: Number(/\sheight="([^"]*)"/.exec(tag)?.[1]) }))
      .filter((r) => r.w === r.h);
    expect(bodies).toHaveLength(3);
    const modules = side / (bodies[0].w / 7);
    expect(modules).toBeCloseTo(45, 9);
  });
});
