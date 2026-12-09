/**
 * NEO-701 — the note that follows an undo goes once the question it points at
 * has been open and is open no more. `convex/react` is module-mocked and routed
 * by the (string-mocked) function reference, as `MlbSuggestionBlock.test.tsx`
 * does.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    mlbSyncSuggestions: {
      forTarget: "mlbSyncSuggestions.forTarget",
      undoMlbLink: "mlbSyncSuggestions.undoMlbLink",
      undoMlbLinkPreview: "mlbSyncSuggestions.undoMlbLinkPreview",
    },
  },
}));

let rowsForTarget: unknown[] | undefined;
let previewRow: unknown;
const undoMlbLinkMutation = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "mlbSyncSuggestions.forTarget"
      ? rowsForTarget
      : ref === "mlbSyncSuggestions.undoMlbLinkPreview"
        ? previewRow
        : undefined,
  useMutation: () => undoMlbLinkMutation,
}));

import { MlbUndoLink, MlbUndoneNote } from "./MlbUndoLink";

const PLAYER = "p-target" as never;
const identityRow = { _id: "s1", kind: "playerIdentity", targetId: "p-target", mlbName: "Will Smith" };

beforeEach(() => {
  rowsForTarget = undefined;
  previewRow = undefined;
  undoMlbLinkMutation.mockReset();
});

const note = (onSettled: () => void) =>
  render(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);

describe("MlbUndoneNote", () => {
  it("says what the undo did and stays while the question is open", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    note(onSettled);
    expect(
      screen.getByRole("status").textContent,
    ).toBe("Link undone. MLB's question about who this is appears below.");
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("stays while the read loads, and before the question first appears", () => {
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    rowsForTarget = [];
    rerender(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("goes once the question has been open and is gone", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    expect(onSettled).not.toHaveBeenCalled();
    rowsForTarget = [];
    rerender(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("a different kind of question does not count as the identity question", () => {
    rowsForTarget = [{ ...identityRow, kind: "playerBirthDate", mlbBirthDate: "1995-03-28" }];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    rowsForTarget = [];
    rerender(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("tells the panel the note had focus, so focus is not lost when it goes", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    expect(document.activeElement).toBe(screen.getByRole("status"));
    rowsForTarget = [];
    rerender(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledWith(true);
  });

  it("tells the panel the note did not have focus when focus is elsewhere", () => {
    rowsForTarget = [identityRow];
    const onSettled = vi.fn();
    const { rerender } = note(onSettled);
    const elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    rowsForTarget = [];
    rerender(<MlbUndoneNote playerId={PLAYER} asked onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledWith(false);
    elsewhere.remove();
  });
});

describe("MlbUndoLink: a refused undo", () => {
  it("shows the refusal in the dialog's alert, keeps the dialog open and focus inside it", async () => {
    previewRow = { birthDate: undefined, birthYear: undefined, stints: [] };
    undoMlbLinkMutation.mockRejectedValue(
      new ConvexError("The player changed since you opened this. Close and try again."),
    );
    const onUndone = vi.fn();
    render(<MlbUndoLink playerId={PLAYER} playerName="Will Smith" onUndone={onUndone} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo link" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Yes, take it back" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The player changed since you opened this. Close and try again.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Yes, take it back" }).hasAttribute("disabled")).toBe(false),
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(onUndone).not.toHaveBeenCalled();
  });
});

describe("MlbUndoLink beside the football take-offs (NEO-771)", () => {
  it("goes inert while a football dialog is up, and reports its own dialog opening and closing", () => {
    previewRow = { stints: [] };
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <MlbUndoLink
        playerId={PLAYER}
        playerName="Will Smith"
        onUndone={vi.fn()}
        otherDialogOpen
        onOpenChange={onOpenChange}
      />,
    );
    const trigger = screen.getByText("Undo link", { selector: "button" });
    expect(trigger.closest("[inert]")).not.toBeNull();
    rerender(
      <MlbUndoLink playerId={PLAYER} playerName="Will Smith" onUndone={vi.fn()} onOpenChange={onOpenChange} />,
    );
    expect(trigger.closest("[inert]")).toBeNull();
    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
