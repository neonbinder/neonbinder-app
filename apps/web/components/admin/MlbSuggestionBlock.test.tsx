/**
 * NEO-677 — the MLB suggestion block, the "Needs review" toggle and list.
 *
 * `convex/react` is module-mocked and routed by the (string-mocked) function
 * reference, as PlayerManagement.test.tsx does. The two writes are spies.
 */
import { act, fireEvent, render as renderBare, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

const render = (ui: ReactElement, entry = "/") =>
  renderBare(ui, {
    wrapper: ({ children }) => (
      <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
    ),
  });

vi.mock("../../convex/_generated/api", () => ({
  api: {
    mlbSyncSuggestions: {
      forTarget: "mlbSyncSuggestions.forTarget",
      pendingTargets: "mlbSyncSuggestions.pendingTargets",
      listPending: "mlbSyncSuggestions.listPending",
      approve: "mlbSyncSuggestions.approve",
      dismiss: "mlbSyncSuggestions.dismiss",
    },
    teams: { parentClubLabels: "teams.parentClubLabels" },
  },
}));

let rowsForTarget: unknown[] = [];
let pendingTargets: { targetIds: string[]; capped: boolean } | undefined;
let parentLabels: unknown[] | undefined;
/** The arguments each `listPending` read was asked with (NEO-907). */
const listPendingArgs: unknown[] = [];
const mockApprove = vi.fn();
const mockDismiss = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (ref === "mlbSyncSuggestions.listPending") listPendingArgs.push(args);
    if (ref === "mlbSyncSuggestions.forTarget") return rowsForTarget;
    if (ref === "mlbSyncSuggestions.pendingTargets") return pendingTargets;
    if (ref === "teams.parentClubLabels") return parentLabels;
    return undefined;
  },
  useMutation: (ref: string) =>
    ref === "mlbSyncSuggestions.approve" ? mockApprove : mockDismiss,
}));

