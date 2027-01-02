/**
 * NEO-335 — the checklist header's one attention control, "N need you".
 *
 * It replaced three controls: the "N need attention" filter chip, the set-wide
 * "N cards need a team" Fill pill, and the "Fix them one at a time" link (plus
 * the post-commit banner's own call-to-action, pinned in CardChecklist.test.tsx).
 * Pinned here: what N counts (every attention kind, live), that it is the one
 * pill (pink or blue by the worst level present) and the only control in its row, that its visible text is its
 * accessible name, that it opens the walker only when pressed (click or Enter),
 * that a build holding the checklist holds it too, and that the grid is never
 * filtered any more.
 *
 * The walker itself is stubbed: its queue, order and done line are covered in
 * tidy/TidyUpWalk.test.tsx. Heavy children that play no part here are
 * stubbed so the mocked Convex surface stays small.
 */

import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import type { ParallelBuildRunner } from "./ParallelBuildPanel";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    // NEO-1122: closing Tidy Up asks the set's build queue to look again.
    setUp: { kick: "setUp.kick" },
    // NEO-681: the leaf settles its waiting names on first read (`useSettleLeafOnRead`).
    tidySettleTeamNames: { settleTeamNames: "tidySettleTeamNames.settleTeamNames" },
    careerCoverage: { careerGaps: "careerCoverage.careerGaps" },
    // NEO-743: the card-tag vocabulary, read once by the checklist (`useKnownTags`).
    attributeTags: { list: "attributeTags.list" },
    selectorOptions: {
      getCardChecklist: "getCardChecklist",
      getSelectorOptionById: "getSelectorOptionById",
      getAncestorChain: "getAncestorChain",
      fetchCardChecklist: "fetchCardChecklist",
      diffChecklistAgainstExisting: "diffChecklistAgainstExisting",
      resolveChecklistEntities: "resolveChecklistEntities",
      commitCardChecklist: "commitCardChecklist",
      addCustomCard: "addCustomCard",
    },
    checklistCandidates: {
      getReadyCandidates: "getReadyCandidates",
      discardCandidates: "discardCandidates",
    },
    marketplacePause: { getPausedPlatforms: "getPausedPlatforms" },
    // NEO-335: CardChecklist reads the set's skip records itself (for the
    // wizard's teams step), not only through the mocked SkippedNamesPanel.
    entityReviewSkips: { listForSet: "entityReviewSkips.listForSet" },
    // NEO-343: the search box's team and player names (skipped until the
    // field is focused, but the references still have to resolve).
    teams: { getManyByIds: "teams.getManyByIds" },
    players: { getManyByIds: "players.getManyByIds" },
  },
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    data: unknown[];
    itemContent: (index: number, item: unknown) => React.ReactNode;
  }) => <div>{data.map((item, i) => <div key={i}>{itemContent(i, item)}</div>)}</div>,
}));

// Children with their own Convex surfaces, none of which this file is about.
vi.mock("./CardChecklistItem", () => ({
  default: ({ card }: { card: { cardName: string } }) => <div>{card.cardName}</div>,
}));
vi.mock("./CardDetailPanel", () => ({ default: () => null }));
vi.mock("./CardPairingModal", () => ({ default: () => null }));
vi.mock("./sync-review-modal", () => ({
  default: () => null,
  needsSyncReview: () => false,
}));
vi.mock("./CrossListingImportModal", () => ({ default: () => null }));
// A visible stand-in, so "the walker opened" is observable without its queue.
vi.mock("./tidy/TidyUpWalk", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div role="dialog" aria-label="Walker stand-in">
      <button type="button" onClick={onClose}>
        Close walker
      </button>
    </div>
  ),
}));
vi.mock("./TeamPicker", () => ({ default: () => null }));
vi.mock("./PlayerPicker", () => ({ default: () => null }));

const state: {
  cards: unknown;
  refs: Set<string>;
  leafFeatures?: Record<string, string>;
  /** NEO-743: what `api.attributeTags.list` answers; undefined = not read yet. */
  tagRows?: Array<{ token: string; meaning: { kind: "named"; name: string } | { kind: "dropped" }; lastUpdated: number }>;
  leafMetadata?: Record<string, unknown>;
  /** NEO-1122: the leaf's ancestor chain (none: no set row to kick). */
  chain?: Array<{ _id: string; level: string; value: string }>;
  /** NEO-1122: every mutation is refused. A bare rejected promise, so one nobody catches fails the run. */
  refuseMutations?: boolean;
} = {
  cards: [],
  refs: new Set(),
};

