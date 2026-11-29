/**
 * NEO-677 — the MLB suggestion block, the "Needs review" toggle and list.
 *
 * `convex/react` is module-mocked and routed by the (string-mocked) function
 * reference, as PlayerManagement.test.tsx does. The two writes are spies.
 */
import { act, fireEvent, render as renderBare, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

const render = (ui: ReactElement) => renderBare(ui, { wrapper: MemoryRouter });

vi.mock("../../convex/_generated/api", () => ({
  api: {
    mlbSyncSuggestions: {
      forTarget: "mlbSyncSuggestions.forTarget",
      approve: "mlbSyncSuggestions.approve",
      dismiss: "mlbSyncSuggestions.dismiss",
    },
  },
}));

let rowsForTarget: unknown[] = [];
const mockApprove = vi.fn();
const mockDismiss = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (ref === "mlbSyncSuggestions.forTarget") return rowsForTarget;
    return undefined;
  },
  useMutation: (ref: string) =>
    ref === "mlbSyncSuggestions.approve" ? mockApprove : mockDismiss,
}));

import {
  MlbReviewList,
  MlbReviewToggle,
  MlbSuggestionBlock,
} from "./MlbSuggestionBlock";

const TARGET = "p-target" as never;

const base = { targetId: "p-target", targetName: "Ken Griffey", season: 2026 };
const row = (extra: Record<string, unknown>) => ({
  _id: "s1",
  ...base,
  ...extra,
});

beforeEach(() => {
  rowsForTarget = [];
  mockApprove.mockReset().mockResolvedValue({ status: "approved" });
  mockDismiss.mockReset().mockResolvedValue({ status: "dismissed" });
});

const block = (onOpenPlayer?: Parameters<typeof MlbSuggestionBlock>[0]["onOpenPlayer"]) =>
  render(<MlbSuggestionBlock targetId={TARGET} onOpenPlayer={onOpenPlayer} />);

