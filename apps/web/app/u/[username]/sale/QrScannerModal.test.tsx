/**
 * NEO-831 — the scanner says so when the camera can't start (no camera, or no permission), in the
 * status line a screen reader already hears, and Cancel still closes it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const camera = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("qr-scanner", () => ({
  default: class {
    start = camera.start;
    stop() {}
    destroy() {}
  },
}));

import QrScannerModal, { NO_CAMERA } from "./QrScannerModal";

afterEach(() => {
  cleanup();
  camera.start.mockReset();
});

describe("QrScannerModal", () => {
  it("says the camera didn't start, in the status line, and Cancel still closes it", async () => {
    camera.start.mockRejectedValue(new Error("NotAllowedError"));
    const onClose = vi.fn();
    render(<QrScannerModal isOpen onClose={onClose} onScan={() => {}} />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(NO_CAMERA));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says nothing while the camera is on", async () => {
    camera.start.mockResolvedValue(undefined);
    render(<QrScannerModal isOpen onClose={() => {}} onScan={() => {}} />);
    await waitFor(() => expect(camera.start).toHaveBeenCalled());
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