import {
  MlbReviewList,
  MlbReviewToggle,
  MlbSuggestionBlock,
  useMlbReview,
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
  pendingTargets = undefined;
  listPendingArgs.length = 0;
  parentLabels = undefined;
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
      row({
        kind: "teamName",
        targetId: "t1",
        targetName: "Athletics",
        targetLocation: "Oakland",
        mlbLocation: "Sacramento",
        mlbName: "Athletics",
      }),
    ];
    block();
    const text = screen.getByRole("group", { name: "MLB suggestion: new name" }).textContent;
    expect(text).toContain("New name: ours Oakland Athletics, MLB from 2026 Sacramento Athletics");
    // No years supplied: it claims the add, never the end of the old era.
    expect(text).toContain("Adds Sacramento Athletics as a new team from 2026.");
    expect(text).not.toContain("ends in");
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

  it("teamName: says the old era ends only when approving would end it", () => {
    rowsForTarget = [
      row({
        kind: "teamName",
        targetId: "t1",
        targetName: "Athletics",
        targetLocation: "Oakland",
        mlbLocation: "Sacramento",
        mlbName: "Athletics",
      }),
    ];
    const ends = "Adds Sacramento Athletics as a new team from 2026; Oakland Athletics ends in 2025.";
    const { unmount } = render(
      <MlbSuggestionBlock targetId={TARGET} ours={{ yearsActive: { from: 1968 } }} />,
    );
    expect(screen.getByRole("group").textContent).toContain(ends);
    unmount();
    // Already closed, or only began this season: approving leaves it alone.
    for (const yearsActive of [{ from: 1968, to: 2020 }, { from: 2026 }]) {
      const again = render(<MlbSuggestionBlock targetId={TARGET} ours={{ yearsActive }} />);
      expect(screen.getByRole("group").textContent).not.toContain("ends in");
      again.unmount();
    }
  });

  it("teamName: a team with no Active from year says so up front, and the server's refusal shows", async () => {
    rowsForTarget = [
      row({
        kind: "teamName",
        targetId: "t1",
        targetName: "Athletics",
        targetLocation: "Oakland",
        mlbLocation: "Sacramento",
        mlbName: "Athletics",
      }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    const text = screen.getByRole("group").textContent;
    expect(text).toContain("Fill in Active from to add the new name.");
    expect(text).not.toContain("Adds Sacramento Athletics");
    expect(text).not.toContain("ends in");
    // The buttons keep their names; the refusal comes back as the error line.
    mockApprove.mockRejectedValueOnce(
      new ConvexError("Fill in this team's Active from year first."),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add the new name from 2026" }));
    });
    const alert = within(
      screen.getByRole("group", { name: /MLB suggestion: new name/ }),
    ).getByRole("alert");
    expect(alert.textContent).toBe("Fill in this team's Active from year first.");
    // After the buttons, inside the suggestion's own frame.
    const group = screen.getByRole("group", { name: /MLB suggestion: new name/ });
    expect(group.lastElementChild).toBe(alert);
    expect(screen.getByRole("button", { name: "Keep ours" })).toBeTruthy();
  });

  it("teamName: after the add, the status line offers to open the new team, keeping review mode", async () => {
    rowsForTarget = [
      row({
        kind: "teamName",
        targetId: "t1",
        targetName: "Athletics",
        targetLocation: "Oakland",
        mlbLocation: "Sacramento",
        mlbName: "Athletics",
      }),
    ];
    mockApprove.mockResolvedValue({ status: "approved", teamId: "t-new" });
    render(<MlbSuggestionBlock targetId={TARGET} ours={{ yearsActive: { from: 1968 } }} />, "/catalog/teams?team=t1&review=1");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add the new name from 2026" }));
    });
    const status = screen.getByText(/^Added Sacramento Athletics from 2026\./);
    expect(status.textContent).toBe("Added Sacramento Athletics from 2026. Open Sacramento Athletics");
    const link = within(status).getByRole("link", { name: "Open Sacramento Athletics" });
    expect(link.getAttribute("href")).toBe("/catalog/teams?team=t-new&review=1");
    expect(document.activeElement).toBe(status);
  });

  it("teamName: outside review mode the link carries only the team", async () => {
    rowsForTarget = [row({ kind: "teamName", targetId: "t1", mlbLocation: "Sacramento", mlbName: "Athletics" })];
    mockApprove.mockResolvedValue({ status: "approved", teamId: "t-new" });
    render(<MlbSuggestionBlock targetId={TARGET} ours={{ yearsActive: { from: 1968 } }} />, "/catalog/teams?team=t1");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add the new name from 2026" }));
    });
    expect(screen.getByRole("link", { name: "Open Sacramento Athletics" }).getAttribute("href")).toBe(
      "/catalog/teams?team=t-new",
    );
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
    ).toContain("Parent club: MLB San Diego Padres");
    expect(screen.getByRole("button", { name: "Approve parent club" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss parent club" })).toBeTruthy();
    unmount();

    rowsForTarget = [row({ kind: "teamParentClub" })];
    block();
    expect(screen.getByRole("group").textContent).toContain("Parent club: MLB no parent club");
  });

  it("teamParentClub: shows ours for the season, or none", () => {
    rowsForTarget = [row({ kind: "teamParentClub" })];
    parentLabels = [{ _id: "t7", name: "Mariners", location: "Seattle" }];
    const { unmount } = render(
      <MlbSuggestionBlock
        targetId={TARGET}
        ours={{ parentClubs: [{ parentTeamId: "t7" as never, fromYear: 2010, toYear: 2025 }] }}
      />,
    );
    // 2026 is outside the only entry: none.
    expect(screen.getByRole("group").textContent).toContain("Parent club: ours for 2026 none, MLB no parent club");
    unmount();
    const inSeason = render(
      <MlbSuggestionBlock
        targetId={TARGET}
        ours={{ parentClubs: [{ parentTeamId: "t7" as never, fromYear: 2010 }] }}
      />,
    );
    expect(screen.getByRole("group").textContent).toContain("Parent club: ours for 2026 Seattle Mariners, MLB no parent club");
    inSeason.unmount();
    // Without the caller's data, our side is left out of the line.
    render(<MlbSuggestionBlock targetId={TARGET} />);
    expect(screen.getByRole("group").textContent).not.toContain("ours");
  });

  it("playerName: Use MLB's name approves, Keep ours dismisses", async () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    block();
    const named = screen.getByRole("group", { name: "MLB suggestion: name" }).textContent;
    expect(named).toContain("Name: ours Ken Griffey, MLB Ken Griffey Jr.");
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
    const { unmount } = render(
      <MlbSuggestionBlock targetId={TARGET} ours={{ birthDate: "1970-01-02" }} />,
    );
    const born = screen.getByRole("group", { name: "MLB suggestion: birth date" }).textContent;
    expect(born).toContain("Birth date: ours January 2, 1970, MLB November 21, 1969");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss birth date" }));
    });
    expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    unmount();

    rowsForTarget = [row({ kind: "playerBirthDate" })];
    const { container } = block();
    expect(container.textContent).toBe("");
  });

  it("playerBirthDate: says none when we have no date, and hosts the panel's note under the question", () => {
    rowsForTarget = [row({ kind: "playerBirthDate", mlbBirthDate: "1969-11-21" })];
    render(
      <MlbSuggestionBlock
        targetId={TARGET}
        ours={{}}
        birthDateNote={<p>Our birth year doesn&apos;t match our stored birth date (1970)</p>}
      />,
    );
    const group = screen.getByRole("group", { name: "MLB suggestion: birth date" });
    expect(group.textContent).toContain("Birth date: ours none, MLB November 21, 1969");
    const note = screen.getByText("Our birth year doesn't match our stored birth date (1970)");
    // Beneath the question, outside its frame.
    expect(group.contains(note)).toBe(false);
    expect(group.nextElementSibling).toBe(note);
  });

  it("hosts no note under another kind of question", () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    render(<MlbSuggestionBlock targetId={TARGET} birthDateNote={<p>a note</p>} />);
    expect(screen.queryByText("a note")).toBeNull();
  });

  describe("playerIdentity", () => {
    it("hides MLB's summary list from a screen reader (the lead sentence already says it), except outside baseball", () => {
      rowsForTarget = [
        row({ kind: "playerIdentity", mlbName: "Will Smith", mlbBirthDate: "1995-03-28", otherPlayers: [] }),
      ];
      const { container, unmount } = block();
      expect(container.querySelector("dl")?.getAttribute("aria-hidden")).toBe("true");
      unmount();
      rowsForTarget = [
        row({ kind: "playerIdentity", reason: "holderOutsideSport", mlbName: "Will Smith", otherPlayers: [] }),
      ];
      const outside = block();
      expect(outside.container.querySelector("dl")?.getAttribute("aria-hidden")).toBeNull();
    });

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
      ).toContain(
        "MLB's 2026 roster has Will Smith (born March 28, 1995) on the Los Angeles Dodgers roster. Who is this?",
      );
      const radios = screen.getAllByRole("radio");
      expect(radios.map((r) => r.closest("label")?.textContent)).toEqual([
        "Ken Griffey (this player)",
        "Will Smith, born 1989",
        "A new player",
      ]);
      // Every option shows its year when we know it.
      expect(screen.getAllByRole("radio").every((r) => r.closest("label")?.className.includes("min-h-6"))).toBe(true);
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

    it("a refusal lands inside its own group, after the buttons", async () => {
      rowsForTarget = [identity];
      block();
      fireEvent.click(screen.getByRole("radio", { name: "A new player" }));
      mockApprove.mockRejectedValueOnce(new ConvexError("That player is not on file."));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Link Will Smith" }));
      });
      const group = screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" });
      const alert = within(group).getByRole("alert");
      expect(alert.textContent).toBe("That player is not on file.");
      expect(group.lastElementChild).toBe(alert);
    });

    it("says a manager is that season's manager of the club, and a draft pick is a draft pick (NEO-678)", () => {
      rowsForTarget = [{ ...identity, source: "manager" }];
      const { unmount } = render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      expect(
        screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" })
          .textContent,
      ).toContain(
        "MLB lists Will Smith (born March 28, 1995) as the 2026 manager of the Los Angeles Dodgers. Who is this?",
      );
      expect(screen.getByText("Manager", { selector: "dt" })).toBeTruthy();
      unmount();
      rowsForTarget = [{ ...identity, source: "manager", rosterTeam: undefined }];
      const noTeam = render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      expect(
        screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" })
          .textContent,
      ).toContain("MLB lists Will Smith (born March 28, 1995) as a 2026 manager. Who is this?");
      expect(screen.getByText("Manager", { selector: "dt" })).toBeTruthy();
      noTeam.unmount();
      rowsForTarget = [{ ...identity, source: "draft", rosterTeam: undefined }];
      render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      expect(
        screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" })
          .textContent,
      ).toContain("MLB lists Will Smith (born March 28, 1995) as a 2026 draft pick. Who is this?");
      expect(screen.getByText("Draft", { selector: "dt" })).toBeTruthy();
    });

    it("says Manager on a candidate's manager stint", () => {
      rowsForTarget = [
        {
          ...identity,
          otherPlayers: [
            {
              _id: "p-other",
              name: "Will Smith",
              birthYear: 1989,
              stints: [
                { team: { _id: "t2", name: "Dodgers", location: "Los Angeles" }, fromYear: 2020, toYear: 2022 },
                { team: { _id: "t2", name: "Dodgers", location: "Los Angeles" }, fromYear: 2025, toYear: 2025, role: "manager" },
              ],
            },
          ],
        },
      ];
      render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      const lines = Array.from(document.querySelectorAll("ul li")).map((li) => li.textContent);
      expect(lines).toContain("Los Angeles Dodgers 2020–2022");
      expect(lines).toContain("Los Angeles Dodgers 2025–2025 · Manager");
    });

    it("says a coach is a coach of the club, with the Coach label, in any sport (NEO-858)", async () => {
      rowsForTarget = [{ ...identity, source: "coach" }];
      const { unmount } = render(
        <MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />,
      );
      const group = screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" });
      expect(group.textContent).toContain(
        "MLB lists Will Smith (born March 28, 1995) as a 2026 coach of the Los Angeles Dodgers. Who is this?",
      );
      expect(screen.getByText("Coach", { selector: "dt" })).toBeTruthy();
      unmount();
      rowsForTarget = [{ ...identity, source: "coach", rosterTeam: undefined }];
      const noTeam = render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      expect(
        screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" })
          .textContent,
      ).toContain("MLB lists Will Smith (born March 28, 1995) as a 2026 coach. Who is this?");
      noTeam.unmount();

      rowsForTarget = [{ ...identity, source: "coach" }];
      block();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Dismiss Will Smith" }));
      });
      expect(document.activeElement?.textContent).toBe("Dismissed the 2026 coach question.");
    });

    it("says Coach on a candidate's coach stint, and keeps Manager on a manager stint beside it (NEO-858)", () => {
      rowsForTarget = [
        {
          ...identity,
          source: "coach",
          otherPlayers: [
            {
              _id: "p-other",
              name: "Will Smith",
              birthYear: 1989,
              stints: [
                { team: { _id: "t2", name: "Dodgers", location: "Los Angeles" }, fromYear: 2024, toYear: 2024, role: "coach" },
                { team: { _id: "t2", name: "Dodgers", location: "Los Angeles" }, fromYear: 2025, toYear: 2025, role: "manager" },
              ],
            },
          ],
        },
      ];
      render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
      const lines = Array.from(document.querySelectorAll("ul li")).map((li) => li.textContent);
      expect(lines).toContain("Los Angeles Dodgers 2024–2024 · Coach");
      expect(lines).toContain("Los Angeles Dodgers 2025–2025 · Manager");
    });

    it("shows the player's own birth year on its option, and leaves the team out when MLB names none", () => {
      rowsForTarget = [{ ...identity, rosterTeam: undefined, mlbBirthDate: undefined }];
      render(<MlbSuggestionBlock targetId={TARGET} ours={{ birthYear: 1995 }} />);
      const group = screen.getByRole("group", { name: "MLB suggestion: which player for Will Smith" });
      expect(group.textContent).toContain("MLB's 2026 roster has Will Smith. Who is this?");
      expect(screen.getAllByRole("radio")[0].closest("label")?.textContent).toBe(
        "Ken Griffey, born 1995 (this player)",
      );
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
    expect(
      within(screen.getByRole("group", { name: /MLB suggestion: parent club/ })).getByRole(
        "alert",
      ).textContent,
    ).toBe("That parent club is not on file.");
  });

  it("NAME_TAKEN says so and links to the other player", async () => {
    rowsForTarget = [row({ kind: "playerName", mlbName: "Ken Griffey Jr." })];
    mockApprove.mockRejectedValue(new ConvexError("NAME_TAKEN:p-else"));
    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use MLB's name" }));
    });
    const alert = within(
      screen.getByRole("group", { name: /MLB suggestion: name/ }),
    ).getByRole("alert");
    expect(alert.textContent).toContain("Another player already has that name.");
    expect(
      within(alert).getByRole("link", { name: "Open that player" }).getAttribute("href"),
    ).toBe("/catalog/players?player=p-else");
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
    // Fits the w-40 slot at "Needs review (100+)" widths.
    expect(toggle.className).toContain("whitespace-nowrap");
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
    // Long names wrap rather than clip, and nothing carries a title for clipped text.
    const first = screen.getByRole("button", { name: "Oakland Athletics" });
    expect(first.querySelectorAll("[title]")).toHaveLength(0);
    expect(first.querySelectorAll(".truncate")).toHaveLength(0);
    expect(first.querySelector(".wrap-anywhere")).toBeTruthy();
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
    // A search or filter that hid every row says so, instead.
    rerender(
      <MlbReviewList variant="player" rows={[]} capped={false} filteredOut selectedId={null} onOpen={() => {}} />,
    );
    expect(screen.getByText("Nothing here matches that filter.")).toBeTruthy();
    expect(screen.queryByText("Nothing to review.")).toBeNull();
    rerender(<MlbReviewList variant="team" rows={rows} capped selectedId={null} onOpen={() => {}} />);
    expect(screen.getByText(/Showing the first 3\. Settle some/)).toBeTruthy();
  });
});