const convexMutation = vi.fn(async (..._args: unknown[]) => undefined);
// One client for the life of the file, as the real hook returns.
const convexClient = {
  query: vi.fn(),
  action: vi.fn(),
  // Not the spy itself: a spy marks a rejected promise it returns as handled.
  mutation: (...args: unknown[]) => {
    const answer = convexMutation(...args);
    return state.refuseMutations ? Promise.reject(new Error("no")) : answer;
  },
};

vi.mock("convex/react", () => ({
  useQuery: (ref: string) => {
    state.refs.add(ref);
    if (ref === "getCardChecklist") return state.cards;
    if (ref === "attributeTags.list") return state.tagRows;
    if (ref === "getSelectorOptionById") {
      return { value: "Base", features: state.leafFeatures, metadata: state.leafMetadata };
    }
    if (ref === "getAncestorChain") return state.chain ?? [];
    if (ref === "getReadyCandidates") return null;
    if (ref === "getPausedPlatforms") return [];
    return undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
  useConvex: () => convexClient,
}));

import CardChecklist, { needsYouLabel } from "./CardChecklist";
import { EMPTY_SITTING, loadSitting, saveSitting } from "./tidy/walk-order";
import { SET_ROW_ACTION_TONE_CLASSES } from "./SetRowActionButton";

/**
 * The card checklist's fetch control. It has no aria-label (NEO-645), so its name is its
 * visible words, which change with the state: Fetch from Marketplaces, Fetching..., Saving..., Refresh.
 */
const SYNC_BUTTON = /^(Fetch from Marketplaces|Fetching\.\.\.|Saving\.\.\.|Refresh)$/;

const VARIANT_ID = "variant-1" as unknown as Id<"selectorOptions">;

/** No team, no marketplace lookup to wait for: `missingTeam`. */
function teamless(n: number, overrides: Record<string, unknown> = {}) {
  return {
    _id: `card-${n}` as unknown as Id<"cardChecklist">,
    selectorOptionId: VARIANT_ID,
    cardNumber: String(n),
    cardName: `Teamless ${n}`,
    platformData: {},
    lastUpdated: 1_000,
    ...overrides,
  };
}

/** Teamed, but its title is over the limit: attention WITHOUT `missingTeam`. */
function overLongTitle(n: number) {
  return teamless(n, {
    cardName: `Long title ${n}`,
    teamOnCardIds: ["team-1"],
    listingTitle: "x".repeat(200),
  });
}

/** Teamed, but a typed player name links to nobody: `unreviewedName`. */
function unlinkedName(n: number) {
  return teamless(n, {
    cardName: `Unlinked ${n}`,
    teamOnCardIds: ["team-1"],
    pendingPlayerNames: ["Somebody"],
  });
}

function settled(n: number) {
  return teamless(n, { cardName: `Settled ${n}`, teamOnCardIds: ["team-1"] });
}

/** BSC-linked, no team, lookup not back yet: NOT flagged (it may still answer). */
function awaitingLookup(n: number) {
  return teamless(n, {
    cardName: `Awaiting ${n}`,
    platformData: { bsc: { ref: `bsc-${n}` } },
  });
}

/** The browser's Back button. */
function BrowserBack() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Browser back
    </button>
  );
}

function ui(parallelRun?: ParallelBuildRunner) {
  return (
    <MemoryRouter>
      <BrowserBack />
      <CardChecklist
        variantId={VARIANT_ID}
        sourceChips={{}}
        sourceLabelMaps={{ bsc: {}, sportlots: {} }}
        parallelRun={parallelRun}
      />
    </MemoryRouter>
  );
}

const pill = (name: string | RegExp = /^\d+ needs? you(, \d+ to fix)?$/) =>
  screen.getByRole("button", { name });
const queryPill = () => screen.queryByRole("button", { name: /^\d+ needs? you(, \d+ to fix)?$/ });
/** The header's "N cards need you" live region — mounted even when empty. */
const attentionStatus = () =>
  document.querySelector<HTMLElement>('[role="status"][data-attention-status]');
const announcedStatus = () => attentionStatus()?.textContent ?? null;

