/**
 * NEO-743 — `/admin/tags`, the card-tag vocabulary screen.
 *
 * What is asserted is what is invisible when it breaks:
 *
 *  1. **The list says each tag's state in words**, not only in the pill's edge.
 *  2. **Rename: Enter saves, Escape puts it back, nothing is sent for a
 *     name that did not change**, and the client check mirrors the server's
 *     (`normalizeTagName`) so a bad name never leaves the page.
 *  3. **A dropped tag cannot be named without a name**; switching it back is
 *     `define`, the same call a rename makes.
 *  4. **Drop is `drop`**, with no `cardId` anywhere on this page: edits
 *     here rewrite no stored title.
 *  5. **Forget asks first**, in the house dialog; its confirm does not reuse
 *     the trigger's words, so every button name is unique while it is open.
 *  6. **A refusal shows on the row that caused it**, as an alert.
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
      define: "attributeTags.define",
      drop: "attributeTags.drop",
      forget: "attributeTags.forget",
      add: "attributeTags.add",
      mapToChip: "attributeTags.mapToChip",
    },
  },
}));

type Row = {
  token: string;
  meaning: { kind: "named"; name: string } | { kind: "dropped" } | { kind: "chip"; chip: string };
  lastUpdated: number;
};

let tagRows: Row[] | undefined = [];
const mockDefine = vi.fn();
const mockDrop = vi.fn();
const mockForget = vi.fn();
const mockMapToChip = vi.fn();
const mockAdd = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "attributeTags.list" ? tagRows : undefined),
  useMutation: (ref: string) => {
    if (ref === "attributeTags.define") return mockDefine;
    if (ref === "attributeTags.drop") return mockDrop;
    if (ref === "attributeTags.forget") return mockForget;
    if (ref === "attributeTags.mapToChip") return mockMapToChip;
    if (ref === "attributeTags.add") return mockAdd;
    return vi.fn();
  },
}));

import TagManagement from "./TagManagement";

const CHROME: Row = {
  token: "CHROME",
  meaning: { kind: "named", name: "Chrome finish" },
  lastUpdated: 1,
};
const SPX: Row = { token: "SPX", meaning: { kind: "dropped" }, lastUpdated: 2 };
const HC: Row = { token: "HC", meaning: { kind: "chip", chip: "CO" }, lastUpdated: 4 };
const ZZ: Row = { token: "ZZ", meaning: { kind: "named", name: "Zed" }, lastUpdated: 3 };

const rowOf = (token: string) => {
  const item = screen
    .getAllByRole("listitem")
    .find((li) => within(li).queryByText(token, { exact: true }) !== null);
  if (!item) throw new Error(`no row for ${token}`);
  return item;
};

beforeEach(() => {
  tagRows = [CHROME, SPX, ZZ];
  mockDefine.mockReset().mockResolvedValue({ token: "X", openCardRetitled: false, scheduled: false });
  mockDrop.mockReset().mockResolvedValue({ token: "X", openCardRetitled: false, scheduled: false });
  mockForget.mockReset().mockResolvedValue({ removed: true });
  mockMapToChip.mockReset().mockResolvedValue({ token: "X", openCardRetitled: false, scheduled: false });
  mockAdd.mockReset().mockImplementation(async ({ token }: { token: string }) => ({ token: token.trim().toUpperCase() }));
});

describe("TagManagement list", () => {
  it("shows the token and its state in words", () => {
    render(<TagManagement />);
    expect(within(rowOf("CHROME")).getByText("Named:")).toBeTruthy();
    expect(within(rowOf("CHROME")).getByText("Chrome finish")).toBeTruthy();
    expect(within(rowOf("SPX")).getByText("Dropped from listings")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Tags" })).toBeTruthy();
  });

  it("offers Rename and Drop on a named tag, Add name on a dropped one", () => {
    render(<TagManagement />);
    const named = within(rowOf("CHROME"));
    expect(named.getByRole("button", { name: "Rename tag CHROME" })).toBeTruthy();
    expect(named.getByRole("button", { name: "Drop tag CHROME" })).toBeTruthy();
    expect(named.getByRole("button", { name: "Forget tag CHROME" })).toBeTruthy();
    const dropped = within(rowOf("SPX"));
    expect(dropped.getByRole("button", { name: "Add name to tag SPX" })).toBeTruthy();
    expect(dropped.queryByRole("button", { name: /^Drop/ })).toBeNull();
    // Both can be matched to a chip.
    expect(named.getByRole("button", { name: "Match chip for tag CHROME" })).toBeTruthy();
    expect(dropped.getByRole("button", { name: "Match chip for tag SPX" })).toBeTruthy();
    expect(dropped.queryByRole("button", { name: /^Rename/ })).toBeNull();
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

describe("TagManagement rename", () => {
  it("opens the field on the current name with focus in it", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" }) as HTMLInputElement;
    expect(input.value).toBe("Chrome finish");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Rename tag CHROME" })).toBeNull();
  });

  it("saves on Enter with the trimmed name, no card id, and returns focus to Rename", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "  Chromium shine.  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mockDefine).toHaveBeenCalledTimes(1));
    expect(mockDefine).toHaveBeenCalledWith({ token: "CHROME", name: "Chromium shine" });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename tag CHROME" })),
    );
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Named CHROME: Chromium shine.");
  });

  it("saves from the Save button too", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag ZZ" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name for tag ZZ" }), {
      target: { value: "Zeta" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name for tag ZZ" }));
    await waitFor(() => expect(mockDefine).toHaveBeenCalledWith({ token: "ZZ", name: "Zeta" }));
  });

  it("puts the name back on Escape and sends nothing", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Something else" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
    expect(within(rowOf("CHROME")).getByText("Chrome finish")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename tag CHROME" }));
  });

  it("Discard does what Escape does", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to tag CHROME" }));
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
  });

  it("sends nothing when the name did not change", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name for tag CHROME" }), { key: "Enter" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
  });

  it.each([
    ["", "A name can't be blank."],
    ["Chrome (Panini)", "A name can't hold brackets."],
    ["Chrome <Panini>", "A name can't hold angle brackets."],
    ["x".repeat(41), "A name is at most 40 characters."],
  ])("refuses %j before it leaves the page", (typed, message) => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: typed } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe(message);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    // Typing again clears it.
    fireEvent.change(input, { target: { value: "ok" } });
    expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe("");
  });

  it("shows the server's refusal on that row only, and keeps the field open", async () => {
    mockDefine.mockRejectedValue(new ConvexError("NeonBinder already knows that tag, so it can't be renamed."));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = within(rowOf("CHROME")).getByRole("alert");
    await waitFor(() =>
      expect(alert.textContent).toBe("NeonBinder already knows that tag, so it can't be renamed."),
    );
    expect(rowOf("ZZ").querySelector("[role=alert]")?.textContent).toBe("");
    expect((screen.getByRole("textbox", { name: "Name for tag CHROME" }) as HTMLInputElement).value).toBe("Shiny");
  });

  it("falls back to a plain line when the failure carries no message", async () => {
    mockDefine.mockRejectedValue(new Error("Server Error"));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe("Couldn't save that tag. Try again."),
    );
  });
});

describe("TagManagement switching", () => {
  it("drops a named tag from listings with drop, and says so", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Drop tag CHROME" }));
    await waitFor(() => expect(mockDrop).toHaveBeenCalledWith({ token: "CHROME" }));
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Dropped CHROME from listings.");
  });

  it("refocuses Drop and says why when the switch is refused", async () => {
    mockDrop.mockRejectedValue(new ConvexError("That card is gone. Refresh and try again."));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Drop tag CHROME" }));
    await waitFor(() =>
      expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe("That card is gone. Refresh and try again."),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Drop tag CHROME" })),
    );
  });

  it("names a dropped tag only once it has a name: switching back is define", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Add name to tag SPX" }));
    const input = screen.getByRole("textbox", { name: "Name for tag SPX" }) as HTMLInputElement;
    expect(input.value).toBe("");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(within(rowOf("SPX")).getByRole("alert").textContent).toBe("A name can't be blank.");
    fireEvent.change(input, { target: { value: "Spectrum" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mockDefine).toHaveBeenCalledWith({ token: "SPX", name: "Spectrum" }));
    expect(mockDrop).not.toHaveBeenCalled();
  });

  it("reads the row's buttons as disabled (aria-disabled, still focusable) while a write is in flight, and ignores them", async () => {
    let release: (v: unknown) => void = () => {};
    mockDrop.mockReturnValue(new Promise((r) => (release = r)));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Drop tag CHROME" }));
    const busy = screen.getByRole("button", { name: "Drop tag CHROME" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.textContent).toBe("Dropping…");
    const forget = screen.getByRole("button", { name: "Forget tag CHROME" });
    const rename = screen.getByRole("button", { name: "Rename tag CHROME" });
    expect(forget.getAttribute("aria-disabled")).toBe("true");
    expect(rename.getAttribute("aria-disabled")).toBe("true");
    // A press on any of them, or a second Drop, does nothing.
    fireEvent.click(busy);
    fireEvent.click(forget);
    fireEvent.click(rename);
    expect(mockDrop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /^Name for tag / })).toBeNull();
    await act(async () => release({}));
  });

  it("an in-flight rename keeps Save and Discard focusable but inert", async () => {
    let release: (v: unknown) => void = () => {};
    mockDefine.mockReturnValue(new Promise((r) => (release = r)));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const save = screen.getByRole("button", { name: "Save name for tag CHROME" }) as HTMLButtonElement;
    const discard = screen.getByRole("button", { name: "Discard changes to tag CHROME" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(discard.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    fireEvent.click(discard);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(mockDefine).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Name for tag CHROME" })).toBeTruthy();
    await act(async () => release({}));
  });

  it("announces the token with each outcome, and empties the live region first so a repeat is heard again", async () => {
    render(<TagManagement />);
    const status = () => screen.getByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    let input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(status().textContent).toBe("Named CHROME: Shiny."));
    // A second, identical sentence: the region is emptied when the write starts.
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shinier" } });
    let release: (v: unknown) => void = () => {};
    mockDefine.mockReturnValue(new Promise((r) => (release = r)));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(status().textContent).toBe("");
    await act(async () => release({}));
    expect(status().textContent).toBe("Named CHROME: Shinier.");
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
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add name to tag SPX" })),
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

describe("TagManagement wording and look (NEO-743)", () => {
  it("says once, above the list, when a change takes effect", () => {
    render(<TagManagement />);
    expect(
      screen.getByText("Changes reach a card's title and description the next time it's rebuilt."),
    ).toBeTruthy();
  });

  it("Drop reads 'Drop from listings' and is blue; its name stays 'Drop tag X'; Discard is pink", () => {
    render(<TagManagement />);
    const drop = screen.getByRole("button", { name: "Drop tag CHROME" });
    expect(drop.textContent).toBe("Drop from listings");
    expect(drop.getAttribute("style")).toContain("--neon-blue");
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const discard = screen.getByRole("button", { name: "Discard changes to tag CHROME" });
    expect(discard.getAttribute("style")).toContain("--neon-pink");
  });

  it("named is a solid neutral chip and dropped is dashed", () => {
    render(<TagManagement />);
    const named = within(rowOf("CHROME")).getByText("CHROME");
    const dropped = within(rowOf("SPX")).getByText("SPX");
    expect(named.className).not.toContain("border-dashed");
    expect(named.className).not.toContain("teal");
    expect(dropped.className).toContain("border-dashed");
  });

  it("the name field says what it is for, and counts from 30 characters", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    expect(input.getAttribute("placeholder")).toBe("What it stands for");
    fireEvent.change(input, { target: { value: "x".repeat(29) } });
    expect(screen.queryByText(/ of 40$/)).toBeNull();
    fireEvent.change(input, { target: { value: "x".repeat(33) } });
    expect(screen.getByText("33 of 40")).toBeTruthy();
    fireEvent.change(input, { target: { value: "x".repeat(41) } });
    expect(screen.getByText("41 of 40").className).toContain("text-neon-pink-text");
  });

  it("the count is part of what the name field is described by, with the error after it, and is no live region", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    expect(input.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(input, { target: { value: "x".repeat(33) } });
    const counter = screen.getByText("33 of 40");
    expect(counter.id).not.toBe("");
    expect(counter.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(counter.id);
    fireEvent.change(input, { target: { value: "x".repeat(41) } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = within(rowOf("CHROME")).getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toBe(`${screen.getByText("41 of 40").id} ${alert.id}`);
    fireEvent.change(input, { target: { value: "short" } });
    expect(input.getAttribute("aria-describedby")).toBeNull();
  });

  it("a refusal sits directly under the field it is about, inside the edit container", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = within(rowOf("CHROME")).getByRole("alert");
    const save = screen.getByRole("button", { name: "Save name for tag CHROME" });
    const container = save.parentElement?.parentElement as HTMLElement;
    expect(container.contains(alert)).toBe(true);
    // After the buttons row, so below the input; one alert per row.
    expect(container.lastElementChild).toBe(alert);
    expect(within(rowOf("CHROME")).getAllByRole("alert")).toHaveLength(1);
  });
});

describe("TagManagement chips (Jason, 2026-12-07: 'Yes, offer chips too')", () => {
  it("a chip row reads 'Matches chip: Coach (CO)' with Add name, Change chip, Drop and Forget", () => {
    tagRows = [HC, CHROME];
    render(<TagManagement />);
    const row = within(rowOf("HC"));
    expect(row.getByText("Matches chip:")).toBeTruthy();
    expect(row.getByText("Coach (CO)")).toBeTruthy();
    expect(row.getByRole("button", { name: "Add name to tag HC" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Change chip for tag HC" }).textContent).toBe("Change chip");
    expect(row.getByRole("button", { name: "Drop tag HC" })).toBeTruthy();
    expect(row.getByRole("button", { name: "Forget tag HC" })).toBeTruthy();
    expect(row.queryByRole("button", { name: /^Rename/ })).toBeNull();
    expect(within(rowOf("HC")).getByText("HC").className).not.toContain("border-dashed");
  });

  it("Match chip opens the picker with focus in it, Save needs a chip and sends mapToChip with no card id", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    const picker = screen.getByRole("combobox", { name: "Chip for tag CHROME" });
    expect(document.activeElement).toBe(picker);
    expect(within(picker).getAllByRole("option").map((o) => o.textContent)).toContain("Coach (CO)");
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag CHROME" }));
    expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe("Pick a chip to match.");
    expect(mockMapToChip).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { value: "CO" } });
    expect(within(rowOf("CHROME")).getByRole("alert").textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag CHROME" }));
    await waitFor(() => expect(mockMapToChip).toHaveBeenCalledWith({ token: "CHROME", chip: "CO" }));
    expect(mockDefine).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Matched CHROME to Coach (CO)."));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("Change chip opens on the current chip and sends nothing when it is unchanged", () => {
    tagRows = [HC];
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Change chip for tag HC" }));
    const picker = screen.getByRole("combobox", { name: "Chip for tag HC" }) as HTMLSelectElement;
    expect(picker.value).toBe("CO");
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag HC" }));
    expect(mockMapToChip).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change chip for tag HC" }));
  });

  it("Discard puts the focus back on Match chip, the control that opened it", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to tag CHROME" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
  });

  it("shows the server's refusal under the picker and keeps it open", async () => {
    mockMapToChip.mockRejectedValue(new ConvexError("Pick one of NeonBinder's card-type chips for that tag."));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Match chip for tag SPX" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Chip for tag SPX" }), { target: { value: "LL" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag SPX" }));
    await waitFor(() =>
      expect(within(rowOf("SPX")).getByRole("alert").textContent).toBe(
        "Pick one of NeonBinder's card-type chips for that tag.",
      ),
    );
    expect(screen.getByRole("combobox", { name: "Chip for tag SPX" })).toBeTruthy();
  });

  it("Escape on the picker, or on either of its buttons, puts it back; Enter on the picker does nothing", () => {
    render(<TagManagement />);
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    open();
    const picker = screen.getByRole("combobox", { name: "Chip for tag CHROME" });
    fireEvent.change(picker, { target: { value: "CO" } });
    fireEvent.keyDown(picker, { key: "Enter" });
    expect(screen.getByRole("combobox", { name: "Chip for tag CHROME" })).toBeTruthy();
    expect(mockMapToChip).not.toHaveBeenCalled();
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(mockMapToChip).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match chip for tag CHROME" }));

    for (const name of ["Save chip for tag CHROME", "Discard changes to tag CHROME"]) {
      open();
      fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Escape" });
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    }
  });

  it("Escape does nothing while the chip is being saved", async () => {
    let finish: (v: unknown) => void = () => {};
    mockMapToChip.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    const picker = screen.getByRole("combobox", { name: "Chip for tag CHROME" });
    fireEvent.change(picker, { target: { value: "CO" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag CHROME" }));
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(screen.getByRole("combobox", { name: "Chip for tag CHROME" })).toBeTruthy();
    await act(async () => finish({}));
  });

  it("after a saved chip, focus returns to Match chip, and to Change chip when it was already matched", async () => {
    mockMapToChip.mockResolvedValue({});
    tagRows = [CHROME, HC];
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Match chip for tag CHROME" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Chip for tag CHROME" }), { target: { value: "CO" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag CHROME" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Match chip for tag CHROME" })),
    );

    fireEvent.click(screen.getByRole("button", { name: "Change chip for tag HC" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Chip for tag HC" }), { target: { value: "LL" } });
    fireEvent.click(screen.getByRole("button", { name: "Save chip for tag HC" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change chip for tag HC" })),
    );
  });

  it("every control keeps a distinct name and no DOM id with a chip row on the page", () => {
    tagRows = [HC, CHROME, SPX];
    render(<TagManagement />);
    const controls = [...screen.getAllByRole("button")];
    for (const c of controls) expect(c.getAttribute("id")).toBeNull();
    const names = controls.map((b) => b.getAttribute("aria-label"));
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
    // `add` is not `drop`: nothing else was written.
    expect(mockDrop).not.toHaveBeenCalled();
    expect(mockDefine).not.toHaveBeenCalled();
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
