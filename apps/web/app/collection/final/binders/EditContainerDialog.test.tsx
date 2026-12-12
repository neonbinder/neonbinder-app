import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import EditContainerDialog, { type SettingsSay } from "./EditContainerDialog";
import type { Container } from "../data/types";

/**
 * NEO-804 — a box opens here as its settings. The toggles save on their own,
 * so the dismiss button is "Close" (a binder's rename form keeps "Cancel"),
 * and what a toggle says reaches the dialog's own live regions, because the
 * page's status line is inert behind a modal.
 */

const BOX: Container = { id: "box1", kind: "box", name: "Show box", count: null };
const BINDER: Container = { id: "b1", kind: "binder", name: "Slab case", count: null };

let say: SettingsSay = () => {};

function draw(container: Container, { settings = false, onClose = vi.fn(), onSave = vi.fn(async () => null) } = {}) {
  render(
    <Theme>
      <EditContainerDialog
        container={container}
        settings={
          settings
            ? (s) => {
                say = s;
                return <p>A toggle</p>;
              }
            : undefined
        }
        onSave={onSave}
        onDelete={async () => null}
        onClose={onClose}
      />
    </Theme>,
  );
  return { onClose, onSave };
}

afterEach(cleanup);

describe("a box's settings dialog", () => {
  it("dismisses with Close, which drops an unsaved rename; a binder's form keeps Cancel", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    cleanup();
    draw(BINDER);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("keeps Done on a system box, which has no name to edit", () => {
    draw({ ...BOX, system: "unsorted" as const }, { settings: true });
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("has an always-mounted status region and alert, and speaks into them", async () => {
    draw(BOX, { settings: true });
    const dialog = screen.getByRole("dialog", { name: "Show box settings" });
    const status = within(dialog).getByRole("status");
    // The visible save/delete error line is an alert too; the toggles' own is the hidden one.
    const alert = within(dialog)
      .getAllByRole("alert")
      .find((el) => el.classList.contains("sr-only"))!;
    expect(status.textContent).toBe("");
    expect(alert.textContent).toBe("");
    act(() => say("Show box is sorted by set."));
    // The same nodes: a region inserted with words says nothing.
    expect(within(dialog).getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Show box is sorted by set.");
    expect(alert.textContent).toBe("");
    act(() => say("Only a box can be listed.", true));
    expect(alert.isConnected).toBe(true);
    expect(alert.textContent).toBe("Only a box can be listed.");
    expect(status.textContent).toBe("");
  });

  it("a binder's rename form has no settings regions", () => {
    draw(BINDER);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
