/**
 * NEO-771 — the football take-off buttons in the player panel's header, the
 * mirror of MLB's Undo link. `convex/react` is module-mocked and routed by the
 * (string-mocked) function reference, as `MlbUndoLink.test.tsx` does.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    mlbSyncSuggestions: {
      undoFootballLink: "mlbSyncSuggestions.undoFootballLink",
      undoFootballLinkPreview: "mlbSyncSuggestions.undoFootballLinkPreview",
    },
  },
}));

let preview: unknown;
const undoFootballLink = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (ref: string) =>
    ref === "mlbSyncSuggestions.undoFootballLinkPreview" ? preview : undefined,
  useMutation: () => undoFootballLink,
}));

import { PLAYER_SOURCE_SLOTS } from "../../convex/lib/sourceSlots";
import { FootballUndoLink } from "./FootballUndoLink";

// The slots as the server names them; client code never spells one out (NEO-676 pin).
const [PLAYER_ID_SLOT, ESPN_SLOT, COACH_SLOT] = PLAYER_SOURCE_SLOTS;

const PLAYER = "p-target" as never;
const raiders = { _id: "t-lv", name: "Raiders", location: "Las Vegas" };
const gsis = {
  slot: PLAYER_ID_SLOT,
  // F4: the ESPN id comes off with the NFL player id.
  alsoSlots: [ESPN_SLOT],
  birthDate: "1995-03-28",
  birthYear: 1995,
  stints: [{ team: raiders, fromYear: 2026, toYear: 2026 }],
};
const espn = { slot: ESPN_SLOT, alsoSlots: [], stints: [] };
const coach = { slot: COACH_SLOT, alsoSlots: [], stints: [] };

beforeEach(() => {
  preview = undefined;
  undoFootballLink.mockReset();
});

const mount = (onUndone = vi.fn()) => {
  render(<FootballUndoLink playerId={PLAYER} playerName="Josh Jacobs" onUndone={onUndone} />);
  return onUndone;
};

describe("FootballUndoLink", () => {
  it("shows nothing while loading or when the player holds no football link", () => {
    const { container, rerender } = render(
      <FootballUndoLink playerId={PLAYER} playerName="Josh Jacobs" onUndone={vi.fn()} />,
    );
    expect(container.textContent).toBe("");
    preview = null;
    rerender(<FootballUndoLink playerId={PLAYER} playerName="Josh Jacobs" onUndone={vi.fn()} />);
    expect(container.textContent).toBe("");
  });

  it("offers one take-off per link, named in the merge refusal's words", () => {
    preview = { links: [gsis, espn, coach] };
    mount();
    expect(screen.getByText("Linked: NFL player id · ESPN id · NFL coach link")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Take off NFL player and ESPN ids",
      "Take off ESPN id",
      "Take off NFL coach link",
    ]);
  });

  it("lists what the NFL player id takes with it, and sends exactly that", async () => {
    preview = { links: [gsis, espn] };
    undoFootballLink.mockResolvedValue({ status: "undone", asked: true });
    const onUndone = mount();
    fireEvent.click(screen.getByRole("button", { name: "Take off NFL player and ESPN ids" }));
    const dialog = screen.getByRole("dialog", {
      name: "Take Josh Jacobs's NFL player and ESPN ids off?",
    });
    expect(within(dialog).getByText("Everything listed here comes off the player. No cards change.")).toBeTruthy();
    const items = within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual([
      "The NFL player id",
      "The ESPN id",
      "Birth date: March 28, 1995",
      "Birth year: 1995",
      "Las Vegas Raiders · 2026–2026",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, take it off" }));
    });
    expect(undoFootballLink).toHaveBeenCalledWith({
      playerId: "p-target",
      slot: PLAYER_ID_SLOT,
      expect: { birthDate: "1995-03-28", stints: [{ teamId: "t-lv", fromYear: 2026, toYear: 2026 }] },
    });
    expect(onUndone).toHaveBeenCalledWith(
      true,
      "NFL player id taken off. nflverse's question about who this is appears below.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the ESPN id comes off alone", async () => {
    preview = { links: [espn] };
    undoFootballLink.mockResolvedValue({ status: "undone", asked: false });
    const onUndone = mount();
    fireEvent.click(screen.getByRole("button", { name: "Take off ESPN id" }));
    const dialog = screen.getByRole("dialog", { name: "Take Josh Jacobs's ESPN id off?" });
    expect(within(dialog).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["The ESPN id"]);
    expect(within(dialog).getByText("This comes off the player. No cards change.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, take it off" }));
    });
    expect(undoFootballLink).toHaveBeenCalledWith({
      playerId: "p-target",
      slot: ESPN_SLOT,
      expect: { stints: [] },
    });
    expect(onUndone).toHaveBeenCalledWith(false, "ESPN id taken off.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a refusal stays in the dialog, and Cancel returns focus to the button that opened it", async () => {
    preview = { links: [coach] };
    undoFootballLink.mockRejectedValue(
      new ConvexError("The player changed since you opened this. Close and try again."),
    );
    const onUndone = mount();
    const trigger = screen.getByRole("button", { name: "Take off NFL coach link" });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Yes, take it off" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The player changed since you opened this. Close and try again.");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Yes, take it off" }).hasAttribute("disabled")).toBe(false),
    );
    expect(onUndone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Take off NFL coach link" }));
  });

  it("says so when the link is already gone", async () => {
    preview = { links: [espn] };
    undoFootballLink.mockResolvedValue({ status: "notLinked", asked: false });
    const onUndone = mount();
    fireEvent.click(screen.getByRole("button", { name: "Take off ESPN id" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, take it off" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This player doesn't have an ESPN id any more.",
    );
    expect(onUndone).not.toHaveBeenCalled();
  });

  it("says so in an alert when the preview shows the link gone before confirming", async () => {
    preview = { links: [espn] };
    const onUndone = vi.fn();
    const ui = () => <FootballUndoLink playerId={PLAYER} playerName="Josh Jacobs" onUndone={onUndone} />;
    const { rerender } = render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Take off ESPN id" }));
    // The link went while the dialog was up: the preview no longer lists it.
    preview = null;
    rerender(ui());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Yes, take it off" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This player doesn't have an ESPN id any more.",
    );
    expect(undoFootballLink).not.toHaveBeenCalled();
    expect(onUndone).not.toHaveBeenCalled();
  });

  it("goes inert while another undo dialog is up, and reports its own dialog opening and closing", () => {
    preview = { links: [espn] };
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <FootballUndoLink
        playerId={PLAYER}
        playerName="Josh Jacobs"
        onUndone={vi.fn()}
        otherDialogOpen
        onOpenChange={onOpenChange}
      />,
    );
    const trigger = screen.getByText("Take off ESPN id", { selector: "button" });
    expect(trigger.closest("[inert]")).not.toBeNull();
    rerender(
      <FootballUndoLink playerId={PLAYER} playerName="Josh Jacobs" onUndone={vi.fn()} onOpenChange={onOpenChange} />,
    );
    expect(trigger.closest("[inert]")).toBeNull();
    fireEvent.click(trigger);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});
