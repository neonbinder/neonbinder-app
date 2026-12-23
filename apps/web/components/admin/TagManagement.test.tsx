/**
 * NEO-743 / NEO-915 — `/catalog/tags`, the card-tag vocabulary screen.
 *
 * What is asserted is what is invisible when it breaks:
 *
 *  1. **The row says what a tag does in words** ("LL · League Leaders", "Left
 *     out of listings"), not only in the pill's edge.
 *  2. **One Save writes both fields, and nothing is written before it.** Enter
 *     saves, Escape discards. Clearing both and saving leaves the tag out of
 *     listings (so there is no Drop button).
 *  3. **The chip is free text.** Enter, Tab and leaving the field keep what was
 *     typed and never swap in a suggestion the admin did not pick; duplicates
 *     are allowed, and the suggestions show which tags already use a chip.
 *  4. **A refusal shows under the field it is about**, with the text kept.
 *  5. **Edits send no `cardId`**: no stored title is rewritten from this page.
 *  6. **Forget asks first**, in the house dialog.
 *  7. **Focus always lands on a control that still exists.**
 *  8. **Every control carries a distinct name and no DOM id.**
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    attributeTags: {
      list: "attributeTags.list",
      save: "attributeTags.save",
      forget: "attributeTags.forget",
      add: "attributeTags.add",
    },
  },
}));

type Row = {
  token: string;
  meaning: { chip?: string; name?: string };
  lastUpdated: number;
};

let tagRows: Row[] | undefined = [];
const mockSave = vi.fn();
const mockForget = vi.fn();
const mockAdd = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "attributeTags.list" ? tagRows : undefined),
  useMutation: (ref: string) => {
    if (ref === "attributeTags.save") return mockSave;
    if (ref === "attributeTags.forget") return mockForget;
    if (ref === "attributeTags.add") return mockAdd;
    return vi.fn();
  },
}));

import TagManagement from "./TagManagement";

const CHROME: Row = { token: "CHROME", meaning: { name: "Chrome finish" }, lastUpdated: 1 };
const SPX: Row = { token: "SPX", meaning: {}, lastUpdated: 2 };
const ZZ: Row = { token: "ZZ", meaning: { chip: "ZED", name: "Zed" }, lastUpdated: 3 };
const HC: Row = { token: "HC", meaning: { chip: "CO", name: "Coach" }, lastUpdated: 4 };
const PC: Row = { token: "PC", meaning: { chip: "co" }, lastUpdated: 5 };

const rowOf = (token: string) => {
  const item = screen
    .getAllByRole("listitem")
    .find((li) => within(li).queryByText(token, { exact: true }) !== null);
  if (!item) throw new Error(`no row for ${token}`);
  return item;
};

const edit = (token: string) => fireEvent.click(screen.getByRole("button", { name: `Edit tag ${token}` }));
const chipField = (token: string) => screen.getByRole("combobox", { name: `Chip for tag ${token}` }) as HTMLInputElement;
const nameField = (token: string) => screen.getByRole("textbox", { name: `Name for tag ${token}` }) as HTMLInputElement;
const typeChip = (token: string, value: string) => fireEvent.change(chipField(token), { target: { value } });
const typeName = (token: string, value: string) => fireEvent.change(nameField(token), { target: { value } });
const saveButton = (token: string) => screen.getByRole("button", { name: `Save tag ${token}` });
const status = () => screen.getByRole("status", { hidden: true }).textContent;
const shownAlerts = () => screen.getAllByRole("alert").filter((el) => el.textContent);

beforeEach(() => {
  tagRows = [CHROME, SPX, ZZ];
  mockSave.mockReset().mockResolvedValue({ token: "X", openCardRetitled: false, scheduled: false });
  mockForget.mockReset().mockResolvedValue({ removed: true });
  mockAdd.mockReset().mockImplementation(async ({ token }: { token: string }) => ({ token: token.trim().toUpperCase() }));
});

describe("TagManagement list", () => {
  it("says what each tag does, in words", () => {
    tagRows = [CHROME, SPX, ZZ, HC, PC];
    render(<TagManagement />);
    expect(within(rowOf("HC")).getByText("CO · Coach")).toBeTruthy();
    expect(within(rowOf("ZZ")).getByText("ZED · Zed")).toBeTruthy();
    expect(within(rowOf("CHROME")).getByText("No chip · Chrome finish")).toBeTruthy();
    expect(within(rowOf("PC")).getByText("co · No name")).toBeTruthy();
    expect(within(rowOf("SPX")).getByText("Dropped from listings")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Tags" })).toBeTruthy();
  });

  it("offers Edit and Forget on every tag, and no Drop, Rename or Match chip", () => {
    tagRows = [CHROME, SPX];
    render(<TagManagement />);
    for (const token of ["CHROME", "SPX"]) {
      const row = within(rowOf(token));
      expect(row.getByRole("button", { name: `Edit tag ${token}` })).toBeTruthy();
      expect(row.getByRole("button", { name: `Forget tag ${token}` })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /^Drop|^Rename|^Match chip|^Add name/ })).toBeNull();
  });

  it("carries no DOM id on a control and a distinct name on each", () => {
    render(<TagManagement />);
    const buttons = screen.getAllByRole("button");
    for (const b of buttons) expect(b.getAttribute("id")).toBeNull();
    const names = buttons.map((b) => b.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
  });

  it("says nothing is here yet, in one line, when the table is empty", () => {
    tagRows = [];
    render(<TagManagement />);
    expect(
      screen.getByText("No tags yet. Add one here, or name or drop one in Tidy Up and it lands here."),
    ).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    // The Add tag field is still there: an empty list is where it is needed most.
    expect(screen.getByRole("textbox", { name: "Tag to add" })).toBeTruthy();
  });

  it("says it is loading while the list is on its way", () => {
    tagRows = undefined;
    render(<TagManagement />);
    expect(screen.getByText("Loading tags…")).toBeTruthy();
    expect(screen.queryByText(/No tags yet/)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Tag to add" })).toBeNull();
  });
});

describe("TagManagement edit", () => {
  it("opens Chip and Name on the tag's own values, with focus and the text selected in Chip", () => {
    tagRows = [HC];
    render(<TagManagement />);
    edit("HC");
    expect(chipField("HC").value).toBe("CO");
    expect(nameField("HC").value).toBe("Coach");
    expect(document.activeElement).toBe(chipField("HC"));
    expect(chipField("HC").selectionStart).toBe(0);
    expect(chipField("HC").selectionEnd).toBe(2);
    // Opening on the chip's own text raises no list (nothing else uses it).
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit tag HC" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Forget tag HC" })).toBeNull();
    // Both fields are named by a visible caption too.
    expect(screen.getByText("Chip")).toBeTruthy();
    expect(screen.getByText("Name")).toBeTruthy();
  });

  it("writes nothing until Save, then sends both fields with no card id", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", " CH ");
    typeName("CHROME", "  Chromium shine.  ");
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.click(saveButton("CHROME"));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));
    expect(mockSave).toHaveBeenCalledWith({ token: "CHROME", chip: "CH", name: "Chromium shine" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag CHROME" })));
    expect(status()).toBe("Saved CHROME.");
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
  });

  it("Enter in the Name field saves, and so does Enter in the Chip field", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CH");
    fireEvent.keyDown(nameField("CHROME"), { key: "Enter" });
    await waitFor(() => expect(mockSave).toHaveBeenCalledWith({ token: "CHROME", chip: "CH", name: "Chrome finish" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    edit("SPX");
    typeChip("SPX", "SX");
    fireEvent.keyDown(chipField("SPX"), { key: "Enter" });
    await waitFor(() => expect(mockSave).toHaveBeenLastCalledWith({ token: "SPX", chip: "SX" }));
  });

  it("sends only the field that has text: a name alone, a chip alone", async () => {
    render(<TagManagement />);
    edit("SPX");
    typeName("SPX", "Spectrum");
    fireEvent.click(saveButton("SPX"));
    await waitFor(() => expect(mockSave).toHaveBeenLastCalledWith({ token: "SPX", name: "Spectrum" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    edit("CHROME");
    typeName("CHROME", "");
    typeChip("CHROME", "CH");
    fireEvent.click(saveButton("CHROME"));
    await waitFor(() => expect(mockSave).toHaveBeenLastCalledWith({ token: "CHROME", chip: "CH" }));
  });

  it("clearing both and saving leaves the tag out of listings, and says so", async () => {
    tagRows = [HC];
    render(<TagManagement />);
    edit("HC");
    typeChip("HC", "");
    typeName("HC", "");
    fireEvent.click(saveButton("HC"));
    await waitFor(() => expect(mockSave).toHaveBeenCalledExactlyOnceWith({ token: "HC" }));
    await waitFor(() => expect(status()).toBe("HC is now dropped from listings."));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag HC" })));
  });

  it("puts everything back on Escape and sends nothing; Discard does the same", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CH");
    typeName("CHROME", "Something else");
    fireEvent.keyDown(nameField("CHROME"), { key: "Escape" });
    expect(mockSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(within(rowOf("CHROME")).getByText("No chip · Chrome finish")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag CHROME" }));

    edit("CHROME");
    // Reopened on the saved values, not the discarded draft.
    expect(chipField("CHROME").value).toBe("");
    expect(nameField("CHROME").value).toBe("Chrome finish");
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to tag CHROME" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag CHROME" }));
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("sends nothing when neither field changed", () => {
    tagRows = [HC];
    render(<TagManagement />);
    edit("HC");
    fireEvent.click(saveButton("HC"));
    expect(mockSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag HC" }));
  });

  it("reads the buttons as disabled (aria-disabled, still focusable) while a write is in flight, and ignores them", async () => {
    let finish: (v: unknown) => void = () => {};
    mockSave.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CH");
    fireEvent.click(saveButton("CHROME"));
    const busy = await screen.findByRole("button", { name: "Save tag CHROME" });
    expect(busy.textContent).toBe("Saving…");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    const discard = screen.getByRole("button", { name: "Discard changes to tag CHROME" });
    expect(discard.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    fireEvent.click(discard);
    fireEvent.keyDown(nameField("CHROME"), { key: "Escape" });
    fireEvent.keyDown(nameField("CHROME"), { key: "Enter" });
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("combobox", { name: "Chip for tag CHROME" })).toBeTruthy();
    // Typing holds still while the write is out.
    typeChip("CHROME", "XX");
    expect(chipField("CHROME").value).toBe("CH");
    await act(async () => finish({}));
  });

  it("announces each outcome once, and empties the live region first so a repeat is heard again", async () => {
    render(<TagManagement />);
    for (let i = 0; i < 2; i += 1) {
      edit("CHROME");
      typeChip("CHROME", i === 0 ? "CH" : "CHR");
      fireEvent.click(saveButton("CHROME"));
      await waitFor(() => expect(status()).toBe("Saved CHROME."));
      await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    }
    expect(screen.getAllByRole("status", { hidden: true }).filter((el) => el.textContent)).toHaveLength(1);
  });
});

describe("TagManagement chip field (free text)", () => {
  beforeEach(() => {
    tagRows = [CHROME, HC, PC, ZZ];
  });

  it("suggests the chips in use with the tags that use them, ignoring case and leaving out the tag itself", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "c");
    const list = screen.getByRole("listbox");
    const options = within(list).getAllByRole("option");
    // CO (HC and PC, "co" and "CO" are one chip): one row, not two. ZED does not start with c.
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain("CO");
    expect(options[0].textContent).toContain("Used by HC, PC");
    // Not shown for a typed chip nobody else uses.
    typeChip("CHROME", "q");
    expect(screen.queryByRole("listbox")).toBeNull();
    // And never the edited tag's own chip.
    cleanupEdit();
    edit("HC");
    typeChip("HC", "co");
    expect(within(screen.getByRole("listbox")).getByText("Used by PC")).toBeTruthy();
  });

  const cleanupEdit = () =>
    fireEvent.click(screen.getByRole("button", { name: /^Discard changes to tag / }));

  it("Enter keeps what was typed, even with a suggestion showing, and saves it", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "C");
    expect(screen.getByRole("listbox")).toBeTruthy();
    // Nothing is highlighted: Enter has nothing to take.
    expect(chipField("CHROME").getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(chipField("CHROME"), { key: "Enter" });
    await waitFor(() => expect(mockSave).toHaveBeenCalledExactlyOnceWith({ token: "CHROME", chip: "C", name: "Chrome finish" }));
  });

  it("an arrow key and then Enter takes the suggestion, and a second Enter saves it", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "C");
    fireEvent.keyDown(chipField("CHROME"), { key: "ArrowDown" });
    fireEvent.keyDown(chipField("CHROME"), { key: "Enter" });
    expect(chipField("CHROME").value).toBe("CO");
    expect(mockSave).not.toHaveBeenCalled();
    fireEvent.keyDown(chipField("CHROME"), { key: "Enter" });
    await waitFor(() => expect(mockSave).toHaveBeenCalledExactlyOnceWith({ token: "CHROME", chip: "CO", name: "Chrome finish" }));
  });

  it("a click on a suggestion takes it", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "C");
    fireEvent.mouseDown(screen.getByRole("option"));
    expect(chipField("CHROME").value).toBe("CO");
  });

  it("Tab and leaving the field keep the typed text", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "C");
    fireEvent.keyDown(chipField("CHROME"), { key: "Tab" });
    fireEvent.blur(chipField("CHROME"));
    expect(chipField("CHROME").value).toBe("C");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("takes a chip another tag already uses (duplicates are allowed)", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CO");
    fireEvent.click(saveButton("CHROME"));
    await waitFor(() => expect(mockSave).toHaveBeenCalledWith({ token: "CHROME", chip: "CO", name: "Chrome finish" }));
  });

  it("Escape shuts an open list first, then discards", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "C");
    fireEvent.keyDown(chipField("CHROME"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(chipField("CHROME").value).toBe("C");
    fireEvent.keyDown(chipField("CHROME"), { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(mockSave).not.toHaveBeenCalled();
  });
});

describe("TagManagement refusals", () => {
  it("refuses a built-in's text under the Chip field, sends nothing, keeps the text and focuses the field", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "SP");
    fireEvent.click(saveButton("CHROME"));
    const alert = await waitFor(() => {
      const hit = shownAlerts();
      if (hit.length === 0) throw new Error("no refusal");
      return hit[0];
    });
    expect(alert.textContent).toBe("NeonBinder already uses SP for its own chip. Pick different letters.");
    expect(mockSave).not.toHaveBeenCalled();
    const field = chipField("CHROME");
    expect(field.value).toBe("SP");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    // Directly under the Chip field, before the Name field.
    expect(alert.compareDocumentPosition(nameField("CHROME")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(shownAlerts()).toHaveLength(1);
    // Typing clears it.
    typeChip("CHROME", "SPX");
    expect(shownAlerts()).toHaveLength(0);
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("refuses a chip over four characters, in the server's own words", () => {
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CHROME");
    fireEvent.click(saveButton("CHROME"));
    expect(shownAlerts()[0].textContent).toBe("A chip is at most 4 characters.");
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("refuses a bad name under the Name field and focuses it", async () => {
    render(<TagManagement />);
    edit("CHROME");
    typeName("CHROME", "Chrome (finish)");
    fireEvent.keyDown(nameField("CHROME"), { key: "Enter" });
    const alert = shownAlerts()[0];
    expect(alert.textContent).toBe("A name can't hold brackets.");
    expect(nameField("CHROME").getAttribute("aria-describedby")).toBe(alert.id);
    expect(chipField("CHROME").getAttribute("aria-invalid")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(nameField("CHROME")));
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("shows the server's refusal under the field the admin changed, keeps the text and the row open", async () => {
    mockSave.mockRejectedValue(new ConvexError("There are already 500 tags. Forget one before adding another."));
    render(<TagManagement />);
    edit("CHROME");
    typeChip("CHROME", "CH");
    fireEvent.click(saveButton("CHROME"));
    await waitFor(() => expect(shownAlerts()).toHaveLength(1));
    expect(shownAlerts()[0].textContent).toBe("There are already 500 tags. Forget one before adding another.");
    expect(chipField("CHROME").value).toBe("CH");
    expect(chipField("CHROME").getAttribute("aria-describedby")).toBe(shownAlerts()[0].id);
    await waitFor(() => expect(document.activeElement).toBe(chipField("CHROME")));
    expect(status()).toBe("");
  });

  it("falls back to a plain line when the failure carries no message", async () => {
    mockSave.mockRejectedValue(new Error("Server Error"));
    render(<TagManagement />);
    edit("CHROME");
    typeName("CHROME", "Chrome finish 2");
    fireEvent.click(saveButton("CHROME"));
    await waitFor(() => expect(shownAlerts()).toHaveLength(1));
    expect(shownAlerts()[0].textContent).toBe("Couldn't save that tag. Try again.");
    await waitFor(() => expect(document.activeElement).toBe(nameField("CHROME")));
  });

  it("a count joins the Name field's description, with the error after it, and is no live region", () => {
    render(<TagManagement />);
    edit("CHROME");
    const input = nameField("CHROME");
    expect(input.getAttribute("aria-describedby")).toBeNull();
    typeName("CHROME", "x".repeat(29));
    expect(screen.queryByText(/ of 40$/)).toBeNull();
    typeName("CHROME", "x".repeat(33));
    const counter = screen.getByText("33 of 40");
    expect(counter.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(counter.id);
    typeName("CHROME", "x".repeat(41));
    expect(screen.getByText("41 of 40").className).toContain("text-neon-pink-text");
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = shownAlerts()[0];
    expect(input.getAttribute("aria-describedby")).toBe(`${screen.getByText("41 of 40").id} ${alert.id}`);
  });
});

describe("TagManagement forget", () => {
  it("asks first, and sends nothing until the confirm", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    const dialog = screen.getByRole("dialog", { name: "Forget CHROME?" });
    expect(dialog).toBeTruthy();
    expect(mockForget).not.toHaveBeenCalled();
    expect(screen.getByRole("list", { name: "Tags" }).hasAttribute("inert")).toBe(true);
    // Titles AND descriptions already written keep their text.
    expect(within(dialog).getByText(/Titles and descriptions already written keep their text\./)).toBeTruthy();
    // NEO-915: forgetting a tag also means it stays on names, in plain words.
    expect(within(dialog).getByText(/the tag stays on a name instead of coming off the end of it/)).toBeTruthy();
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  it("forgets the token on confirm, closes, and parks focus on the row that took its place", async () => {
    const { rerender } = render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, ask again" }));
    await waitFor(() => expect(mockForget).toHaveBeenCalledWith({ token: "CHROME" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The live query drops the row.
    tagRows = [SPX, ZZ];
    rerender(<TagManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tag SPX" })),
    );
    expect(screen.getByRole("status").textContent).toBe("Forgot CHROME.");
    expect(screen.getByRole("list", { name: "Tags" }).hasAttribute("inert")).toBe(false);
  });

  it("Cancel and Escape close without sending, and focus returns to Forget", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockForget).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Forget tag CHROME" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a refusal inside the dialog and keeps it open", async () => {
    mockForget.mockRejectedValue(new Error("Server Error"));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, ask again" }));
    const dialog = screen.getByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe("Couldn't forget that tag. Try again."),
    );
  });

  it("parks focus on the empty line when the last tag goes", async () => {
    tagRows = [CHROME];
    const { rerender } = render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Forget tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, ask again" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    tagRows = [];
    rerender(<TagManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByText("No tags yet. Add one here, or name or drop one in Tidy Up and it lands here."),
      ),
    );
  });
});

describe("TagManagement wording and look", () => {
  it("says once, above the list, when a change takes effect", () => {
    render(<TagManagement />);
    expect(
      screen.getByText("Changes reach a card's title and description the next time it's rebuilt."),
    ).toBeTruthy();
  });

  it("Edit is blue and Discard is pink", () => {
    render(<TagManagement />);
    expect(screen.getByRole("button", { name: "Edit tag CHROME" }).getAttribute("style")).toContain("--neon-blue");
    edit("CHROME");
    expect(
      screen.getByRole("button", { name: "Discard changes to tag CHROME" }).getAttribute("style"),
    ).toContain("--neon-pink");
  });

  it("a tag with something to print is a solid neutral pill and a left-out one is dashed", () => {
    render(<TagManagement />);
    const named = within(rowOf("CHROME")).getByText("CHROME");
    const leftOut = within(rowOf("SPX")).getByText("SPX");
    expect(named.className).not.toContain("border-dashed");
    expect(leftOut.className).toContain("border-dashed");
  });

  it("wraps rather than clips: the pair stacks to one column below sm and long words break", () => {
    render(<TagManagement />);
    edit("CHROME");
    const pair = nameField("CHROME").closest("div.grid.grid-cols-1") as HTMLElement;
    expect(pair).toBeTruthy();
    expect(pair.className).toContain("sm:grid-cols-[8rem_minmax(0,1fr)]");
    expect(within(rowOf("CHROME")).getByText("No chip · Chrome finish").closest("p")?.className).toContain(
      "wrap-anywhere",
    );
  });

  it("every control keeps a distinct name and no DOM id with an edit open", () => {
    tagRows = [HC, CHROME, SPX];
    render(<TagManagement />);
    edit("HC");
    const controls = [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox"), ...screen.getAllByRole("combobox")];
    for (const c of controls) expect(c.getAttribute("id")).toBeNull();
    const names = controls.map((c) => c.getAttribute("aria-label") ?? c.textContent);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("TagManagement add (NEO-915)", () => {
  const field = () => screen.getByRole("textbox", { name: "Tag to add" }) as HTMLInputElement;
  const type = (value: string) => fireEvent.change(field(), { target: { value } });
  const status = () => screen.getByRole("status", { hidden: true }).textContent;
  // An empty refusal slot keeps its alert element, so find the one with words in it.
  const shownAlert = async () =>
    waitFor(() => {
      const hit = screen.getAllByRole("alert").find((el) => el.textContent);
      if (!hit) throw new Error("no refusal shown");
      return hit;
    });

  it("has one field and a green Add tag button above the list", () => {
    render(<TagManagement />);
    const button = screen.getByRole("button", { name: "Add tag" });
    expect(button.getAttribute("style")).toContain("--neon-green");
    const list = screen.getByRole("list", { name: "Tags" });
    expect(field().compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(field().getAttribute("placeholder")).toBe("Tag, like TA");
  });

  it("sends the typed text as typed, announces it, clears the field and keeps focus there", async () => {
    render(<TagManagement />);
    type(" trainr ");
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    await waitFor(() => expect(mockAdd).toHaveBeenCalledExactlyOnceWith({ token: " trainr " }));
    await waitFor(() => expect(status()).toBe("Added TRAINR."));
    expect(field().value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    // `add` is not `save`: nothing else was written.
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("adds on Enter", async () => {
    render(<TagManagement />);
    type("ZZ");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(mockAdd).toHaveBeenCalledExactlyOnceWith({ token: "ZZ" }));
  });

  it("shows a refusal as the server wrote it, tied to the field, and keeps what was typed", async () => {
    mockAdd.mockRejectedValue(new ConvexError("HC is already on the list."));
    render(<TagManagement />);
    type("hc");
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const alert = await shownAlert();
    expect(alert.textContent).toBe("HC is already on the list.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    expect(field().value).toBe("hc");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(status()).toBe("");
    // Typing clears it.
    type("hcc");
    expect(alert.textContent).toBe("");
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("falls back to a plain sentence when the failure is not one the server wrote", async () => {
    mockAdd.mockRejectedValue(new Error("Server Error"));
    render(<TagManagement />);
    type("ZZ");
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    expect((await shownAlert()).textContent).toBe("Couldn't add that tag. Try again.");
  });

  it("keeps the busy button focusable and sends nothing twice", async () => {
    let finish: (value: { token: string }) => void = () => {};
    mockAdd.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<TagManagement />);
    type("ZZ");
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const busy = await screen.findByRole("button", { name: "Adding…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    fireEvent.click(busy);
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(mockAdd).toHaveBeenCalledTimes(1);
    await act(async () => finish({ token: "ZZ" }));
  });

  it("gives every control a distinct name and no DOM id", () => {
    render(<TagManagement />);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(new Set(names).size).toBe(names.length);
    const interactive = [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox")];
    expect(interactive.filter((el) => el.id)).toEqual([]);
  });
});
