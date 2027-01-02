/**
 * NEO-645 — the walk's footer, keys, order and end screen.
 *
 * The tiles and the card face are other builders' files and have their own
 * tests: here each is a stub, and one of them registers an inline part so the
 * Escape ordering can be driven. Router, URL, history and the sitting are real.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, useEffect, useRef, useState } from "react";
import { MemoryRouter, Router, parsePath, useLocation, useNavigate, useNavigationType, useSearchParams, type Location, type To } from "react-router";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../convex/_generated/api", () => ({
  api: {
    tidyCards: {
      cardContext: "cardContext",
      saveCard: "saveCard",
      linkOnOpen: "linkOnOpen",
      linkOnOpenCards: "linkOnOpenCards",
      applySetNameToTitles: "applySetNameToTitles",
      applyVariation: "applyVariation",
    },
    selectorOptions: {
      updateCard: "updateCard",
      tidyLeafFacts: "tidyLeafFacts",
      deleteCard: "deleteCard",
      previewListingTitle: "previewListingTitle",
    },
    // The real Listing title tile, when a test asks for it (`realTitleTile`).
    titleDrops: { setTitleDrop: "setTitleDrop" },
    tidyLookups: {
      enqueue: "enqueue",
      retry: "retryLookup",
      runNow: "runNow",
      forgetLeaf: "forgetLeaf",
      nameLookup: "nameLookup",
    },
    drillPath: { resolveDrillPath: "resolveDrillPath" },
  },
}));

// Nothing in the walk asks the server on demand; any call that does lands here.
const { convexQuery } = vi.hoisted(() => ({
  convexQuery: vi.fn(async (_ref: unknown, _args: unknown): Promise<unknown> => undefined),
}));

const saveCard = vi.fn();
const updateCard = vi.fn();
// What the real Listing title tile's preview query answers (undefined: still loading).
let titlePreview: unknown;
const deleteCard = vi.fn(async (_args: unknown): Promise<null> => null);
type Linked = { printed: string; player: string }[] | null;
const linkOnOpen = vi.fn(async (_args: unknown): Promise<Linked> => null);
const tidyLeafFacts = vi.fn(async (): Promise<unknown> => ({ gateItems: [] }));
type Bulk = { linked: { cardId: string; printed: string; player: string }[]; unvisited: string[] };
const linkOnOpenCards = vi.fn(async (_args: unknown): Promise<Bulk> => ({ linked: [], unvisited: [] }));
const enqueue = vi.fn(async (args: unknown) => ((args as { items: unknown[] }).items ?? []).map((_, i) => `row-${i}`));
const runNow = vi.fn(async (_args: unknown): Promise<null> => null);
const forgetLeaf = vi.fn(async (_args: unknown): Promise<null> => null);

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    // The drill hook above the walk (NEO-645 race test): every id in the URL is real.
    if (ref === "resolveDrillPath") return (args as { ids: string[] }).ids.map((_id) => ({ _id }));
    if (ref === "previewListingTitle") return titlePreview;
    if (ref === "cardContext") {
      const { cardId } = args as { cardId: string };
      return {
        cardId,
        names: [],
        players: [{ playerId: "p1", name: "Mike Trout", stints: [], stintsMore: false, sportId: "s" }],
        playersMore: false,
        teams: [],
        linkedFor: [],
      };
    }
    return undefined;
  },
  useMutation: (ref: string) =>
    ref === "saveCard"
      ? saveCard
      : ref === "updateCard"
        ? updateCard
        : ref === "deleteCard"
          ? deleteCard
          : ref === "linkOnOpen"
            ? linkOnOpen
            : ref === "linkOnOpenCards"
              ? linkOnOpenCards
              : ref === "enqueue"
                ? enqueue
                : ref === "forgetLeaf"
                  ? forgetLeaf
                  : vi.fn(),
  useAction: (ref: string) =>
    ref === "tidyLeafFacts" ? tidyLeafFacts : ref === "runNow" ? runNow : vi.fn(),
  useConvex: () => ({ query: convexQuery }),
}));

vi.mock("./TidyCardFace", () => ({ default: () => <div data-testid="face" /> }));
vi.mock("./tiles/SourcesDisagreeTile", () => ({ default: () => <div data-testid="tile-sources" /> }));
// A tile's level is what the walk's "next pink tile" reads off the page.
let playerLevel: "fix" | "plain" = "plain";
// What the pink tile's first control is, and when it arrives: `late` mounts it
// after the card is shown (a tile whose controls wait for the card's context).
let playerControl: "button" | "combobox" | "edit" | "gone" | "marked" | "unmarked-first" | "pencil-only" = "button";
// NEO-706: what the "edit" stub's inline text edit saves with, and what it announces.
const saveNames = vi.fn(async (_text: string): Promise<void> => {});
let playerControlLate = false;
// A late control arrives when the test says so, never on a wall-clock timer:
// under load a timer can fire before the assertions that precede the arrival.
let arriveLate: (() => void) | null = null;
const comboboxFocus = { quiet: null as boolean | null };
// Off, the stub team tile answers without telling the walk: the focus repair for
// a tile that has not been taught to (an unmounted button must not strand focus).
let teamCallsAnswered = true;
vi.mock("./tiles/PlayerTile", async () => {
  const { default: InlineTextEdit } = await import("../../forms/InlineTextEdit");
  const { useInlinePart } = await import("./inline-stack");
  const { useAnswered } = await import("./answered");
  return {
  default: function PlayerTile() {
    const [ready, setReady] = useState(!playerControlLate);
    const [open, setOpen] = useState(false);
    const editRef = useRef<{ cancel: () => void; focusField: () => void } | null>(null);
    const answered = useAnswered();
    // NEO-842: the lead button the tile marks, and the one that replaces it.
    const [suggested, setSuggested] = useState(false);
    useInlinePart(open, () => editRef.current?.cancel());
    useEffect(() => {
      if (ready) return;
      arriveLate = () => setReady(true);
      return () => {
        arriveLate = null;
      };
    }, [ready]);
    return (
      <section data-testid="tile-player" data-tidy-level={playerLevel}>
        {/* NEO-842: the real tile's shape: a marked pencil region first, then the controls. */}
        {ready && (playerControl === "marked" || playerControl === "unmarked-first" || playerControl === "pencil-only") && (
          <>
            <div data-tidy-focus="last">
              <button type="button">Edit names stub</button>
            </div>
            {playerControl !== "pencil-only" && <button type="button">Unmarked control</button>}
            {playerControl === "marked" &&
              (suggested ? (
                <button type="button" data-tidy-focus="first">
                  Suggested lead
                </button>
              ) : (
                <button type="button" data-tidy-focus="first" onClick={() => setSuggested(true)}>
                  Marked lead
                </button>
              ))}
          </>
        )}
        {ready && playerControl === "edit" && (
          <InlineTextEdit
            ref={editRef}
            currentValue="Mike Trout"
            editLabel="Edit names"
            fieldLabel="Names on this card"
            onBusyChange={setOpen}
            onSave={saveNames}
            onSaved={() => answered("Saved the names.", { keepFocus: true })}
          />
        )}
        {ready &&
          playerControl !== "gone" &&
          playerControl !== "edit" &&
          playerControl !== "marked" &&
          playerControl !== "unmarked-first" &&
          playerControl !== "pencil-only" &&
          (playerControl === "combobox" ? (
            createElement("input", {
              role: "combobox",
              "aria-label": "Find a player",
              defaultValue: "Mike Trout",
              onFocus: (e: { currentTarget: HTMLElement }) => {
                comboboxFocus.quiet = e.currentTarget.hasAttribute("data-quiet-focus");
              },
            })
          ) : (
            <button type="button">Player control</button>
          ))}
      </section>
    );
  },
  };
});
// The real Card name tile when a test asks for it, the stub otherwise.
let realCardName = false;
vi.mock("./tiles/CardNameTile", async () => {
  const actual = await vi.importActual<typeof import("./tiles/CardNameTile")>("./tiles/CardNameTile");
  return {
    default: (props: React.ComponentProps<typeof actual.default>) =>
      realCardName ? <actual.default {...props} /> : <div data-testid="tile-card-name" />,
  };
});
// NEO-657: a tile's before-save hook, when a test sets one (the open "+ Add stint" form's).
let careerBeforeSave: ((wrote: (playerId: string, teamId: string) => void) => Promise<boolean>) | null = null;
vi.mock("./tiles/CareerTile", async () => {
  const { useBeforeSave } = await import("./before-save");
  const { useWalkMemory } = await import("./walk-memory");
  return {
    default: function CareerTile({ row }: { row: { _id: string } }) {
      useBeforeSave(careerBeforeSave !== null, (wrote) => careerBeforeSave!(wrote));
      // NEO-842: what the career form tells the walk when the operator empties it (Clear, or by hand).
      const memory = useWalkMemory();
      return (
        <div data-testid="tile-career">
          <button type="button" onClick={() => memory.setGapCleared(row._id, "p1", "t1", true)}>
            Clear gap t1 stub
          </button>
          <button type="button" onClick={() => memory.setGapCleared(row._id, "p1", "t2", true)}>
            Clear gap t2 stub
          </button>
        </div>
      );
    },
  };
});
// NEO-694: what an "Apply to all" does to the walk's memory while its call is in flight.
let endApply: (() => void) | null = null;
vi.mock("./tiles/TeamTile", async () => {
  const { useAnswered } = await import("./answered");
  const { useWalkMemory } = await import("./walk-memory");
  return {
    // The shape of "No team on this card": the pressed button leaves the page,
    // and the tile says it was answered (what every real tile does).
    default: function TeamTile({ setNoTeam }: { setNoTeam?: boolean }) {
      const [answered, setAnswered] = useState(false);
      const onAnswered = useAnswered();
      const memory = useWalkMemory();
      return (
        <div data-testid="tile-team" data-set-no-team={setNoTeam ? "yes" : "no"}>
          <button type="button" onClick={() => (endApply = memory.beginResolving(["b"]))}>
            Apply to card b
          </button>
          <button type="button" onClick={() => (endApply = memory.beginResolving(["b", "c"]))}>
            Apply to cards b and c
          </button>
          {answered ? (
            <p>No team on this card: saved</p>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAnswered(true);
                if (teamCallsAnswered) onAnswered("Saved Padres.");
              }}
            >
              No team on this card
            </button>
          )}
        </div>
      );
    },
  };
});
vi.mock("./tiles/AutographTile", () => ({ default: () => <div data-testid="tile-autograph" /> }));
vi.mock("./tiles/PrintRunTile", () => ({ default: () => <div data-testid="tile-print-run" /> }));
vi.mock("./tiles/UnknownTagTile", async () => {
  const { useAnswered } = await import("./answered");
  return {
    // NEO-743: the one tile whose answer is shown, not only spoken.
    default: function UnknownTagTile() {
      const onAnswered = useAnswered();
      return (
        <div data-testid="tile-unknown-tag">
          <button type="button" onClick={() => onAnswered("Named BKS: Black Star.", { tag: true })}>
            Answer as a tag
          </button>
          <button type="button" onClick={() => onAnswered("Saved Padres.")}>
            Answer as anything else
          </button>
        </div>
      );
    },
  };
});
vi.mock("./tiles/MoreAboutTile", () => ({ default: () => <div data-testid="tile-more" /> }));
// NEO-831: the real Caption tile is pinned in CaptionTile.test.tsx.
// NEO-862: the real Caption tile when a test asks for it, the stub otherwise.
let realCaptionTile = false;
vi.mock("./tiles/CaptionTile", async () => {
  const actual = await vi.importActual<typeof import("./tiles/CaptionTile")>("./tiles/CaptionTile");
  return {
    default: (props: React.ComponentProps<typeof actual.default>) =>
      realCaptionTile ? <actual.default {...props} /> : <div data-testid="tile-caption" />,
  };
});
// NEO-839: the real Listing title tile when a test asks for it, the stub otherwise.
let realTitleTile = false;
vi.mock("./tiles/TitleTile", async () => {
  const actual = await vi.importActual<typeof import("./tiles/TitleTile")>("./tiles/TitleTile");
  const { useInlinePart } = await import("./inline-stack");
  const { useWalkHold } = await import("./before-save");
  // NEO-839: the real tile's hold (a title in the box over 80 that was never stored) is pinned in
  // TitleTile.test.tsx; here a button stands for it, and, like the real tile, it is one body per
  // card, so a hold never rides on to the next card.
  function BoxHold() {
    const [on, setOn] = useState(false);
    useWalkHold(on);
    return (
      <button type="button" aria-pressed={on} onClick={() => setOn((v) => !v)}>
        Box over 80
      </button>
    );
  }
  // NEO-711: the real tile's chips are pinned in TitleTile.test.tsx; this stub
  // shows whether the open card's title is still a stop, and the checklist
  // settings the walk hands the tile.
  function StubTitleTile({
    row,
    attention,
    titleDrops,
  }: {
    row: { _id: string };
    attention: { items: Array<{ kind: string }> };
    titleDrops?: { team: boolean; number: boolean };
  }) {
    const [open, setOpen] = useState(false);
    useInlinePart(open, () => setOpen(false));
    return (
      <div
        data-testid="tile-title"
        data-cut={attention.items.some((i) => i.kind === "titleCut") ? "yes" : "no"}
        data-drops={titleDrops ? `team=${titleDrops.team} number=${titleDrops.number}` : "none"}
      >
        <button type="button" onClick={() => setOpen(true)}>
          Open the editor
        </button>
        {open && <span>Editor open</span>}
        <BoxHold key={row._id} />
      </div>
    );
  }
  return {
    default: (props: React.ComponentProps<typeof actual.default>) =>
      realTitleTile ? (
        <actual.default {...props} />
      ) : (
        <StubTitleTile
          row={props.row as unknown as { _id: string }}
          attention={props.attention as unknown as { items: Array<{ kind: string }> }}
          titleDrops={props.titleDrops}
        />
      ),
  };
});

import TidyUpWalk, { checkStillToCheckLabel, mustFixLine, reviewButtonLabel, reviewSkippedLabel } from "./TidyUpWalk";
import { SKELETON_MAX_MS } from "./walk-memory";
import { useDrillUrlState } from "../useDrillUrlState";
import { useTidyWalkUrl } from "./useTidyWalkUrl";
import { useTidyAll } from "../../SetUp/useTidyAll";
import { forgetSearchWrite } from "../live-search-params";
import { resetSitting } from "./walk-order";
import { TIDY_DELETE_FAILED, cardDeletedLine } from "./TidyUpWalk";
import { deriveCardAttention } from "../card-attention";
import type { CardChecklistRow } from "../card-checklist-row";

const LEAF = "leaf1" as never;

/** Pink: no team. */
const pink = (id: string, number: string, extra: Partial<CardChecklistRow> = {}) =>
  ({
    _id: id,
    cardNumber: number,
    cardName: "Mike Trout",
    playerIds: ["p1"],
    teamOnCardIds: [],
    ...extra,
  }) as unknown as CardChecklistRow;

/** Blue only: a title that was cut to fit. */
const blue = (id: string, number: string) =>
  ({
    _id: id,
    cardNumber: number,
    cardName: "Mike Trout",
    playerIds: ["p1"],
    teamOnCardIds: ["t1"],
    listingTitle: "2024 Topps Chrome #1 Mike Trout",
    listingTitleTruncated: true,
  }) as unknown as CardChecklistRow;

/**
 * Blue by a live career gap: one player, one team, nothing else wrong. The gap
 * itself is data the walk is handed (`careerGaps`, read live), never stored.
 */
const gapCard = (id: string, number: string) =>
  ({
    _id: id,
    cardNumber: number,
    cardName: "Mike Trout",
    playerIds: ["p1"],
    teamOnCardIds: ["t1"],
  }) as unknown as CardChecklistRow;
const GAP = { playerId: "p1", teamId: "t1" };
const gapsFor = (...ids: string[]) => new Map(ids.map((id) => [id, [GAP]]));

/** The header's bar, and what it says: the percent is all there is (no count of cards left). */
const bar = () => screen.getByRole("progressbar", { name: "Wizard progress" });
const barPercent = () => bar().getAttribute("aria-valuenow");
const title = () => screen.getByRole("heading", { name: "Tidy up 2024 Topps Chrome" });
const blueTitleNow = () => title().className.includes("text-neon-blue-text");

/** The test's handle on the router's history (a browser Back or Forward: `go(-1)`, `go(1)`). */
let goHistory: ((delta: number) => void) | null = null;

function UrlProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    goHistory = (delta) => navigate(delta);
    return () => {
      goHistory = null;
    };
  }, [navigate]);
  return <output data-testid="url">{location.search}</output>;
}

