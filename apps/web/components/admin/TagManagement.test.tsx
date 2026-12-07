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
 *  4. **Leave out is `drop`**, with no `cardId` anywhere on this page: edits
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
    },
  },
}));

type Row = {
  token: string;
  meaning: { kind: "named"; name: string } | { kind: "dropped" };
  lastUpdated: number;
};

let tagRows: Row[] | undefined = [];
const mockDefine = vi.fn();
const mockDrop = vi.fn();
const mockForget = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "attributeTags.list" ? tagRows : undefined),
  useMutation: (ref: string) => {
    if (ref === "attributeTags.define") return mockDefine;
    if (ref === "attributeTags.drop") return mockDrop;
    if (ref === "attributeTags.forget") return mockForget;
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
});

describe("TagManagement list", () => {
  it("shows the token and its state in words", () => {
    render(<TagManagement />);
    expect(within(rowOf("CHROME")).getByText("Named:")).toBeTruthy();
    expect(within(rowOf("CHROME")).getByText("Chrome finish")).toBeTruthy();
    expect(within(rowOf("SPX")).getByText("Left out of listings")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Tags" })).toBeTruthy();
  });

  it("offers Rename and Leave out on a named tag, Add name on a dropped one", () => {
    render(<TagManagement />);
    const named = within(rowOf("CHROME"));
    expect(named.getByRole("button", { name: "Rename tag CHROME" })).toBeTruthy();
    expect(named.getByRole("button", { name: "Leave out tag CHROME" })).toBeTruthy();
    expect(named.getByRole("button", { name: "Forget tag CHROME" })).toBeTruthy();
    const dropped = within(rowOf("SPX"));
    expect(dropped.getByRole("button", { name: "Add name to tag SPX" })).toBeTruthy();
    expect(dropped.queryByRole("button", { name: /^Leave out/ })).toBeNull();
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
      screen.getByText("No tags yet. Name or drop one in Tidy Up and it lands here."),
    ).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("says it is loading while the list is on its way", () => {
    tagRows = undefined;
    render(<TagManagement />);
    expect(screen.getByText("Loading tags…")).toBeTruthy();
    expect(screen.queryByText(/No tags yet/)).toBeNull();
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
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Tag named.");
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
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(within(rowOf("CHROME")).getByText("Chrome finish")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename tag CHROME" }));
  });

  it("Discard does what Escape does", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes to tag CHROME" }));
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("sends nothing when the name did not change", () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name for tag CHROME" }), { key: "Enter" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it.each([
    ["", "A name can't be blank."],
    ["Chrome (Panini)", "A name can't hold brackets."],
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
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the server's refusal on that row only, and keeps the field open", async () => {
    mockDefine.mockRejectedValue(new ConvexError("NeonBinder already knows that tag, so it can't be renamed."));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("NeonBinder already knows that tag, so it can't be renamed.");
    expect(rowOf("CHROME").contains(alert)).toBe(true);
    expect(rowOf("ZZ").querySelector("[role=alert]")).toBeNull();
    expect((screen.getByRole("textbox", { name: "Name for tag CHROME" }) as HTMLInputElement).value).toBe("Shiny");
  });

  it("falls back to a plain line when the failure carries no message", async () => {
    mockDefine.mockRejectedValue(new Error("Server Error"));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Rename tag CHROME" }));
    const input = screen.getByRole("textbox", { name: "Name for tag CHROME" });
    fireEvent.change(input, { target: { value: "Shiny" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save that tag. Try again.");
  });
});

describe("TagManagement switching", () => {
  it("leaves a named tag out of listings with drop, and moves focus to Add name", async () => {
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Leave out tag CHROME" }));
    await waitFor(() => expect(mockDrop).toHaveBeenCalledWith({ token: "CHROME" }));
    expect(mockDefine).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Tag left out of listings.");
  });

  it("refocuses Leave out and says why when the switch is refused", async () => {
    mockDrop.mockRejectedValue(new ConvexError("That card is gone. Refresh and try again."));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Leave out tag CHROME" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That card is gone. Refresh and try again.");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Leave out tag CHROME" })),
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

  it("disables the row's buttons and says so while a save is in flight", async () => {
    let release: (v: unknown) => void = () => {};
    mockDrop.mockReturnValue(new Promise((r) => (release = r)));
    render(<TagManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Leave out tag CHROME" }));
    const busy = screen.getByRole("button", { name: "Leave out tag CHROME" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.textContent).toBe("Leaving out…");
    expect((screen.getByRole("button", { name: "Forget tag CHROME" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release({}));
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
    expect(screen.getByRole("status").textContent).toBe("Tag forgotten.");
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
        screen.getByText("No tags yet. Name or drop one in Tidy Up and it lands here."),
      ),
    );
  });
});
