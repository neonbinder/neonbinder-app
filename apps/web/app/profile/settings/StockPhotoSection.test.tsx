/**
 * NEO-976 — Settings → Stock photos: the switch shows the stored answer, saves
 * a flip, and says that photos already used stay only as sharing is turned off.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StockPhotoSection, {
  STOCK_PHOTO_NOT_SAVED,
  STOCK_PHOTO_OFF_SAVED,
  STOCK_PHOTO_ON_SAVED,
  STOCK_PHOTO_SHARE_LABEL,
} from "./StockPhotoSection";
import { expectAccessibleInBothModes } from "@/lib/testing/axe";

const server = vi.hoisted(() => ({
  consent: "unasked" as "unasked" | "yes" | "no" | null | undefined,
  save: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({ api: { stockPhotoConsent: { get: "get", set: "set" } } }));
vi.mock("convex/react", () => ({
  useQuery: () => server.consent,
  useMutation: () => Object.assign(server.save, { withOptimisticUpdate: () => server.save }),
}));

const toggle = () => screen.getByRole<HTMLInputElement>("checkbox", { name: STOCK_PHOTO_SHARE_LABEL });
const press = () =>
  act(async () => {
    fireEvent.click(toggle());
  });
const said = () => screen.getByRole("status").textContent;

beforeEach(() => {
  server.consent = "unasked";
  server.save.mockReset().mockResolvedValue(null);
});
afterEach(cleanup);

describe("Settings → Stock photos", () => {
  it.each([
    ["unasked", false],
    ["no", false],
    ["yes", true],
  ] as const)("shows the stored answer (%s), with nothing said about photos staying", (consent, checked) => {
    server.consent = consent;
    render(<StockPhotoSection />);
    expect(screen.getByRole("heading", { level: 2, name: "Stock photos" })).toBeTruthy();
    expect(toggle().checked).toBe(checked);
    expect(said()).toBe("");
    expect(screen.queryByText(/stay/)).toBeNull();
  });

  it("says it is loading until the answer is in, and draws no switch signed out", () => {
    server.consent = undefined;
    const { unmount } = render(<StockPhotoSection />);
    expect(screen.getByText("Loading your choice…")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    unmount();
    server.consent = null;
    render(<StockPhotoSection />);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("turns sharing on", async () => {
    render(<StockPhotoSection />);
    await press();
    expect(server.save).toHaveBeenCalledWith({ allowed: true });
    expect(said()).toBe(STOCK_PHOTO_ON_SAVED);
  });

  it("says photos already used stay when sharing is turned off", async () => {
    server.consent = "yes";
    render(<StockPhotoSection />);
    await press();
    expect(server.save).toHaveBeenCalledWith({ allowed: false });
    expect(said()).toBe(STOCK_PHOTO_OFF_SAVED);
  });

  it("says a flip that didn't save", async () => {
    server.save.mockRejectedValueOnce(new Error("no"));
    render(<StockPhotoSection />);
    await press();
    expect(screen.getByRole("alert").textContent).toBe(STOCK_PHOTO_NOT_SAVED);
  });

  it("passes the accessibility checks in both modes", async () => {
    server.consent = "yes";
    const view = render(<StockPhotoSection />);
    await expectAccessibleInBothModes(view.container, { label: "settings, stock photos" });
  });
});