/** Unmounts the walk when it closes, as the page that hosts it does. */
function CloseHost({
  onClose,
  children,
}: {
  onClose: () => void;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const close = () => {
    onClose();
    setOpen(false);
  };
  return open ? <>{children(close)}</> : null;
}

function mount(
  cards: CardChecklistRow[],
  opts: {
    search?: string;
    onClose?: () => void;
    setNoTeam?: boolean;
    careerGaps?: ReadonlyMap<string, readonly { playerId: string; teamId: string }[]>;
    careerGapsReady?: boolean;
    rowPrintRun?: number;
    knownTags?: Array<{ token: string; meaning: { kind: "named"; name: string } | { kind: "dropped" } }>;
    titleDrops?: { team: boolean; number: boolean };
    sportId?: string;
    skipSummary?: boolean;
    /** The parent unmounts the walk when it closes, as the real one does. */
    unmountOnClose?: boolean;
    onFinished?: (cleared: number) => void;
    run?: { before: number; after: number; total: number; raiseTotal: (total: number) => void };
  } = {},
) {
  const onClose = opts.onClose ?? vi.fn();
  const tree = (o: typeof opts, rows: CardChecklistRow[] = cards) => {
    const walk = (close: () => void) => (
      <TidyUpWalk
        leafId={LEAF}
        {...(opts.sportId ? { sportId: opts.sportId as never } : {})}
        setName="2024 Topps Chrome"
        title="Tidy up 2024 Topps Chrome"
        cards={rows}
        onClose={close}
        {...(o.careerGaps ? { careerGaps: o.careerGaps } : {})}
        {...(o.careerGapsReady !== undefined ? { careerGapsReady: o.careerGapsReady } : {})}
        {...(opts.rowPrintRun !== undefined ? { rowPrintRun: opts.rowPrintRun } : {})}
        {...(o.titleDrops ? { titleDrops: o.titleDrops } : {})}
        {...(opts.knownTags ? { knownTags: opts.knownTags } : {})}
        {...(opts.setNoTeam !== undefined ? { setNoTeam: opts.setNoTeam } : {})}
        {...(opts.skipSummary ? { skipSummary: true } : {})}
        {...(opts.onFinished ? { onFinished: opts.onFinished } : {})}
        {...(opts.run ? { run: opts.run } : {})}
      />
    );
    return (
      <MemoryRouter initialEntries={[`/${opts.search ?? "?tidy=first"}`]}>
        <UrlProbe />
        {opts.unmountOnClose ? <CloseHost onClose={onClose}>{walk}</CloseHost> : walk(onClose)}
      </MemoryRouter>
    );
  };
  const view = render(tree(opts));
  return {
    onClose,
    ...view,
    rerenderWith: (o: typeof opts) => view.rerender(tree({ ...opts, ...o })),
    rerenderCards: (rows: CardChecklistRow[]) => view.rerender(tree(opts, rows)),
  };
}

/**
 * A router whose navigations commit when the test says so: `hold()` queues every
 * push and replace, `release()` commits them in order. The history is real (the
 * walk's own `replace` runs through `useNavigate`); only the moment its commit
 * reaches the page is the test's, as the router's transition makes it in the
 * browser.
 */
function createLateRouter(initial: string) {
  type Entry = { to: To; mode: "push" | "replace" };
  let holding = false;
  let queue: Entry[] = [];
  let commit!: (entry: Entry) => void;
  let seq = 0;
  const at = (to: To, key: string): Location => {
    const path = typeof to === "string" ? parsePath(to) : to;
    return { pathname: path.pathname ?? "/", search: path.search ?? "", hash: path.hash ?? "", state: null, key };
  };
  const control = {
    hold: () => {
      holding = true;
    },
    /** Commits a navigation at once, past anything held (a Back press, say). */
    commitNow: (to: To) => act(() => commit({ to, mode: "push" })),
    release: () => {
      holding = false;
      const waiting = queue;
      queue = [];
      act(() => waiting.forEach((entry) => commit(entry)));
    },
  };
  function LateRouter({ children }: { children: React.ReactNode }) {
    const [location, setLocation] = useState<Location>(() => at(initial, "start"));
    const [navigationType, setNavigationType] = useState<"PUSH" | "REPLACE" | "POP">("POP");
    useEffect(() => {
      commit = ({ to, mode }) => {
        setLocation(at(to, `k${++seq}`));
        setNavigationType(mode === "push" ? "PUSH" : "REPLACE");
      };
    }, []);
    const navigator = {
      createHref: (to: To) => (typeof to === "string" ? to : `${to.pathname ?? ""}${to.search ?? ""}`),
      go: () => {},
      push: (to: To) => (holding ? queue.push({ to, mode: "push" }) : commit({ to, mode: "push" })),
      replace: (to: To) => (holding ? queue.push({ to, mode: "replace" }) : commit({ to, mode: "replace" })),
    };
    return (
      <Router location={location} navigationType={navigationType} navigator={navigator}>
        {children}
      </Router>
    );
  }
  return { LateRouter, ...control };
}

/** One animation frame, inside act, so the walk's focus repair has run. */
const nextFrame = () =>
  act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });

/**
 * Unmounts the walk and lets the frame its close schedules run now, inside the
 * test that closed it. The walk gives focus back to its opener one frame after
 * it goes (`document.body` here); left pending, that frame lands in whatever is
 * mounted next and blurs the field it is typing in (an open inline edit then
 * saves nothing: the NEO-706 header test's CI red). `requestAnimationFrame` is a
 * `setImmediate` in happy-dom, so one more frame queued now runs after it.
 */
const unmountAndSettle = async () => {
  cleanup();
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
};

afterEach(unmountAndSettle);

const url = () => screen.getByTestId("url").textContent;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  window.sessionStorage.clear();
  resetSitting(LEAF);
  saveCard.mockReset();
  saveCard.mockResolvedValue({ keys: [] });
  tidyLeafFacts.mockClear();
  linkOnOpenCards.mockReset();
  linkOnOpenCards.mockResolvedValue({ linked: [], unvisited: [] });
  enqueue.mockClear();
  runNow.mockClear();
  forgetLeaf.mockClear();
  convexQuery.mockReset();
  convexQuery.mockResolvedValue(undefined);
  linkOnOpen.mockClear();
  endApply = null;
  playerLevel = "plain";
  playerControl = "button";
  playerControlLate = false;
  comboboxFocus.quiet = null;
  saveNames.mockReset();
  saveNames.mockResolvedValue(undefined);
  realCardName = false;
  realTitleTile = false;
  realCaptionTile = false;
  titlePreview = undefined;
  updateCard.mockReset();
  deleteCard.mockReset();
  deleteCard.mockResolvedValue(null);
  teamCallsAnswered = true;
  careerBeforeSave = null;
});

describe("the fixtures", () => {
  it("are pink and blue as the one rule says", () => {
    expect(deriveCardAttention(pink("a", "1")).level).toBe("fix");
    expect(deriveCardAttention(blue("b", "2")).level).toBe("check");
  });
});

describe("opening", () => {
  it("replaces `first` with the first card in card-number order", async () => {
    mount([pink("c10", "10"), pink("c2", "2")]);
    await waitFor(() => expect(url()).toBe("?tidy=c2"));
  });

  it("replaces an id that is not one of this checklist's cards with the first card", async () => {
    mount([pink("a", "1")], { search: "?tidy=not-a-card" });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("goes straight to the end screen when nothing needs a person", async () => {
    mount([], { search: "?tidy=first" });
    await waitFor(() => expect(url()).toBe("?tidy=done"));
  });

  it("names the dialog and prints the header; the bar says how far along, with no count of cards left; the pink count lives in the footer line only", async () => {
    mount([pink("a", "38b", { cardVariation: "Image Variation" }), blue("b", "40")]);
    await screen.findByRole("group", { name: "#38b · Image Variation · Mike Trout" });
    expect(screen.getByRole("dialog", { name: "Tidy up 2024 Topps Chrome" })).toBeTruthy();
    // Jason, 2026-11-28: the green bar alone, no "N cards left".
    expect(screen.queryByText(/cards? left/)).toBeNull();
    expect(barPercent()).toBe("0");
    expect(bar().getAttribute("aria-valuetext")).toBeNull();
    // T7: no "1 to fix" under the header; the footer's status line says it (and describes Save).
    expect(screen.queryByText("1 to fix")).toBeNull();
    expect(screen.getByText(/^1 to fix before this card can save\./)).toBeTruthy();
    expect(screen.getByTestId("face")).toBeTruthy();
  });

  it("prints no count of cards to check under the header either: the blue tiles say what to check", async () => {
    mount([blue("a", "1")]);
    const group = await screen.findByRole("group", { name: "#1 · Mike Trout" });
    expect(screen.queryByText(/to check/)).toBeNull();
    expect(screen.queryByText(/to fix/)).toBeNull();
    expect(group.querySelectorAll("p")).toHaveLength(1);
  });

  it("mounts the tiles in the contract order", async () => {
    mount([pink("a", "1")]);
    await screen.findByTestId("tile-sources");
    const ids = screen.getAllByTestId(/^tile-/).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual([
      "tile-sources",
      "tile-player",
      "tile-card-name",
      "tile-career",
      "tile-team",
      "tile-autograph",
      "tile-print-run",
      "tile-unknown-tag",
      "tile-title",
      "tile-caption",
      "tile-more",
    ]);
  });
});

describe("a card whose Print run differs from its row's (NEO-710)", () => {
  /** A card that would otherwise need nobody: a team, a player, no flags. */
  const tidyCard = (id: string, number: string, extra: Partial<CardChecklistRow> = {}) =>
    ({
      _id: id,
      cardNumber: number,
      cardName: "Mike Trout",
      playerIds: ["p1"],
      teamOnCardIds: ["t1"],
      selectorOptionId: LEAF,
      ...extra,
    }) as unknown as CardChecklistRow;

  it("joins the walk, blue, when its run is not the row's", async () => {
    mount([tidyCard("a", "1", { printRun: 50 } as Partial<CardChecklistRow>)], { rowPrintRun: 99 });
    expect(await screen.findByTestId("tile-print-run")).toBeTruthy();
    expect(screen.getByRole("group", { name: "#1 · Mike Trout" })).toBeTruthy();
  });

  it("does not join when the runs agree, or when the row has no Print run", async () => {
    mount([tidyCard("a", "1", { printRun: 99 } as Partial<CardChecklistRow>)], { rowPrintRun: 99 });
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
    await unmountAndSettle();
    mount([tidyCard("a", "1", { printRun: 50 } as Partial<CardChecklistRow>)]);
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
  });

  it("leaves a cross-listed guest out: its home row is not this one", async () => {
    mount(
      [
        tidyCard("a", "1", {
          printRun: 50,
          selectorOptionId: "elsewhere" as never,
          isCrossListed: true,
        } as Partial<CardChecklistRow>),
      ],
      { rowPrintRun: 99 },
    );
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
  });
});

describe("a card carrying an unknown tag (NEO-743)", () => {
  const tagged = (id: string, number: string, attributes: string[]) =>
    ({
      _id: id,
      cardNumber: number,
      cardName: "Mike Trout",
      playerIds: ["p1"],
      teamOnCardIds: ["t1"],
      selectorOptionId: LEAF,
      attributes,
    }) as unknown as CardChecklistRow;

  it("shows a card-tag answer on screen, and keeps every other answer sr-only (NEO-743)", async () => {
    mount([tagged("a", "1", ["BKS"])], { knownTags: [] });
    await screen.findByTestId("tile-unknown-tag");
    fireEvent.click(button("Answer as anything else"));
    await waitFor(() => expect(screen.getByText("Saved Padres.").className).toContain("sr-only"));
    fireEvent.click(button("Answer as a tag"));
    await waitFor(() => expect(screen.getByText("Named BKS: Black Star.").className).not.toContain("sr-only"));
    expect(screen.getByText("Named BKS: Black Star.").getAttribute("role")).toBe("status");
    // A later answer that is not a tag's puts the line back to sr-only.
    fireEvent.click(button("Answer as anything else"));
    await waitFor(() => expect(screen.getByText("Saved Padres.").className).toContain("sr-only"));
  });

  it("joins the walk, blue, and shows the tag tile, once the vocabulary is read with no word for it", async () => {
    mount([tagged("a", "1", ["BKS"])], { knownTags: [] });
    expect(await screen.findByTestId("tile-unknown-tag")).toBeTruthy();
  });

  it("does not join while the vocabulary is unread", async () => {
    mount([tagged("a", "1", ["BKS"])]);
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
  });

  it("does not join when the tag is named or dropped, or the chips are all known", async () => {
    mount([tagged("a", "1", ["BKS"])], { knownTags: [{ token: "BKS", meaning: { kind: "named", name: "Black Star" } }] });
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
    await unmountAndSettle();
    mount([tagged("a", "1", ["BKS"])], { knownTags: [{ token: "BKS", meaning: { kind: "dropped" } }] });
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
    await unmountAndSettle();
    mount([tagged("a", "1", ["RC"])], { knownTags: [] });
    expect(await screen.findByText(/All tidy/)).toBeTruthy();
  });
});

describe("the set's own No Team (NEO-639, decision A)", () => {
  it("reaches the Team tile when the checklist says so", async () => {
    mount([pink("a", "1")], { search: "?tidy=a", setNoTeam: true });
    expect((await screen.findByTestId("tile-team")).getAttribute("data-set-no-team")).toBe("yes");
  });

  it("is not told to the Team tile otherwise", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    expect((await screen.findByTestId("tile-team")).getAttribute("data-set-no-team")).toBe("no");
  });
});

describe("the footer", () => {
  it("has the four buttons, by their exact words", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    for (const name of [
      "Back",
      "Save for later (Esc)",
      "Skip: not ready to list",
      "Save & next (Enter)",
    ]) {
      expect(button(name)).toBeTruthy();
    }
  });

  it("holds Save & next while anything is pink, says why, and never blocks Skip", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    const save = button("Save & next (Enter)");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(mustFixLine(3)).toBe(
      "3 to fix before this card can save. Skip it and it can't be listed until it's fixed.",
    );
    fireEvent.click(save);
    expect(saveCard).not.toHaveBeenCalled();
    expect(button("Skip: not ready to list").getAttribute("aria-disabled")).toBeNull();
  });

  it("Skip moves on with no write, and the end screen counts the skipped card", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(saveCard).not.toHaveBeenCalled();
    expect(screen.getByText("1 card skipped, not ready to list")).toBeTruthy();
    expect(button("Done (Esc)")).toBeTruthy();
  });

  it("Save & next adds the default stint for each career gap shown (saveCard), then moves to the next card", async () => {
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP] });
  });

  it("Save & next moves to the next card that still needs you after the stint lands: the same player's other cards it cleared are skipped", async () => {
    // a, b and c are the same player and club: one default stint clears all three gaps.
    const cards = [gapCard("a", "1"), gapCard("b", "2"), gapCard("c", "3"), pink("d", "4")];
    const gaps = gapsFor("a", "b", "c");
    const view = mount(cards, { careerGaps: gaps });
    await screen.findByTestId("tile-team");
    saveCard.mockImplementationOnce(async () => {
      // The write lands: the live gaps are now empty for every card of that player.
      view.rerender(
        <MemoryRouter initialEntries={["/?tidy=a"]}>
          <UrlProbe />
          <TidyUpWalk
            leafId={LEAF}
            setName="2024 Topps Chrome"
            title="Tidy up 2024 Topps Chrome"
            cards={cards}
            onClose={vi.fn()}
            careerGaps={new Map()}
          />
        </MemoryRouter>,
      );
      return { keys: [] };
    });
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=d"));
  });

  it("holds Save & next while the career question is in flight, so a gap not shown yet is never saved without its stint", async () => {
    const view = mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    view.rerenderWith({ careerGapsReady: false });
    const save = button("Save & next (Enter)");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
    view.rerenderWith({ careerGaps: gapsFor("a"), careerGapsReady: true });
    await waitFor(() => expect(button("Save & next (Enter)").getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP] }));
  });

  it("Save & next on a blue card with no career gap writes nothing: nothing records that it was seen", async () => {
    mount([blue("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("shows `Didn't save, try again` and stays on the card when the write fails", async () => {
    saveCard.mockRejectedValueOnce(new Error("nope"));
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    expect((await screen.findByRole("alert")).textContent).toBe("Didn't save, try again");
    expect(url()).toBe("?tidy=a");
    // Retry works.
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("NEO-657: Save & next runs a tile's before-save hook first, then saves the card's career gaps", async () => {
    const order: string[] = [];
    careerBeforeSave = vi.fn(async () => {
      order.push("hook");
      return true;
    });
    saveCard.mockImplementation(async () => {
      order.push("saveCard");
      return { keys: [] };
    });
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(order).toEqual(["hook", "saveCard"]);
  });

  it("NEO-657: a gap the before-save hook wrote a stint for is not given the default stint on top of it", async () => {
    // The open form was edited to another team: its stint is the one written.
    careerBeforeSave = vi.fn(async (wrote) => {
      wrote(GAP.playerId, GAP.teamId);
      return true;
    });
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("NEO-657: a hook that wrote for one player leaves the other gaps' default stints to saveCard", async () => {
    careerBeforeSave = vi.fn(async (wrote) => {
      wrote("other-player", GAP.teamId);
      return true;
    });
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP] });
  });

  describe("NEO-842: one gap is one (player, team)", () => {
    const GAP2 = { playerId: "p1", teamId: "t2" };
    const twoGaps = () => new Map([["a", [GAP, GAP2]]]);
    // A card that prints both teams (a gap is only live for a team the card carries).
    const twoTeamCard = () => ({ ...gapCard("a", "1"), teamOnCardIds: ["t1", "t2"] }) as unknown as CardChecklistRow;

    it("a hook that wrote for one of a player's two teams leaves the other team's default to saveCard", async () => {
      careerBeforeSave = vi.fn(async (wrote) => {
        wrote("p1", "t1");
        return true;
      });
      mount([twoTeamCard(), pink("b", "2")], { search: "?tidy=a", careerGaps: twoGaps() });
      await screen.findByTestId("tile-team");
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP2] });
    });

    it("a gap whose form was cleared is not named to saveCard, and no stint is written: the card moves on", async () => {
      mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
      await screen.findByTestId("tile-team");
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t1 stub" }));
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(saveCard).not.toHaveBeenCalled();
    });

    it("clearing one team's gap names only the other team's gap", async () => {
      mount([twoTeamCard(), pink("b", "2")], { search: "?tidy=a", careerGaps: twoGaps() });
      await screen.findByTestId("tile-team");
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t1 stub" }));
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP2] });
    });

    it("both gaps cleared: nothing is named", async () => {
      mount([twoTeamCard(), pink("b", "2")], { search: "?tidy=a", careerGaps: twoGaps() });
      await screen.findByTestId("tile-team");
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t1 stub" }));
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t2 stub" }));
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(saveCard).not.toHaveBeenCalled();
    });

    it("Back to the cleared card in the same sitting: Save & next still names no gap", async () => {
      mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
      await screen.findByTestId("tile-team");
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t1 stub" }));
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      fireEvent.click(button("Back"));
      await waitFor(() => expect(url()).toBe("?tidy=a"));
      await screen.findByTestId("tile-team");
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(saveCard).not.toHaveBeenCalled();
    });

    it("a clear for one team never silences another team's gap on the card", async () => {
      mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
      await screen.findByTestId("tile-team");
      fireEvent.click(await screen.findByRole("button", { name: "Clear gap t2 stub" }));
      fireEvent.click(button("Save & next (Enter)"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      // The clear is for t2; this card's gap is t1.
      expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP] });
    });
  });

  it("NEO-657: a before-save hook that reports false holds the card, with the save-failed line, and writes nothing", async () => {
    careerBeforeSave = vi.fn(async () => false);
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Save & next (Enter)"));
    expect((await screen.findByRole("alert")).textContent).toBe("Didn't save, try again");
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
  });

  it("Back steps to the card before, as it is now", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    // At the oldest card Back says so with aria-disabled (never native `disabled`,
    // which would drop a keyboard operator out of the tab order), and does nothing.
    expect(button("Back").getAttribute("aria-disabled")).toBe("true");
    expect(button("Back").hasAttribute("disabled")).toBe(false);
    fireEvent.click(button("Back"));
    expect(url()).toBe("?tidy=a");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(button("Back").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("Back and Skip hold with aria-disabled while a save is in flight, and Back's focus goes to Save for later", async () => {
    let finish: (v: unknown) => void = () => {};
    saveCard.mockReturnValueOnce(new Promise((r) => (finish = r)));
    mount([gapCard("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a", "b") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-team");
    await nextFrame();
    const back = button("Back");
    act(() => back.focus());
    expect(document.activeElement).toBe(back);
    fireEvent.click(button("Save & next (Enter)"));
    expect(back.getAttribute("aria-disabled")).toBe("true");
    expect(button("Skip: not ready to list").getAttribute("aria-disabled")).toBe("true");
    // Still the same element in the page, so focus was not lost; it moves on to a live control.
    expect(document.activeElement).toBe(button("Save for later (Esc)"));
    fireEvent.click(button("Skip: not ready to list"));
    expect(url()).toBe("?tidy=b");
    await act(async () => finish({ keys: [] }));
  });

  it("the card header is a group named by the header line only, not the tally", async () => {
    mount([pink("a", "38b", { cardVariation: "Image Variation" })], { search: "?tidy=a" });
    const group = await screen.findByRole("group", { name: "#38b · Image Variation · Mike Trout" });
    const line = document.getElementById(group.getAttribute("aria-labelledby")!) as HTMLElement;
    expect(group.getAttribute("tabindex")).toBe("-1");
    expect(line.textContent).toBe("#38b · Image Variation · Mike Trout");
    expect(group.textContent).not.toContain("to fix");
  });

  it("keeps the card number on one line: 'FS-3' never wraps to '#FS-' over '3'", async () => {
    mount([pink("a", "FS-3")], { search: "?tidy=a" });
    const group = await screen.findByRole("group", { name: "#FS-3 · Mike Trout" });
    const line = document.getElementById(group.getAttribute("aria-labelledby")!) as HTMLElement;
    const number = line.querySelector("span") as HTMLElement;
    expect(number.textContent).toBe("#FS-3");
    expect(number.className).toContain("whitespace-nowrap");
    // The rest of the line still wraps anywhere.
    expect(line.className).toContain("wrap-anywhere");
  });

  it("draws the key hints in brackets and keeps them in the accessible names on a coarse pointer", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    for (const name of ["Save for later (Esc)", "Save & next (Enter)"]) {
      const control = button(name);
      const hint = control.querySelector("span") as HTMLElement;
      expect(hint.textContent).toMatch(/^ \((Esc|Enter)\)$/);
      // Out of sight on a touch screen, never out of the name.
      expect(hint.className).toContain("[@media(pointer:coarse)]:sr-only");
      expect(control.textContent).toBe(name);
    }
    // A label with no key is left whole.
    expect(button("Skip: not ready to list").querySelector("span")).toBeNull();
  });
});

describe("a title in the box over 80 holds Save & next (NEO-839)", () => {
  const SAVE = "Save & next (Enter)";
  const box = () => button("Box over 80");

  it("holds Save & next by click and by Enter, counts as one to fix, and lets go when the box does", async () => {
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(box());
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(button(SAVE).getAttribute("aria-describedby")).toBe(screen.getByText(mustFixLine(1)).id);
    fireEvent.click(button(SAVE));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await act(async () => {});
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
    // Trimmed or closed: the hold goes, and so does the line.
    fireEvent.click(box());
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/to fix before this card can save/)).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
  });

  it("adds one to what the card already has to fix, never more", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    fireEvent.click(box());
    expect(screen.getByText(mustFixLine(2))).toBeTruthy();
    fireEvent.click(box());
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
  });

  it("does not carry to the next card, and never blocks Skip", async () => {
    mount([gapCard("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a", "b") });
    await screen.findByTestId("tile-team");
    fireEvent.click(box());
    expect(button("Skip: not ready to list").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(box().getAttribute("aria-pressed")).toBe("false");
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/to fix before this card can save/)).toBeNull();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
  });
});