describe("useMlbReview", () => {
  function Probe({ sportId }: { sportId?: string } = {}) {
    const review = useMlbReview("players", sportId as never);
    const location = useLocation();
    return (
      <div>
        <p>{`count:${review.count === undefined ? "loading" : `${review.count.count}${review.count.capped ? "+" : ""}`}`}</p>
        <p>{`on:${review.on}`}</p>
        <p>{`url:${location.search}`}</p>
        <button type="button" onClick={() => review.setOn(!review.on)}>
          flip
        </button>
      </div>
    );
  }

  it("counts players with a pending suggestion, once each", () => {
    // Two suggestions on one player, one on another: the badged targets are two.
    pendingTargets = { targetIds: ["p1", "p2"], capped: false };
    const { unmount } = render(<Probe />);
    expect(screen.getByText("count:2")).toBeTruthy();
    unmount();
    pendingTargets = { targetIds: ["p1", "p2"], capped: true };
    render(<Probe />);
    expect(screen.getByText("count:2+")).toBeTruthy();
  });

  it("keeps review mode in the URL beside the other params, with replace", () => {
    pendingTargets = { targetIds: ["p1"], capped: false };
    render(<Probe />, "/catalog/players?player=p1");
    expect(screen.getByText("on:false")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "flip" }));
    expect(screen.getByText("on:true")).toBeTruthy();
    expect(screen.getByText("url:?player=p1&review=1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "flip" }));
    expect(screen.getByText("url:?player=p1")).toBeTruthy();
  });

  it("asks the list for the sport it was given, and for none when it has none (NEO-907)", () => {
    pendingTargets = { targetIds: ["p1"], capped: false };
    const { unmount } = render(<Probe />, "/catalog/players?review=1");
    expect(listPendingArgs.at(-1)).toEqual({ screen: "players" });
    unmount();
    render(<Probe sportId="sport-hockey" />, "/catalog/players?review=1");
    expect(listPendingArgs.at(-1)).toEqual({ screen: "players", sportId: "sport-hockey" });
  });

  it("never reads the list while review is off, whatever the sport (NEO-907)", () => {
    pendingTargets = { targetIds: ["p1"], capped: false };
    render(<Probe sportId="sport-hockey" />, "/catalog/players");
    expect(listPendingArgs).toEqual([]);
  });

  it("opens in review mode from a pasted link, and drops the param once nothing is left", () => {
    pendingTargets = { targetIds: ["p1"], capped: false };
    const { unmount } = render(<Probe />, "/catalog/players?review=1");
    expect(screen.getByText("on:true")).toBeTruthy();
    unmount();
    pendingTargets = { targetIds: [], capped: false };
    render(<Probe />, "/catalog/players?player=p1&review=1");
    expect(screen.getByText("on:false")).toBeTruthy();
    expect(screen.getByText("url:?player=p1")).toBeTruthy();
  });
});

