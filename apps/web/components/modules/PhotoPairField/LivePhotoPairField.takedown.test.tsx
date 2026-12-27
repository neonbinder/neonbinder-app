import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { TakeDownDeclined } from "@/lib/marketplace/take-down";
import LivePhotoPairField, { type PhotoPairTarget } from "./LivePhotoPairField";

/**
 * NEO-973 — a no at the take-down warning. Words put back into a live region
 * are announced again, so only a status with an Undo to describe comes back.
 */
afterEach(cleanup);

const declined = () => Promise.reject(new TakeDownDeclined());

function renderBox(remove: PhotoPairTarget["remove"], swap: PhotoPairTarget["swap"] = vi.fn()) {
  render(
    <Theme>
      <LivePhotoPairField
        boxId="copy1"
        line="Raw, Mint"
        photos={{ front: { imageUrl: "blob:full", thumbUrl: "blob:thumb" } }}
        accept="image/jpeg"
        onOpen={() => {}}
        target={{ put: vi.fn(), remove, swap } as PhotoPairTarget}
      />
    </Theme>,
  );
  const box = () => within(screen.getByRole("region", { name: /^Photos of / }));
  return {
    box,
    status: () => box().getByRole("status").textContent,
    alert: () => box().getByRole("alert").textContent,
    press: (name: string) =>
      act(async () => {
        fireEvent.click(box().getByRole("button", { name }));
      }),
  };
}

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

  it("does not say the last write's words again when they have no Undo", async () => {
    const { status, press } = renderBox(vi.fn().mockResolvedValueOnce(undefined).mockImplementation(declined));
    await press("Remove front");
    expect(status()).toBe("Front photo removed.");
    await press("Remove front");
    expect(status()).toBe("");
  });

  it("does not raise the last write's error again", async () => {
    const { status, alert, press } = renderBox(
      vi.fn().mockRejectedValueOnce(new Error("nope")).mockImplementation(declined),
    );
    await press("Remove front");
    expect(alert()).not.toBe("");
    await press("Remove front");
    expect(alert()).toBe("");
    expect(status()).toBe("");
  });

  it("keeps an Undo that was on offer, with the words that say what it undoes", async () => {
    const undo = vi.fn(declined);
    const { box, status, press } = renderBox(vi.fn(async () => undo));
    await press("Remove front");
    expect(status()).toBe("Front photo removed.");
    const undoButton = () => box().getByRole("button", { name: /^Undo/ });
    await act(async () => {
      fireEvent.click(undoButton());
    });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(status()).toBe("Front photo removed.");
    expect(undoButton()).toBeTruthy();
  });
});