describe("CardChecklist — the one 'N need you' control (NEO-335)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.leafFeatures = undefined;
    state.leafMetadata = undefined;
    state.tagRows = undefined;
    state.chain = undefined;
    state.refuseMutations = false;
    state.cards = [teamless(1), teamless(2), overLongTitle(3), unlinkedName(4), settled(5)];
  });

  it("starts the walk's sitting with the to-fix cards first (NEO-1086)", async () => {
    saveSitting(VARIANT_ID, { passed: ["card-1"], trail: ["card-1"], reviewing: [] });
    render(ui());
    fireEvent.click(pill());
    expect(await screen.findByRole("dialog", { name: "Walker stand-in" })).toBeTruthy();
    expect(loadSitting(VARIANT_ID)).toEqual({ ...EMPTY_SITTING, fixFirst: true });
  });

  it("swallows a build-queue ask that fails: nothing changes on screen (NEO-1122)", async () => {
    state.chain = [{ _id: "set-1", level: "setName", value: "Chrome" }];
    state.refuseMutations = true;
    render(ui());
    fireEvent.click(pill());
    await screen.findByRole("dialog", { name: "Walker stand-in" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close walker" }));
    });
    expect(convexMutation).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(pill()).toBeTruthy();
  });

  it.each([
    ["its own close", "Close walker"],
    ["the browser's Back", "Browser back"],
  ])("asks the set's build queue to look again, once, when Tidy Up closes by %s (NEO-1122)", async (_how, button) => {
    state.chain = [{ _id: "set-1", level: "setName", value: "Chrome" }];
    const view = render(ui());
    fireEvent.click(pill());
    expect(await screen.findByRole("dialog", { name: "Walker stand-in" })).toBeTruthy();
    expect(convexMutation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Walker stand-in" })).toBeNull());
    view.rerender(ui());
    expect(convexMutation.mock.calls).toEqual([["setUp.kick", { setId: "set-1" }]]);
  });

  it("leaves out a card whose cut title the leaf's Drop Team setting releases; a guest still counts (NEO-711)", () => {
    const TITLE = "2024 Topps Chrome #2 Mike Trout";
    const cut = (n: number, overrides: Record<string, unknown> = {}) => ({
      ...settled(n),
      playerIds: ["player-1"],
      listingTitle: TITLE,
      listingTitleTruncated: true,
      listingTitleCutReason: {
        title: TITLE,
        cut: { team: true, number: false },
        releasedBy: { team: true, number: false, both: true },
      },
      ...overrides,
    });
    state.cards = [teamless(1), cut(2), cut(3, { selectorOptionId: "home-2", isCrossListed: true })];
    const view = render(ui());
    expect(pill("3 need you, 1 to fix")).toBeTruthy();
    state.leafMetadata = { dropTeamWhenNecessary: true };
    view.rerender(ui());
    expect(pill("2 need you, 1 to fix")).toBeTruthy();
  });

  it("counts a card carrying an unknown tag as a check once the vocabulary is read, and drops it when the tag is named or dropped (NEO-743)", () => {
    const tagged = (n: number) => ({ ...settled(n), playerIds: ["player-1"], attributes: ["BKS"] });
    state.cards = [tagged(1), tagged(2), settled(3)];
    // Unread: nothing is claimed.
    const view = render(ui());
    expect(queryPill()).toBeNull();
    // Read, with no word for BKS: both tagged cards need a look, and none is to fix.
    state.tagRows = [];
    view.rerender(ui());
    expect(pill("2 need you").textContent).toBe("2 need you");
    // One definition settles every card carrying the token, with no per-card step.
    state.tagRows = [{ token: "BKS", meaning: { kind: "named", name: "Black Star" }, lastUpdated: 1 }];
    view.rerender(ui());
    expect(queryPill()).toBeNull();
    state.tagRows = [{ token: "BKS", meaning: { kind: "dropped" }, lastUpdated: 2 }];
    view.rerender(ui());
    expect(queryPill()).toBeNull();
  });

  it("counts a card whose print run differs from the leaf's default as a check, beside one to fix (NEO-710)", () => {
    state.leafFeatures = { defaultPrintRun: "99" };
    state.cards = [teamless(1), { ...settled(2), playerIds: ["player-1"], printRun: 50 }, settled(3)];
    render(ui());
    expect(pill("2 need you, 1 to fix").textContent).toBe("2 need you, 1 to fix");
  });

  it("counts every attention kind, not only missing teams, and wears the pink pill when any card is to fix", () => {
    render(ui());
    const control = pill("4 need you, 4 to fix");
    for (const cls of SET_ROW_ACTION_TONE_CLASSES.fix.split(" ")) {
      expect(control.classList.contains(cls)).toBe(true);
    }
    expect(control.classList.contains("bg-notice-warn-bg")).toBe(false);
    // SC 2.5.3: the visible text IS the name — no aria-label to drift from it.
    expect(control.getAttribute("aria-label")).toBeNull();
    expect(control.textContent).toBe("4 need you, 4 to fix");
    expect(control.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("is singular for one card", () => {
    state.cards = [teamless(1), settled(2)];
    render(ui());
    expect(pill("1 needs you, 1 to fix")).toBeTruthy();
  });

  it("is the only control in its row", () => {
    render(ui());
    const row = pill().parentElement!;
    expect(within(row).getAllByRole("button")).toEqual([pill()]);
  });

  it("retires the filter chip, the Fill teams pill and the 'Fix them one at a time' link", () => {
    render(ui());
    expect(screen.queryByRole("button", { name: /Show only cards needing attention/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /\bneeds? a team$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /one at a time/ })).toBeNull();
    expect(screen.queryByText(/need attention/)).toBeNull();
  });

  it("never filters the grid: flagged and settled rows both stay listed", () => {
    render(ui());
    fireEvent.click(pill());
    for (const name of ["Teamless 1", "Long title 3", "Unlinked 4", "Settled 5"]) {
      expect(screen.getByText(name)).toBeTruthy();
    }
  });

  it("does not count a BSC card whose team lookup has not come back", () => {
    state.cards = [awaitingLookup(1), teamless(2)];
    render(ui());
    expect(pill("1 needs you, 1 to fix")).toBeTruthy();
  });

  it("counts a card that only needs a check (blue) as well as one that needs a fix (pink)", () => {
    state.cards = [
      teamless(1),
      // Teamed and linked; its title was cut to fit: blue, "to check".
      settled(2),
      {
        ...settled(3),
        playerIds: ["player-1"],
        listingTitle: "2024 Topps Chrome #3 Somebody",
        listingTitleTruncated: true,
      },
    ];
    render(ui());
    expect(pill("2 need you, 1 to fix")).toBeTruthy();
  });

  describe("the pill takes its colour from the worst level present (Jason, NEO-645)", () => {
    const checkOnly = (n: number) => ({
      ...settled(n),
      playerIds: ["player-1"],
      listingTitle: `2024 Topps Chrome #${n} Somebody`,
      listingTitleTruncated: true,
    });
    const hasTone = (el: HTMLElement, tone: "fix" | "check") =>
      SET_ROW_ACTION_TONE_CLASSES[tone].split(" ").every((c) => el.classList.contains(c));

    it("is pink when any card is to fix, even beside cards that only need a check", () => {
      state.cards = [checkOnly(1), checkOnly(2), teamless(3)];
      render(ui());
      const control = pill("3 need you, 1 to fix");
      expect(hasTone(control, "fix")).toBe(true);
      expect(hasTone(control, "check")).toBe(false);
    });

    it("is blue when every card that needs a person only needs a check", () => {
      state.cards = [checkOnly(1), checkOnly(2), settled(3)];
      render(ui());
      const control = pill("2 need you");
      expect(hasTone(control, "check")).toBe(true);
      expect(hasTone(control, "fix")).toBe(false);
      // Still not amber, and the words are unchanged.
      expect(control.classList.contains("bg-notice-warn-bg")).toBe(false);
      expect(control.textContent).toBe("2 need you");
    });

    it("is no pill at all when nothing needs a person", () => {
      state.cards = [settled(1), settled(2)];
      render(ui());
      expect(queryPill()).toBeNull();
    });

    it("goes from blue to pink as soon as a to-fix card lands, without a remount", () => {
      state.cards = [checkOnly(1)];
      const { rerender } = render(ui());
      expect(hasTone(pill("1 needs you"), "check")).toBe(true);
      state.cards = [checkOnly(1), teamless(2)];
      rerender(ui());
      expect(hasTone(pill("2 need you, 1 to fix"), "fix")).toBe(true);
    });
  });

  it("says the split in the pill's own text when some cards are to fix, and not when none are", () => {
    // Pink and blue: the count first, then how many cannot be listed yet. The
    // text IS the accessible name (no aria-label), so a reader hears it too.
    state.cards = [
      teamless(1),
      teamless(2),
      {
        ...settled(3),
        playerIds: ["player-1"],
        listingTitle: "2024 Topps Chrome #3 Somebody",
        listingTitleTruncated: true,
      },
    ];
    const { unmount } = render(ui());
    const mixed = pill("3 need you, 2 to fix");
    expect(mixed.textContent).toBe("3 need you, 2 to fix");
    expect(mixed.getAttribute("aria-label")).toBeNull();
    // `N need you` still opens the name, so a match on the start finds it.
    expect(screen.getByRole("button", { name: /^\d+ need you/ })).toBe(mixed);
    unmount();

    // Blue only: nothing to fix, so nothing is split.
    state.cards = [
      {
        ...settled(1),
        playerIds: ["player-1"],
        listingTitle: "2024 Topps Chrome #1 Somebody",
        listingTitleTruncated: true,
      },
      {
        ...settled(2),
        playerIds: ["player-1"],
        listingTitle: "2024 Topps Chrome #2 Somebody",
        listingTitleTruncated: true,
      },
    ];
    render(ui());
    expect(pill("2 need you").textContent).toBe("2 need you");
  });

  it("renders nothing — not even the row label — when nothing needs a person", () => {
    state.cards = [settled(1), awaitingLookup(2)];
    render(ui());
    expect(queryPill()).toBeNull();
    expect(screen.queryByText("Attention")).toBeNull();
  });

  it("announces the count in a polite live region, since the pill's own text changes silently", () => {
    render(ui());
    const announced = screen
      .getAllByRole("status")
      .map((el) => el.textContent ?? "")
      .join(" | ");
    expect(announced).toContain("4 cards need you on this checklist");
  });

  it("follows the live rows: the count drops as cards are answered, and the row leaves at zero", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(ui());
      expect(pill("4 need you, 4 to fix")).toBeTruthy();

      state.cards = [settled(1), teamless(2), settled(3), settled(4), settled(5)];
      rerender(ui());
      // The pill is immediate; the announcement waits for the count to settle.
      expect(pill("1 needs you, 1 to fix")).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      expect(announcedStatus()).toBe("1 card needs you on this checklist");

      state.cards = [settled(1), settled(2)];
      rerender(ui());
      expect(queryPill()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("parks focus on the Sync button when the pill leaves while focused, instead of dropping it to body", () => {
    const { rerender } = render(ui());
    const button = pill("4 need you, 4 to fix");
    act(() => button.focus());
    expect(document.activeElement).toBe(button);

    // The last cards are answered elsewhere (a background lookup) while the
    // operator is standing on the pill.
    state.cards = [settled(1), settled(2)];
    rerender(ui());
    expect(queryPill()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: SYNC_BUTTON }));
  });

  it("leaves focus alone when the pill leaves while focus is elsewhere", () => {
    const { rerender } = render(ui());
    const sync = screen.getByRole("button", { name: SYNC_BUTTON }) as HTMLElement;
    act(() => sync.blur());
    expect(document.activeElement).toBe(document.body);
    state.cards = [settled(1), settled(2)];
    rerender(ui());
    expect(document.activeElement).toBe(document.body);
  });

  it("announces a burst of changes ONCE, with where the count landed", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(ui());
      expect(announcedStatus()).toBe("4 cards need you on this checklist");

      // Three fixes inside the debounce window.
      state.cards = [settled(1), teamless(2), teamless(3), teamless(4), settled(5)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(500);
      });
      state.cards = [settled(1), teamless(2), teamless(3), settled(4), settled(5)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(500);
      });
      state.cards = [settled(1), teamless(2), settled(3), settled(4), settled(5)];
      rerender(ui());
      // None of the intermediate counts was ever put in the region.
      expect(announcedStatus()).toBe("4 cards need you on this checklist");
      act(() => {
        vi.advanceTimersByTime(1499);
      });
      expect(announcedStatus()).toBe("4 cards need you on this checklist");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(announcedStatus()).toBe("1 card needs you on this checklist");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the live region mounted, empty, when nothing needs a person — so the first count after a save is read", () => {
    vi.useFakeTimers();
    try {
      state.cards = [settled(1), settled(2)];
      const { rerender } = render(ui());
      const region = attentionStatus();
      expect(region).not.toBeNull();
      expect(region!.textContent).toBe("");

      state.cards = [settled(1), teamless(2)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(1500);
      });
      // The SAME element, now carrying the count.
      expect(attentionStatus()).toBe(region);
      expect(region!.textContent).toBe("1 card needs you on this checklist");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open the walker on its own — not on mount, not when rows change", () => {
    const { rerender } = render(ui());
    expect(screen.queryByRole("dialog")).toBeNull();
    state.cards = [teamless(1), teamless(2), teamless(9)];
    rerender(ui());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the walker when clicked", () => {
    render(ui());
    fireEvent.click(pill());
    expect(screen.getByRole("dialog", { name: "Walker stand-in" })).toBeTruthy();
  });

  it("opens the walker on Enter — maestro-web's pressKey is a synthetic keydown with no default action", () => {
    render(ui());
    const control = pill();
    control.focus();
    fireEvent.keyDown(control, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Walker stand-in" })).toBeTruthy();
  });

  it("is held, described by the build note, and opens nothing while this checklist's own build is in flight", () => {
    const held: ParallelBuildRunner = {
      run: null,
      active: false,
      inFlight: new Set([VARIANT_ID as unknown as string]),
      start: vi.fn(),
      stop: vi.fn(),
      buildOne: vi.fn(),
    };
    render(ui(held));
    const control = pill();
    expect(control.getAttribute("aria-disabled")).toBe("true");
    // Mirrors CardChecklist.tsx's private `MANUAL_BUILD_NOTE_ID`.
    expect(control.getAttribute("aria-describedby")).toBe("parallel-build-own-note");
    fireEvent.click(control);
    fireEvent.keyDown(control, { key: "Enter" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/**
 * PR 451 (NEO-487) — the checklist's "Still looking up teams" status line.
 *
 * A card whose background team lookup is queued or in flight is nobody's to
 * answer yet, so the pill leaves it out; a set whose only open cards are
 * queued used to show nothing at all. Pinned: the line's text and role, that
 * it needs no pill, that it leaves when the queue drains, that a given-up
 * card hands over to the pill, that its number is throttled, that it stands
 * down while the walker (which says the same sentence) is open, and that it
 * reads nothing but the checklist subscription the page already holds.
 */
describe("CardChecklist — 'Still looking up teams' while the background lookup runs (PR 451)", () => {
  /** The always-mounted region; `textContent` is "" while idle. */
  const lookupRegion = () =>
    document.querySelector<HTMLElement>('[role="status"][data-team-lookup-status]');
  const lookupLine = (count: number, nothingToDo = true) =>
    screen
      .getAllByRole("status")
      .find(
        (el) =>
          el.textContent ===
          `Still looking up teams for ${count} ${count === 1 ? "card" : "cards"}.${nothingToDo ? " Nothing for you to do yet." : ""}`,
      );
  /** The lane gave up on it: stamped done, no team, the operator's now. */
  const gaveUp = (n: number) => ({
    ...awaitingLookup(n),
    teamCheckDoneAt: 2_000,
    teamCheckOutcome: "gaveUp",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    state.refs = new Set();
  });

  it("says how many cards are waiting, in a status region, when nothing else needs the operator", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2), awaitingLookup(3), settled(4)];
    render(ui());
    expect(queryPill()).toBeNull();
    const line = lookupLine(3);
    expect(line).toBeTruthy();
    expect(line).toBe(lookupRegion());
    expect(screen.getByText(/^Still looking up teams for 3 cards\./)).toBeTruthy();
  });

  it("is singular for one card, and keeps 'teams' (a card can carry more than one)", () => {
    state.cards = [awaitingLookup(1), settled(2)];
    render(ui());
    expect(lookupLine(1)).toBeTruthy();
  });

  it("never names a marketplace", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2)];
    render(ui());
    expect(lookupRegion()!.textContent).not.toMatch(/BuySportsCards|BSC|SportLots|eBay/i);
  });

  it("sits beside the pill when other cards need the operator too", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2), teamless(3)];
    render(ui());
    expect(pill("1 needs you, 1 to fix")).toBeTruthy();
    // NEO-645: "Nothing for you to do yet." would contradict the pill beside it.
    expect(lookupLine(2, false)).toBeTruthy();
    expect(lookupLine(2)).toBeUndefined();
    expect(lookupRegion()!.textContent).not.toMatch(/Nothing for you to do/);
  });

  it("brings 'Nothing for you to do yet.' back once the pill is gone", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2), teamless(3)];
    const { rerender } = render(ui());
    expect(lookupLine(2, false)).toBeTruthy();
    state.cards = [awaitingLookup(1), awaitingLookup(2), settled(3)];
    rerender(ui());
    expect(queryPill()).toBeNull();
    expect(lookupLine(2)).toBeTruthy();
  });

  it("keeps the region mounted and empty while nothing is waiting, so the first count is read", () => {
    state.cards = [settled(1)];
    const { rerender } = render(ui());
    const region = lookupRegion();
    expect(region).not.toBeNull();
    expect(region!.textContent).toBe("");
    expect(region!.childNodes.length).toBe(0);

    vi.useFakeTimers();
    try {
      state.cards = [settled(1), awaitingLookup(2), awaitingLookup(3)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(lookupRegion()).toBe(region);
      expect(lookupLine(2)).toBe(region);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves at once when the queue drains", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2)];
    const { rerender } = render(ui());
    expect(lookupLine(2)).toBeTruthy();
    state.cards = [settled(1), settled(2)];
    rerender(ui());
    expect(lookupRegion()!.textContent).toBe("");
  });

  it("hands a card the lookup gave up on to the pill", () => {
    state.cards = [awaitingLookup(1)];
    const { rerender } = render(ui());
    expect(lookupLine(1)).toBeTruthy();
    expect(queryPill()).toBeNull();

    state.cards = [gaveUp(1)];
    rerender(ui());
    expect(lookupRegion()!.textContent).toBe("");
    expect(pill("1 needs you, 1 to fix")).toBeTruthy();
  });

  it("moves its number at most every 5 s, so a screen reader is not read every answer", () => {
    vi.useFakeTimers();
    try {
      state.cards = [awaitingLookup(1), awaitingLookup(2), awaitingLookup(3), awaitingLookup(4)];
      const { rerender } = render(ui());
      expect(lookupLine(4)).toBeTruthy();

      // The first answer after a quiet spell shows on the next tick.
      state.cards = [settled(1), awaitingLookup(2), awaitingLookup(3), awaitingLookup(4)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(lookupLine(3)).toBeTruthy();

      // Two more a second apart: held, then delivered as the latest.
      state.cards = [settled(1), settled(2), awaitingLookup(3), awaitingLookup(4)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      state.cards = [settled(1), settled(2), settled(3), awaitingLookup(4)];
      rerender(ui());
      act(() => {
        vi.advanceTimersByTime(3999);
      });
      expect(lookupLine(3)).toBeTruthy();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(lookupLine(1)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stands down while the walker is open: its done line says the same sentence", () => {
    state.cards = [awaitingLookup(1), awaitingLookup(2), teamless(3)];
    render(ui());
    expect(lookupLine(2, false)).toBeTruthy();
    fireEvent.click(pill());
    expect(screen.getByRole("dialog", { name: "Walker stand-in" })).toBeTruthy();
    expect(lookupRegion()!.textContent).toBe("");
  });

  it("reads only the subscriptions the checklist already held — no new query, no lookup started", () => {
    state.cards = [settled(1)];
    const first = render(ui());
    const before = new Set(state.refs);
    first.unmount();

    state.refs = new Set();
    state.cards = [awaitingLookup(1), awaitingLookup(2)];
    render(ui());
    expect(lookupLine(2)).toBeTruthy();
    expect([...state.refs].sort()).toEqual([...before].sort());
  });
});

describe("needsYouLabel", () => {
  it("is the count alone with nothing to fix", () => {
    expect(needsYouLabel(1)).toBe("1 needs you");
    expect(needsYouLabel(4, 0)).toBe("4 need you");
  });

  it("adds the to-fix count after a middle dot, always leading with the count", () => {
    expect(needsYouLabel(1, 1)).toBe("1 needs you, 1 to fix");
    expect(needsYouLabel(12, 3)).toBe("12 need you, 3 to fix");
    expect(needsYouLabel(12, 3)).toMatch(/^\d+ need you/);
  });
});
