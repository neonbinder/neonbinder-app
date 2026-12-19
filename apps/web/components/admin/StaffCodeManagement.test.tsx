/**
 * NEO-915 — `/admin/staff-codes`, the role codes taken off the end of a name.
 *
 * What is asserted is what is invisible when it breaks:
 *
 *  1. **The list and its Add form**: every code is a row with a Remove button
 *     named for it, and loading says so.
 *  2. **Add and remove send the right call** (a code string, never an id), with
 *     the typed text as typed, announced, and Enter in the field adds.
 *  3. **A server refusal shows as it arrived**, next to the control that caused
 *     it: under the Add field (marked invalid and described by it) or above the
 *     list for a Remove.
 *  4. **Focus always lands on a control that still exists.**
 *  5. **Every control carries a distinct name and no DOM id**; a write in flight
 *     keeps its buttons focusable and sends nothing twice.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    staffCodes: {
      list: "staffCodes.list",
      add: "staffCodes.add",
      remove: "staffCodes.remove",
    },
  },
}));

let listData: string[] | undefined;
const mockAdd = vi.fn();
const mockRemove = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => (ref === "staffCodes.list" ? listData : undefined),
  useMutation: (ref: string) => {
    if (ref === "staffCodes.add") return mockAdd;
    if (ref === "staffCodes.remove") return mockRemove;
    return vi.fn();
  },
}));

import StaffCodeManagement from "./StaffCodeManagement";

const CODES = ["AT", "HC", "MGR", "PC"];

const status = () => screen.getByRole("status", { hidden: true }).textContent;
const field = () => screen.getByRole("textbox", { name: "Staff code to add" }) as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
// An empty refusal slot keeps its alert element (hidden by `empty:hidden` in a
// browser, which happy-dom does not apply), so find the one with words in it.
const shownAlert = async () =>
  waitFor(() => {
    const hit = screen.getAllByRole("alert").find((el) => el.textContent);
    if (!hit) throw new Error("no refusal shown");
    return hit;
  });

beforeEach(() => {
  listData = [...CODES];
  mockAdd.mockReset().mockResolvedValue(null);
  mockRemove.mockReset().mockResolvedValue(null);
});

describe("StaffCodeManagement list", () => {
  it("says it is loading until the list arrives", () => {
    listData = undefined;
    render(<StaffCodeManagement />);
    expect(screen.getByText("Loading staff codes…")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("lists every code with a Remove button named for it", () => {
    render(<StaffCodeManagement />);
    const list = within(screen.getByRole("list", { name: "Staff codes" }));
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      CODES.map((code) => `${code}Remove`),
    );
    for (const code of CODES) {
      expect(screen.getByRole("button", { name: `Remove ${code}` })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Add staff code" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Codes" })).toBeTruthy();
  });
});

describe("add", () => {
  it("sends the typed code, announces it, clears the field and keeps focus there", async () => {
    render(<StaffCodeManagement />);
    type(" trainr ");
    press("Add staff code");
    await waitFor(() => expect(mockAdd).toHaveBeenCalledExactlyOnceWith({ code: " trainr " }));
    await waitFor(() => expect(status()).toBe("Added TRAINR."));
    expect(field().value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it("adds on Enter", async () => {
    render(<StaffCodeManagement />);
    type("ZZ");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(mockAdd).toHaveBeenCalledExactlyOnceWith({ code: "ZZ" }));
  });

  it("announces a repeat of the same sentence again", async () => {
    render(<StaffCodeManagement />);
    type("ZZ");
    press("Add staff code");
    await waitFor(() => expect(status()).toBe("Added ZZ."));
    type("ZZ");
    press("Add staff code");
    // Emptied first, then said again.
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(status()).toBe("Added ZZ."));
  });

  it("shows a refusal as the server wrote it, tied to the field, and keeps what was typed", async () => {
    mockAdd.mockRejectedValue(new ConvexError("HC is already a staff code."));
    render(<StaffCodeManagement />);
    type("hc");
    press("Add staff code");
    const alert = await shownAlert();
    expect(alert.textContent).toBe("HC is already a staff code.");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    expect(field().value).toBe("hc");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    // Typing clears it.
    type("hcc");
    expect(alert.textContent).toBe("");
    expect(field().getAttribute("aria-invalid")).toBeNull();
    // Nothing was announced as added.
    expect(status()).toBe("");
  });

  it("falls back to a plain sentence when the failure is not one the server wrote", async () => {
    mockAdd.mockRejectedValue(new Error("Server Error"));
    render(<StaffCodeManagement />);
    type("ZZ");
    press("Add staff code");
    expect((await shownAlert()).textContent).toBe("Couldn't add that. Try again.");
  });

  it("keeps the busy button focusable and sends nothing twice", async () => {
    let finish: (value: null) => void = () => {};
    mockAdd.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<StaffCodeManagement />);
    type("ZZ");
    press("Add staff code");
    const busy = await screen.findByRole("button", { name: "Adding…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    fireEvent.click(busy);
    fireEvent.click(screen.getByRole("button", { name: "Remove HC" }));
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockRemove).not.toHaveBeenCalled();
    await act(async () => finish(null));
  });
});

describe("remove", () => {
  it("sends the code, announces it, and focus moves to the code that took its place", async () => {
    const { rerender } = render(<StaffCodeManagement />);
    press("Remove HC");
    await waitFor(() => expect(mockRemove).toHaveBeenCalledExactlyOnceWith({ code: "HC" }));
    await waitFor(() => expect(status()).toBe("Removed HC."));
    // The query reflects the write.
    listData = ["AT", "MGR", "PC"];
    rerender(<StaffCodeManagement />);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove MGR" })),
    );
  });

  it("moves focus even when the list updates before the remove resolves", async () => {
    let finish: (value: null) => void = () => {};
    mockRemove.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<StaffCodeManagement />);
    press("Remove PC");
    await waitFor(() => expect(mockRemove).toHaveBeenCalled());
    listData = ["AT", "HC", "MGR"];
    rerender(<StaffCodeManagement />);
    // The last code went: focus goes to the one before it.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove MGR" })),
    );
    await act(async () => finish(null));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove MGR" }));
  });

  it("shows a refusal above the list and returns focus to the Remove it came from", async () => {
    listData = ["HC"];
    mockRemove.mockRejectedValue(
      new ConvexError("Keep at least one staff code. Add another before removing this one."),
    );
    render(<StaffCodeManagement />);
    press("Remove HC");
    const alert = await shownAlert();
    expect(alert.textContent).toBe("Keep at least one staff code. Add another before removing this one.");
    const button = screen.getByRole("button", { name: "Remove HC" });
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(button.getAttribute("aria-describedby")).toBe(alert.id);
    // The alert sits in the Codes section, above the list it is about.
    const section = screen.getByRole("region", { name: "Codes" });
    expect(section.contains(alert)).toBe(true);
    expect(alert.compareDocumentPosition(screen.getByRole("list")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The add field is not marked invalid by a remove refusal.
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });

  it("a refused remove leaves no stale claim: a later change to the list leaves focus alone", async () => {
    mockRemove.mockRejectedValue(new ConvexError("Nope."));
    const { rerender } = render(<StaffCodeManagement />);
    press("Remove HC");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove HC" })),
    );
    field().focus();
    listData = ["AT", "MGR", "PC"];
    rerender(<StaffCodeManagement />);
    expect(document.activeElement).toBe(field());
  });

  it("clears an earlier remove refusal when the next add starts", async () => {
    mockRemove.mockRejectedValue(new ConvexError("Nope."));
    render(<StaffCodeManagement />);
    press("Remove HC");
    await shownAlert();
    type("ZZ");
    press("Add staff code");
    await waitFor(() => expect(mockAdd).toHaveBeenCalled());
    expect(screen.getAllByRole("alert").find((el) => el.textContent)).toBeUndefined();
  });

  it("says Removing… on the code being removed and ignores a second press", async () => {
    let finish: (value: null) => void = () => {};
    mockRemove.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<StaffCodeManagement />);
    press("Remove HC");
    const busy = await screen.findByRole("button", { name: "Remove HC" });
    expect(busy.textContent).toBe("Removing…");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    fireEvent.click(screen.getByRole("button", { name: "Remove PC" }));
    expect(mockRemove).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
  });
});

describe("names", () => {
  it("gives every control a distinct name and no DOM id", () => {
    render(<StaffCodeManagement />);
    const named = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(new Set(named).size).toBe(named.length);
    const interactive = [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox")];
    expect(interactive.filter((el) => el.id)).toEqual([]);
  });
});
