import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import EditContainerDialog, { type SettingsSay } from "./EditContainerDialog";
import type { Container, ContainerPatch } from "../data/types";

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

type Save = (patch: ContainerPatch) => Promise<string | null>;

function draw(
  container: Container,
  { settings = false, onClose = vi.fn(), onSave = vi.fn<Save>(async () => null) }: { settings?: boolean; onClose?: () => void; onSave?: Save } = {},
) {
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

  const NAME_REFUSAL = "That name is too long. Keep it under 60 characters.";
  const DESCRIPTION_REFUSAL = "That description is too long. Keep it under 280 characters.";

  it("a refused name keeps the dialog open and says why in the error line, with focus on Done", async () => {
    const onSave = vi.fn(async () => NAME_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    const name = screen.getByLabelText("Box name");
    fireEvent.change(name, { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const line = await screen.findByText(NAME_REFUSAL);
    expect(line.getAttribute("role")).toBe("alert");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Show box settings" })).toBeTruthy();
    const done = screen.getByRole("button", { name: "Done" });
    await waitFor(() => expect(document.activeElement).toBe(done));
    expect(done.getAttribute("aria-describedby")).toBe(line.id);
    // The server's words are never read to route them: the field carries no error of its own.
    expect(name.getAttribute("aria-invalid")).toBeNull();
  });

  it("a refused description is said the same way: the error line, focus on Done", async () => {
    const onSave = vi.fn(async () => DESCRIPTION_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const line = await screen.findByText(DESCRIPTION_REFUSAL);
    expect(line.getAttribute("role")).toBe("alert");
    expect(onClose).not.toHaveBeenCalled();
    const done = screen.getByRole("button", { name: "Done" });
    await waitFor(() => expect(document.activeElement).toBe(done));
    expect(done.getAttribute("aria-describedby")).toBe(line.id);
    expect(screen.getByLabelText("Box name").getAttribute("aria-invalid")).toBeNull();
  });

  it("the Box name field stops typing at 60 characters, so the too-long refusal can't be typed; a binder's is untouched", () => {
    draw(BOX, { settings: true });
    expect(screen.getByLabelText("Box name").getAttribute("maxlength")).toBe("60");
    // No counter: nothing says how many characters are left.
    expect(screen.queryByText(/\b60\b/)).toBeNull();
    cleanup();
    draw(BINDER);
    expect(screen.getByLabelText("Binder name").getAttribute("maxlength")).toBeNull();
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

  it("Escape with a blank name restores the saved name and closes, with no write", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: " " } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a click outside with a blank name does the same", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "" } });
    fireEvent.mouseDown(screen.getByRole("dialog", { name: "Show box settings" }).parentElement!);
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape with a blank name and a changed description saves only the description", async () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "  " } });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ description: "Dupes" });
    // The caller closes a save.
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape with a name the server refuses and a changed description saves only the description, then closes", async () => {
    const onSave = vi
      .fn<(patch: { name?: string; description?: string }) => Promise<string | null>>()
      .mockResolvedValueOnce(NAME_REFUSAL)
      .mockResolvedValueOnce(null);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "x".repeat(61) } });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls.map(([patch]) => patch)).toEqual([{ name: "x".repeat(61), description: "Dupes" }, { description: "Dupes" }]);
    expect(screen.queryByText(NAME_REFUSAL)).toBeNull();
  });

  it("Escape with a name the server refuses and nothing else changed drops the name and closes", async () => {
    const onSave = vi.fn(async () => NAME_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "x".repeat(61) } });
    fireEvent.mouseDown(screen.getByRole("dialog", { name: "Show box settings" }).parentElement!);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("Escape after Done refused the name tries it again, and a second refusal drops it and closes", async () => {
    const onSave = vi.fn(async () => NAME_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText(NAME_REFUSAL);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("Escape with a refused name and a refused description stays open and says why in the error line", async () => {
    const onSave = vi
      .fn<(patch: { name?: string; description?: string }) => Promise<string | null>>()
      .mockResolvedValueOnce(NAME_REFUSAL)
      .mockResolvedValueOnce(DESCRIPTION_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "x".repeat(61) } });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    const line = await screen.findByText(DESCRIPTION_REFUSAL);
    expect(line.getAttribute("role")).toBe("alert");
    expect(onClose).not.toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it("Escape with a refusal that is not about the name stays open and says why", async () => {
    const onSave = vi.fn(async () => DESCRIPTION_REFUSAL);
    const { onClose } = draw(BOX, { settings: true, onSave });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Show box settings" }), { key: "Escape" });
    expect(await screen.findByText(DESCRIPTION_REFUSAL)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Done with a blank name still errors on the field, focuses it and keeps the dialog open (Enter is Done)", () => {
    const { onClose, onSave } = draw(BOX, { settings: true });
    const name = screen.getByLabelText("Box name");
    fireEvent.change(name, { target: { value: " " } });
    fireEvent.submit(name.closest("form")!);
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const error = screen.getByText("Give the box a name.");
    expect((name.getAttribute("aria-describedby") ?? "").split(" ")).toContain(error.id);
  });

  it("editing the name or the description after a refusal clears the error line and Done's description", async () => {
    draw(BOX, { settings: true, onSave: vi.fn(async () => NAME_REFUSAL) });
    const name = screen.getByLabelText("Box name");
    fireEvent.change(name, { target: { value: "Dime box" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText(NAME_REFUSAL);
    fireEvent.change(name, { target: { value: "Nickel box" } });
    expect(screen.queryByText(NAME_REFUSAL)).toBeNull();
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-describedby")).toBeNull();
    cleanup();
    draw(BOX, { settings: true, onSave: vi.fn(async () => DESCRIPTION_REFUSAL) });
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText(DESCRIPTION_REFUSAL);
    fireEvent.change(screen.getByLabelText("What's in it (optional)"), { target: { value: "Dupes!" } });
    expect(screen.queryByText(DESCRIPTION_REFUSAL)).toBeNull();
    expect(screen.getByRole("button", { name: "Done" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("keeps the saved name in its heading while a draft is typed", () => {
    draw(BOX, { settings: true });
    fireEvent.change(screen.getByLabelText("Box name"), { target: { value: "Dime box" } });
    expect(screen.getByRole("dialog", { name: "Show box settings" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Dime box settings" })).toBeNull();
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

  it("the delete confirm says the share link stops working only when the box is Public", () => {
    draw({ ...BOX, isPublic: true }, { settings: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete this box" }));
    expect(screen.getByText(/You can't undo this\. Its share link stops working\./)).toBeTruthy();
    cleanup();
    draw({ ...BOX, isPublic: false }, { settings: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete this box" }));
    expect(screen.getByText(/You can't undo this\./).textContent).not.toContain("share link");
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