describe("Save & next writes the title in the Listing title box first (NEO-839)", () => {
  const SAVE = "Save & next (Enter)";
  const STORED = "2024 Topps Chrome #1 Mike Trout";
  const EDITED = "2024 Topps Chrome #1 Trout";
  const field = () => screen.getByLabelText(/^Card title for #/) as HTMLTextAreaElement;
  const editTitle = async (value?: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    if (value !== undefined) fireEvent.change(field(), { target: { value } });
  };
  /** A blue card whose generated title was cut: only the title needs a look. */
  const cut = (id: string, number: string) => blue(id, number);
  /** The same card once the server has stored a title that is not cut. */
  const uncut = (card: CardChecklistRow) => ({ ...card, listingTitleTruncated: false }) as CardChecklistRow;

  beforeEach(() => {
    realTitleTile = true;
    updateCard.mockResolvedValue(null);
  });

  it("saves a trimmed edit, then moves on exactly one card", async () => {
    mount([cut("a", "1"), cut("b", "2"), cut("c", "3")], { search: "?tidy=a" });
    await editTitle(`  ${EDITED}  `);
    expect(updateCard).not.toHaveBeenCalled();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(updateCard).toHaveBeenCalledWith({ id: "a", listingTitle: EDITED });
    expect(saveCard).not.toHaveBeenCalled();
    await act(async () => {});
    expect(url()).toBe("?tidy=b");
  });

  it("advances exactly one card when the save clears the card's own blue item mid-save", async () => {
    const a = cut("a", "1");
    const b = cut("b", "2");
    const c = cut("c", "3");
    const view = mount([a, b, c], { search: "?tidy=a" });
    updateCard.mockImplementation(async () => {
      await Promise.resolve();
      // The live cards arrive with the title stored, before the write's own answer.
      act(() => view.rerenderCards([{ ...uncut(a), listingTitle: EDITED } as CardChecklistRow, b, c]));
      await Promise.resolve();
    });
    await editTitle(EDITED);
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await act(async () => {});
    await nextFrame();
    expect(url()).toBe("?tidy=b");
    expect(updateCard).toHaveBeenCalledTimes(1);
    // The next Save & next moves one more, not two.
    await screen.findByRole("group", { name: "#2 · Mike Trout" });
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("writes nothing for text that is the stored title, and moves on", async () => {
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle();
    expect(field().value).toBe(STORED);
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).not.toHaveBeenCalled();
  });

  it("writes nothing for an edit put back to the stored title", async () => {
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle(EDITED);
    fireEvent.change(field(), { target: { value: STORED } });
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).not.toHaveBeenCalled();
  });

  it("an emptied box holds Save & next like a title over 80: one to fix, nothing written", async () => {
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle("");
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    fireEvent.click(button(SAVE));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await act(async () => {});
    expect(url()).toBe("?tidy=a");
    expect(updateCard).not.toHaveBeenCalled();
    // Whitespace is blank too; a valid title lets go and is the one that is written.
    fireEvent.change(field(), { target: { value: "   " } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/to fix before this card can save/)).toBeNull();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledWith({ id: "a", listingTitle: EDITED });
  });

  it("Esc out of an emptied box goes back to the saved title and lets Save & next go", async () => {
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle("");
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByText(STORED)).toBeTruthy();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).not.toHaveBeenCalled();
  });

  it("a failed save stays on the card with the typed text and the failed line, then a retry moves on", async () => {
    updateCard.mockRejectedValueOnce(new Error("nope"));
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle(EDITED);
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(screen.getAllByText(/^Didn't save, try again\.?$/).length).toBeGreaterThan(0));
    // One line, the walk's: the tile does not say the same words again.
    expect(screen.getAllByText(/^Didn't save, try again\.?$/)).toHaveLength(1);
    expect(url()).toBe("?tidy=a");
    expect(field().value).toBe(EDITED);
    expect(screen.getByText("Didn't save, try again")).toBeTruthy();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Didn't save, try again")).toBeNull();
  });

  it("waits for a Save title already in flight: one write, and the walk moves on after it lands", async () => {
    let land!: () => void;
    updateCard.mockImplementationOnce(() => new Promise<null>((resolve) => (land = () => resolve(null))));
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle(EDITED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("button", { name: "Saving…" });
    fireEvent.click(button(SAVE));
    await act(async () => {});
    expect(url()).toBe("?tidy=a");
    expect(updateCard).toHaveBeenCalledTimes(1);
    await act(async () => land());
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledTimes(1);
  });

  it("a Save title in flight that fails holds the card, text kept", async () => {
    let fail!: () => void;
    updateCard.mockImplementationOnce(() => new Promise<null>((_, reject) => (fail = () => reject(new Error("no")))));
    mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
    await editTitle(EDITED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("button", { name: "Saving…" });
    fireEvent.click(button(SAVE));
    await act(async () => fail());
    expect(await screen.findByText("Didn't save, try again")).toBeTruthy();
    expect(url()).toBe("?tidy=a");
    expect(field().value).toBe(EDITED);
  });

  it("saves a put-back piece", async () => {
    titlePreview = {
      title: "2024 Topps Chrome Update Aaron Judge #USC118 RC Rookie",
      coreFits: true,
      dropped: [],
      inputs: {
        cardNumber: "USC118",
        playerNames: ["Aaron Judge"],
        year: "2024",
        setName: "Topps Chrome Update",
        isRookie: true,
        teamNames: ["Seattle Mariners"],
      },
    };
    const card = {
      ...cut("a", "1"),
      listingTitle: "2024 Topps Chrome Update Aaron Judge #USC118 RC Rookie",
    } as CardChecklistRow;
    mount([card, cut("b", "2")], { search: "?tidy=a" });
    await screen.findByRole("button", { name: "Edit title" });
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.click(screen.getByRole("button", { name: "Put back Seattle Mariners" }));
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledWith({
      id: "a",
      listingTitle: "2024 Topps Chrome Update Aaron Judge #USC118 RC Seattle Mariners Rookie",
    });
  });

  it("writes the title first, then the card's career gaps, in one Save & next", async () => {
    const order: string[] = [];
    updateCard.mockImplementation(async () => {
      order.push("title");
    });
    saveCard.mockImplementation(async () => {
      order.push("gaps");
      return { keys: [] };
    });
    const card = { ...gapCard("a", "1"), listingTitle: STORED, listingTitleTruncated: true } as CardChecklistRow;
    mount([card, pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await editTitle(EDITED);
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(order).toEqual(["title", "gaps"]);
    expect(saveCard).toHaveBeenCalledWith({ cardId: "a", gaps: [GAP] });
    expect(updateCard).toHaveBeenCalledWith({ id: "a", listingTitle: EDITED });
  });

  it("a failed title keeps the career gaps unwritten too (nothing half-saved)", async () => {
    updateCard.mockRejectedValueOnce(new Error("nope"));
    const card = { ...gapCard("a", "1"), listingTitle: STORED, listingTitleTruncated: true } as CardChecklistRow;
    mount([card, pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await editTitle(EDITED);
    fireEvent.click(button(SAVE));
    expect(await screen.findByText("Didn't save, try again")).toBeTruthy();
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
  });

  describe("what the other ways out do with an unsaved title", () => {
    it("Skip moves on and the typed title is not written", async () => {
      mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
      await editTitle(EDITED);
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      expect(updateCard).not.toHaveBeenCalled();
    });

    it("Back moves back and the typed title is not written", async () => {
      mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
      await screen.findByRole("button", { name: "Edit title" });
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      await editTitle(EDITED);
      fireEvent.click(button("Back"));
      await waitFor(() => expect(url()).toBe("?tidy=a"));
      expect(updateCard).not.toHaveBeenCalled();
    });

    it("Save for later closes the walk and the typed title is not written", async () => {
      const { onClose } = mount([cut("a", "1"), cut("b", "2")], { search: "?tidy=a" });
      await editTitle(EDITED);
      fireEvent.click(button("Save for later (Esc)"));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(updateCard).not.toHaveBeenCalled();
    });
  });
});

describe("a stored title over 80 with a valid title in the box lets Save & next go (NEO-839)", () => {
  const SAVE = "Save & next (Enter)";
  const STORED_LONG =
    "2024 Topps Chrome Update Aaron Judge #USC118 Refractor Rookie Card RC New York Yankees Baseball Auto";
  const EDITED = "2024 Topps Chrome #1 Trout";
  const field = () => screen.getByLabelText(/^Card title for #/) as HTMLTextAreaElement;
  const tileLevel = () => screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level");
  const walkFailedLines = () => screen.queryAllByText("Didn't save, try again");
  /** Only the title is wrong: it was stored over 80. */
  const overCard = (id: string, number: string, extra: Partial<CardChecklistRow> = {}) =>
    ({
      _id: id,
      cardNumber: number,
      cardName: "Mike Trout",
      playerIds: ["p1"],
      teamOnCardIds: ["t1"],
      listingTitle: STORED_LONG,
      ...extra,
    }) as unknown as CardChecklistRow;

  beforeEach(() => {
    realTitleTile = true;
    updateCard.mockResolvedValue(null);
  });

  it("holds while the box is untouched, over, blank or Esc'd, and lets go on a valid title that is written first", async () => {
    mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    // Untouched: the stored title holds the card, counted once.
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(tileLevel()).toBe("fix");
    // Valid: nothing to fix, the tile is not pink, Save & next is on.
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/to fix before this card can save/)).toBeNull();
    expect(tileLevel()).toBe("plain");
    // Over again: held once.
    fireEvent.change(field(), { target: { value: `${STORED_LONG} more` } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(tileLevel()).toBe("fix");
    // Blank: held once.
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    fireEvent.change(field(), { target: { value: "" } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    // Esc: back to the stored title, held once.
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(updateCard).not.toHaveBeenCalled();
    // The valid title is written by Save & next, which then moves on.
    fireEvent.click(await screen.findByRole("button", { name: "Edit title" }));
    fireEvent.change(field(), { target: { value: `  ${EDITED}  ` } });
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(updateCard).toHaveBeenCalledWith({ id: "a", listingTitle: EDITED });
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("never credits any other item: a card with another pink still counts it", async () => {
    mount([overCard("a", "1", { teamOnCardIds: [] }), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    expect(screen.getByText(mustFixLine(2))).toBeTruthy();
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button(SAVE));
    await act(async () => {});
    expect(updateCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
  });

  it("NEO-831: a caption over 20 is one more to fix, and a valid title in the box does not credit it", async () => {
    mount([overCard("a", "1", { stickerCaption: "Midnight Thunder Trout" }), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    expect(screen.getByText(mustFixLine(2))).toBeTruthy();
    fireEvent.change(field(), { target: { value: EDITED } });
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
  });

  it("does not carry the credit to the next card", async () => {
    mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    fireEvent.change(field(), { target: { value: EDITED } });
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(field().value).toBe(STORED_LONG);
    expect(button(SAVE).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(mustFixLine(1))).toBeTruthy();
  });

  it("a failed write holds the card with the typed text, says it once, and a retry moves on", async () => {
    updateCard.mockRejectedValueOnce(new Error("nope"));
    mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    fireEvent.change(field(), { target: { value: EDITED } });
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(walkFailedLines()).toHaveLength(1));
    // One line with those words, not one from the tile as well.
    expect(screen.getAllByText(/^Didn't save, try again\.?$/)).toHaveLength(1);
    expect(url()).toBe("?tidy=a");
    expect(field().value).toBe(EDITED);
    expect(button(SAVE).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(updateCard).toHaveBeenCalledTimes(2);
    expect(walkFailedLines()).toHaveLength(0);
  });

  it("a failure with a reason from the server shows the reason on the tile and the walk's line", async () => {
    updateCard.mockRejectedValueOnce(new ConvexError("That title is already used."));
    mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a" });
    await screen.findByLabelText(/^Card title for #/);
    fireEvent.change(field(), { target: { value: EDITED } });
    fireEvent.click(button(SAVE));
    expect(await screen.findByText("That title is already used.")).toBeTruthy();
    expect(walkFailedLines()).toHaveLength(1);
  });

  it("Save for later while the title is being written leaves the walk closed when the write lands", async () => {
    let land!: () => void;
    updateCard.mockImplementationOnce(() => new Promise<null>((resolve) => (land = () => resolve(null))));
    const { onClose } = mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a", unmountOnClose: true });
    await screen.findByLabelText(/^Card title for #/);
    fireEvent.change(field(), { target: { value: EDITED } });
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(updateCard).toHaveBeenCalledTimes(1));
    fireEvent.click(button("Save for later (Esc)"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => land());
    await act(async () => {});
    await nextFrame();
    expect(url()).toBe("?tidy=a");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Save for later while the career gaps are being written leaves the walk closed too", async () => {
    let land!: () => void;
    saveCard.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({ keys: [] }))));
    mount([gapCard("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a", "b"), unmountOnClose: true });
    await screen.findByTestId("tile-team");
    fireEvent.click(button(SAVE));
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
    fireEvent.click(button("Save for later (Esc)"));
    await act(async () => land());
    await act(async () => {});
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  describe("the walk's Didn't save line clears when a tile's answer saves", () => {
    const failFirstSave = async () => {
      updateCard.mockRejectedValueOnce(new Error("nope"));
      mount([overCard("a", "1"), overCard("b", "2")], { search: "?tidy=a" });
      await screen.findByLabelText(/^Card title for #/);
      fireEvent.change(field(), { target: { value: EDITED } });
      fireEvent.click(button(SAVE));
      await waitFor(() => expect(walkFailedLines()).toHaveLength(1));
    };

    it("by Save title", async () => {
      await failFirstSave();
      // The tile answers only when no control holds the focus, and the walk's own focus frame lands
      // before or after this by chance: say where focus is, as a Safari click leaves it (on nothing).
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save title" }));
      });
      await waitFor(() => expect(updateCard).toHaveBeenCalledTimes(2));
      await nextFrame();
      expect(walkFailedLines()).toHaveLength(0);
      expect(url()).toBe("?tidy=a");
    });

    it("by Enter in the box", async () => {
      await failFirstSave();
      act(() => (document.activeElement as HTMLElement | null)?.blur());
      await act(async () => {
        fireEvent.keyDown(field(), { key: "Enter" });
      });
      await waitFor(() => expect(updateCard).toHaveBeenCalledTimes(2));
      await nextFrame();
      expect(walkFailedLines()).toHaveLength(0);
    });

    it("but stays while nothing was answered", async () => {
      await failFirstSave();
      await nextFrame();
      expect(walkFailedLines()).toHaveLength(1);
    });

    // NEO-909: the walk's focus frame is queued by any DOM change in the panel, so while a write
    // is out it is queued before anything the tile queues once the write lands. Held frames run
    // it first: it puts focus on a control, and a tile that waited a frame to look would find
    // that control and never tell the walk it was answered. The tile tells the walk as its field
    // closes, so the line clears whichever frame runs first.
    describe("with the animation frames held, so the walk's focus frame runs before any the tile queues", () => {
      const saveWithFramesHeld = async (press: () => void) => {
        await failFirstSave();
        await nextFrame();
        // As a Safari click leaves it: focus on nothing.
        act(() => (document.activeElement as HTMLElement | null)?.blur());
        expect(document.activeElement).toBe(document.body);
        let land!: () => void;
        updateCard.mockImplementationOnce(() => new Promise<null>((resolve) => (land = () => resolve(null))));
        vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
        try {
          await act(async () => press());
          await waitFor(() => expect(updateCard).toHaveBeenCalledTimes(2));
          // Something else changes in the panel while the write is out (a live query answering):
          // the walk's focus frame is queued now, ahead of the write's own.
          await act(async () => {
            const marker = document.createElement("span");
            screen.getByRole("group", { name: "Listing title" }).appendChild(marker);
            // happy-dom delivers the observer's callback a task later (a browser, as a microtask).
            await new Promise((resolve) => setTimeout(resolve, 0));
            marker.remove();
          });
          await act(async () => land());
          // No frame has run: the answer does not wait for one.
          await waitFor(() => expect(walkFailedLines()).toHaveLength(0));
          await act(async () => {
            vi.advanceTimersByTime(100);
          });
        } finally {
          vi.useRealTimers();
        }
        await nextFrame();
      };

      it("by Save title", async () => {
        await saveWithFramesHeld(() => fireEvent.click(screen.getByRole("button", { name: "Save title" })));
        expect(walkFailedLines()).toHaveLength(0);
        expect(url()).toBe("?tidy=a");
      });

      it("by Enter in the box", async () => {
        await saveWithFramesHeld(() => fireEvent.keyDown(field(), { key: "Enter" }));
        expect(walkFailedLines()).toHaveLength(0);
        expect(url()).toBe("?tidy=a");
      });

      it("and focus ends on a control inside the walk, not on the page", async () => {
        await saveWithFramesHeld(() => fireEvent.keyDown(field(), { key: "Enter" }));
        expect(updateCard).toHaveBeenCalledTimes(2);
        // The card is still pink in this fixture, so the walk's rule leads to the title tile's own control.
        expect(document.activeElement).toBe(button("Edit title"));
      });
    });
  });
});

describe("the keys", () => {
  it("Enter outside a field is Save & next", async () => {
    mount([gapCard("a", "1"), pink("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
  });

  it("Enter does nothing while the card is pink", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("Esc is Save for later", async () => {
    const { onClose } = mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Esc closes an open inline part first, then means Save for later", async () => {
    const { onClose } = mount([blue("a", "1")], { search: "?tidy=a" });
    fireEvent.click(await screen.findByRole("button", { name: "Open the editor" }));
    expect(screen.getByText("Editor open")).toBeTruthy();
    // While it is open, Enter never means Save & next either.
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    expect(saveCard).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Editor open")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("focus", () => {
  // One rule for every way a card is shown, and for every answer: the first
  // control of the first pink tile, and Save & next when nothing is pink.
  const playerControlButton = () => screen.getByRole("button", { name: "Player control" });

  it("NEO-626: opened while it waits for its first card, the dialog holds focus and Esc is Save for later", async () => {
    const { onClose } = mount([blue("a", "1")], { careerGapsReady: false });
    await nextFrame();
    expect(screen.getByText("Finding the next card.")).toBeTruthy();
    const focused = document.activeElement as HTMLElement;
    expect(screen.getByRole("dialog").contains(focused)).toBe(true);
    expect(focused.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(focused, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("NEO-626: when the awaited card arrives, focus moves on by the same rule", async () => {
    const view = mount([blue("a", "1")], { search: "?tidy=a", careerGapsReady: false });
    await nextFrame();
    view.rerenderWith({ careerGapsReady: true });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(button("Save & next (Enter)"));
  });

  it("on opening, lands on Save & next when nothing on the card is pink", async () => {
    mount([blue("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(button("Save & next (Enter)"));
  });

  it("on opening, lands on the first control of the first pink tile", async () => {
    playerLevel = "fix";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(playerControlButton());
  });

  it("after Save & next, the next card gets the same rule: Save & next when it is clear, else its first pink control", async () => {
    mount([blue("a", "1"), blue("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toContain("tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(button("Save & next (Enter)"));
  });

  it("after Save & next onto a pink card, lands on that card's first pink control", async () => {
    mount([blue("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    playerLevel = "fix";
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toContain("tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(playerControlButton());
  });

  it("after Skip and after Back, each card gets the rule again", async () => {
    playerLevel = "fix";
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(playerControlButton());
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await nextFrame();
    expect(document.activeElement).toBe(playerControlButton());
  });

  it("a pink tile whose control has not arrived yet holds focus on the header, and the control gets it when it does", async () => {
    playerLevel = "fix";
    playerControlLate = true;
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    // Something is pink, so Save & next is not the answer; the card header holds focus.
    expect(document.activeElement).not.toBe(button("Save & next (Enter)"));
    expect(document.activeElement?.textContent).toContain("#1");
    act(() => arriveLate?.());
    await screen.findByRole("button", { name: "Player control" });
    await waitFor(() => expect(document.activeElement).toBe(playerControlButton()));
  });

  it("a control that arrives late does not pull focus from someone who has already moved on", async () => {
    playerLevel = "fix";
    playerControlLate = true;
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    act(() => button("Back").focus());
    act(() => arriveLate?.());
    await screen.findByRole("button", { name: "Player control" });
    await nextFrame();
    expect(document.activeElement).toBe(button("Back"));
  });

  it("NEO-842: lands on the control the tile marks, not an earlier unmarked one", async () => {
    playerLevel = "fix";
    playerControl = "marked";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(button("Marked lead"));
  });

  it("NEO-842: with no marked control, skips the marked pencil region and lands on the first other control", async () => {
    playerLevel = "fix";
    playerControl = "unmarked-first";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(button("Unmarked control"));
  });

  it("NEO-842: the pencil takes focus as a last resort, when it is the tile's only control", async () => {
    playerLevel = "fix";
    playerControl = "pencil-only";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(button("Edit names stub"));
  });

  it("NEO-842: a tile with no marks keeps landing on its first control", async () => {
    playerLevel = "fix";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    expect(document.activeElement).toBe(playerControlButton());
  });

  it("NEO-842: when the marked control unmounts, the repair lands on the new marked control by the same rule", async () => {
    playerLevel = "fix";
    playerControl = "marked";
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    await nextFrame();
    const lead = button("Marked lead");
    expect(document.activeElement).toBe(lead);
    fireEvent.click(lead);
    expect(screen.queryByRole("button", { name: "Marked lead" })).toBeNull();
    await nextFrame();
    await waitFor(() => expect(document.activeElement).toBe(button("Suggested lead")));
  });

  it("hands focus to a combobox without opening its list", async () => {
    playerLevel = "fix";
    playerControl = "combobox";
    mount([pink("a", "1")], { search: "?tidy=a" });
    const box = await screen.findByRole("combobox", { name: "Find a player" });
    await nextFrame();
    expect(document.activeElement).toBe(box);
    expect(comboboxFocus.quiet).toBe(true);
    expect(box.hasAttribute("data-quiet-focus")).toBe(false);
  });

  it("returns to the dialog when an answer unmounts the focused button, on Save & next", async () => {
    // Pink for the team, answered on the tile: the card is saveable once the
    // stub's answer lands, so use a blue card (nothing pink) for the Enter.
    teamCallsAnswered = false;
    mount([gapCard("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a", "b") });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    act(() => answer.focus());
    expect(document.activeElement).toBe(answer);

    fireEvent.click(answer);
    // The pressed button is gone; the browser would leave focus on <body>.
    expect(screen.queryByRole("button", { name: "No team on this card" })).toBeNull();
    await nextFrame();

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Nothing is pink, so it is Save & next that holds focus (the rule); Enter
    // on a focused button is the button's own click.
    expect(document.activeElement).toBe(button("Save & next (Enter)"));

    fireEvent.click(document.activeElement as Element);
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
  });

  it("S1: after an answer with nothing pink left, focus is on Save & next, and Enter there saves and advances", async () => {
    mount([gapCard("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("a", "b") });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    act(() => answer.focus());
    fireEvent.click(answer);
    await nextFrame();
    const save = button("Save & next (Enter)");
    expect(document.activeElement).toBe(save);
    // Enter on a focused button is the button's own click: the card saves and
    // the walk moves on, and the answer is not undone on the way.
    fireEvent.click(save);
    await waitFor(() => expect(saveCard).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(screen.queryByRole("button", { name: /^Change/ })).toBeNull();
  });

  it("S1: the walk's Enter on that focused Save & next does not also act as a second save", async () => {
    mount([blue("a", "1"), blue("b", "2")], { search: "?tidy=a" });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    act(() => answer.focus());
    fireEvent.click(answer);
    await nextFrame();
    // A button owns Enter: the dialog's key handler leaves it to the click.
    fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("S1: with something still pink, focus goes to the first control of the first pink tile", async () => {
    playerLevel = "fix";
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    act(() => answer.focus());
    fireEvent.click(answer);
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" }));
  });

  it("Esc still means Save for later after the focused button unmounts", async () => {
    const { onClose } = mount([blue("a", "1")], { search: "?tidy=a" });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    act(() => answer.focus());
    fireEvent.click(answer);
    await nextFrame();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not take focus from a field being typed in", async () => {
    mount([blue("a", "1")], { search: "?tidy=a" });
    const answer = await screen.findByRole("button", { name: "No team on this card" });
    await nextFrame();
    const field = document.createElement("input");
    field.setAttribute("aria-label", "A field on the card");
    screen.getByTestId("tile-title").appendChild(field);
    act(() => field.focus());
    fireEvent.click(answer);
    await nextFrame();
    expect(document.activeElement).toBe(field);
  });
});

describe("an open inline text edit saves when the operator clicks away (NEO-706)", () => {
  const openEdit = async () => {
    playerControl = "edit";
    const view = mount([pink("a", "1")], { search: "?tidy=a" });
    fireEvent.click(await screen.findByRole("button", { name: "Edit names" }));
    const field = screen.getByRole("textbox", { name: "Names on this card" }) as HTMLTextAreaElement;
    await nextFrame();
    fireEvent.change(field, { target: { value: "Jack McKeon" } });
    return { field, ...view };
  };

  it("saves the typed text when the card header takes focus", async () => {
    await openEdit();
    const header = screen.getByRole("group", { name: /^#1/ });
    await act(async () => header.focus());
    await nextFrame();
    expect(saveNames).toHaveBeenCalledExactlyOnceWith("Jack McKeon");
  });

  it("saves the typed text when the walk's own panel takes focus", async () => {
    await openEdit();
    const panel = screen.getByRole("dialog").querySelector<HTMLElement>("[tabindex='-1']")!;
    await act(async () => panel.focus());
    await nextFrame();
    expect(saveNames).toHaveBeenCalledExactlyOnceWith("Jack McKeon");
  });
});

describe("focus: Enter in the Card name tile (NEO-645, Jason 2026-11-23)", () => {
  // Two nameless cards, the real Card name tile, and a card list that changes
  // the way the live query does: the saved name leaves the row, the tile goes.
  const nameless = (id: string, n: string) =>
    ({
      _id: id,
      cardNumber: n,
      cardName: `Card #${n}`,
      playerIds: [],
      teamOnCardIds: ["t1"],
    }) as unknown as CardChecklistRow;

  function Host() {
    const [cards, setCards] = useState<CardChecklistRow[]>([nameless("a", "1"), nameless("b", "2")]);
    updateCard.mockImplementation(async (args: { id: string; cardName: string }) => {
      await Promise.resolve();
      setCards((rows) => rows.map((r) => (r._id === args.id ? { ...r, cardName: args.cardName } : r)));
    });
    return (
      <MemoryRouter initialEntries={["/?tidy=first"]}>
        <UrlProbe />
        <TidyUpWalk
          leafId={LEAF}
          setName="2024 Topps Chrome"
          title="Tidy up 2024 Topps Chrome"
          cards={cards}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
  }
  const nameField = () => screen.getByRole("textbox", { name: "Card name" });

  beforeEach(() => {
    realCardName = true;
  });

  it("a card with a nameless card opens with the focus in its Card name box, the first error", async () => {
    render(<Host />);
    const field = await screen.findByRole("textbox", { name: "Card name" });
    await nextFrame();
    expect(document.activeElement).toBe(field);
  });

  it("Enter saves the name in place and focus lands on Save & next; that Enter is neither a second save nor a press of Save & next", async () => {
    render(<Host />);
    const field = await screen.findByRole("textbox", { name: "Card name" });
    await nextFrame();
    fireEvent.change(field, { target: { value: "Checklist" } });
    // fireEvent returns false when the handler called preventDefault: the walk's
    // own key handler (which is Save & next outside a field) never sees this Enter.
    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.keyDown(field, { key: "Enter" });
    });
    expect(notPrevented).toBe(false);
    await nextFrame();
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=a");
    expect(screen.queryByRole("textbox", { name: "Card name" })).toBeNull();
    expect(document.activeElement).toBe(button("Save & next (Enter)"));
    // The walk is still on the same card, saved only once the operator says so.
    expect(saveCard).not.toHaveBeenCalled();
  });

  it("the next card then opens on its own first error, the Card name box, never on a box that was already focused", async () => {
    render(<Host />);
    const field = await screen.findByRole("textbox", { name: "Card name" });
    await nextFrame();
    fireEvent.change(field, { target: { value: "Checklist" } });
    await act(async () => {
      fireEvent.keyDown(field, { key: "Enter" });
    });
    await nextFrame();
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(nameField());
    expect((nameField() as HTMLInputElement).value).toBe("");
  });
});

describe("the end screen", () => {
  it("says how many cards were skipped and what the team lookup is doing", async () => {
    const waiting = {
      _id: "w",
      cardNumber: "9",
      cardName: "X",
      playerIds: ["p1"],
      teamOnCardIds: [],
      platformData: { bsc: { ref: "r" } },
    } as unknown as CardChecklistRow;
    mount([pink("a", "1"), waiting], { search: "?tidy=done" });
    // A pink card still needs the operator, so the line does not say there is nothing to do.
    expect(await screen.findByText("Still looking up teams for 1 card.")).toBeTruthy();
    expect(screen.queryByText(/Nothing for you to do yet/)).toBeNull();
    expect(screen.queryByText(/skipped/)).toBeNull();
  });

  it("keeps 'Nothing for you to do yet.' when no card needs the operator", async () => {
    const waiting = {
      _id: "w",
      cardNumber: "9",
      cardName: "X",
      playerIds: ["p1"],
      teamOnCardIds: [],
      platformData: { bsc: { ref: "r" } },
    } as unknown as CardChecklistRow;
    mount([waiting], { search: "?tidy=done" });
    expect(await screen.findByText("Still looking up teams for 1 card. Nothing for you to do yet.")).toBeTruthy();
  });

  it("holds one status line for the whole sitting, empty until the end screen says something", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    const statuses = screen.getAllByRole("status");
    const verdict = statuses.find((el) => el.className.includes("mb-2"));
    expect(verdict?.textContent).toBe("");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    // The same element that was on the page all along.
    expect(verdict?.isConnected).toBe(true);
    expect(verdict?.textContent).toBe("1 card skipped, not ready to list");
  });

  it("says what a team answer saved in its own always-mounted status line, which outlives the tile and is not the alert", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    const line = screen.getAllByRole("status").find((el) => el.className.includes("sr-only"));
    expect(line?.textContent).toBe("");
    fireEvent.click(button("No team on this card"));
    await waitFor(() => expect(line?.textContent).toBe("Saved Padres."));
    // The tile's own button is gone; the line is the same element, still on the page.
    expect(screen.queryByRole("button", { name: "No team on this card" })).toBeNull();
    expect(line?.isConnected).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tallies the sitting: cards that left the walk are fixed, the rest are skipped", async () => {
    const cards = [blue("a", "1"), pink("b", "2")];
    const tree = (rows: CardChecklistRow[]) => (
      <MemoryRouter initialEntries={["/?tidy=a"]}>
        <UrlProbe />
        <TidyUpWalk
          leafId={LEAF}
          setName="2024 Topps Chrome"
          title="Tidy up 2024 Topps Chrome"
          cards={rows}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
    const view = render(tree(cards));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    // The saved card now needs nobody; the other is skipped and stays flagged.
    view.rerender(tree([{ ...blue("a", "1"), listingTitleTruncated: false } as CardChecklistRow, cards[1]]));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(await screen.findByText("1 card fixed, 1 skipped.")).toBeTruthy();
    // The verdict stays the status line; the tally is its own sentence, named by the focus group.
    expect(screen.getByText("1 card skipped, not ready to list").getAttribute("role")).toBe("status");
    const group = document.querySelector('[role="group"][aria-labelledby]') as HTMLElement;
    expect(group.getAttribute("aria-labelledby")).toContain(screen.getByText("1 card fixed, 1 skipped.").id);
  });

  it("says nothing of a tally on a walk that opened on the end screen", async () => {
    mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    expect(screen.queryByText(/fixed/)).toBeNull();
  });

  it("names the end screen's focus group by what it says", async () => {
    mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    await nextFrame();
    const group = document.activeElement as HTMLElement;
    expect(group.getAttribute("role")).toBe("group");
    expect(group.getAttribute("aria-labelledby")).toContain(
      screen.getByText("All tidy. Nothing on this checklist needs you.").id,
    );
  });

  it("is all clear with nothing skipped and nothing waiting", async () => {
    mount([], { search: "?tidy=done" });
    expect(await screen.findByText("All tidy. Nothing on this checklist needs you.")).toBeTruthy();
  });

  it("closes at the end of the walk, with no summary screen, when the host skips it (the Set Up wizard)", async () => {
    const { onClose } = mount([pink("a", "1")], { search: "?tidy=a", skipSummary: true });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/cards? still to check|fixed|skipped|All tidy/)).toBeNull();
  });

  it("closes at once when the walk has nothing to walk, with the summary skipped", async () => {
    const { onClose } = mount([], { search: "?tidy=done", skipSummary: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("ends with onFinished, not onClose, when the host gives one (Tidy Up All's next row)", async () => {
    const onFinished = vi.fn();
    const { onClose } = mount([pink("a", "1")], { search: "?tidy=a", skipSummary: true, onFinished });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still ends the whole run with onClose on Save for later and Esc, whatever onFinished is", async () => {
    const onFinished = vi.fn();
    const { onClose } = mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a", skipSummary: true, onFinished });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Save for later (Esc)"));
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onFinished).not.toHaveBeenCalled();
  });

  it("ignores onFinished without skipSummary (the Set Builder's walk keeps its summary and Done closes it)", async () => {
    const onFinished = vi.fn();
    const { onClose } = mount([], { search: "?tidy=done", onFinished });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    fireEvent.click(button("Done (Esc)"));
    expect(onFinished).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps its summary by default (the Set Builder's own walk)", async () => {
    const { onClose } = mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Done and Enter both close the walk", async () => {
    const { onClose } = mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    fireEvent.click(button("Done (Esc)"));
    act(() => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("the end screen: Review the skipped (NEO-645 audit)", () => {
  const skipAll = async (cards: CardChecklistRow[]) => {
    mount(cards);
    await waitFor(() => expect(url()).toBe(`?tidy=${cards[0]._id}`));
    for (let i = 0; i < cards.length; i++) fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
  };

  it("words the button by how many were skipped", () => {
    expect(reviewSkippedLabel(1)).toBe("Review the skipped card");
    expect(reviewSkippedLabel(2)).toBe("Review the 2 skipped");
    expect(reviewSkippedLabel(31)).toBe("Review the 31 skipped");
  });

  it("is beside Done when cards were skipped, after Back and before Done in the footer", async () => {
    await skipAll([pink("a", "1"), pink("b", "2")]);
    const review = button("Review the 2 skipped");
    const done = button("Done (Esc)");
    expect(review.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(review.parentElement).toBe(done.parentElement);
  });

  it("is not there when nothing was skipped", async () => {
    mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    expect(screen.queryByRole("button", { name: /^Review the/ })).toBeNull();
  });

  it("goes back to the first skipped card, in walk order, as a history step, and offers them all again", async () => {
    await skipAll([pink("a", "1"), pink("b", "2"), pink("c", "3")]);
    expect(screen.getByText("3 cards skipped, not ready to list")).toBeTruthy();
    fireEvent.click(button("Review the 3 skipped"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    // Offered again: the bar starts over for the skipped ones.
    expect(barPercent()).toBe("0");
    expect(screen.queryByRole("button", { name: /^Review the/ })).toBeNull();
    // Skipping through them again lands on the end screen with the same count.
    for (let i = 0; i < 3; i++) fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(screen.getByText("3 cards skipped, not ready to list")).toBeTruthy();
  });

  it("opens on the first pink card when a blue one with a lower number was passed too (C3)", async () => {
    // Pink is walked first (NEO-1086), so it is the card the walk opens on.
    await skipAll([pink("b", "2"), blue("a", "1")]);
    fireEvent.click(button("Review the skipped card"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    // The blue card is still offered, after the pink one.
    expect(barPercent()).toBe("0");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("keeps a review through a refresh: the bar is not full while cards remain (C6)", async () => {
    const cards = [pink("a", "1"), pink("b", "2")];
    await skipAll(cards);
    fireEvent.click(button("Review the 2 skipped"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(barPercent()).toBe("0");
    await unmountAndSettle();
    mount(cards, { search: "?tidy=a" });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(barPercent()).toBe("0");
  });

  it("activated by keyboard, it lands focus on the first skipped card's header", async () => {
    await skipAll([pink("a", "1"), pink("b", "2")]);
    const review = button("Review the 2 skipped");
    act(() => review.focus());
    expect(document.activeElement).toBe(review);
    // Enter on a button is the button's own: the walk's key handler leaves it alone.
    fireEvent.keyDown(review, { key: "Enter" });
    expect(url()).toBe("?tidy=done");
    fireEvent.click(review);
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    const header = document.activeElement as HTMLElement;
    expect(header).not.toBe(document.body);
    expect(header.getAttribute("role")).toBe("group");
    expect(header.textContent).toContain("#1");
    expect(header.textContent).not.toContain("#2");
  });

  it("Back from the review returns to the same end screen: the button and the tally are as they were", async () => {
    await skipAll([pink("a", "1"), pink("b", "2"), pink("c", "3")]);
    expect(screen.getByText("0 cards fixed, 3 skipped.")).toBeTruthy();
    fireEvent.click(button("Review the 3 skipped"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(screen.getByRole("button", { name: "Review the 3 skipped" })).toBeTruthy();
    expect(screen.getByText("0 cards fixed, 3 skipped.")).toBeTruthy();
    expect(screen.getByText("3 cards skipped, not ready to list")).toBeTruthy();
    expect(barPercent()).toBe("100");
  });

  it("Back after reviewing part of the skipped still shows every skipped card on the end screen", async () => {
    await skipAll([pink("a", "1"), pink("b", "2")]);
    fireEvent.click(button("Review the 2 skipped"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(barPercent()).toBe("50");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(screen.getByRole("button", { name: "Review the 2 skipped" })).toBeTruthy();
  });

  it("brings back only the skipped ones: a card that was fixed stays counted as fixed", async () => {
    const cards = [blue("a", "1"), pink("b", "2")];
    const tree = (rows: CardChecklistRow[]) => (
      <MemoryRouter initialEntries={["/?tidy=a"]}>
        <UrlProbe />
        <TidyUpWalk
          leafId={LEAF}
          setName="2024 Topps Chrome"
          title="Tidy up 2024 Topps Chrome"
          cards={rows}
          onClose={vi.fn()}
        />
      </MemoryRouter>
    );
    const view = render(tree(cards));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    view.rerender(tree([{ ...blue("a", "1"), listingTitleTruncated: false } as CardChecklistRow, cards[1]]));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    fireEvent.click(button("Review the skipped card"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(barPercent()).toBe("50");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(await screen.findByText("1 card fixed, 1 skipped.")).toBeTruthy();
  });
});

describe("handing focus back when the walk closes", () => {
  it("asks for the target at close time: the pill when it is there then, else Sync", async () => {
    const sync = document.createElement("button");
    sync.textContent = "Sync";
    const pill = document.createElement("button");
    pill.textContent = "1 needs you";
    document.body.append(sync);
    let pillThere = false;
    const restoreFocusRef = {
      get current() {
        return pillThere ? pill : sync;
      },
    } as React.RefObject<HTMLElement | null>;
    const onClose = vi.fn();
    const { unmount } = render(
      <MemoryRouter initialEntries={["/?tidy=first"]}>
        <TidyUpWalk
          leafId={LEAF}
          setName="2024 Topps Chrome"
          cards={[blue("a", "1")]}
          restoreFocusRef={restoreFocusRef}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    await screen.findByTestId("tile-team");
    // The pill appears while the walk is open (cards still need someone).
    document.body.append(pill);
    pillThere = true;
    unmount();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(pill);
    pill.remove();
    sync.remove();
  });
});

describe("no bulk Add all (Jason, 2026-11-22: remove that button)", () => {
  beforeEach(() => convexQuery.mockClear());

  it("the walk's chrome carries no Add all control, and the walk asks the server for no new-player list", async () => {
    mount([pink("a", "1", { pendingPlayerNames: ["Quinn Rookie", "Abe Rookie"] })], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    expect(screen.queryByRole("button", { name: /^Add (all|the first)/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "New players to add" })).toBeNull();
    expect(convexQuery).not.toHaveBeenCalled();
  });

  it("the end screen carries none either", async () => {
    mount([]);
    await screen.findByRole("group");
    expect(screen.queryByRole("button", { name: /^Add (all|the first)/ })).toBeNull();
  });
});

describe("the walk's own surface (NEO-645 audit)", () => {
  it("marks its panel so a coarse pointer gets size-2 buttons there and only there", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    const panel = screen.getByRole("dialog").firstElementChild as HTMLElement;
    expect(panel.className).toContain("tidy-walk");
  });

  it("the programmatic focus targets show the house focus ring, not none", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    const header = document.activeElement as HTMLElement;
    expect(header.getAttribute("role")).toBe("group");
    expect(header.className).toContain("focus-outline");
    expect(header.className).not.toContain("outline-none");
  });

  it("the end screen's focus group does too", async () => {
    mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    await nextFrame();
    const group = document.activeElement as HTMLElement;
    expect(group.className).toContain("focus-outline");
    expect(group.className).not.toContain("outline-none");
  });
});


describe("opening the walk beside the drill and other writers (NEO-645: a production-only race)", () => {
  // No StrictMode here, on purpose: production runs every effect once, and the
  // double mount-effects of StrictMode (the dev server) hide the bug.
  const DRILL = "sport=s&year=y&brand=b&set=t&type=v";

  /** The real set builder shape: the drill hook above the checklist that opens the walk. */
  function Page({ cards, extra, after }: { cards: CardChecklistRow[]; extra?: React.ReactNode; after?: React.ReactNode }) {
    useDrillUrlState();
    const tidy = useTidyWalkUrl();
    return (
      <>
        <UrlProbe />
        {extra}
        <button type="button" onClick={tidy.open}>
          Open the walk
        </button>
        {tidy.location.kind !== "closed" && (
          <TidyUpWalk
            leafId={LEAF}
            setName="2024 Topps Chrome"
            title="Tidy up 2024 Topps Chrome"
            cards={cards}
            onClose={vi.fn()}
          />
        )}
        {after}
      </>
    );
  }

  beforeEach(() => forgetSearchWrite());

  it("the real drill and the real walk: opening ends on the first card, not on `first`", async () => {
    render(
      <MemoryRouter initialEntries={[`/?${DRILL}`]}>
        <Page cards={[pink("c10", "10"), pink("c2", "2")]} />
      </MemoryRouter>,
    );
    await act(async () => {});
    fireEvent.click(button("Open the walk"));
    await waitFor(() => expect(url()).toBe(`?${DRILL}&tidy=c2`));
    expect(screen.queryByText("Finding the next card.")).toBeNull();
    await screen.findByTestId("tile-player");
  });

  it("belt and braces: a writer that puts `tidy=first` back in the walk's own flush is resolved again", async () => {
    // A rogue writer, built on the RENDERED params with no live-params protocol
    // (the bug's shape). It sits AFTER the walk, so in the flush where the walk
    // replaces `first` with a card it writes last and restores `first`: the walk
    // never renders the card, its inputs (`needsResolve`, `firstTarget`) do not
    // change, and only watching the URL's `tidy` value gets it out.
    function Rogue() {
      const [params, setParams] = useSearchParams();
      const done = useRef(false);
      useEffect(() => {
        if (done.current || params.get("tidy") !== "first") return;
        done.current = true;
        setParams(new URLSearchParams(params), { replace: true });
      }, [params, setParams]);
      return null;
    }
    render(
      <MemoryRouter initialEntries={[`/?${DRILL}`]}>
        <Page cards={[pink("c10", "10"), pink("c2", "2")]} after={<Rogue />} />
      </MemoryRouter>,
    );
    await act(async () => {});
    fireEvent.click(button("Open the walk"));
    await waitFor(() => expect(url()).toBe(`?${DRILL}&tidy=c2`));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(url()).toBe(`?${DRILL}&tidy=c2`);
    expect(screen.queryByText("Finding the next card.")).toBeNull();
  });

  it("is idempotent: a walk already on a card of the checklist writes nothing more", async () => {
    const writes: string[] = [];
    function Spy() {
      const location = useLocation();
      useEffect(() => {
        writes.push(location.search);
      }, [location]);
      return null;
    }
    render(
      <MemoryRouter initialEntries={[`/?${DRILL}&tidy=c2`]}>
        <Page cards={[pink("c10", "10"), pink("c2", "2")]} extra={<Spy />} />
      </MemoryRouter>,
    );
    await screen.findByTestId("tile-player");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(writes).toEqual([`?${DRILL}&tidy=c2`]);
  });
});

describe("NEO-694: a card the walk is still looking at is a skeleton, then shown or stepped off silently", () => {
  /** The card is whole: nothing pink, nothing blue. */
  const whole = (id: string, number: string) =>
    ({ _id: id, cardNumber: number, cardName: "Mike Trout", playerIds: ["p1"], teamOnCardIds: ["t1"] }) as unknown as CardChecklistRow;
  const save = () => fireEvent.click(button("Save & next (Enter)"));
  /** The skeleton stands in for the card: busy, and nothing of the card on it. */
  const skeletonUp = () => document.querySelector('[aria-busy="true"]') !== null;
  const noCardOnScreen = () => {
    expect(screen.queryByTestId("tile-player")).toBeNull();
    expect(screen.queryByTestId("face")).toBeNull();
    expect(screen.queryByText(/#\d|Mike Trout/)).toBeNull();
  };

  it("goes to the held card at once as a skeleton, and steps off it with a replace when it has left the walk (Max Muncy on #158)", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    // The Apply to all is in flight for b; Save is pressed at once.
    fireEvent.click(button("Apply to card b"));
    save();
    // At once: on b, nothing of it drawn, the chrome and the footer still there.
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    noCardOnScreen();
    expect(screen.queryByText("Checking the next card…")).toBeNull();
    expect(button("Skip: not ready to list")).toBeTruthy();
    expect(button("Back")).toBeTruthy();
    // The apply lands: b is whole. Its live row changed, so the hold lifts and the walk steps off it.
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    // The step was a replace: Back goes to a, never to b.
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("shows the card normally when the hold settles and it still needs the operator", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    noCardOnScreen();
    // The call resolves and changes nothing: after the grace the card is shown, and stays.
    act(() => endApply?.());
    await screen.findByTestId("tile-player", {}, { timeout: 4000 });
    expect(skeletonUp()).toBe(false);
    expect(url()).toBe("?tidy=b");
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("a held card that clears into a card with a fix item puts focus on the first fix field, never Save & next", async () => {
    playerLevel = "fix";
    const a = blue("a", "1");
    // While it is held the card has nothing to fix (Save is where focus would land);
    // when the hold lifts its row says it needs the operator.
    const view = mount([a, blue("b", "2")], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    // Under the skeleton nothing is acted on, and nothing marks where focus is.
    await nextFrame();
    const wrapper = document.querySelector('[aria-busy="true"]') as HTMLElement;
    expect(document.activeElement).toBe(wrapper);
    expect(wrapper.className).toContain("focus:outline-none");
    expect(button("Delete card").getAttribute("aria-disabled")).toBe("true");
    act(() => view.rerenderCards([a, pink("b", "2")]));
    act(() => endApply?.());
    await screen.findByTestId("tile-player", {}, { timeout: 4000 });
    await nextFrame();
    expect(skeletonUp()).toBe(false);
    expect(document.activeElement).not.toBe(button("Save & next (Enter)"));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" })),
    );
  });

  it("a hold that times out shows the card, so the skeleton is never stuck", async () => {
    mount([blue("a", "1"), pink("b", "2")], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      save();
      await act(async () => {});
      expect(url()).toBe("?tidy=b");
      expect(skeletonUp()).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(SKELETON_MAX_MS - 1);
      });
      expect(skeletonUp()).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
    } finally {
      vi.useRealTimers();
    }
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    expect(url()).toBe("?tidy=b");
  });

  it("a skeleton that steps onto another held card stays up, and Back never lands on either", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const c = pink("c", "3");
    const d = pink("d", "4");
    const view = mount([a, b, c, d], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    // b and c are both being resolved.
    fireEvent.click(button("Apply to cards b and c"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    act(() => view.rerenderCards([a, whole("b", "2"), c, d]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    // Still the skeleton: c is held too, and nothing was drawn between.
    expect(skeletonUp()).toBe(true);
    noCardOnScreen();
    act(() => view.rerenderCards([a, whole("b", "2"), whole("c", "3"), d]));
    await waitFor(() => expect(url()).toBe("?tidy=d"));
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("the footer stays live under the skeleton: Skip moves past the card, Save writes nothing to it", async () => {
    const a = blue("a", "1");
    const b = blue("b", "2");
    const c = blue("c", "3");
    mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    saveCard.mockClear();
    // Save & next on a skeleton does nothing: no write, no move.
    save();
    await nextFrame();
    expect(saveCard).not.toHaveBeenCalled();
    expect(url()).toBe("?tidy=b");
    expect(skeletonUp()).toBe(true);
    // Skip moves past it.
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await screen.findByTestId("tile-player");
  });

  it("reaching the end through silent steps is the normal end screen", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const view = mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    act(() => view.rerenderCards([a, whole("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    await screen.findByRole("button", { name: "Done (Esc)" });
    expect(skeletonUp()).toBe(false);
  });

  it("a card whose waiting names were last checked before the walk's last write is linked, then stepped off", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    const c = pink("c", "3");
    let view!: ReturnType<typeof mount>;
    // The pass looked at b before the operator linked Max Muncy on a card: it found nothing to link.
    view = mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    await nextFrame();
    // The operator answers on the open card (a write), then presses Save.
    fireEvent.click(button("No team on this card"));
    linkOnOpen.mockClear();
    linkOnOpen.mockImplementationOnce(async () => {
      // The name links; b is whole by the time the call returns.
      act(() => view.rerenderCards([a, whole("b", "2"), c]));
      return [{ printed: "Max Muncy", player: "Max Muncy" }];
    });
    save();
    await nextFrame();
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    expect(linkOnOpen).toHaveBeenCalledTimes(1);
    expect(linkOnOpen).toHaveBeenCalledWith({ cardId: "b" });
    // It was never shown, so nothing is said about it.
    expect(screen.queryByText(/Linked Max Muncy/)).toBeNull();
  });

  it("what linking did to a card that is then shown is said once it is shown", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy", "Other Name"] });
    mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    await nextFrame();
    fireEvent.click(button("No team on this card"));
    linkOnOpen.mockClear();
    linkOnOpen.mockImplementationOnce(async () => [{ printed: "Max Muncy", player: "Max Muncy" }]);
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    expect((await screen.findAllByRole("status")).some((n) => n.textContent?.includes("Linked Max Muncy to Max Muncy."))).toBe(true);
  });

  it("with no write since the pass checked it, the next card opens at once with no skeleton and no extra call", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    await nextFrame();
    linkOnOpen.mockClear();
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(false);
    await screen.findByTestId("tile-player");
    expect(linkOnOpen).not.toHaveBeenCalled();
  });

  it("a card the open pass is linking right now is a skeleton until its chunk lands, then shown", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    let land!: () => void;
    linkOnOpenCards.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({ linked: [], unvisited: [] }))));
    mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(linkOnOpenCards).toHaveBeenCalled());
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    noCardOnScreen();
    await act(async () => land());
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    expect(url()).toBe("?tidy=b");
  });

  it("never moves a card the operator has touched: it stays when it becomes whole, and when the call returns", async () => {
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = mount([pink("a", "1"), b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    // The operator presses Apply to all on this card: a hand on it (NEO-737).
    fireEvent.pointerDown(button("Apply to card b"));
    fireEvent.click(button("Apply to card b"));
    act(() => view.rerenderCards([whole("a", "1"), b, c]));
    await nextFrame();
    act(() => endApply?.());
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("Save & next, Skip and Back carry no busy state and nothing says the walk is checking a card", async () => {
    mount([blue("a", "1"), pink("b", "2")], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    const saveButton = button("Save & next (Enter)");
    expect(saveButton.parentElement!.getAttribute("aria-busy")).toBeNull();
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(button("Save & next (Enter)").parentElement!.getAttribute("aria-busy")).toBeNull();
    expect(document.body.textContent).not.toContain("Checking the next card");
  });
});

describe("NEO-737: a card that has nothing left to do is skipped, never shown or left on", () => {
  /** The card is whole: nothing pink, nothing blue. */
  const whole = (id: string, number: string) =>
    ({ _id: id, cardNumber: number, cardName: "Mike Trout", playerIds: ["p1"], teamOnCardIds: ["t1"] }) as unknown as CardChecklistRow;
  const save = () => fireEvent.click(button("Save & next (Enter)"));
  const skeletonUp = () => document.querySelector('[aria-busy="true"]') !== null;

  /** Save & next off the blue first card, onto b (nothing holds it): b is shown. */
  async function onB(rows: CardChecklistRow[]) {
    const view = mount(rows, { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    return view;
  }

  it("steps past a card that settles while it is shown and untouched: a replace, so Back never lands on it", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("goes to the end screen when it settles and no card is left", async () => {
    const a = blue("a", "1");
    const view = await onB([a, pink("b", "2")]);
    act(() => view.rerenderCards([a, whole("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    await screen.findByRole("button", { name: "Done (Esc)" });
  });

  it("steps past the first card of the walk when it settles before it is touched", async () => {
    const view = mount([pink("a", "1"), pink("b", "2")], { sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    expect(url()).toBe("?tidy=a");
    act(() => view.rerenderCards([whole("a", "1"), pink("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
  });

  it("stays on a card the operator has put a hand on (an input in the card), however it settles", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.pointerDown(button("Player control"));
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("stays on a card with an answer given on it", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.click(button("No team on this card"));
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("stays on a card with an inline part open, and still after it is closed", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.click(button("Open the editor"));
    await screen.findByText("Editor open");
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Editor open")).toBeNull());
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("stays on a card with Delete armed", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.click(button("Delete card"));
    await screen.findByRole("button", { name: "Confirm delete" });
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("steps past the card a Delete card lands on when it settles untouched", async () => {
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = mount([pink("a", "1"), b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Delete card"));
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(deleteCard).toHaveBeenCalledWith({ id: "a" }));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    act(() => view.rerenderCards([whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("stays on a card reached by Back, even when it has nothing left", async () => {
    const a = pink("a", "1");
    const b = pink("b", "2");
    const view = mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await screen.findByTestId("tile-player");
    act(() => view.rerenderCards([whole("a", "1"), b]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("stays on a skipped card offered again by \"Review the N skipped\", even when it has nothing left", async () => {
    const a = pink("a", "1");
    const b = pink("b", "2");
    const view = mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    fireEvent.click(await screen.findByRole("button", { name: "Review the 2 skipped" }));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await screen.findByTestId("tile-player");
    act(() => view.rerenderCards([whole("a", "1"), b]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("steps past a card that settles after the skeleton's cap has drawn it", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Apply to card b"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      save();
      await act(async () => {});
      expect(url()).toBe("?tidy=b");
      expect(skeletonUp()).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(SKELETON_MAX_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    // The cap gave way to the card, still held and still pink.
    await screen.findByTestId("tile-player");
    expect(skeletonUp()).toBe(false);
    expect(url()).toBe("?tidy=b");
    // Then it settles (the apply lands): it is stepped past, not left on.
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("does not step while the career gaps are not ready: the answer must be current", async () => {
    const a = blue("a", "1");
    const c = blue("c", "3");
    const view = mount([a, gapCard("b", "2"), c], { search: "?tidy=a",
      sportId: "sport-1",
      careerGaps: gapsFor("b"),
      careerGapsReady: true,
    });
    await screen.findByTestId("tile-player");
    await nextFrame();
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    // The gap answers "none" while the question is in flight again: nothing is decided yet.
    view.rerenderWith({ careerGaps: new Map(), careerGapsReady: false });
    await nextFrame();
    expect(url()).toBe("?tidy=b");
    view.rerenderWith({ careerGaps: new Map(), careerGapsReady: true });
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });
});

/**
 * NEO-862 — a card that opens with its title (or caption) box open and settles by itself (a set
 * pick links its name) is stepped past: the focus the WALK placed in that box is not the
 * operator's touch. A key, a click or a focus the operator moves there still keeps the card
 * (NEO-737). The real Listing title tile runs here; the Caption tile has the same handler and is
 * pinned in CaptionTile.test.tsx.
 */
describe("NEO-862: focus the walk places itself is not a touch", () => {
  const STORED_LONG =
    "2024 Topps Chrome Update Aaron Judge #USC118 Refractor Rookie Card RC New York Yankees Baseball Auto";
  const field = () => screen.getByLabelText(/^Card title for #/) as HTMLTextAreaElement;
  /** Only the title is wrong: it was stored over 80, so its box opens by itself. */
  const overCard = (id: string, number: string) =>
    ({
      _id: id,
      cardNumber: number,
      cardName: "Mike Trout",
      playerIds: ["p1"],
      teamOnCardIds: ["t1"],
      listingTitle: STORED_LONG,
    }) as unknown as CardChecklistRow;
  const whole = (id: string, number: string) =>
    ({ _id: id, cardNumber: number, cardName: "Mike Trout", playerIds: ["p1"], teamOnCardIds: ["t1"] }) as unknown as CardChecklistRow;

  beforeEach(() => {
    realTitleTile = true;
    updateCard.mockResolvedValue(null);
  });

  /** The card opens with the walk's own focus in its title box. */
  async function opened() {
    const view = mount([overCard("a", "1"), blue("b", "2")], { sportId: "sport-1" });
    await screen.findByLabelText(/^Card title for #/);
    await nextFrame();
    expect(document.activeElement).toBe(field());
    return view;
  }

  it("steps on when the card settles with the walk's own focus in the box, and focus lands on the next card", async () => {
    const view = await opened();
    playerLevel = "fix";
    act(() => view.rerenderCards([whole("a", "1"), blue("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" }));
  });

  it("steps on from a caption box the walk focused (a caption over 20, the carried pick's card)", async () => {
    realCaptionTile = true;
    const longCaption = "Dugout Collection Griffey";
    const captionCard = (id: string, number: string) =>
      ({ ...whole(id, number), stickerCaption: longCaption }) as unknown as CardChecklistRow;
    const view = mount([captionCard("a", "1"), blue("b", "2")], { sportId: "sport-1" });
    const box = await screen.findByLabelText("Caption for #1");
    await nextFrame();
    expect(document.activeElement).toBe(box);
    playerLevel = "fix";
    act(() => view.rerenderCards([whole("a", "1"), blue("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" }));
  });

  it("stays on a caption card when the operator types in the box the walk focused", async () => {
    realCaptionTile = true;
    const captionCard = (id: string, number: string) =>
      ({ ...whole(id, number), stickerCaption: "Dugout Collection Griffey" }) as unknown as CardChecklistRow;
    const view = mount([captionCard("a", "1"), pink("b", "2")], { search: "?tidy=a", sportId: "sport-1" });
    const box = await screen.findByLabelText("Caption for #1");
    await nextFrame();
    fireEvent.keyDown(box, { key: "a" });
    act(() => view.rerenderCards([whole("a", "1"), pink("b", "2")]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("stays when the operator presses a key in the box", async () => {
    const view = await opened();
    fireEvent.keyDown(field(), { key: "a" });
    act(() => view.rerenderCards([whole("a", "1"), pink("b", "2")]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("stays when the operator clicks in the box", async () => {
    const view = await opened();
    fireEvent.pointerDown(field());
    act(() => view.rerenderCards([whole("a", "1"), pink("b", "2")]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });

  it("stays when the operator moves focus to the box themselves", async () => {
    const view = await opened();
    act(() => {
      field().blur();
      field().focus();
    });
    act(() => view.rerenderCards([whole("a", "1"), pink("b", "2")]));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
  });
});

describe("NEO-737 adversarial: races around the step-past", () => {
  const whole = (id: string, number: string) =>
    ({ _id: id, cardNumber: number, cardName: "Mike Trout", playerIds: ["p1"], teamOnCardIds: ["t1"] }) as unknown as CardChecklistRow;
  const save = () => fireEvent.click(button("Save & next (Enter)"));

  async function onB(rows: CardChecklistRow[]) {
    const view = mount(rows, { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    return view;
  }

  it("two cards settling in one render chain past both: ends on the right card, Back skips both", async () => {
    const a = blue("a", "1");
    const d = pink("d", "4");
    const view = await onB([a, pink("b", "2"), pink("c", "3"), d]);
    act(() => view.rerenderCards([a, whole("b", "2"), whole("c", "3"), d]));
    await waitFor(() => expect(url()).toBe("?tidy=d"));
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("two cards settling in one render with nothing after them ends on the end screen", async () => {
    const a = blue("a", "1");
    const view = await onB([a, pink("b", "2"), pink("c", "3")]);
    act(() => view.rerenderCards([a, whole("b", "2"), whole("c", "3")]));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    await screen.findByRole("button", { name: "Done (Esc)" });
  });

  it("a card that settles and comes back in the same batch is not stepped past", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = await onB([a, b, c]);
    act(() => {
      view.rerenderCards([a, whole("b", "2"), c]);
      view.rerenderCards([a, b, c]);
    });
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("the card settling in the same act as a Save & next press stays (the press is a hand on it); the next press moves once, without skipping the one after", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const d = pink("d", "4");
    const view = await onB([a, pink("b", "2"), c, d]);
    // The press lands on the button as it was drawn (Save was not pressable on a pink card): nothing is saved.
    act(() => {
      view.rerenderCards([a, whole("b", "2"), c, d]);
      save();
    });
    await nextFrame();
    await nextFrame();
    expect(url()).toBe("?tidy=b");
    save();
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await nextFrame();
    await nextFrame();
    expect(url()).toBe("?tidy=c");
  });

  it("a keydown inside the panel marks the card touched: it stays when it settles", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.keyDown(button("Player control"), { key: "Enter" });
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("the end screen after a step-past still offers the cards that were skipped earlier", async () => {
    const a = pink("a", "1");
    const view = mount([a, pink("b", "2")], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    act(() => view.rerenderCards([a, whole("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    await screen.findByRole("button", { name: "Review the skipped card" });
  });

  it("Back from the end screen after a step-past does not land on the stepped card", async () => {
    const a = blue("a", "1");
    const view = await onB([a, pink("b", "2")]);
    act(() => view.rerenderCards([a, whole("b", "2")]));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    await screen.findByRole("button", { name: "Done (Esc)" });
    act(() => window.history.back());
    await nextFrame();
    expect(url()).not.toBe("?tidy=b");
  });

  describe("a settled, untouched card is not stepped past while its own save is in flight", () => {
    /**
     * Save & next by the Enter shortcut dispatched on the dialog's scrim: the key never passes the
     * panel's capture handlers, so (unlike a click on the button) it is not a hand on the card.
     */
    const pressEnter = () => {
      const scrim = document.querySelector(".tidy-walk")?.parentElement;
      if (!scrim) throw new Error("no dialog scrim");
      fireEvent.keyDown(scrim, { key: "Enter" });
    };

    /** b is shown, forward-arrived and untouched, with a career gap its save will write. */
    async function onGapB() {
      const rows = [blue("a", "1"), gapCard("b", "2"), blue("c", "3"), blue("d", "4")];
      const view = mount(rows, { search: "?tidy=a", sportId: "sport-1", careerGaps: gapsFor("b"), careerGapsReady: true });
      await screen.findByTestId("tile-player");
      await nextFrame();
      save();
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      await screen.findByTestId("tile-player");
      await nextFrame();
      return view;
    }

    it("a save pending on the card holds the step; when it lands the save's own advance moves once", async () => {
      const view = await onGapB();
      let land!: () => void;
      saveCard.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({ keys: [] }))));
      pressEnter();
      await waitFor(() => expect(saveCard).toHaveBeenLastCalledWith({ cardId: "b", gaps: [GAP] }));
      // The write has not landed, and the card already reads as settled.
      view.rerenderWith({ careerGaps: new Map(), careerGapsReady: true });
      await nextFrame();
      await nextFrame();
      expect(url()).toBe("?tidy=b");
      await act(async () => land());
      await waitFor(() => expect(url()).toBe("?tidy=c"));
      await nextFrame();
      await nextFrame();
      expect(url()).toBe("?tidy=c");
    });

    it("a save waiting on the career gaps holds the step; once they answer the walk moves once", async () => {
      const view = await onGapB();
      let land!: () => void;
      saveCard.mockImplementationOnce(() => new Promise((resolve) => (land = () => resolve({ keys: [] }))));
      pressEnter();
      await waitFor(() => expect(saveCard).toHaveBeenLastCalledWith({ cardId: "b", gaps: [GAP] }));
      // The gaps are being asked again while the write lands: the card is settled but not yet decided.
      view.rerenderWith({ careerGaps: new Map(), careerGapsReady: false });
      await act(async () => land());
      await nextFrame();
      await nextFrame();
      expect(url()).toBe("?tidy=b");
      view.rerenderWith({ careerGaps: new Map(), careerGapsReady: true });
      await waitFor(() => expect(url()).toBe("?tidy=c"));
      await nextFrame();
      await nextFrame();
      expect(url()).toBe("?tidy=c");
    });
  });
});

describe("NEO-737 parity audit: the step-past follows production", () => {
  const whole = (id: string, number: string) =>
    ({ _id: id, cardNumber: number, cardName: "Mike Trout", playerIds: ["p1"], teamOnCardIds: ["t1"] }) as unknown as CardChecklistRow;
  const save = () => fireEvent.click(button("Save & next (Enter)"));
  const skeletonUp = () => document.querySelector('[aria-busy="true"]') !== null;

  async function onB(rows: CardChecklistRow[], opts: { sportId?: string } = { sportId: "sport-1" }) {
    const view = mount(rows, { search: "?tidy=a", ...opts });
    await screen.findByTestId("tile-player");
    await nextFrame();
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    return view;
  }

  it("1. a held card under the skeleton that settles is replaced even though it was touched earlier", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = await onB([a, b, c]);
    // The operator put a hand on b (the footer Back pressed on it) and went back to a.
    fireEvent.pointerDown(button("Back"));
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await screen.findByTestId("tile-player");
    // Save & next on a picks b, held for an Apply to all in flight: the skeleton.
    fireEvent.click(button("Apply to card b"));
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(skeletonUp()).toBe(true);
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("2. an inline part open on the card being left does not mark the next card touched", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = mount([a, pink("b", "2"), c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    fireEvent.click(button("Open the editor"));
    await screen.findByText("Editor open");
    save();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("3. a click with no pointerdown or keydown before it (Voice Control) marks the card touched", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.click(button("Player control"));
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("3. an input event inside the panel marks the card touched", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    fireEvent.input(button("Player control"));
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("4. an answer that lands after Skip moved on does not mark the next card touched", async () => {
    playerControl = "edit";
    let land!: () => void;
    saveNames.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
    const a = pink("a", "1");
    const c = pink("c", "3");
    const view = mount([a, pink("b", "2"), c], { search: "?tidy=a", sportId: "sport-1" });
    fireEvent.click(await screen.findByRole("button", { name: "Edit names" }));
    const field = screen.getByRole("textbox", { name: "Names on this card" }) as HTMLTextAreaElement;
    await nextFrame();
    fireEvent.change(field, { target: { value: "Jack McKeon" } });
    // The names are being written; the operator skips on before the server answers.
    await act(async () => field.blur());
    await waitFor(() => expect(saveNames).toHaveBeenCalled());
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    await act(async () => land());
    await nextFrame();
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("5. a browser Forward onto the card the walk moved to is not a forward arrival", async () => {
    const a = blue("a", "1");
    const c = pink("c", "3");
    const view = await onB([a, pink("b", "2"), c]);
    act(() => goHistory?.(-1));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await screen.findByTestId("tile-player");
    act(() => goHistory?.(1));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await screen.findByTestId("tile-player");
    act(() => view.rerenderCards([a, whole("b", "2"), c]));
    await nextFrame();
    expect(url()).toBe("?tidy=b");
  });

  it("6. 'Card #N deleted.' is still said when the walk steps past the card the Delete landed on", async () => {
    const b = pink("b", "2");
    const c = pink("c", "3");
    const view = mount([pink("a", "1"), b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    // Frames wait for the test, so the step lands before the frame that would say the line.
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      fireEvent.click(button("Delete card"));
      fireEvent.click(button("Confirm delete"));
      await waitFor(() => expect(url()).toBe("?tidy=b"));
      await screen.findByTestId("tile-player");
      act(() => view.rerenderCards([whole("b", "2"), c]));
      await waitFor(() => expect(url()).toBe("?tidy=c"));
      await act(async () => {
        vi.advanceTimersByTime(100);
      });
    } finally {
      vi.useRealTimers();
    }
    await screen.findByTestId("tile-player");
    expect((await screen.findAllByRole("status")).some((n) => n.textContent?.includes("Card #1 deleted."))).toBe(true);
  });

  it("6. a 'Linked X to Y.' held for a card that was stepped past is never said for the next one", async () => {
    const a = blue("a", "1");
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    const c = pink("c", "3");
    const view = mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    await nextFrame();
    fireEvent.click(button("No team on this card"));
    linkOnOpen.mockClear();
    linkOnOpen.mockImplementationOnce(async () => {
      // The name links and b is whole by the time the call returns: b is stepped past under the skeleton.
      act(() => view.rerenderCards([a, whole("b", "2"), c]));
      return [{ printed: "Max Muncy", player: "Max Muncy" }];
    });
    save();
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await screen.findByTestId("tile-player");
    await nextFrame();
    expect((await screen.findAllByRole("status")).some((n) => n.textContent?.includes("Linked Max Muncy"))).toBe(false);
  });
});

describe("NEO-656: the walk reads live data and keeps nothing", () => {
  it("asks the set's facts once when it opens", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    expect(tidyLeafFacts).toHaveBeenCalledTimes(1);
    expect(tidyLeafFacts).toHaveBeenCalledWith({ selectorOptionId: LEAF });
  });

  it("queues every pending name of the leaf as soon as the walk opens, in walk order, in each name's sport (NEO-694)", async () => {
    mount(
      [
        pink("a", "1", { pendingPlayerNames: ["Mike Trout"], pendingTeamNames: ["Angels"] }),
        pink("b", "2", { pendingPlayerNames: ["Shohei Ohtani"] }),
        pink("c", "3", { pendingPlayerNames: ["Not Yet"] }),
      ],
      { sportId: "sport-1" },
    );
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(enqueue).toHaveBeenCalledWith({
      leafId: LEAF,
      items: [
        { kind: "player", name: "Mike Trout", sportId: "sport-1", cardId: "a" },
        { kind: "team", name: "Angels", sportId: "sport-1" },
        { kind: "player", name: "Shohei Ohtani", sportId: "sport-1", cardId: "b" },
        { kind: "player", name: "Not Yet", sportId: "sport-1", cardId: "c" },
      ],
    });
    // One call for the whole leaf, the cards in walk order, nothing asked on demand.
    expect(linkOnOpenCards).toHaveBeenCalledTimes(1);
    expect(linkOnOpenCards).toHaveBeenCalledWith({
      cards: [{ cardId: "a" }, { cardId: "b" }, { cardId: "c" }],
    });
    // No near-match check is fetched ahead: each row asks its own live queries (as on main).
    expect(convexQuery).not.toHaveBeenCalled();
  });

  it("waits for the facts: nothing is linked or queued before they land (NEO-694)", async () => {
    let landed: (v: unknown) => void = () => {};
    tidyLeafFacts.mockImplementationOnce(() => new Promise((resolve) => (landed = resolve)));
    mount([pink("a", "1", { pendingPlayerNames: ["Mike Trout"] })], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    expect(linkOnOpenCards).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    await act(async () => landed({ gateItems: [] }));
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
  });

  it("a name the open pass linked falls out of the walk: its card is not opened by Skip (NEO-694)", async () => {
    const a = pink("a", "1", { pendingPlayerNames: ["Max Muncy"] });
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    const c = pink("c", "3");
    // b's name links; the card is whole.
    const linkedB = { ...b, pendingPlayerNames: undefined, teamOnCardIds: ["t1"] } as CardChecklistRow;
    let view!: ReturnType<typeof mount>;
    linkOnOpenCards.mockImplementationOnce(async () => {
      act(() => view.rerenderCards([a, linkedB, c]));
      return { linked: [], unvisited: [] };
    });
    view = mount([a, b, c], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
  });

  it("a name the open pass linked is never queued for a Wikidata lookup (NEO-694)", async () => {
    const a = pink("a", "1", { pendingPlayerNames: ["Mike Trout"] });
    const b = pink("b", "2", { pendingPlayerNames: ["Max Muncy"] });
    const linkedB = { ...b, pendingPlayerNames: undefined, teamOnCardIds: ["t1"] } as CardChecklistRow;
    let view!: ReturnType<typeof mount>;
    linkOnOpenCards.mockImplementationOnce(async () => {
      act(() => view.rerenderCards([a, linkedB]));
      return { linked: [{ cardId: "b", printed: "Max Muncy", player: "Max Muncy" }], unvisited: [] };
    });
    view = mount([a, b], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    const queued = enqueue.mock.calls.flatMap((c) => (c[0] as { items: { name: string }[] }).items.map((i) => i.name));
    expect(queued).toEqual(["Mike Trout"]);
  });

  it("cards the link did not reach are fed back until none is left, 50 at a time (NEO-694)", async () => {
    const rows = Array.from({ length: 120 }, (_, i) =>
      pink(`c${i}`, String(i + 1), { pendingPlayerNames: ["Max Muncy"] }),
    );
    linkOnOpenCards.mockImplementation(async (args) => {
      const cards = (args as { cards: { cardId: string }[] }).cards;
      return cards.length > 30
        ? { linked: [], unvisited: cards.slice(30).map((c) => c.cardId) }
        : { linked: [], unvisited: [] };
    });
    mount(rows, { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(linkOnOpenCards.mock.calls.length).toBeGreaterThan(4));
    const sizes = linkOnOpenCards.mock.calls.map((c) => (c[0] as { cards: unknown[] }).cards.length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(50);
    const seen = new Set(linkOnOpenCards.mock.calls.flatMap((c) => (c[0] as { cards: { cardId: string }[] }).cards.map((x) => x.cardId)));
    expect(seen.size).toBe(120);
  });

  it("a lookup queue that fails never blocks the walk or Skip", async () => {
    enqueue.mockRejectedValue(new Error("down"));
    mount([pink("a", "1", { pendingPlayerNames: ["Mike Trout"] })], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    expect(button("Skip: not ready to list").getAttribute("aria-disabled")).toBeNull();
    enqueue.mockImplementation(async (args: unknown) => ((args as { items: unknown[] }).items ?? []).map((_, i) => `row-${i}`));
  });

  it("forgets the leaf's lookup rows when the walk closes, and when it ends (NEO-694)", async () => {
    const view = mount([pink("a", "1", { pendingPlayerNames: ["Mike Trout"] })], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    expect(forgetLeaf).not.toHaveBeenCalled();
    view.unmount();
    expect(forgetLeaf).toHaveBeenCalledWith({ leafId: LEAF });
  });

  it("forgets them at the end screen too", async () => {
    mount([blue("a", "1")], { search: "?tidy=a", sportId: "sport-1" });
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Save & next (Enter)"));
    await screen.findByRole("button", { name: "Done (Esc)" });
    await waitFor(() => expect(forgetLeaf).toHaveBeenCalledWith({ leafId: LEAF }));
  });

  it("link on open (NEO-680): the open card's waiting player names go to the server once, the next card's do not", async () => {
    mount([pink("a", "1", { pendingPlayerNames: ["Mike Trout"] }), pink("b", "2", { pendingPlayerNames: ["Shohei Ohtani"] })], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    await waitFor(() => expect(linkOnOpen).toHaveBeenCalledTimes(1));
    expect(linkOnOpen).toHaveBeenCalledWith({ cardId: "a" });
  });

  it("link on open (NEO-680): says what it linked, and focus stays in the dialog when the row it was on is replaced", async () => {
    playerLevel = "fix";
    let resolveLink: (linked: Linked) => void = () => {};
    linkOnOpen.mockImplementationOnce(() => new Promise<Linked>((resolve) => (resolveLink = resolve)));
    const view = mount([pink("a", "1", { pendingPlayerNames: ["Hyeseong Kim"] })], { search: "?tidy=a" });
    const control = await screen.findByRole("button", { name: "Player control" });
    await nextFrame();
    act(() => control.focus());
    expect(document.activeElement).toBe(control);

    // The data re-renders with the name linked: the question row is gone.
    playerControl = "gone";
    view.rerenderCards([pink("a", "1")]);
    expect(screen.queryByRole("button", { name: "Player control" })).toBeNull();
    await act(async () => resolveLink([{ printed: "Hyeseong Kim", player: "Hye-Seong Kim" }]));
    await nextFrame();

    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
    const line = screen.getAllByRole("status").find((el) => el.className.includes("sr-only"));
    expect(line?.textContent).toBe("Linked Hyeseong Kim to Hye-Seong Kim.");
  });

  it("keeps nothing in storage but the sitting's own place", async () => {
    mount([pink("a", "1", { pendingPlayerNames: ["Mike Trout"] })], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    const keys = Object.keys(window.sessionStorage);
    expect(keys.every((k) => k.startsWith("nb:tidy-walk:"))).toBe(true);
    expect(window.localStorage.length).toBe(0);
  });

  it("holds its first card until the live career gaps have answered, so a gap-only card is in the order", async () => {
    const view = mount([gapCard("a", "1")], { careerGapsReady: false });
    await nextFrame();
    expect(url()).toBe("?tidy=first");
    view.unmount();
    mount([gapCard("a", "1")], { careerGaps: gapsFor("a"), careerGapsReady: true });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
  });

  it("the end screen counts a passed card by its live level: pink is skipped, blue alone is still to check", async () => {
    mount([pink("a", "1"), gapCard("b", "2")], { search: "?tidy=a", careerGaps: gapsFor("b") });
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(screen.getByText("1 card skipped, not ready to list")).toBeTruthy();
    expect(screen.getByText("0 cards fixed, 1 skipped, 1 still to check.")).toBeTruthy();
  });

  it("a blue-only passed card says 'still to check', never 'skipped'", async () => {
    mount([gapCard("a", "1")], { search: "?tidy=a", careerGaps: gapsFor("a") });
    await screen.findByTestId("tile-team");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    expect(screen.getByText("1 card still to check")).toBeTruthy();
    expect(screen.queryByText(/skipped, not ready to list/)).toBeNull();
    // The review button names what it reviews: no "skipped" beside "0 skipped, 1 still to check".
    expect(button("Check the card still to check")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /skipped/ })).toBeNull();
  });

  it("words the end-screen review button by what remains: pink is skipped, blue alone is still to check", () => {
    expect(checkStillToCheckLabel(1)).toBe("Check the card still to check");
    expect(checkStillToCheckLabel(2)).toBe("Check the 2 cards still to check");
    expect(reviewButtonLabel(1, 0)).toBe("Review the skipped card");
    expect(reviewButtonLabel(3, 2)).toBe("Review the 3 skipped");
    expect(reviewButtonLabel(0, 4)).toBe("Check the 4 cards still to check");
  });
});

describe("Delete card (NEO-681, Jason 2026-11-28)", () => {
  const del = () => button("Delete card");

  /** Mounts the walk and makes the server's delete take the card out of the live rows first, as Convex does. */
  function mountDeleting(cards: CardChecklistRow[], opts: Parameters<typeof mount>[1] = {}) {
    const view = mount(cards, opts);
    deleteCard.mockImplementation(async (args) => {
      const { id } = args as { id: string };
      view.rerenderCards(cards.filter((c) => c._id !== id));
      return null;
    });
    return view;
  }

  it("takes two presses: Delete card arms, Confirm delete deletes", async () => {
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    expect(deleteCard).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Delete card" })).toBeNull();
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(deleteCard).toHaveBeenCalledWith({ id: "a" }));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
  });

  it("sits left, beside Back, and not among the buttons on the right", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    const at = (label: string) => names.findIndex((n) => n === label);
    expect(at("Delete card")).toBe(at("Back") + 1);
    expect(at("Delete card")).toBeLessThan(at("Save for later (Esc)"));
  });

  it("shows the next card in place of the deleted one: a replace, no new history entry", async () => {
    function Nav() {
      return <output data-testid="nav-type">{useNavigationType()}</output>;
    }
    const cards = [pink("a", "1"), pink("b", "2"), pink("c", "3")];
    const tree = (rows: CardChecklistRow[]) => (
      <MemoryRouter initialEntries={["/?tidy=first"]}>
        <UrlProbe />
        <Nav />
        <TidyUpWalk leafId={LEAF} setName="2024 Topps Chrome" cards={rows} onClose={vi.fn()} />
      </MemoryRouter>
    );
    const view = render(tree(cards));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(screen.getByTestId("nav-type").textContent).toBe("PUSH");
    deleteCard.mockImplementation(async () => {
      view.rerender(tree(cards.filter((c) => c._id !== "b")));
      return null;
    });
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    expect(screen.getByTestId("nav-type").textContent).toBe("REPLACE");
  });

  it("Back, the footer's and the browser's, lands on the card before the deleted one", async () => {
    const cards = [pink("a", "1"), pink("b", "2"), pink("c", "3")];
    const view = mountDeleting(cards);
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    // The deleted card's entry became c's, so one Back is a. (The history did not grow.)
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    view.unmount();
  });

  it("lets the walk step to the next card itself: the repair does not jump to the first card in between", async () => {
    // b is open and the card leaves the live rows before the delete resolves.
    const keys: string[] = [];
    function Keys() {
      const l = useLocation();
      useEffect(() => {
        keys.push(`${l.key}:${l.search}`);
      }, [l]);
      return null;
    }
    const cards = [pink("a", "1"), pink("b", "2"), pink("c", "3")];
    let view!: ReturnType<typeof render>;
    const tree = (rows: CardChecklistRow[]) => (
      <MemoryRouter initialEntries={["/?tidy=b"]}>
        <Keys />
        <UrlProbe />
        <TidyUpWalk leafId={LEAF} setName="2024 Topps Chrome" cards={rows} onClose={vi.fn()} />
      </MemoryRouter>
    );
    view = render(tree(cards));
    await screen.findByTestId("tile-player");
    deleteCard.mockImplementation(async () => {
      view.rerender(tree(cards.filter((c) => c._id !== "b")));
      return null;
    });
    const before = keys.length;
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    await nextFrame();
    // One navigation, ours. The repair (needsResolve) waited for the delete.
    expect(keys.slice(before).map((k) => k.split(":")[1])).toEqual(["?tidy=a"]);
  });

  it("fills the deleted card's share of the bar: the total is fixed (NEO-811)", async () => {
    mountDeleting([pink("a", "1"), pink("b", "2"), pink("c", "3")]);
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    // One of three done.
    expect(barPercent()).toBe("33");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    // The card is gone, not left to do: two of the three the sitting started with are done.
    await waitFor(() => expect(barPercent()).toBe("67"));
  });

  it("says it for a screen reader: Card #1 deleted.", async () => {
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(cardDeletedLine("1")).toBe("Card #1 deleted.");
    // Said from the frame that places focus on the arriving card, not before it.
    await nextFrame();
    expect(screen.getByText("Card #1 deleted.")).toBeTruthy();
  });

  it("puts focus on the next card by the arriving-card rule: its first pink control", async () => {
    playerLevel = "fix";
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-team");
    await nextFrame();
    button("Delete card").focus();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" }));
  });

  it("puts focus on Save & next when the next card has nothing pink", async () => {
    mountDeleting([blue("a", "1"), blue("b", "2")]);
    await screen.findByTestId("tile-team");
    await nextFrame();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(document.activeElement).toBe(button("Save & next (Enter)"));
  });

  it("says the server's sentence when a collector owns the card, keeps the card, and refocuses Delete card", async () => {
    deleteCard.mockRejectedValueOnce(new ConvexError("Hold up! 3 collectors have this card, so it stays in the catalog."));
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    await nextFrame();
    // A real press focuses the button first.
    del().focus();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Hold up! 3 collectors have this card, so it stays in the catalog.");
    expect(url()).toBe("?tidy=a");
    await nextFrame();
    expect(document.activeElement).toBe(del());
    // The walk is not stuck: Skip still moves on, and the sentence went with the card.
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("gives the plain sentence when the failure is not one the server worded", async () => {
    deleteCard.mockRejectedValueOnce(new Error("Server Error"));
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    expect((await screen.findByRole("alert")).textContent).toBe(TIDY_DELETE_FAILED);
    expect(url()).toBe("?tidy=a");
  });

  it("Escape puts Confirm delete back to Delete card and does not close the walk; the next Escape does", async () => {
    const { onClose } = mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    del().focus();
    fireEvent.click(del());
    const confirm = button("Confirm delete");
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(button("Delete card")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(deleteCard).not.toHaveBeenCalled();
    fireEvent.keyDown(del(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaving the button disarms it", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    del().focus();
    fireEvent.click(del());
    expect(button("Confirm delete")).toBeTruthy();
    act(() => button("Confirm delete").blur());
    expect(button("Delete card")).toBeTruthy();
    expect(deleteCard).not.toHaveBeenCalled();
  });

  it("says what arming does, once: the card, Confirm delete and Esc", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    del().focus();
    fireEvent.click(del());
    expect(
      screen.getByText("Card #1 will be deleted. Press Confirm delete to go ahead, Esc to keep it."),
    ).toBeTruthy();
  });

  it("says 'Delete cancelled.' when Escape puts it back, and nothing when focus leaves", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    del().focus();
    fireEvent.click(del());
    fireEvent.keyDown(button("Confirm delete"), { key: "Escape" });
    expect(screen.getByText("Delete cancelled.")).toBeTruthy();
    expect(screen.queryByText(/will be deleted/)).toBeNull();
    fireEvent.click(del());
    act(() => button("Confirm delete").blur());
    expect(button("Delete card")).toBeTruthy();
    expect(screen.queryByText(/will be deleted/)).toBeNull();
    expect(screen.queryByText("Delete cancelled.")).toBeNull();
    // Armed again on the same card: the sentence is said again.
    fireEvent.click(del());
    expect(screen.getByText(/Card #1 will be deleted/)).toBeTruthy();
  });

  it("a held Enter or Space cannot arm and delete in one gesture", async () => {
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-player");
    del().focus();
    for (const key of ["Enter", " "]) {
      // The browser's click comes from a keydown's default action; a repeat's is cancelled.
      expect(fireEvent.keyDown(del(), { key, repeat: true })).toBe(false);
    }
    expect(fireEvent.keyDown(del(), { key: "Enter", repeat: false })).toBe(true);
    fireEvent.click(del());
    expect(button("Confirm delete")).toBeTruthy();
    expect(fireEvent.keyDown(button("Confirm delete"), { key: "Enter", repeat: true })).toBe(false);
    expect(deleteCard).not.toHaveBeenCalled();
  });

  it("a press outside the button disarms it (a tap that never focuses it), a press on it does not", async () => {
    mount([pink("a", "1")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    del().focus();
    fireEvent.click(del());
    fireEvent.pointerDown(button("Confirm delete"));
    expect(button("Confirm delete")).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId("tile-player"));
    expect(button("Delete card")).toBeTruthy();
    expect(screen.queryByText(/will be deleted/)).toBeNull();
    expect(deleteCard).not.toHaveBeenCalled();
  });

  it("says the card is deleted a frame after the walk moves on", async () => {
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    expect(await screen.findByText("Card #1 deleted.")).toBeTruthy();
  });

  it("keeps the line when the router commits the next card late: it is said on the card that arrives, not before it", async () => {
    // The replace is real, but its commit reaches the page only when the test releases it,
    // after more than a frame: the line may not be said (and wiped) on the card being left.
    const { LateRouter, hold, release } = createLateRouter("/?tidy=a");
    const cards = [pink("a", "1"), pink("b", "2")];
    const tree = (rows: CardChecklistRow[]) => (
      <LateRouter>
        <UrlProbe />
        <TidyUpWalk leafId={LEAF} setName="2024 Topps Chrome" cards={rows} onClose={vi.fn()} />
      </LateRouter>
    );
    const view = render(tree(cards));
    await screen.findByTestId("tile-player");
    deleteCard.mockImplementation(async () => {
      view.rerender(tree(cards.filter((c) => c._id !== "a")));
      return null;
    });
    hold();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(deleteCard).toHaveBeenCalledWith({ id: "a" }));
    await nextFrame();
    expect(url()).toBe("?tidy=a");
    expect(screen.queryByText("Card #1 deleted.")).toBeNull();
    release();
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    expect(screen.getByText("Card #1 deleted.")).toBeTruthy();
    await nextFrame();
    expect(screen.getByText("Card #1 deleted.")).toBeTruthy();
  });

  it("says the line from the frame that places focus on the arriving card", async () => {
    playerLevel = "fix";
    mountDeleting([pink("a", "1"), pink("b", "2")]);
    await screen.findByTestId("tile-team");
    await nextFrame();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    // Focus is on the arriving card's first pink control, and the line is said with it.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Player control" }));
    expect(screen.getByText("Card #1 deleted.")).toBeTruthy();
  });

  it("adds a link-on-open line to the delete line instead of wiping it", async () => {
    let resolveLink: (linked: Linked) => void = () => {};
    linkOnOpen.mockImplementationOnce(() => new Promise<Linked>((resolve) => (resolveLink = resolve)));
    // The open pass has not reached b yet: the card pinned by the walk links on its own.
    linkOnOpenCards.mockImplementation(() => new Promise(() => {}));
    mountDeleting([pink("a", "1"), pink("b", "2", { pendingPlayerNames: ["Hyeseong Kim"] })]);
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    await act(async () => resolveLink([{ printed: "Hyeseong Kim", player: "Hye-Seong Kim" }]));
    const line = screen.getAllByRole("status").find((el) => el.className.includes("sr-only"));
    expect(line?.textContent).toBe("Card #1 deleted. Linked Hyeseong Kim to Hye-Seong Kim.");
  });

  it("drops the line when the router settles on another card than the one it was for", async () => {
    // a is deleted (next: b), but before the replace commits the walk lands on c
    // (the next card vanished, or Back was pressed): b, visited later, must not
    // be greeted with a stale "Card #1 deleted."
    const { LateRouter, hold, commitNow } = createLateRouter("/?tidy=a");
    const cards = [pink("a", "1"), pink("b", "2"), pink("c", "3")];
    const tree = (rows: CardChecklistRow[]) => (
      <LateRouter>
        <UrlProbe />
        <TidyUpWalk leafId={LEAF} setName="2024 Topps Chrome" cards={rows} onClose={vi.fn()} />
      </LateRouter>
    );
    const view = render(tree(cards));
    await screen.findByTestId("tile-player");
    deleteCard.mockImplementation(async () => {
      view.rerender(tree(cards.filter((c) => c._id !== "a")));
      return null;
    });
    hold();
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(deleteCard).toHaveBeenCalledWith({ id: "a" }));
    await nextFrame();
    expect(screen.queryByText("Card #1 deleted.")).toBeNull();
    commitNow("/?tidy=c");
    await waitFor(() => expect(url()).toBe("?tidy=c"));
    await nextFrame();
    expect(screen.queryByText("Card #1 deleted.")).toBeNull();
    commitNow("/?tidy=b");
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    await nextFrame();
    await nextFrame();
    expect(screen.queryByText("Card #1 deleted.")).toBeNull();
  });

  it("holds Save & next and Skip while the delete is in flight", async () => {
    let finish!: () => void;
    deleteCard.mockImplementationOnce(() => new Promise<null>((resolve) => (finish = () => resolve(null))));
    mount([blue("a", "1"), blue("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-team");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(deleteCard).toHaveBeenCalledTimes(1));
    expect(button("Save & next (Enter)").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Skip: not ready to list"));
    expect(url()).toBe("?tidy=a");
    await act(async () => finish());
  });

  it("is not offered on a card visiting from another product (the checklist unlinks it)", async () => {
    mount([pink("a", "1", { isCrossListed: true, crossListingId: "x1" as never })], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    expect(screen.queryByRole("button", { name: "Delete card" })).toBeNull();
  });

  it("is not offered on the end screen", async () => {
    mount([], { search: "?tidy=done" });
    await screen.findByText("All tidy. Nothing on this checklist needs you.");
    expect(screen.queryByRole("button", { name: "Delete card" })).toBeNull();
  });

  it("goes to the end screen when the last card is deleted", async () => {
    mountDeleting([pink("a", "1")]);
    await screen.findByTestId("tile-player");
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(url()).toBe("?tidy=done"));
    // The line is said on the end screen, the card that arrives.
    expect(await screen.findByText("Card #1 deleted.")).toBeTruthy();
  });

  it("ends with onFinished when the last card is deleted in the wizard's walk", async () => {
    const onFinished = vi.fn();
    const { onClose } = mountDeleting([pink("a", "1")], { skipSummary: true, onFinished });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    fireEvent.click(del());
    fireEvent.click(button("Confirm delete"));
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the bar and the title (NEO-681, Jason 2026-11-28)", () => {
  const blueTitle = () => title().className.includes("text-neon-blue-text");

  it("is the only progress there is: no count, a named progressbar with a percent and no text value", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    expect(screen.queryByText(/cards? left/)).toBeNull();
    expect(bar().getAttribute("aria-label")).toBe("Wizard progress");
    expect(bar().getAttribute("aria-valuemin")).toBe("0");
    expect(bar().getAttribute("aria-valuemax")).toBe("100");
    expect(barPercent()).toBe("0");
    expect(bar().hasAttribute("aria-valuetext")).toBe(false);
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("50"));
    expect(screen.queryByText(/cards? left/)).toBeNull();
  });

  it("goes down when more cards need tidying, as well as up", async () => {
    const cards = [pink("a", "1"), pink("b", "2")];
    const view = mount(cards);
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("50"));
    view.rerenderCards([...cards, pink("c", "3")]);
    await waitFor(() => expect(barPercent()).toBe("33"));
  });

  it("fills a total counted when the sitting started: a bulk fix clearing later cards moves it forward, never back (NEO-811)", async () => {
    const cards = [pink("a", "1"), pink("b", "2"), pink("c", "3"), pink("d", "4")];
    const view = mount(cards);
    await screen.findByTestId("tile-player");
    expect(barPercent()).toBe("0");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("25"));
    // c and d clear without being passed (an Apply to all): one done and two cleared of four.
    view.rerenderCards(cards.slice(0, 2));
    await waitFor(() => expect(barPercent()).toBe("75"));
  });

  it("a count that grows lifts the total, so the bar steps back only then (NEO-811)", async () => {
    const cards = [pink("a", "1"), pink("b", "2")];
    const view = mount(cards);
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("50"));
    view.rerenderCards([...cards, pink("c", "3"), pink("d", "4")]);
    // 1 done of the 4 now to do; and when they clear, it fills the new total, not the old one.
    await waitFor(() => expect(barPercent()).toBe("25"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("50"));
  });

  it("covers a whole Tidy Up All run: the earlier rows' cards are done, the later rows' are still to do", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a", run: { before: 2, after: 4, total: 0, raiseTotal: vi.fn() } });
    await screen.findByTestId("tile-player");
    // 2 finished of 2 + 2 here + 4 after.
    expect(barPercent()).toBe("25");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(barPercent()).toBe("38"));
  });

  it("tells a run's next row how many cards this one moved past", async () => {
    const onFinished = vi.fn();
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a", skipSummary: true, onFinished });
    await screen.findByTestId("tile-player");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(onFinished).toHaveBeenCalledWith(2);
  });

  it("turns the title blue on the set's first card only, and again on Back to it; the title's text is unchanged", async () => {
    mount([pink("a", "1"), pink("b", "2")], { search: "?tidy=a" });
    await screen.findByTestId("tile-player");
    expect(blueTitle()).toBe(true);
    expect(title().textContent).toBe("Tidy up 2024 Topps Chrome");
    fireEvent.click(button("Skip: not ready to list"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
    expect(blueTitle()).toBe(false);
    expect(title().className).toContain("text-ink");
    fireEvent.click(button("Back"));
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(blueTitle()).toBe(true);
  });

  describe("in a Tidy Up All run (the real hook, two rows)", () => {
    const ROWS = [
      { id: "r1", tidy: true, count: 2 },
      { id: "r2", tidy: true, count: 2 },
    ];
    const CARDS: Record<string, CardChecklistRow[]> = {
      r1: [pink("a1", "1"), pink("a2", "2")],
      r2: [pink("b1", "1"), pink("b2", "2")],
    };
    // What the run is told each row holds; a test changes it to model a count that moves.
    let counted = ROWS;

    function Run() {
      const [params] = useSearchParams();
      const walk = useTidyWalkUrl();
      const rowId = walk.location.kind !== "closed" ? params.get("row") : null;
      const tidyAll = useTidyAll({ walk, params, rowId, rows: counted });
      return (
        <>
          <UrlProbe />
          <button type="button" onClick={() => tidyAll.start("r1")}>
            Start run
          </button>
          {rowId && (
            <TidyUpWalk
              key={rowId}
              leafId={rowId as never}
              setName="2024 Topps Chrome"
              title="Tidy up 2024 Topps Chrome"
              cards={CARDS[rowId]}
              onClose={walk.close}
              onFinished={tidyAll.onFinished}
              run={tidyAll.run}
              skipSummary
            />
          )}
        </>
      );
    }

    it("spans the rows: finishing a card moves the bar, and switching rows does not reset it", async () => {
      resetSitting("r1");
      resetSitting("r2");
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Run />
        </MemoryRouter>,
      );
      fireEvent.click(button("Start run"));
      await screen.findByTestId("tile-player");
      // Nothing done of 4 cards over the two rows, and the title is blue on the run's first card.
      expect(barPercent()).toBe("0");
      expect(blueTitleNow()).toBe(true);
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toContain("tidy=a2"));
      // One of four.
      expect(barPercent()).toBe("25");
      expect(blueTitleNow()).toBe(false);
      fireEvent.click(button("Skip: not ready to list"));
      // The next row opens: two of four are done, the bar is where it was, and the new set's title is blue again.
      await waitFor(() => expect(url()).toContain("row=r2"));
      await waitFor(() => expect(url()).toContain("tidy=b1"));
      expect(barPercent()).toBe("50");
      expect(blueTitleNow()).toBe(true);
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toContain("tidy=b2"));
      expect(barPercent()).toBe("75");
      expect(blueTitleNow()).toBe(false);
      expect(screen.queryByText(/cards? left/)).toBeNull();
    });

    it("never steps back at a row switch when the rows were counted the way their walks count (NEO-811)", async () => {
      counted = ROWS;
      resetSitting("r1");
      resetSitting("r2");
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Run />
        </MemoryRouter>,
      );
      fireEvent.click(button("Start run"));
      await screen.findByTestId("tile-player");
      const seen: number[] = [];
      const note = () => seen.push(Number(barPercent()));
      note();
      for (const wait of ["tidy=a2", "tidy=b1", "tidy=b2"]) {
        fireEvent.click(button("Skip: not ready to list"));
        await waitFor(() => expect(url()).toContain(wait));
        note();
      }
      expect(seen).toEqual([0, 25, 50, 75]);
    });

    it("lifts the total when a later row turns out larger than it was counted (the accepted edge)", async () => {
      // The ledger said r2 holds one card; its walk opens two (another set finished and joined, say).
      counted = [ROWS[0], { id: "r2", tidy: true, count: 1 }];
      resetSitting("r1");
      resetSitting("r2");
      render(
        <MemoryRouter initialEntries={["/"]}>
          <Run />
        </MemoryRouter>,
      );
      fireEvent.click(button("Start run"));
      await screen.findByTestId("tile-player");
      expect(barPercent()).toBe("0");
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toContain("tidy=a2"));
      expect(barPercent()).toBe("33");
      fireEvent.click(button("Skip: not ready to list"));
      await waitFor(() => expect(url()).toContain("tidy=b1"));
      // Two of four now: the total rose to four, and the bar stepped back from where three would have put it.
      await waitFor(() => expect(barPercent()).toBe("50"));
      counted = ROWS;
    });
  });
});

describe("Drop Team / Drop Number when necessary (NEO-711)", () => {
  // Every card is the leaf's own. a and b lost only their team, n only its
  // number, x both; p has no reason. Each carries why its title was cut, written with it.
  const TITLE = "2024 Topps Chrome #1 Mike Trout";
  const cut = (id: string, number: string, team: boolean, num: boolean, extra: Partial<CardChecklistRow> = {}) =>
    ({
      ...blue(id, number),
      selectorOptionId: LEAF,
      listingTitleCutReason: {
        title: TITLE,
        cut: { team, number: num },
        releasedBy: { team: team && !num, number: num && !team, both: true },
      },
      ...extra,
    }) as unknown as CardChecklistRow;
  const cards = () => [
    cut("a", "1", true, false),
    cut("b", "2", true, false),
    cut("n", "3", false, true),
    cut("x", "4", true, true),
    // A cut title with no recorded reason: no setting releases it.
    { ...blue("p", "5"), selectorOptionId: LEAF } as unknown as CardChecklistRow,
  ];
  const OFF = { team: false, number: false };
  const TEAM = { team: true, number: false };
  const NUMBER = { team: false, number: true };
  const BOTH = { team: true, number: true };
  const tile = () => screen.getByTestId("tile-title");

  it("with the settings off, every cut card waits; the tile is handed the settings", async () => {
    mount(cards(), { titleDrops: OFF });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    expect(tile().getAttribute("data-drops")).toBe("team=false number=false");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
  });

  it("Drop Team on: the cards waiting only for their team are not in the walk", async () => {
    mount(cards(), { titleDrops: TEAM, search: "?tidy=n" });
    await waitFor(() => expect(url()).toBe("?tidy=n"));
    expect(tile().getAttribute("data-drops")).toBe("team=true number=false");
    fireEvent.click(button("Save & next (Enter)"));
    // a and b are released; x lost its number too, so it still waits.
    await waitFor(() => expect(url()).toBe("?tidy=x"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
  });

  it("the open card released by the setting stays on screen, plain; Save & next skips the released", async () => {
    const view = mount(cards(), { titleDrops: OFF, search: "?tidy=a" });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    // The chip's write lands: the leaf row now says Drop Team.
    act(() => view.rerenderWith({ titleDrops: TEAM }));
    await waitFor(() => expect(tile().getAttribute("data-cut")).toBe("no"));
    expect(url()).toBe("?tidy=a");
    fireEvent.click(button("Save & next (Enter)"));
    // b left the walk with a: the next card is n.
    await waitFor(() => expect(url()).toBe("?tidy=n"));
  });

  it("a card that lost both leaves only when both are on, and comes back when one goes off", async () => {
    const view = mount(cards(), { titleDrops: NUMBER, search: "?tidy=x" });
    await waitFor(() => expect(url()).toBe("?tidy=x"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    act(() => view.rerenderWith({ titleDrops: BOTH }));
    await waitFor(() => expect(tile().getAttribute("data-cut")).toBe("no"));
    act(() => view.rerenderWith({ titleDrops: TEAM }));
    await waitFor(() => expect(tile().getAttribute("data-cut")).toBe("yes"));
  });

  it("switching a setting off brings its cards back", async () => {
    const view = mount(cards(), { titleDrops: TEAM, search: "?tidy=a" });
    await waitFor(() => expect(tile().getAttribute("data-cut")).toBe("no"));
    act(() => view.rerenderWith({ titleDrops: OFF }));
    await waitFor(() => expect(tile().getAttribute("data-cut")).toBe("yes"));
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=b"));
  });

  it("a guest card, a stale reason and a card with no reason are never released", async () => {
    const rows = [
      cut("g", "1", true, false, { selectorOptionId: "home2" as never, isCrossListed: true } as Partial<CardChecklistRow>),
      cut("s", "2", true, false, { listingTitle: "2024 Topps Chrome #2 Mike Trout" }),
      { ...blue("r", "3"), selectorOptionId: LEAF } as unknown as CardChecklistRow,
    ];
    mount(rows, { search: "?tidy=a", titleDrops: BOTH });
    await waitFor(() => expect(url()).toBe("?tidy=g"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=s"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    fireEvent.click(button("Save & next (Enter)"));
    await waitFor(() => expect(url()).toBe("?tidy=r"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
  });

  it("a host that hands no settings releases nothing and gives the tile none", async () => {
    mount(cards(), { search: "?tidy=a" });
    await waitFor(() => expect(url()).toBe("?tidy=a"));
    expect(tile().getAttribute("data-cut")).toBe("yes");
    expect(tile().getAttribute("data-drops")).toBe("none");
  });
});
