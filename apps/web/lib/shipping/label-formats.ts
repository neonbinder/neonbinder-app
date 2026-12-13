/**
 * NEO-118 — printable label geometry, as data.
 *
 * There is one format today. It is a constant rather than inline `6in`/`4in`
 * literals in the layout because the sizes that will follow (a PWE-sized
 * indicia label, say) differ only in these numbers — a new entry here plus a
 * picker, not a new layout component.
 *
 * Dimensions are inches because that is the unit CSS `@page size` and the label
 * markup both use, so nothing has to convert and no DPI is assumed anywhere.
 */

export interface LabelFormat {
  id: string;
  /** Shown in the UI. */
  label: string;
  widthIn: number;
  heightIn: number;
  /** Printer-safe inner margin. Thermal printers clip near the edge. */
  paddingIn: number;
}

/**
 * A 4×6 label laid out landscape: 6 inches across, 4 inches tall. This is how
 * a shipping label reads once it is on the package, and the size every label
 * layout (and EasyPost's postage PNG) is drawn at.
 *
 * It is not how the paper feeds. A Rollo / Zebra / DYMO 4XL roll runs 4in wide,
 * short edge first, so the printer's page is portrait 4in × 6in. print-html
 * hands the printer that portrait page and turns this layout onto it
 * (`printedPage` in lib/print/print-html.ts), because since Firefox 158 the
 * browser no longer does that turn for a landscape page.
 */
export const LABEL_4X6_LANDSCAPE: LabelFormat = {
  id: "4x6-landscape",
  label: '4" × 6" (landscape)',
  widthIn: 6,
  heightIn: 4,
  paddingIn: 0.25,
};

export const DEFAULT_LABEL_FORMAT = LABEL_4X6_LANDSCAPE;

/**
 * NEO-810 — a 1×1 inch thermal sticker: the order QR that goes inside the
 * envelope. Square, so print-html neither turns nor rotates it. The 0.05in
 * padding keeps the code off the edge a roll printer clips; check it in print
 * preview on the real roll.
 */
export const STICKER_1X1: LabelFormat = {
  id: "1x1-sticker",
  label: '1" × 1" (sticker)',
  widthIn: 1,
  heightIn: 1,
  paddingIn: 0.05,
};
