import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import EditContainerDialog, { type SettingsSay } from "./EditContainerDialog";
import type { Container } from "../data/types";

/**
 * NEO-804 — a box opens here as its settings, and the whole dialog saves as you
 * go (Jason, 2026-12-13): the toggles save as they flip, a changed name or
 * description is saved when the dialog closes (Done, Escape, the scrim), and
 * there is no Save. A binder's rename form keeps "Cancel" and "Save". What a
 * toggle says reaches the dialog's own live regions, because the page's status
 * line is inert behind a modal.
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
  it("has one dismiss button, Done, and no Save, Cancel or Close; a binder's form keeps Cancel and Save", () => {
    draw(BOX, { settings: true });
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    for (const name of ["Save", "Cancel", "Close"]) expect(screen.queryByRole("button", { name })).toBeNull();
    cleanup();
    draw(BINDER);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("Done saves a changed name, then the caller closes", async () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "  Dime box " } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ name: "Dime box" });
    // The caller closes on a save; the dialog does not close itself as well.
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape saves a changed description", async () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes for Saturday" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ description: "Dupes for Saturday" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a click on the scrim saves a changed name too", async () => {
    const { onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    fireEvent.mouseDown(screen.getByRole("dialog", { name: "Show box settings" }).parentElement!);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: "Dime box" }));
  });

  it("an unchanged name and description close with no write, by Done, Escape or the scrim", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    const dialog = screen.getByRole("dialog", { name: "Show box settings" });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent.mouseDown(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("a refused save keeps the dialog open and says why in its error line", async () => {
    const refusal = "That name is too long. Keep it under 60 characters.";
    const onSave = vi.fn(async () => refusal);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const line = await screen.findByText(refusal);
    expect(line.getAttribute("role")).toBe("alert");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Show box settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-describedby")).toBe(line.id);
  });

  it("an empty name is not saved: the dialog stays open and asks for one", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("Give the box a name.")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Enter in the name field saves and closes the same way Done does; a second Enter while it is out does nothing", async () => {
    let finish: (v: string | null) => void = () => {};
    const onSave = vi.fn(() => new Promise<string | null>((r) => (finish = r)));
    draw(BOX, { settings: true, onSave });
    // Done is the form's submit button, which is what makes Enter in a field submit.
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("type")).toBe("submit");
    const name = screen.getByLabelText("Box name");
    fireEvent.change(name, { target: { value: "Dime box" } });
    fireEvent.submit(name.closest("form")!);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: "Dime box" }));
    fireEvent.submit(name.closest("form")!);
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
  });

  it("Escape with a blank name stays open, focuses the name and ties the error to it", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    const name = screen.getByLabelText("Box name");
    fireEvent.change(name, { target: { value: " " } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const error = screen.getByText("Give the box a name.");
    expect((name.getAttribute("aria-describedby") ?? "").split(" ")).toContain(error.id);
  });

  it("a refused save from the scrim parks focus on Done, whose description is the error", async () => {
    const refusal = "That name is too long. Keep it under 60 characters.";
    const onSave = vi.fn(async () => refusal);
    draw(BOX, { settings: true, onSave });
    const name = screen.getByLabelText("Box name");
    act(() => name.focus());
    fireEvent.change(name, { target: { value: "Dime box" } });
    fireEvent.mouseDown(screen.getByRole("dialog", { name: "Show box settings" }).parentElement!);
    const line = await screen.findByText(refusal);
    const done = screen.getByRole("button", { name: "Done" });
    await waitFor(() => expect(document.activeElement).toBe(done));
    expect(done.getAttribute("aria-describedby")).toBe(line.id);
  });

  it("editing after a refusal clears the alert and Done's description", async () => {
    const refusal = "That name is too long. Keep it under 60 characters.";
    draw(BOX, { settings: true, onSave: vi.fn(async () => refusal) });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText(refusal);
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    expect(screen.queryByText(refusal)).toBeNull();
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("a binder's Escape closes without saving a rename; its Save still saves", async () => {
    const { onClose, onSave } = draw(BINDER);
    fireEvent.change(screen.getByLabelText("Binder name"), { target: { value: "Slabs" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ name: "Slabs" }));
  });

  it("leaves out the share-link line in a box's settings, and keeps it on a binder's form", () => {
    const line = /Renaming keeps its share link/;
    draw({ ...BOX, slug: "show-box" }, { settings: true });
    expect(screen.queryByText(line)).toBeNull();
    cleanup();
    draw({ ...BINDER, slug: "slab-case" });
    expect(screen.getByText(line)).toBeTruthy();
  });

  it("keeps Done on a system box, which has no name to edit, and it just closes", () => {
    const { onClose, onSave } = draw({ ...BOX, system: "unsorted" as const }, { settings: true });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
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