// NEO-678 — a manager stint the nightly wrote beside a playing stint.
describe("MlbSuggestionBlock: managerPlayingOverlap", () => {
  const ducks = { _id: "t-ducks", name: "RubberDucks", location: "Akron" };
  const overlap = (extra: Record<string, unknown> = {}) =>
    row({
      kind: "managerPlayingOverlap",
      targetName: "Greg Dicenzo",
      overlapTeam: ducks,
      playingStints: [{ fromYear: 2026, toYear: 2026 }],
      ...extra,
    });

  it("says which playing stint sits beside which manager season, years as Career history prints them", () => {
    rowsForTarget = [overlap({ playingStints: [{ fromYear: 2026, toYear: 2026 }, { fromYear: 2024 }, {}] })];
    block();
    const group = screen.getByRole("group", {
      name: "MLB suggestion: playing and managing with the Akron RubberDucks",
    });
    expect(group.textContent).toBe(
      "Greg Dicenzo has a playing stint with the Akron RubberDucks (2026–2026, 2024–present, years unknown), and MLB lists them as the 2026 manager." +
        "Remove playing stintKeep both",
    );
  });

  it("a coach overlap says Playing and coaching, and a 2026 coach (NEO-858)", async () => {
    rowsForTarget = [overlap({ overlapRole: "coach" })];
    block();
    const group = screen.getByRole("group", {
      name: "MLB suggestion: playing and coaching with the Akron RubberDucks",
    });
    expect(group.textContent).toBe(
      "Greg Dicenzo has a playing stint with the Akron RubberDucks (2026–2026), and MLB lists them as a 2026 coach." +
        "Remove playing stintKeep both",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep both stints with the Akron RubberDucks" }));
    });
    expect(document.activeElement?.textContent).toBe("Kept both stints with the Akron RubberDucks.");
  });

  it("lists a coach overlap under Playing and coaching, beside a manager one without repeating (NEO-858)", () => {
    render(
      <MlbReviewList
        variant="player"
        rows={[
          overlap({ _id: "x", targetId: "p1", overlapRole: "coach" }),
          overlap({ _id: "y", targetId: "p1" }),
          overlap({ _id: "z", targetId: "p1", overlapRole: "coach" }),
        ] as never}
        capped={false}
        selectedId={null}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Playing and coaching, Playing and managing")).toBeTruthy();
  });

  it("Remove playing stint approves; Keep both dismisses; each names the team", async () => {
    rowsForTarget = [overlap()];
    const { unmount } = block();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Remove playing stint with the Akron RubberDucks" }),
      );
    });
    expect(mockApprove).toHaveBeenCalledWith({ suggestionId: "s1" });
    expect(document.activeElement?.textContent).toBe(
      "Removed the playing stint with the Akron RubberDucks.",
    );
    unmount();

    block();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep both stints with the Akron RubberDucks" }));
    });
    expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    expect(document.activeElement?.textContent).toBe("Kept both stints with the Akron RubberDucks.");
  });

  it("lists the player in the review queue under its own label", () => {
    render(
      <MlbReviewList
        variant="player"
        rows={[overlap({ _id: "x", targetId: "p1" })] as never}
        capped={false}
        selectedId={null}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Greg Dicenzo" })).toBeTruthy();
    expect(screen.getByText("Playing and managing")).toBeTruthy();
  });
});