describe("MlbSuggestionBlock", () => {
  it("renders nothing for a target with no suggestions", () => {
    const { container } = block();
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("teamName: says what MLB calls the team, approves and dismisses", async () => {
    rowsForTarget = [
      row({ kind: "teamName", targetId: "t1", mlbLocation: "Sacramento", mlbName: "Athletics" }),
    ];
    block();
    expect(
      screen.getByText("MLB calls this team Sacramento Athletics from 2026."),
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add the new name from 2026" }));
    });
    expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1" });
    // The status line takes focus, so a screen reader reads it from there; it
    // carries no live-region role of its own.
    const status = screen.getByText("Added Sacramento Athletics from 2026.");
    expect(status.getAttribute("role")).toBeNull();
    expect(document.activeElement).toBe(status);
  });

  it("teamName: Keep ours dismisses", async () => {
    rowsForTarget = [row({ kind: "teamName", mlbLocation: "Sacramento", mlbName: "Athletics" })];
    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep ours" }));
    });
    expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    expect(mockApprove).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe(
      "Kept our name. Sacramento Athletics is saved as an alias.",
    );
  });

  it("teamParentClub: names the parent, or says there is none", () => {
    rowsForTarget = [
      row({
        kind: "teamParentClub",
        mlbParentTeam: { _id: "t9", name: "Padres", location: "San Diego", colors: { primary: "#2f241d", secondary: "#ffc425" } },
      }),
    ];
    const { unmount } = block();
    expect(screen.getByText("San Diego Padres")).toBeTruthy();
    expect(
      screen.getByRole("group", { name: "MLB suggestion: parent club" }).textContent,
    ).toContain("MLB lists San Diego Padres as the parent club in 2026.");
    expect(screen.getByRole("button", { name: "Approve parent club" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss parent club" })).toBeTruthy();
    unmount();

    rowsForTarget = [row({ kind: "teamParentClub" })];
    block();
    expect(screen.getByText("MLB lists no parent club in 2026.")).toBeTruthy();
  });

  it("playerName: Use MLB's name approves, Keep ours dismisses", async () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    block();
    expect(screen.getByText("MLB lists him as Ken Griffey Jr..")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use MLB's name" }));
    });
    expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1" });
    expect(document.activeElement?.textContent).toBe(
      "Now named Ken Griffey Jr.. The old name is saved as an alias.",
    );
  });

  it("playerBirthDate: shows the date; with no MLB date it renders nothing", async () => {
    rowsForTarget = [row({ kind: "playerBirthDate", mlbBirthDate: "1969-11-21" })];
    const { unmount } = block();
    expect(screen.getByText("MLB has the birth date as November 21, 1969.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss birth date" }));
    });
    expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    unmount();

    rowsForTarget = [row({ kind: "playerBirthDate" })];
    const { container } = block();
    expect(container.textContent).toBe("");
  });

  describe("playerIdentity", () => {
    const identity = row({
      kind: "playerIdentity",
      mlbName: "Will Smith",
      mlbBirthDate: "1995-03-28",
      rosterTeam: { _id: "t2", name: "Dodgers", location: "Los Angeles" },
      otherPlayers: [{ _id: "p-other", name: "Will Smith", birthYear: 1989 }],
    });

    it("offers the target, the others and a new player; Link waits for a pick", async () => {
      rowsForTarget = [identity];
      const onOpenPlayer = vi.fn();
      block(onOpenPlayer);
      expect(
        screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" })
          .textContent,
      ).toContain("MLB's Will Smith, born March 28, 1995 on Los Angeles Dodgers in 2026 could be:");
      const radios = screen.getAllByRole("radio");
      expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
        "Ken Griffey (this player)",
        "Will Smith, born 1989",
        "A new player",
      ]);
      const link = screen.getByRole("button", { name: "Link Will Smith" }) as HTMLButtonElement;
      // Held with aria-disabled, never native disabled, and the reason is on
      // screen and describes the button.
      expect(link.disabled).toBe(false);
      expect(link.getAttribute("aria-disabled")).toBe("true");
      const hint = screen.getByText("Pick who this is first.");
      expect(link.getAttribute("aria-describedby")).toBe(hint.id);
      fireEvent.click(link);
      expect(mockApprove).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("radio", { name: "Will Smith, born 1989" }));
      expect(link.getAttribute("aria-disabled")).toBeNull();
      expect(link.getAttribute("aria-describedby")).toBeNull();
      expect(screen.queryByText("Pick who this is first.")).toBeNull();
      mockApprove.mockResolvedValue({ status: "approved", playerId: "p-other" });
      await act(async () => {
        fireEvent.click(link);
      });
      expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1", choice: "p-other" });
      // Another player's panel replaces this block, so the result goes with it.
      expect(onOpenPlayer).toHaveBeenCalledWith("p-other", "Linked Will Smith.");
      expect(document.activeElement?.textContent).toBe("Linked Will Smith.");
    });

    it("A new player sends choice new and follows the player it made", async () => {
      rowsForTarget = [identity];
      const onOpenPlayer = vi.fn();
      block(onOpenPlayer);
      fireEvent.click(screen.getByRole("radio", { name: "A new player" }));
      mockApprove.mockResolvedValue({ status: "approved", playerId: "p-new" });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Link Will Smith" }));
      });
      expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1", choice: "new" });
      expect(onOpenPlayer).toHaveBeenCalledWith("p-new", "Added Will Smith as a new player.");
      expect(document.activeElement?.textContent).toBe("Added Will Smith as a new player.");
    });

    it("holderOutsideSport: one line, only the target radio (never preselected), no new player, Link and Dismiss", async () => {
      rowsForTarget = [
        row({
          kind: "playerIdentity",
          reason: "holderOutsideSport",
          mlbName: "Will Smith",
          mlbBirthDate: "1995-03-28",
          rosterTeam: { _id: "t2", name: "Dodgers", location: "Los Angeles" },
          otherPlayers: [],
        }),
      ];
      const onOpenPlayer = vi.fn();
      block(onOpenPlayer);
      const group = screen.getByRole("group", {
        name: "MLB suggestion: which player for Will Smith",
      });
      expect(group.textContent).toContain(
        "MLB lists Will Smith in baseball; Ken Griffey isn't in baseball here yet.",
      );
      expect(group.textContent).not.toContain("could be:");
      const radios = screen.getAllByRole("radio") as HTMLInputElement[];
      expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
        "Ken Griffey (this player)",
      ]);
      expect(screen.queryByRole("radio", { name: "A new player" })).toBeNull();
      // Not preselected: Link still waits for the pick.
      expect(radios[0].checked).toBe(false);
      const link = screen.getByRole("button", { name: "Link Will Smith" });
      expect(link.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByText("Pick who this is first.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Dismiss Will Smith" })).toBeTruthy();

      fireEvent.click(radios[0]);
      await act(async () => {
        fireEvent.click(link);
      });
      expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1", choice: "p-target" });
      // The same player stays open: the result is in the block.
      expect(onOpenPlayer).not.toHaveBeenCalled();
      expect(document.activeElement?.textContent).toBe("Linked Will Smith.");
    });

    it("linking the player already open keeps the result in the block", async () => {
      rowsForTarget = [identity];
      const onOpenPlayer = vi.fn();
      block(onOpenPlayer);
      fireEvent.click(screen.getByRole("radio", { name: "Ken Griffey (this player)" }));
      mockApprove.mockResolvedValue({ status: "approved", playerId: "p-target" });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Link Will Smith" }));
      });
      expect(onOpenPlayer).toHaveBeenCalledWith("p-target", undefined);
      expect(document.activeElement?.textContent).toBe("Linked Will Smith.");
    });

    it("holds the radios while a write is in flight", async () => {
      rowsForTarget = [identity];
      let release: (v: unknown) => void = () => {};
      mockApprove.mockReturnValue(new Promise((r) => (release = r)));
      block();
      const mine = screen.getByRole("radio", { name: "Ken Griffey (this player)" });
      const other = screen.getByRole("radio", { name: "A new player" });
      fireEvent.click(mine);
      fireEvent.click(screen.getByRole("button", { name: "Link Will Smith" }));
      expect(mine.getAttribute("aria-disabled")).toBe("true");
      expect((mine as HTMLInputElement).disabled).toBe(false);
      fireEvent.click(other);
      expect((other as HTMLInputElement).checked).toBe(false);
      expect((mine as HTMLInputElement).checked).toBe(true);
      await act(async () => release({ status: "approved" }));
    });

    it("Dismiss settles it without a choice", async () => {
      rowsForTarget = [identity];
      block();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Dismiss Will Smith" }));
      });
      expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    });
  });

  it("stale says Already settled.", async () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    mockApprove.mockResolvedValue({ status: "stale" });
    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use MLB's name" }));
    });
    expect(document.activeElement?.textContent).toBe("Already settled.");
  });

  it("shows a refusal's own text in an alert", async () => {
    rowsForTarget = [row({ kind: "teamParentClub" })];
    mockApprove.mockRejectedValue(new ConvexError("That parent club is not on file."));
    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve parent club" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("That parent club is not on file.");
  });

  it("NAME_TAKEN says so and links to the other player", async () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    mockApprove.mockRejectedValue(new ConvexError("NAME_TAKEN:p-else"));
    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use MLB's name" }));
    });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Another player already has that name.");
    expect(
      within(alert).getByRole("link", { name: "Open that player" }).getAttribute("href"),
    ).toBe("/admin/players?player=p-else");
  });

  it("holds every button with aria-disabled while a write is in flight, focus kept", async () => {
    rowsForTarget = [
      row({ kind: "playerName", mlbName: "Ken Griffey Jr." }),
      { _id: "s2", ...base, kind: "playerBirthDate", mlbBirthDate: "1969-11-21" },
    ];
    let release: (v: unknown) => void = () => {};
    mockApprove.mockReturnValue(new Promise((r) => (release = r)));
    block();
    const approve = screen.getByRole("button", { name: "Use MLB's name" });
    approve.focus();
    fireEvent.click(approve);
    for (const b of screen.getAllByRole("button")) {
      expect((b as HTMLButtonElement).disabled).toBe(false);
      expect(b.getAttribute("aria-disabled")).toBe("true");
    }
    // Focus stays on the button that was pressed, and a second press is a no-op.
    expect(document.activeElement).toBe(approve);
    fireEvent.click(approve);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss birth date" }));
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(mockDismiss).not.toHaveBeenCalled();
    await act(async () => release({ status: "approved" }));
    for (const b of screen.getAllByRole("button")) {
      expect(b.getAttribute("aria-disabled")).toBeNull();
    }
  });
});

