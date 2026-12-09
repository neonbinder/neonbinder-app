/**
 * NEO-771 — the one "Remove Sync Links" button and the note that follows it.
 * `convex/react` is module-mocked and routed by the (string-mocked) function
 * reference, as `MlbSuggestionBlock.test.tsx` does.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    mlbSyncSuggestions: {
      forTarget: "mlbSyncSuggestions.forTarget",
      removeSyncLinks: "mlbSyncSuggestions.removeSyncLinks",
      removeSyncLinksPreview: "mlbSyncSuggestions.removeSyncLinksPreview",
    },
  },
}));

let rowsForTarget: unknown[] | undefined;
let preview: unknown;
const removeSyncLinks = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "mlbSyncSuggestions.forTarget"
      ? rowsForTarget
      : ref === "mlbSyncSuggestions.removeSyncLinksPreview"
        ? preview
        : undefined,
  useMutation: () => removeSyncLinks,
}));

import { RemoveSyncLinks, SyncLinksRemovedNote } from "./RemoveSyncLinks";

const PLAYER = "p-target" as never;
const raiders = { _id: "t-lv", name: "Raiders", location: "Las Vegas" };
const identityRow = { _id: "s1", kind: "playerIdentity", targetId: "p-target", mlbName: "Will Smith" };

beforeEach(() => {
  rowsForTarget = undefined;
  preview = undefined;
  removeSyncLinks.mockReset();
});

const mount = (onRemoved = vi.fn()) => {
  render(<RemoveSyncLinks playerId={PLAYER} playerName="Josh Jacobs" onRemoved={onRemoved} />);
  return onRemoved;
};

describe("RemoveSyncLinks", () => {
  it("shows nothing while loading or when the player holds no link", () => {
    const ui = () => <RemoveSyncLinks playerId={PLAYER} playerName="Josh Jacobs" onRemoved={vi.fn()} />;
    const { container, rerender } = render(ui());
    expect(container.textContent).toBe("");
    preview = null;
    rerender(ui());
    expect(container.textContent).toBe("");
  });

  it("is one button, with no per-link detail", () => {
    preview = { stints: [] };
    mount();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Remove Sync Links"]);
  });

  it("lists what comes off the player's own data, and sends exactly that", async () => {
    preview = {
      birthDate: "1995-03-28",
      birthYear: 1995,
      stints: [{ team: raiders, fromYear: 2026, toYear: 2026 }],
    };
    removeSyncLinks.mockResolvedValue({ status: "removed", asked: true });
    const onRemoved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    const dialog = screen.getByRole("dialog", { name: "Remove sync links from Josh Jacobs?" });
    expect(
      within(dialog).getByText("The links come off, along with the details they filled in. No cards change."),
    ).toBeTruthy();
    expect(within(dialog).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Birth date: March 28, 1995",
      "Birth year: 1995",
      "Las Vegas Raiders · 2026–2026",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
    });
    expect(removeSyncLinks).toHaveBeenCalledWith({
      playerId: "p-target",
      expect: { birthDate: "1995-03-28", stints: [{ teamId: "t-lv", fromYear: 2026, toYear: 2026 }] },
    });
    expect(onRemoved).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with nothing on the player's data to list, says in one line that no cards or details change", async () => {
    preview = { stints: [] };
    removeSyncLinks.mockResolvedValue({ status: "removed", asked: false });
    const onRemoved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    const dialog = screen.getByRole("dialog", { name: "Remove sync links from Josh Jacobs?" });
    expect(within(dialog).getByText("The links come off. No cards or player details change.")).toBeTruthy();
    expect(within(dialog).queryAllByRole("listitem")).toHaveLength(0);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
    });
    expect(removeSyncLinks).toHaveBeenCalledWith({ playerId: "p-target", expect: { stints: [] } });
    expect(onRemoved).toHaveBeenCalledWith(false);
  });

  it("Escape cancels, and focus returns to the button that opened the dialog", () => {
    preview = { stints: [] };
    const onRemoved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Sync Links" }));
    expect(removeSyncLinks).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("a refusal stays in the dialog's alert, and Cancel returns focus to the button", async () => {
    preview = { stints: [] };
    removeSyncLinks.mockRejectedValue(
      new ConvexError("The player changed since you opened this. Close and try again."),
    );
    const onRemoved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The player changed since you opened this. Close and try again.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Yes, remove them" }).hasAttribute("disabled")).toBe(false),
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(onRemoved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove Sync Links" }));
  });

  it("says so when the server finds no links any more", async () => {
    preview = { stints: [] };
    removeSyncLinks.mockResolvedValue({ status: "notLinked", asked: false });
    const onRemoved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe("This player has no sync links any more.");
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("keeps the dialog up if the links vanish under it, with nothing to confirm", () => {
    preview = { stints: [] };
    const ui = () => <RemoveSyncLinks playerId={PLAYER} playerName="Josh Jacobs" onRemoved={vi.fn()} />;
    const { rerender } = render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    preview = null;
    rerender(ui());
    expect(screen.getByText("There is nothing left to remove.")).toBeTruthy();
  });
});

describe("SyncLinksRemovedNote", () => {
  const note = (onSettled: (hadFocus: boolean) => void, asked = true) =>
    render(<SyncLinksRemovedNote playerId={PLAYER} asked={asked} onSettled={onSettled} />);

  it("says what the removal did and stays while the question is open", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    note(onSettled);
    expect(screen.getByRole("status").textContent).toBe(
      "Sync links removed. The question about who this is appears below.",
    );
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("says only that the links are removed when no question was asked", () => {
    note(vi.fn(), false);
    expect(screen.getByRole("status").textContent).toBe("Sync links removed.");
  });

  it("stays while the read loads, and before the question first appears", () => {
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    rowsForTarget = [];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("goes once the question has been open and is gone", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    rowsForTarget = [];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("a different kind of question does not count as the identity question", () => {
    rowsForTarget = [{ ...identityRow, kind: "playerBirthDate", mlbBirthDate: "1995-03-28" }];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    rowsForTarget = [];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("tells the panel whether the note had focus when it went", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    expect(document.activeElement).toBe(screen.getByRole("status"));
    rowsForTarget = [];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledWith(true);

    onSettled.mockReset();
    rowsForTarget = [identityRow];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    rowsForTarget = [];
    rerender(<SyncLinksRemovedNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledWith(false);
    elsewhere.remove();
  });
});