describe("MlbSuggestionBlock: another source's questions (NEO-771)", () => {
  const raiders = { _id: "t-lv", name: "Raiders", location: "Las Vegas" };
  const coach = row({
    kind: "playerIdentity",
    syncSource: "nflverse",
    source: "manager",
    mlbName: "Bill Callahan",
    season: 2019,
    rosterTeam: raiders,
    weeks: { first: 6, last: 17 },
    otherPlayers: [
      {
        _id: "p-other",
        name: "Bill Callahan",
        birthYear: 1956,
        stints: [{ team: raiders, fromYear: 2002, toYear: 2003, role: "manager" }],
      },
    ],
  });

  it("names nflverse where an MLB row names MLB, and an MLB row still says MLB beside it", () => {
    rowsForTarget = [
      row({ _id: "s-nfl", kind: "playerName", syncSource: "nflverse", mlbName: "Kenny Griffey" }),
      row({ _id: "s-mlb", kind: "playerBirthDate", mlbBirthDate: "1969-11-21" }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    const nfl = screen.getByRole("group", { name: "nflverse suggestion: name" });
    expect(Array.from(nfl.querySelectorAll("p")).map((p) => p.textContent)).toContain(
      "Name: ours Ken Griffey, nflverse Kenny Griffey",
    );
    expect(within(nfl).getByRole("button", { name: "Use nflverse's name" })).toBeTruthy();
    const mlb = screen.getByRole("group", { name: "MLB suggestion: birth date" });
    expect(Array.from(mlb.querySelectorAll("p")).map((p) => p.textContent)).toContain(
      "Birth date: ours none, MLB November 21, 1969",
    );
  });

  it("a coach question shows the team, the season and the weeks, in the sport's own word", () => {
    rowsForTarget = [coach];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    const group = screen.getByRole("group", { name: "nflverse suggestion: which player for Bill Callahan" });
    expect(group.textContent).toContain(
      "nflverse lists Bill Callahan as the 2019 head coach of the Las Vegas Raiders, weeks 6–17. Who is this?",
    );
    expect(screen.getByText("nflverse name", { selector: "dt" })).toBeTruthy();
    expect(screen.getByText("Head coach", { selector: "dt" }).nextElementSibling?.textContent).toBe(
      "Las Vegas Raiders 2019, weeks 6–17",
    );
    const lines = Array.from(document.querySelectorAll("ul li")).map((li) => li.textContent);
    expect(lines).toContain("Las Vegas Raiders 2002–2003 · Head coach");
  });

  it("an MLB coach question keeps Manager even when the panel's sport has another label (M9)", () => {
    const { syncSource: _nfl, weeks: _weeks, ...mlbCoach } = coach as typeof coach & {
      syncSource?: string;
      weeks?: unknown;
    };
    rowsForTarget = [{ ...mlbCoach, rosterTeam: undefined }];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    const group = screen.getByRole("group", { name: "MLB suggestion: which player for Bill Callahan" });
    expect(group.textContent).toContain("MLB lists Bill Callahan as a 2019 manager. Who is this?");
    expect(screen.getByText("Manager", { selector: "dt" })).toBeTruthy();
    expect(screen.queryByText("Head coach", { selector: "dt" })).toBeNull();
    const lines = Array.from(document.querySelectorAll("ul li")).map((li) => li.textContent);
    expect(lines).toContain("Las Vegas Raiders 2002–2003 · Manager");
  });

  it("dismissing a coach question says which season's question, in the sport's word", async () => {
    rowsForTarget = [coach];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss Bill Callahan" }));
    });
    expect(mockDismiss).toHaveBeenCalledWith({ suggestionId: "s1" });
    expect(document.activeElement?.textContent).toBe("Dismissed the 2019 head coach question.");
  });

  it("one week reads as a week", () => {
    rowsForTarget = [{ ...coach, weeks: { first: 9, last: 9 } }];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    expect(
      screen.getByRole("group", { name: "nflverse suggestion: which player for Bill Callahan" }).textContent,
    ).toContain("as the 2019 head coach of the Las Vegas Raiders, week 9. Who is this?");
  });

  it("names CFBD where nflverse rows name nflverse (NEO-772)", () => {
    rowsForTarget = [
      row({ _id: "s-cfbd", kind: "playerName", syncSource: "cfbd", mlbName: "Kenny Griffey" }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    const cfbd = screen.getByRole("group", { name: "CFBD suggestion: name" });
    expect(Array.from(cfbd.querySelectorAll("p")).map((p) => p.textContent)).toContain(
      "Name: ours Ken Griffey, CFBD Kenny Griffey",
    );
    expect(within(cfbd).getByRole("button", { name: "Use CFBD's name" })).toBeTruthy();
  });

  it("a CFBD coach question reads team and season, with no weeks phrase (NEO-772)", () => {
    const { weeks: _weeks, ...noWeeks } = coach as typeof coach & { weeks?: unknown };
    rowsForTarget = [{ ...noWeeks, syncSource: "cfbd" }];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    const group = screen.getByRole("group", { name: "CFBD suggestion: which player for Bill Callahan" });
    expect(group.textContent).toContain(
      "CFBD lists Bill Callahan as the 2019 head coach of the Las Vegas Raiders. Who is this?",
    );
    expect(group.textContent).not.toMatch(/week|undefined/);
    expect(screen.getByText("CFBD name", { selector: "dt" })).toBeTruthy();
    expect(screen.getByText("Head coach", { selector: "dt" }).nextElementSibling?.textContent).toBe(
      "Las Vegas Raiders 2019",
    );
  });

  it("a college basketball question shows its source, the school and both years of the season (NEO-835)", () => {
    const herons = { _id: "t-ms", name: "Herons", location: "Marsh State" };
    rowsForTarget = [
      row({
        kind: "playerIdentity",
        syncSource: "hooprCollege",
        season: 2026,
        seasonFromYear: 2025,
        mlbName: "Quill Ferrent",
        rosterTeam: herons,
        otherPlayers: [],
      }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    const group = screen.getByRole("group", {
      name: "hoopR suggestion: which player for Quill Ferrent, 2025–2026 season",
    });
    expect(group.textContent).toContain(
      "hoopR's 2025–2026 roster has Quill Ferrent on the Marsh State Herons roster. Who is this?",
    );
    expect(screen.getByRole("radiogroup", { name: "Who is Quill Ferrent, 2025–2026 season" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link Quill Ferrent, 2025–2026 season" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss Quill Ferrent, 2025–2026 season" })).toBeTruthy();
    expect(group.textContent).not.toMatch(/Question \d of/);
    expect(screen.getByText("Roster", { selector: "dt" }).nextElementSibling?.textContent).toBe(
      "Marsh State Herons 2025–2026",
    );
  });

  it("a pro and a college question for one player: only the college one carries the season (NEO-835)", async () => {
    rowsForTarget = [
      row({ _id: "pro", kind: "playerIdentity", syncSource: "espnBasketball", season: 2026, mlbName: "D", otherPlayers: [] }),
      row({
        _id: "col",
        kind: "playerIdentity",
        syncSource: "hooprCollege",
        season: 2026,
        seasonFromYear: 2025,
        mlbName: "D",
        otherPlayers: [],
      }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    expect(screen.getByRole("group", { name: "hoopR suggestion: which player for D, 2025–2026 season" })).toBeTruthy();
    expect(screen.getByRole("group", { name: /^ESPN suggestion: which player for D$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss D, 2025–2026 season" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss D" })).toBeTruthy();
    expect(screen.queryByText(/^Question \d of \d$/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss D, 2025–2026 season" }));
    });
    expect(document.activeElement?.textContent).toBe("Dismissed D, 2025–2026 season.");
  });

  it("two college questions for one player and season are numbered, by name and on screen (NEO-835)", () => {
    rowsForTarget = [
      row({
        _id: "a",
        kind: "playerIdentity",
        syncSource: "hooprCollege",
        season: 2026,
        seasonFromYear: 2025,
        mlbName: "D",
        otherPlayers: [],
      }),
      row({
        _id: "b",
        kind: "playerIdentity",
        syncSource: "espnCollegeBasketball",
        season: 2026,
        seasonFromYear: 2025,
        mlbName: "D",
        otherPlayers: [],
      }),
      row({
        _id: "c",
        kind: "playerIdentity",
        syncSource: "hooprCollege",
        season: 2025,
        seasonFromYear: 2024,
        mlbName: "D",
        otherPlayers: [],
      }),
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} />);
    const one = screen.getByRole("group", {
      name: "hoopR suggestion: which player for D, 2025–2026 season, question 1 of 2",
    });
    const two = screen.getByRole("group", {
      name: "ESPN suggestion: which player for D, 2025–2026 season, question 2 of 2",
    });
    expect(screen.getAllByText("Question 1 of 2")).toHaveLength(1);
    expect(screen.getAllByText("Question 2 of 2")).toHaveLength(1);
    expect(one.textContent).toContain("Question 1 of 2");
    expect(two.textContent).toContain("Question 2 of 2");
    expect(screen.getByRole("radiogroup", { name: "Who is D, 2024–2025 season" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Who is D, 2025–2026 season, question 1 of 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link D, 2025–2026 season, question 2 of 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss D, 2025–2026 season, question 1 of 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss D, 2024–2025 season" })).toBeTruthy();
  });

  it("a college basketball coach question shows both years, and so does dismissing it (NEO-835)", async () => {
    const { weeks: _weeks, ...noWeeks } = coach as typeof coach & { weeks?: unknown };
    rowsForTarget = [
      {
        ...noWeeks,
        syncSource: "espnCollegeBasketball",
        season: 2026,
        seasonFromYear: 2025,
        mlbName: "Orson Pim",
        rosterTeam: { _id: "t-ms", name: "Herons", location: "Marsh State" },
        otherPlayers: [],
      },
    ];
    render(<MlbSuggestionBlock targetId={TARGET} ours={{}} managingStintLabel="Head coach" />);
    expect(
      screen.getByRole("group", {
        name: "ESPN suggestion: which player for Orson Pim, 2025–2026 season",
      }).textContent,
    ).toContain(
      "ESPN lists Orson Pim as the 2025–2026 head coach of the Marsh State Herons. Who is this?",
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Dismiss Orson Pim, 2025–2026 season" }),
      );
    });
    expect(document.activeElement?.textContent).toBe("Dismissed the 2025–2026 head coach question.");
  });

  it("a player outside football is told so in football's words", () => {
    rowsForTarget = [
      row({
        kind: "playerIdentity",
        syncSource: "nflverse",
        reason: "holderOutsideSport",
        mlbName: "Bo Jackson",
        otherPlayers: [],
      }),
    ];
    block();
    expect(
      screen.getByRole("group", { name: "nflverse suggestion: which player for Bo Jackson" }).textContent,
    ).toContain("nflverse lists Bo Jackson in football; Ken Griffey isn't in football here yet.");
  });
});