describe("MlbReviewToggle", () => {
  it("keeps its slot but drops the button at zero", () => {
    const { container, rerender } = render(
      <MlbReviewToggle count={{ count: 0, capped: false }} pressed={false} onToggle={() => {}} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.firstElementChild?.className).toContain("w-40");
    rerender(
      <MlbReviewToggle count={{ count: 3, capped: false }} pressed onToggle={() => {}} />,
    );
    const toggle = screen.getByRole("button", { name: "Needs review (3)" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("parks focus on the scope select when the count empties under the button", () => {
    const select = document.createElement("select");
    document.body.appendChild(select);
    const ref = { current: select };
    const { rerender } = render(
      <MlbReviewToggle count={{ count: 2, capped: false }} pressed={false} onToggle={() => {}} parkFocusRef={ref} />,
    );
    const toggle = screen.getByRole("button", { name: "Needs review (2)" });
    act(() => toggle.focus());
    expect(document.activeElement).toBe(toggle);
    rerender(
      <MlbReviewToggle count={{ count: 0, capped: false }} pressed={false} onToggle={() => {}} parkFocusRef={ref} />,
    );
    expect(document.activeElement).toBe(select);
    select.remove();
  });

  it("leaves focus alone when the count empties and the button was not focused", () => {
    const select = document.createElement("select");
    document.body.appendChild(select);
    const ref = { current: select };
    const { rerender } = render(
      <MlbReviewToggle count={{ count: 2, capped: false }} pressed={false} onToggle={() => {}} parkFocusRef={ref} />,
    );
    rerender(
      <MlbReviewToggle count={{ count: 0, capped: false }} pressed={false} onToggle={() => {}} parkFocusRef={ref} />,
    );
    expect(document.activeElement).not.toBe(select);
    select.remove();
  });

  it("marks a capped count with a plus and toggles on click", () => {
    const onToggle = vi.fn();
    render(
      <MlbReviewToggle count={{ count: 500, capped: true }} pressed={false} onToggle={onToggle} />,
    );
    const toggle = screen.getByRole("button", { name: "Needs review (500+)" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe("MlbReviewList", () => {
  const rows = [
    { _id: "a", kind: "teamName", targetId: "t1", targetName: "Athletics", targetLocation: "Oakland", season: 2026 },
    { _id: "b", kind: "teamParentClub", targetId: "t1", targetName: "Athletics", targetLocation: "Oakland", season: 2026 },
    { _id: "c", kind: "teamParentClub", targetId: "t2", targetName: "Aces", season: 2026 },
  ] as never;

  it("lists each target once, named by itself, and opens it", () => {
    const onOpen = vi.fn();
    render(
      <MlbReviewList variant="team" rows={rows} capped={false} selectedId="t2" onOpen={onOpen} />,
    );
    const items = screen.getAllByRole("button");
    expect(items).toHaveLength(2);
    expect(screen.getByRole("list")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Oakland Athletics" }).getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Aces" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByText("New name, Parent club")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Oakland Athletics" }));
    expect(onOpen).toHaveBeenCalledWith("t1");
  });

  it("says when it is loading, empty or capped", () => {
    const { rerender } = render(
      <MlbReviewList variant="player" rows={undefined} capped={false} selectedId={null} onOpen={() => {}} />,
    );
    expect(screen.getByText("Loading suggestions…")).toBeTruthy();
    rerender(<MlbReviewList variant="player" rows={[]} capped={false} selectedId={null} onOpen={() => {}} />);
    expect(screen.getByText("Nothing to review.")).toBeTruthy();
    rerender(<MlbReviewList variant="team" rows={rows} capped selectedId={null} onOpen={() => {}} />);
    expect(screen.getByText(/Showing the first 3\. Settle some/)).toBeTruthy();
  });
});
