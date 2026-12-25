import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { TakeDownDeclined } from "@/lib/marketplace/take-down";
import LivePhotoPairField, { type PhotoPairTarget } from "./LivePhotoPairField";

/** NEO-973 — a no at the take-down warning leaves the photo box as it was. */
afterEach(cleanup);

describe("LivePhotoPairField and the take-down warning", () => {
  it("a declined Remove says nothing and the photo stays", async () => {
    const remove = vi.fn(async () => {
      throw new TakeDownDeclined();
    });
    render(
      <Theme>
        <LivePhotoPairField
          boxId="copy1"
          line="Raw, Mint"
          photos={{ front: { imageUrl: "blob:full", thumbUrl: "blob:thumb" } }}
          accept="image/jpeg"
          onOpen={() => {}}
          target={{ put: vi.fn(), remove, swap: vi.fn() } as PhotoPairTarget}
        />
      </Theme>,
    );
    const box = screen.getByRole("region", { name: /^Photos of / });
    const button = within(box).getByRole("button", { name: "Remove front" });
    button.focus();
    await act(async () => {
      fireEvent.click(button);
    });
    expect(remove).toHaveBeenCalledWith("front");
    expect(within(box).getByRole("status").textContent).toBe("");
    expect(within(box).getByRole("alert").textContent).toBe("");
    // Nothing parked the keyboard elsewhere: it is where the press was.
    expect(document.activeElement).toBe(within(box).getByRole("button", { name: "Remove front" }));
  });
});
