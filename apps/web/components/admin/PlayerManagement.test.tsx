/**
 * NEO-212 — `/catalog/players`, the screen for finding, adding and correcting
 * globally-shared player rows.
 *
 * What is asserted here is the set of behaviours that are invisible when they
 * break, or that break something outside this file:
 *
 *  1. **The filter takes focus only once the list has loaded.** The teams
 *     screen shipped this focus as an unconditional mount effect, which ran
 *     against an input that did not exist yet and silently did nothing; the
 *     screen looked completely correct and ignored typing. That was caught by
 *     an E2E flow, not a unit test. It is caught here now.
 *  2. **Two characters switches from client-side filtering to the search
 *     index.** `listForManagement` caps at 500 rows, so filtering that page in
 *     the browser answers "no such player" for everyone past the cap — the
 *     exact wrong answer on the screen whose job is preventing duplicates.
 *  3. **The add form's primary action flips on an exact match.** The whole
 *     point of the near-match panel is that the safe move (open the row that
 *     already exists) is the easy one; a warning nobody has to act on is not
 *     that.
 *  4. **Two stints at one team survive.** A player traded away and re-signed
 *     later has two real stints at one franchise, and any dedupe by team would
 *     destroy exactly the history this editor exists to record. Only a literal
 *     `(team, fromYear)` repeat is refused, and it is refused before anything
 *     is sent.
 *  5. **`NAME_TAKEN` is offered as a destination, not just an error.** The
 *     mutation hands back the other row's id precisely so the operator is not
 *     left to go and search for it.
 *  6. **The selected player is in the URL, both ways.** A deep link has to
 *     land on the player, and a selection has to reach the URL, so Back comes
 *     home to the player the operator left. Both halves are silent when they break: a deep link that
 *     lands on an unselected list still renders a perfectly correct screen, and
 *     a selection that never reaches the URL only shows up one navigation
 *     later.
 *
 * --- Mocking strategy (mirrors EntityReviewWizard.test.tsx) ---
 * convex/react's useQuery/useMutation/useAction are module-mocked and routed by
 * the (string-mocked) function reference. `SetSelector/TeamPicker` is stubbed:
 * it has its own dedicated test file, so this one only needs to prove the
 * career-history row wires its callbacks and passes the player's sport, not to
 * re-exercise a typeahead.
 */

import {
  act,
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode, type ReactElement } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// NEO-235: the screen follows `?player=<id>` through the router, so the panel
// needs one around it. Every render in this file goes through the same wrapper
// rather than each call site growing one.
const render = (ui: ReactElement) =>
  renderBare(ui, { wrapper: MemoryRouter });

// ---------------------------------------------------------------------------
// Module mocks — declared before the component import
// ---------------------------------------------------------------------------

vi.mock("../../convex/_generated/api", () => ({
  api: {
    players: {
      listForManagement: "players.listForManagement",
      search: "players.search",
      get: "players.get",
      // NEO-235: the deep-link path answers out of `getByIdParam`, which takes
      // a raw string. `get` stays mocked because it stays exported.
      getByIdParam: "players.getByIdParam",
      nearMatches: "players.nearMatches",
      // NEO-463: the one-word fragment pre-check behind Create.
      nameFragmentCheck: "players.nameFragmentCheck",
      createByAdmin: "players.createByAdmin",
      savePlayerFields: "players.savePlayerFields",
      // NEO-313: the multi-sport athlete's own sports field, and the
      // read-only list of every card that links the player.
      setAdditionalSports: "players.setAdditionalSports",
      cardsForPlayer: "players.cardsForPlayer",
    },
    teams: {
      getManyByIds: "teams.getManyByIds",
      resolveNames: "teams.resolveNames",
    },
    selectorOptions: {
      getSelectorOptions: "selectorOptions.getSelectorOptions",
    },
    // NEO-792: the league select in the player panel.
    leagues: { list: "leagues.list" },
    // NEO-677: what MLB's nightly sync asks, read by the toggle, the row
    // glyphs, the review list and the panel's block.
    mlbSyncSuggestions: {
      pendingTargets: "mlbSyncSuggestions.pendingTargets",
      listPending: "mlbSyncSuggestions.listPending",
      forTarget: "mlbSyncSuggestions.forTarget",
      approve: "mlbSyncSuggestions.approve",
      dismiss: "mlbSyncSuggestions.dismiss",
      // NEO-771: the one "Remove Sync Links" button's read and write.
      removeSyncLinksPreview: "mlbSyncSuggestions.removeSyncLinksPreview",
      removeSyncLinks: "mlbSyncSuggestions.removeSyncLinks",
    },
  },
}));

type Args = Record<string, unknown> | "skip";

const seenArgs: Record<string, Args[]> = {};
const lastArgs = (ref: string): Record<string, unknown> | undefined => {
  const calls = (seenArgs[ref] ?? []).filter((a) => a !== "skip");
  return calls[calls.length - 1] as Record<string, unknown> | undefined;
};

const mockCreateByAdmin = vi.fn();
const mockSavePlayerFields = vi.fn();
/** NEO-313 — the Sports field's own write, independent of Save. */
const mockSetAdditionalSports = vi.fn();
/** NEO-677 — MLB suggestions: the answers the screen's reads get, and the two writes. */
let mlbTargets:
  | {
      targetIds: string[];
      targetSources?: Array<{ targetId: string; syncSource?: string }>;
      capped: boolean;
    }
  | undefined;
let mlbList: { rows: unknown[]; capped: boolean } | undefined;
let mlbForTarget: Record<string, unknown[]> = {};
/** `n` pending players, each once: what the toggle and the counter count. */
const pendingTargetsOf = (n: number) => ({
  targetIds: Array.from({ length: n }, (_, i) => `p-pending-${i}`),
  capped: false,
});
const mockMlbApprove = vi.fn();
const mockMlbDismiss = vi.fn();
/** NEO-771 — what Remove Sync Links would take (`null`: the player holds no link), and its write. */
let removePreview: unknown = null;
const mockRemoveSyncLinks = vi.fn();

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: Args) => {
    (seenArgs[ref] ??= []).push(args);
    if (args === "skip") return undefined;
    return routeQuery(ref, args as Record<string, unknown>);
  },
  useMutation: (ref: string) => {
    if (ref === "players.createByAdmin") return mockCreateByAdmin;
    if (ref === "players.savePlayerFields") return mockSavePlayerFields;
    if (ref === "players.setAdditionalSports") return mockSetAdditionalSports;
    if (ref === "mlbSyncSuggestions.approve") return mockMlbApprove;
    if (ref === "mlbSyncSuggestions.dismiss") return mockMlbDismiss;
    if (ref === "mlbSyncSuggestions.removeSyncLinks") return mockRemoveSyncLinks;
    return vi.fn();
  },
  useAction: () => vi.fn(),
}));

/**
 * NEO-726 — the merge dialog has its own test file; here it is a stub whose one
 * button reports a finished merge, so the screen's hand-off is what runs.
 */
vi.mock("./PlayerMergeDialog", () => ({
  default: ({
    onMerged,
  }: {
    onMerged: (m: {
      keepId: string;
      keepName: string;
      keepBirthYear: number | null;
      mergeName: string;
    }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onMerged({
          keepId: "p-trout",
          keepName: "Mike Trout",
          keepBirthYear: 1991,
          mergeName: "Ken Griffey Jr.",
        })
      }
    >
      Finish stub merge
    </button>
  ),
}));

let lastPickerSportId: string | null = null;
let lastPickerSingle = false;
vi.mock("@/components/SetSelector/TeamPicker", () => ({
  default: ({
    onChange,
    sportId,
    single,
  }: {
    value: string[];
    onChange: (next: string[]) => void;
    sportId?: string;
    single?: boolean;
  }) => {
    lastPickerSportId = sportId ?? null;
    lastPickerSingle = single === true;
    return (
      <div>
        <button type="button" onClick={() => onChange(["t-mariners"])}>
          Pick Seattle Mariners
        </button>
        <button type="button" onClick={() => onChange(["t-reds"])}>
          Pick Cincinnati Reds
        </button>
      </div>
    );
  },
}));

// ---------------------------------------------------------------------------
// Component under test — imported after the mocks
// ---------------------------------------------------------------------------

import PlayerManagement, { playerCounterSentence } from "./PlayerManagement";

// ---------------------------------------------------------------------------
// Fixtures. Stable object identities on purpose: `useQuery` returning a fresh
// object every render would churn every downstream memo for no reason.
// ---------------------------------------------------------------------------

const SPORTS = [
  { _id: "sport-baseball", _creationTime: 1, level: "sport", value: "Baseball" },
  // NEO-771: football's sport row calls a managing stint "Head coach".
  {
    _id: "sport-football",
    _creationTime: 1,
    level: "sport",
    value: "Football",
    sportConfig: { managingStintLabel: "Head coach" },
  },
];

/** NEO-792 — a sport row carrying the NB teamless flag, for the panel's gating. */
const TENNIS = {
  _id: "sport-tennis",
  _creationTime: 1,
  level: "sport",
  value: "Tennis",
  teamlessSport: { setAt: 1, setByUserId: "u1" },
};
/** What `getSelectorOptions` answers; a NEO-792 test swaps in the teamless sport. */
let sportsAnswer: unknown[] = SPORTS;

const LEAGUES = [
  { _id: "lg-atp", _creationTime: 1, name: "ATP Tour", abbreviation: "ATP", sportId: "sport-tennis" },
  { _id: "lg-wta", _creationTime: 1, name: "WTA Tour", sportId: "sport-tennis" },
  { _id: "lg-mlb", _creationTime: 1, name: "Major League Baseball", abbreviation: "MLB", sportId: "sport-baseball" },
];

const GRIFFEY = {
  _id: "p-griffey",
  _creationTime: 1,
  name: "Ken Griffey Jr.",
  nameNormalized: "griffey jr ken",
  sportId: "sport-baseball",
  isHallOfFame: true,
  externalIds: { wikidataId: "Q313256" },
  // Deliberately stored out of order, so "renders in career order" cannot pass
  // by accident.
  teamYears: [
    { teamId: "t-mariners", fromYear: 2009 },
    { teamId: "t-mariners", fromYear: 1989, toYear: 1999 },
  ],
  lastUpdated: 1,
};

const TROUT = {
  _id: "p-trout",
  _creationTime: 2,
  name: "Mike Trout",
  nameNormalized: "mike trout",
  sportId: "sport-baseball",
  lastUpdated: 1,
};

const RICE = {
  _id: "p-rice",
  _creationTime: 3,
  name: "Jerry Rice",
  nameNormalized: "jerry rice",
  sportId: "sport-football",
  lastUpdated: 1,
};

/**
 * A row whose stored `wikidataId` is not a `Q<digits>` id at all — a legacy
 * row, or one written before the field was validated. NEO-212 security review:
 * the detail panel must show it and must not link it.
 */
const BAD_QID_PLAYER = {
  _id: "p-badqid",
  _creationTime: 4,
  name: "Dodgy Row",
  nameNormalized: "dodgy row",
  sportId: "sport-baseball",
  externalIds: { wikidataId: "javascript:alert(1)" },
  lastUpdated: 1,
};

/**
 * NEO-235 — `TROUT` a few seconds later, once the enrichment `createByAdmin`
 * scheduled has written back. Exactly the three fields the detail panel seeds a
 * draft from that enrichment fills in: career stints, the Wikidata id and the
 * Hall of Fame flag.
 */
const ENRICHED_TROUT = {
  ...TROUT,
  isHallOfFame: true,
  externalIds: { wikidataId: "Q194298" },
  teamYears: [{ teamId: "t-reds", fromYear: 2011 }],
  lastUpdated: 2,
};

/** NEO-254 — a player carrying a birth year, for the birth-year field. */
const GWYNN = {
  _id: "p-gwynn",
  _creationTime: 5,
  name: "Tony Gwynn",
  nameNormalized: "gwynn tony",
  sportId: "sport-baseball",
  birthYear: 1960,
  lastUpdated: 1,
};

/**
 * NEO-319 — the second Bob Allen the NEO-254 fork tests create. Registered so
 * `getByIdParam` answers for him: since NEO-319 the confirmation renders only
 * beside the panel it reports on, and a create whose id resolved to NOTHING
 * (a test's unregistered id) now closes onto the empty state, notice and all.
 */
const NEW_BOB_ALLEN = {
  _id: "p-new",
  _creationTime: 9,
  name: "Bob Allen",
  nameNormalized: "allen bob",
  sportId: "sport-baseball",
  birthYear: 1937,
  lastUpdated: 1,
};

const PLAYERS_BY_ID: Record<string, unknown> = {
  "p-new": NEW_BOB_ALLEN,
  "p-gwynn": GWYNN,
  "p-griffey": GRIFFEY,
  "p-trout": TROUT,
  "p-rice": RICE,
  "p-badqid": BAD_QID_PLAYER,
};

/**
 * NEO-236 shapes: `name` is the nickname on its own and `location` is the place
 * beside it, so "Seattle Mariners" is stored as ("Seattle", "Mariners") and the
 * master row can print "Mariners" by reading a field rather than by stripping a
 * prefix off one.
 *
 * `location` on one row and not the other is still the whole point of the pair.
 * The Reds have never been split — plenty of prod rows carry the whole name in
 * `name` and no location at all, legitimately (colleges, national sides) or
 * because nobody has split them yet — and for those, full == short. The master
 * row has to be right in both cases: a longer label is the safe failure, a
 * wrong one is not.
 */
/**
 * The colour pairs are chosen for what they SCORE against the master row's two
 * backgrounds in dark mode (slate-900 #0f172a idle, #02192e selected), not for realism — the
 * exact ratios are in the comment on each team. Every one of the four branches
 * of `teamTextColor` has a team here, so none of them can rot unnoticed.
 */
const TEAMS = [
  {
    _id: "t-mariners",
    _creationTime: 1,
    name: "Mariners",
    location: "Seattle",
    sportId: "sport-baseball",
    // Primary clears the floor comfortably (9.8:1) — the plain case.
    colors: { primary: "#5fd3bc", secondary: "#0c2c56" },
    lastUpdated: 1,
  },
  {
    _id: "t-reds",
    _creationTime: 1,
    name: "Cincinnati Reds",
    sportId: "sport-baseball",
    // The franchise red is 2.9:1 on this row — under the floor, and exactly the
    // shape of the problem: a team's signature colour is very often the one
    // that cannot carry small text on a near-black surface. Secondary (17.9:1)
    // is what it gets printed on, and is what the row uses instead.
    colors: { primary: "#c6011f", secondary: "#ffffff" },
    lastUpdated: 1,
  },
  {
    _id: "t-drab",
    _creationTime: 1,
    name: "Midnight Navys",
    sportId: "sport-baseball",
    // 1.2:1 and 2.3:1 — a franchise built entirely out of near-blacks. Nothing
    // here is readable, so the row keeps its muted default.
    colors: { primary: "#132448", secondary: "#005c5c" },
    lastUpdated: 1,
  },
  {
    _id: "t-borderline",
    _creationTime: 1,
    name: "Borderline Blues",
    sportId: "sport-baseball",
    // Deliberately knife-edge: 4.513:1 on an IDLE row and 4.494:1 on a SELECTED
    // one, i.e. astride the 4.5 floor and on opposite sides of it. The two
    // backgrounds differ by well under a percent in luminance, so this is the
    // only way to prove the check is handed the background the row is actually
    // painted on rather than a single hardcoded one. Contrived, and says so.
    colors: { primary: "#3c84c6", secondary: "#ffffff" },
    lastUpdated: 1,
  },
];

/**
 * NEO-235 — the two fixtures the master row's team nod is decided by.
 *
 * `TRADED_TWICE` separates SUMMED tenure from longest-single-stint: four years
 * in Seattle plus another four beats one six-year run in Cincinnati, so the row
 * must say Mariners. `pickDefaultTeamYear` (the spine designer's per-stint
 * rule) would say Reds here — which is the reason the row does not use it.
 *
 * `STILL_PLAYING` pins the open-ended stint: no `toYear` means "still there",
 * counted through the current year, so nine seasons in Cincinnati beat six in
 * Seattle. Years are derived from the real current year rather than hardcoded
 * because "still there" is a fact about now; a frozen literal would quietly
 * stop testing anything as the fixture aged.
 */
const CURRENT_YEAR = new Date().getFullYear();

const TRADED_TWICE = {
  _id: "p-traded",
  _creationTime: 5,
  name: "Traded Twice",
  nameNormalized: "traded twice",
  sportId: "sport-baseball",
  teamYears: [
    { teamId: "t-mariners", fromYear: 2005, toYear: 2009 },
    { teamId: "t-reds", fromYear: 2010, toYear: 2016 },
    { teamId: "t-mariners", fromYear: 2017, toYear: 2021 },
  ],
  lastUpdated: 1,
};

const STILL_PLAYING = {
  _id: "p-current",
  _creationTime: 6,
  name: "Still Playing",
  nameNormalized: "playing still",
  sportId: "sport-baseball",
  teamYears: [
    { teamId: "t-mariners", fromYear: 1990, toYear: 1996 },
    { teamId: "t-reds", fromYear: CURRENT_YEAR - 9 },
  ],
  lastUpdated: 1,
};

/** One-team players, each pointing at one colour branch of the row label. */
const DRAB_PLAYER = {
  _id: "p-drab",
  _creationTime: 7,
  name: "Drab Fixture",
  nameNormalized: "drab fixture",
  sportId: "sport-baseball",
  teamYears: [{ teamId: "t-drab", fromYear: 2000, toYear: 2010 }],
  lastUpdated: 1,
};

const BORDERLINE_PLAYER = {
  _id: "p-borderline",
  _creationTime: 8,
  name: "Borderline Fixture",
  nameNormalized: "borderline fixture",
  sportId: "sport-baseball",
  teamYears: [{ teamId: "t-borderline", fromYear: 2000, toYear: 2010 }],
  lastUpdated: 1,
};

// Mutable per-test query answers.
let management: unknown;
let searchResults: unknown;
let nearMatches: unknown;
/** NEO-463 — `players.nameFragmentCheck`'s answer; undefined = not answered. */
let fragmentCheck: unknown;
/** NEO-313 — `players.cardsForPlayer`'s answer, keyed by player id. */
let cardsForPlayerById: Record<string, unknown> = {};
/**
 * NEO-319 — ids `players.getByIdParam` is still LOADING: answered `undefined`,
 * as a real subscription does until its first result. The rest of the file
 * resolves every id synchronously, which is exactly what hid the page jump.
 */
const loadingIds = new Set<string>();

function routeQuery(ref: string, args: Record<string, unknown>): unknown {
  switch (ref) {
    case "selectorOptions.getSelectorOptions":
      return sportsAnswer;
    case "leagues.list":
      return LEAGUES.filter((l) => l.sportId === args.sportId);
    case "players.listForManagement":
      return management;
    case "players.search":
      return searchResults;
    case "players.nearMatches":
      return nearMatches;
    case "players.nameFragmentCheck":
      return fragmentCheck;
    case "players.get":
      return PLAYERS_BY_ID[args.id as string] ?? null;
    // NEO-235: same map, and the same `?? null` for anything not in it. That
    // last part is the whole behaviour under test — the real query normalizes
    // the string first and answers `null` for one that is not an id of this
    // table at all, where `players.get` would have REJECTED the argument and
    // thrown the query into the app-level error boundary.
    case "players.getByIdParam":
      if (loadingIds.has(args.id as string)) return undefined;
      return PLAYERS_BY_ID[args.id as string] ?? null;
    case "teams.getManyByIds":
      return TEAMS.filter((t) =>
        (args.ids as string[]).includes(t._id),
      );
    // NEO-313 — the Cards section's read-only list, keyed by the requested
    // player (so a test can hand different rows to different players).
    case "players.cardsForPlayer":
      return cardsForPlayerById[args.playerId as string] ?? [];
    case "mlbSyncSuggestions.pendingTargets":
      return mlbTargets;
    case "mlbSyncSuggestions.listPending":
      return mlbList;
    case "mlbSyncSuggestions.forTarget":
      return mlbForTarget[args.targetId as string] ?? [];
    case "mlbSyncSuggestions.removeSyncLinksPreview":
      return removePreview;
    default:
      return undefined;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  sportsAnswer = SPORTS;
  for (const key of Object.keys(seenArgs)) delete seenArgs[key];
  lastPickerSportId = null;
  // the id queries answer out of this map and two NEO-235 tests move a row
  // under an open panel, so it is restored rather than left mutated.
  PLAYERS_BY_ID["p-trout"] = TROUT;
  PLAYERS_BY_ID["p-griffey"] = GRIFFEY;
  management = {
    players: [RICE, GRIFFEY, TROUT],
    totalCount: 3,
    truncated: false,
  };
  searchResults = [GRIFFEY, TROUT];
  nearMatches = undefined;
  fragmentCheck = undefined;
  cardsForPlayerById = {};
  removePreview = null;
  mlbTargets = { targetIds: [], capped: false };
  mlbList = { rows: [], capped: false };
  mlbForTarget = {};
  mockMlbApprove.mockReset();
  mockMlbDismiss.mockReset();
  loadingIds.clear();
  PLAYERS_BY_ID["p-gwynn"] = GWYNN;
  mockCreateByAdmin.mockResolvedValue({ id: "p-trout", created: true });
  mockSavePlayerFields.mockResolvedValue(null);
  mockSetAdditionalSports.mockResolvedValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The team nod on a given row. Found by its `title` (the full label, which is
 * also what a truncated row recovers on hover) rather than by class or
 * position, so the assertions below survive any restyling of the row.
 */
function teamNod(playerName: RegExp): HTMLElement {
  const row = screen.getByRole("button", { name: playerName });
  const label = row.textContent?.match(/Baseball(.*)$/)?.[1]?.trim() ?? "";
  return within(row).getByTitle(label);
}

/** Open the detail panel on Ken Griffey Jr. */
function selectGriffey() {
  fireEvent.click(screen.getByRole("button", { name: /Ken Griffey Jr\./ }));
}

/**
 * The detail panel's status line must render BELOW the Save row,
 * not in the page-level line at the top of the screen.
 *
 * Asserted as document order rather than "is inside the panel" because
 * position is the whole point of the fix: on a 1024x629 viewport the top line
 * sits ~600px above the button, so a message routed there is off-screen at the
 * moment it is produced. A sighted mouse user pressing Save got no visible
 * confirmation, and a failed save reported WHY somewhere they never looked;
 * `role="status"` meant AT had been told all along, which is what hid it.
 */
function expectBelowTheActionRow(el: Element) {
  const save = screen.getByRole("button", { name: /^Sav/ });
  expect(
    save.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
}

/** Open the add form and choose a sport, which the create button requires. */
function openAddForm(container: HTMLElement) {
  fireEvent.click(screen.getByRole("button", { name: "Add player" }));
  fireEvent.change(container.querySelector("#new-player-sport")!, {
    target: { value: "sport-baseball" },
  });
}

// ---------------------------------------------------------------------------

describe("PlayerManagement — the list", () => {
  it("focuses the filter once the list resolves, and not before", () => {
    management = undefined;
    const { rerender } = render(<PlayerManagement />);

    const filter = screen.getByLabelText("Filter players");
    expect(document.activeElement).not.toBe(filter);

    management = { players: [GRIFFEY], totalCount: 1, truncated: false };
    rerender(<PlayerManagement />);
    expect(document.activeElement).toBe(screen.getByLabelText("Filter players"));
  });

  it("counts the loaded page while the filter is short", () => {
    render(<PlayerManagement />);
    expect(screen.getByText("3 players")).toBeTruthy();

    // One character still filters the loaded page — no search subscription —
    // and anything typed makes the count a count of matches.
    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "g" },
    });
    expect(screen.getByText("1 match")).toBeTruthy();
    expect((seenArgs["players.search"] ?? []).every((a) => a === "skip")).toBe(
      true,
    );
  });

  it("switches to the search index past two characters", async () => {
    render(<PlayerManagement />);
    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "gr" },
    });

    await waitFor(() =>
      expect(lastArgs("players.search")).toEqual({ query: "gr", limit: 10 }),
    );
    expect(screen.getByText("2 matches")).toBeTruthy();
  });

  it("passes the sport filter to both the list and the search", async () => {
    const { container } = render(<PlayerManagement />);
    fireEvent.change(container.querySelector("#sport-filter")!, {
      target: { value: "sport-football" },
    });
    expect(lastArgs("players.listForManagement")).toEqual({
      sportId: "sport-football",
    });

    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "ric" },
    });
    await waitFor(() =>
      expect(lastArgs("players.search")).toEqual({
        query: "ric",
        sportId: "sport-football",
        limit: 10,
      }),
    );
  });

  it("gives a bare count on a truncated list — no 'of N', no truncation note", () => {
    management = { players: [GRIFFEY], totalCount: 1, truncated: true };
    render(<PlayerManagement />);
    expect(screen.getByText("1 player")).toBeTruthy();
    // The "type to search" hint lives in the filter's placeholder.
    expect(
      screen.getByLabelText("Filter players").getAttribute("placeholder"),
    ).toBe("Type a player name…");
  });

  it("says 10+ when the search answers with as many rows as it asked for", async () => {
    searchResults = Array.from({ length: 10 }, (_, i) => ({
      ...GRIFFEY,
      _id: `p-griffey-${i}`,
    }));
    render(<PlayerManagement />);
    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "gr" },
    });
    expect(await screen.findByText("10+ matches")).toBeTruthy();
  });

  it("says 0 matches when the search finds nobody", async () => {
    searchResults = [];
    render(<PlayerManagement />);
    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "zz" },
    });
    expect(await screen.findByText("0 matches")).toBeTruthy();
  });

  /**
   * NEO-235 — the row says who, and which one. Sport and home franchise are the
   * two things that tell two similarly-named players apart; the Hall of Fame
   * tag, the stint count and the "Q…" Wikidata glyph tell them apart from
   * nothing, and four competing sizes and colours per row made the names — the
   * only thing anyone scans this list for — the hardest thing on it to read.
   * They are asserted as ABSENT here because they are still rendered a few
   * hundred lines away in the detail panel, so a regression that put them back
   * on the row would otherwise show up nowhere.
   */
  it("shows the sport, and none of the detail-panel badges", () => {
    render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    expect(row.textContent).toContain("Baseball");
    expect(row.textContent).not.toContain("HoF");
    expect(row.textContent).not.toContain("stint");
    expect(row.textContent).not.toContain("Q…");
  });

  it("names the team a player spent longest with, as a fan says it", () => {
    management = { players: [GRIFFEY], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // Both of Griffey's stints are Seattle's, and that row is split, so the row
    // prints the nickname alone: "Seattle Mariners" is how the team is named
    // everywhere else, and "Mariners" is how anyone holding the card says it.
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    expect(row.textContent).toContain("Mariners");
    expect(row.textContent).not.toContain("Seattle");
  });

  it("prints the whole name for a team that has never been split", () => {
    management = { players: [STILL_PLAYING], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // A longer label is the safe failure; a wrong one is not.
    expect(
      screen.getByRole("button", { name: /Still Playing/ }).textContent,
    ).toContain("Cincinnati Reds");
  });

  it("totals a player's stints per team rather than ranking single stints", () => {
    management = { players: [TRADED_TWICE], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // 4 + 4 in Seattle against a single 6 in Cincinnati. Ranking by longest
    // SINGLE stint — what the spine designer's `pickDefaultTeamYear` does —
    // would file him under the Reds, and the hobby would not.
    const row = screen.getByRole("button", { name: /Traded Twice/ });
    expect(row.textContent).toContain("Mariners");
    expect(row.textContent).not.toContain("Reds");
  });

  it("counts an open-ended stint through the current year", () => {
    management = { players: [STILL_PLAYING], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // Nine seasons and counting in Cincinnati against six long-finished ones in
    // Seattle. Treating the absent `toYear` as a zero-length stint — the easy
    // bug — flips this to Mariners.
    const row = screen.getByRole("button", { name: /Still Playing/ });
    expect(row.textContent).toContain("Cincinnati Reds");
    expect(row.textContent).not.toContain("Mariners");
  });

  it("shows the sport alone for a player with no career history", () => {
    render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Mike Trout/ });
    expect(row.textContent).toContain("Baseball");
    expect(row.textContent).not.toContain("Mariners");
    expect(row.textContent).not.toContain("Reds");
  });

  /**
   * NEO-235 — the team nod is painted in the TEAM's colours, not NeonBinder's.
   *
   * A collector recognises a franchise by its livery before they have finished
   * reading the word, which is the whole reason the owner asked for this. The
   * gate is WCAG 1.4.3 (4.5:1 for text this size) and it is a real gate, not
   * the informational readout the spine designer shows — this is UI, not ink on
   * paper. Colour never carries meaning on its own here: the label reads the
   * same word down every branch, so a muted row has lost decoration and no
   * information.
   */
  it("paints the team nod in the team's primary colour when it is readable", () => {
    management = { players: [GRIFFEY], totalCount: 1, truncated: false };
    render(<PlayerManagement />);
    expect(teamNod(/Ken Griffey Jr\./).style.color).toBe("#5fd3bc");
  });

  it("falls back to the secondary colour when the primary cannot be read", () => {
    management = { players: [STILL_PLAYING], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // The franchise red scores 2.9:1 on this row. Its secondary is the colour
    // the team prints that red ON, so the fallback is usually the right colour
    // for the team as well as the readable one.
    expect(teamNod(/Still Playing/).style.color).toBe("#ffffff");
  });

  it("measures the colour against the light surface in light mode", () => {
    // NEO-356: the same Mariners teal that reads on the dark row is 1.8:1 on
    // the light page, so the row takes the navy the team prints it beside.
    document.documentElement.dataset.theme = "light";
    try {
      management = { players: [GRIFFEY], totalCount: 1, truncated: false };
      render(<PlayerManagement />);
      expect(teamNod(/Ken Griffey Jr\./).style.color).toBe("#0c2c56");
    } finally {
      delete document.documentElement.dataset.theme;
    }
  });

  it("stays muted when neither team colour clears the contrast floor", () => {
    management = { players: [DRAB_PLAYER], totalCount: 1, truncated: false };
    render(<PlayerManagement />);

    // No inline colour at all — the class-level ink-2 is what shows, and
    // the label still names the team, so nothing is lost but the livery.
    const nod = teamNod(/Drab Fixture/);
    expect(nod.style.color).toBe("");
    expect(nod.textContent).toBe("Midnight Navys");
  });

  it("measures the colour against the background the row is actually painted on", () => {
    management = {
      players: [BORDERLINE_PLAYER],
      totalCount: 1,
      truncated: false,
    };
    render(<PlayerManagement />);

    // 4.513:1 on the idle row — over the floor, so the primary is used.
    expect(teamNod(/Borderline Fixture/).style.color).toBe("#3c84c6");

    // Selecting the row swaps in `bg-neon-blue/10`, and the same colour now
    // scores 4.494:1 — under it. A check hardcoded to one background would
    // leave the primary in place here.
    fireEvent.click(screen.getByRole("button", { name: /Borderline Fixture/ }));
    expect(teamNod(/Borderline Fixture/).style.color).toBe("#ffffff");
  });

  it("asks for every visible row's team in one batched lookup", () => {
    management = {
      players: [GRIFFEY, TRADED_TWICE, STILL_PLAYING],
      totalCount: 3,
      truncated: false,
    };
    render(<PlayerManagement />);

    // Three players, four teams named between them, two distinct ids — one
    // query, deduped. A per-row lookup would open a subscription per row, and
    // this list holds up to 500.
    const ids = lastArgs("teams.getManyByIds")?.ids as string[];
    expect([...ids].sort()).toEqual(["t-mariners", "t-reds"]);
  });

  it("marks the open row as current", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(
      screen
        .getByRole("button", { name: /Ken Griffey Jr\./ })
        .getAttribute("aria-current"),
    ).toBe("true");
  });

  it("says so when nothing matches", () => {
    management = { players: [], totalCount: 0, truncated: false };
    render(<PlayerManagement />);
    expect(screen.getByText("No players match that filter.")).toBeTruthy();
  });
});

describe("PlayerManagement — the add form", () => {
  it("offers near matches for the name being typed", async () => {
    nearMatches = [{ _id: "p-griffey", name: "Ken Griffey", confidence: "close" }];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);

    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffy" },
    });

    await waitFor(() =>
      expect(lastArgs("players.nearMatches")).toEqual({
        name: "Ken Griffy",
        sportId: "sport-baseball",
      }),
    );
    expect(screen.getByText("Possible matches")).toBeTruthy();
    // The page's own wording — "Link to" would describe an action this screen
    // does not perform.
    expect(screen.getByLabelText("Open Ken Griffey")).toBeTruthy();
  });

  it("demotes create to 'Create anyway' when the name already exists", async () => {
    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });

    // EXACTLY ONE `Open Ken Griffey Jr.` control: the primary. NEO-462 keeps
    // the exact row in the panel too, but its name ends `· same name`, so two
    // controls never share one accessible name.
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Open Ken Griffey Jr." }),
      ).toHaveLength(1),
    );
    expect(
      screen.getByRole("button", { name: "Open Ken Griffey Jr. · same name" }),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Create player Ken Griffey Jr. anyway"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Create player Ken Griffey Jr." }),
    ).toBeNull();

    // The green button opens the row rather than creating a second one.
    fireEvent.click(
      screen.getByRole("button", { name: "Open Ken Griffey Jr." }),
    );
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 3, name: "Ken Griffey Jr." }),
    ).toBeTruthy();
  });

  it("still allows a genuine duplicate name through 'Create anyway'", async () => {
    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });
    await waitFor(() =>
      expect(
        screen.getByLabelText("Create player Ken Griffey Jr. anyway"),
      ).toBeTruthy(),
    );

    fireEvent.click(
      screen.getByLabelText("Create player Ken Griffey Jr. anyway"),
    );
    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Ken Griffey Jr.",
        sportId: "sport-baseball",
      }),
    );
  });

  it("creates a player and opens it", async () => {
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });

    fireEvent.click(screen.getByLabelText("Create player Mike Trout"));

    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Mike Trout",
        sportId: "sport-baseball",
      }),
    );
    expect(await screen.findByText("Added Mike Trout.")).toBeTruthy();
    // The form closed onto the new row rather than leaving the operator to
    // find it.
    expect(
      screen.getByRole("heading", { level: 3, name: "Mike Trout" }),
    ).toBeTruthy();
  });

  it("says when the player already existed instead of claiming a creation", async () => {
    mockCreateByAdmin.mockResolvedValue({ id: "p-trout", created: false });
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(screen.getByLabelText("Create player Mike Trout"));

    expect(
      await screen.findByText("That player already exists — opened it."),
    ).toBeTruthy();
  });

  /**
   * NEO-260 — WHERE the add form's messages render, which is the half that
   * broke.
   *
   * `Added {name}.` and `That player already exists — opened it.` used to be a
   * screen-level line above the filter row, at document y=293-313 on the CI
   * viewport, while the `Create player` button that earns them sits at y=809
   * — 516px below it, and no scroll position on a 1024x629 viewport showed
   * both (the button needs scroll >= 216, the line is clear of the 79px sticky
   * header only to scroll 214). Six E2E flows went red on it in run
   * 34437403394 and a seventh had been passing with the line entirely
   * underneath the header, because maestro-web reads the accessibility tree
   * and the accessibility tree does not model occlusion.
   *
   * "It renders" was always true, so these assert the position instead: the
   * confirmation in the column that REPLACES the form (the form is unmounted by
   * the selection, so there is no button row left to use), the refusal in the
   * form's own button row while the form is still there.
   */
  it("renders the confirmation in the detail column, pinned under the header", async () => {
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(screen.getByLabelText("Create player Mike Trout"));

    const line = await screen.findByText("Added Mike Trout.");
    // In the column the new player's panel now occupies — the panel heading is
    // its sibling, not somewhere above the filter row.
    const column = screen
      .getByRole("heading", { level: 3, name: "Mike Trout" })
      .closest("div.rounded-lg")!;
    expect(column.contains(line)).toBe(true);
    // `sticky` is what makes it reliable rather than another guess about where
    // the page happens to be: the column's top is above the sticky header at
    // every measured create site, so the notice pins itself beneath it.
    expect(line.className).toContain("sticky");
    // Announced: it lands after a round trip a screen-reader user has no other
    // way to know finished.
    expect(line.getAttribute("role")).toBe("status");
    // And it must NOT still be above the filter row.
    const filterRow = screen.getByLabelText("Filter players").closest("div")!;
    expect(filterRow.contains(line)).toBe(false);
  });

  it("clears the confirmation when a different player is selected", async () => {
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(screen.getByLabelText("Create player Mike Trout"));
    await screen.findByText("Added Mike Trout.");

    // A message about the row that was just created must not still be on
    // screen over the next row the operator opens.
    fireEvent.click(screen.getByRole("button", { name: /Ken Griffey Jr\./ }));
    await waitFor(() =>
      expect(screen.queryByText("Added Mike Trout.")).toBeNull(),
    );
  });

  it("puts a refused create in the button row it was refused from", async () => {
    mockCreateByAdmin.mockRejectedValue(
      new ConvexError("Two players are already called Mike Trout."),
    );
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(screen.getByLabelText("Create player Mike Trout"));

    const line = await screen.findByText(
      "Two players are already called Mike Trout.",
    );
    // The SAME ROW as the button, exactly as TeamManagement's refusal: the row
    // is on screen whenever Create is, so the message costs no extra height.
    expect(screen.getByLabelText("Create player Mike Trout").parentElement).toBe(
      line.parentElement,
    );
    // Something is wrong and needs fixing, so `alert`, not `status`.
    expect(line.getAttribute("role")).toBe("alert");
    // The form is still open — a refusal does not select anything.
    expect(screen.getByLabelText("New player name")).toBeTruthy();
  });

  it("closes on Cancel without creating anything", () => {
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("New player name")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// NEO-319 — the hand-over from the add form, and the loading state
// ---------------------------------------------------------------------------

/**
 * NEO-319 — pressing Create made the page jump.
 *
 * `selectPlayer` closed the add form the instant `createByAdmin` resolved,
 * while `players.getByIdParam` was still loading the new id, and the detail
 * column showed the one-line "Select a player…" placeholder for loading and
 * for nothing-selected alike. The column collapsed, the browser clamped the
 * scroll up, the panel mounted 2-3s later wherever scroll anchoring left it
 * (header above the viewport), and focus — its button unmounted — was on
 * <body>.
 *
 * Every other test in this file resolves `getByIdParam` synchronously, which
 * is precisely how all of that stayed invisible. These hold the id in
 * `loadingIds` (answered `undefined`) and release it by hand.
 */

const PLACEHOLDER =
  "Select a player to see and edit everything we know about them.";

/**
 * Records whether the placeholder EVER renders while it runs — not just at the
 * moments a test happens to look. A MutationObserver sees every commit.
 */
function watchForPlaceholder() {
  let seen = document.body.textContent?.includes(PLACEHOLDER) ?? false;
  const observer = new MutationObserver(() => {
    if (document.body.textContent?.includes(PLACEHOLDER)) seen = true;
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return {
    seen: () => seen,
    stop: () => observer.disconnect(),
  };
}

/** Type a name and press Create — the form already open with a sport chosen. */
function pressCreate(name: string) {
  fireEvent.change(screen.getByLabelText("New player name"), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole("button", { name: `Create player ${name}` }));
}

describe("NEO-319: the add form hands over without a jump", () => {
  it("holds the form busy until the new player loads, then opens it focused and revealed", async () => {
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    loadingIds.add("p-trout");
    const { container, rerender } = render(<PlayerManagement />);
    openAddForm(container);
    const watch = watchForPlaceholder();

    pressCreate("Mike Trout");

    // Busy, on the control that was pressed: the name says so as well as the
    // text (AddLeagueForm's rule), and it stays FOCUSABLE — aria-disabled,
    // never native `disabled`, which would blur it to <body>.
    const busy = await screen.findByRole("button", { name: "Creating player" });
    await waitFor(() => expect(mockCreateByAdmin).toHaveBeenCalledTimes(1));
    expect(busy.textContent).toBe("Creating…");
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(busy.className).toContain("animate-neon-glow");
    // The fields are locked: the row exists now, edits could go nowhere.
    expect(screen.getByLabelText("New player name")).toHaveProperty("disabled", true);
    expect(container.querySelector("#new-player-sport")).toHaveProperty("disabled", true);
    // And the form is STILL THERE — the column has not collapsed — while the
    // confirmation waits for the panel it confirms.
    expect(screen.getByRole("heading", { level: 3, name: "Add a player" })).toBeTruthy();
    expect(screen.queryByText("Added Mike Trout.")).toBeNull();
    expect(screen.queryByRole("heading", { level: 3, name: "Mike Trout" })).toBeNull();

    // The id loads.
    loadingIds.delete("p-trout");
    rerender(<PlayerManagement />);

    const heading = await screen.findByRole("heading", {
      level: 3,
      name: "Mike Trout",
    });
    // Form out, panel AND confirmation in, in one commit.
    expect(screen.queryByRole("heading", { level: 3, name: "Add a player" })).toBeNull();
    expect(screen.getByText("Added Mike Trout.")).toBeTruthy();
    // Focus lands on the panel's heading rather than <body>...
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // ...and the heading was brought into view: it replaced the form, so it
    // is revealed whether or not it looks on screen.
    expect(scrollIntoView.mock.contexts).toContain(heading);
    // The empty-state copy never rendered at any point after the press.
    expect(watch.seen()).toBe(false);
    watch.stop();
  });

  it("keeps the busy form exactly as pressed while the new row shows up as a match", async () => {
    // `nearMatches` is live, and the row just created comes back as an EXACT
    // match of the name still in the box. Read live, the primary would flip
    // to "Open Mike Trout" under a press that said Create.
    loadingIds.add("p-trout");
    const { container, rerender } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    // Past the debounce, so the lookup is SUBSCRIBED for this name — without
    // it the query is skipped and the assertion below would pass vacuously.
    await waitFor(() =>
      expect(lastArgs("players.nearMatches")).toEqual({
        name: "Mike Trout",
        sportId: "sport-baseball",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Create player Mike Trout" }),
    );
    await screen.findByRole("button", { name: "Creating player" });

    nearMatches = [{ _id: "p-trout", name: "Mike Trout", confidence: "exact" }];
    rerender(<PlayerManagement />);

    expect(screen.getByRole("button", { name: "Creating player" }).textContent).toBe(
      "Creating…",
    );
    expect(screen.queryByRole("button", { name: /^Open Mike Trout/ })).toBeNull();
    expect(screen.queryByText("Possible matches")).toBeNull();
  });

  it("hands a refused create back: busy clears and the refusal shows as before", async () => {
    let reject: ((e: unknown) => void) | undefined;
    mockCreateByAdmin.mockReturnValue(
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
    );
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Mike Trout");

    const busy = await screen.findByRole("button", { name: "Creating player" });
    expect(busy.getAttribute("aria-busy")).toBe("true");

    reject?.(new ConvexError("Two players are already called Mike Trout."));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Two players are already called Mike Trout.");
    // The SAME element, back to idle — focus never had to move.
    const idle = screen.getByRole("button", { name: "Create player Mike Trout" });
    expect(idle).toBe(busy);
    expect(idle.textContent).toBe("Create player");
    expect(idle.hasAttribute("aria-busy")).toBe(false);
    expect(idle.hasAttribute("aria-disabled")).toBe(false);
    expect(screen.getByLabelText("New player name")).toHaveProperty("disabled", false);
  });

  it("closes onto the new player when Cancel is pressed while it loads", async () => {
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    loadingIds.add("p-trout");
    const { container, rerender } = render(<PlayerManagement />);
    openAddForm(container);
    const watch = watchForPlaceholder();
    pressCreate("Mike Trout");
    await screen.findByRole("button", { name: "Creating player" });

    // The player exists; Cancel cannot un-create it. It closes the form onto
    // the player — never onto "Select a player…", which would be untrue.
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.hasAttribute("disabled")).toBe(false);
    fireEvent.click(cancel);

    expect(screen.queryByLabelText("New player name")).toBeNull();
    expect(screen.getByText("Loading player…")).toBeTruthy();

    loadingIds.delete("p-trout");
    rerender(<PlayerManagement />);

    const heading = await screen.findByRole("heading", {
      level: 3,
      name: "Mike Trout",
    });
    expect(screen.getByText("Added Mike Trout.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(scrollIntoView.mock.contexts).toContain(heading);
    expect(watch.seen()).toBe(false);
    watch.stop();
  });

  it("falls back to the empty state if the new id resolves to nothing", async () => {
    // A row deleted between the create and the read. Nothing to open, so the
    // form closes onto the ordinary empty state — and does not leave a
    // confirmation standing over a row that is not on screen.
    mockCreateByAdmin.mockResolvedValue({ id: "p-vanished", created: true });
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Mike Trout");

    expect(await screen.findByText(PLACEHOLDER)).toBeTruthy();
    expect(screen.queryByLabelText("New player name")).toBeNull();
    expect(screen.queryByText("Added Mike Trout.")).toBeNull();
    expect(screen.queryByText("Loading player…")).toBeNull();
  });

  it("holds the form the same way for a near match's Open", async () => {
    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
    ];
    loadingIds.add("p-griffey");
    const { container, rerender } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });
    const open = await screen.findByRole("button", { name: "Open Ken Griffey Jr." });
    fireEvent.click(open);

    // Busy on the pressed control, which keeps its own name: it is opening,
    // not creating.
    expect(open.getAttribute("aria-busy")).toBe("true");
    expect(open.textContent).toBe("Open Ken Griffey Jr.");
    expect(screen.getByLabelText("New player name")).toHaveProperty("disabled", true);
    // A second press while busy does nothing.
    fireEvent.click(screen.getByLabelText("Create player Ken Griffey Jr. anyway"));
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(screen.queryByText(PLACEHOLDER)).toBeNull();

    loadingIds.delete("p-griffey");
    rerender(<PlayerManagement />);

    const heading = await screen.findByRole("heading", {
      level: 3,
      name: "Ken Griffey Jr.",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});

describe("NEO-319: a player that is still loading", () => {
  it("shows a loading skeleton, not the empty copy, after a list click", () => {
    loadingIds.add("p-griffey");
    const { rerender } = render(<PlayerManagement />);
    selectGriffey();

    expect(screen.queryByText(PLACEHOLDER)).toBeNull();
    const status = screen.getByText("Loading player…");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.className).toContain("sr-only");
    // The skeleton is a busy region holding the column open...
    const busy = document.querySelector('[aria-busy="true"]')!;
    expect(busy).toBeTruthy();
    expect(busy.parentElement!.className).toContain("min-h-[28rem]");
    // ...and the status line is OUTSIDE it, where a screen reader will not
    // hold it back until the region clears.
    expect(busy.contains(status)).toBe(false);

    loadingIds.delete("p-griffey");
    rerender(<PlayerManagement />);

    const heading = screen.getByRole("heading", {
      level: 3,
      name: "Ken Griffey Jr.",
    });
    expect(screen.queryByText("Loading player…")).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("keeps the empty copy for no selection at all", () => {
    render(<PlayerManagement />);
    expect(screen.getByText(PLACEHOLDER)).toBeTruthy();
    expect(screen.queryByText("Loading player…")).toBeNull();
  });

  it("does not move the page for a list click whose panel header is already on screen", () => {
    // happy-dom does no layout, so every box is 0x0 at the top — "on screen".
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    render(<PlayerManagement />);
    selectGriffey();

    const heading = screen.getByRole("heading", {
      level: 3,
      name: "Ken Griffey Jr.",
    });
    expect(document.activeElement).toBe(heading);
    expect(scrollIntoView.mock.contexts).not.toContain(heading);
  });

  it("brings the header into view for a list click when it is off screen", () => {
    // The page scrolled far enough that the column's top — and the heading in
    // it — is above the viewport. Focusing it must not leave it there.
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () =>
        ({
          top: -300,
          bottom: -276,
          left: 0,
          right: 0,
          width: 0,
          height: 24,
          x: 0,
          y: -300,
        }) as DOMRect,
    );
    render(<PlayerManagement />);
    selectGriffey();

    const heading = screen.getByRole("heading", {
      level: 3,
      name: "Ken Griffey Jr.",
    });
    expect(document.activeElement).toBe(heading);
    expect(scrollIntoView.mock.contexts).toContain(heading);
  });
});

/**
 * NEO-319 accessibility audit — the wait has to be HEARD, and focus must never
 * fall to <body> on the way through it.
 */
describe("NEO-319: the wait, for assistive tech and focus", () => {
  /** The add form's own live line: the only status holding these words. */
  const formStatus = (text: string) => {
    const el = screen.getByText(text);
    expect(el.getAttribute("role")).toBe("status");
    expect(el.className).toContain("sr-only");
    return el;
  };

  it("says 'Creating player…' while a create waits, and empties on a refusal", async () => {
    let reject: ((e: unknown) => void) | undefined;
    mockCreateByAdmin.mockReturnValue(
      new Promise((_resolve, rej) => {
        reject = rej;
      }),
    );
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    // Mounted, and silent, before anything is pressed: a live region that
    // appears together with its text is announced unreliably.
    const form = screen
      .getByRole("heading", { level: 3, name: "Add a player" })
      .closest("div")!;
    const idleStatus = Array.from(
      form.querySelectorAll('p[role="status"].sr-only'),
    );
    expect(idleStatus).toHaveLength(1);
    expect(idleStatus[0].textContent).toBe("");

    pressCreate("Mike Trout");
    const line = formStatus("Creating player…");
    expect(line).toBe(idleStatus[0]);
    // Outside the button row: it labels nothing.
    expect(
      line.parentElement!.contains(screen.getByRole("button", { name: "Cancel" })),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Cancel" }).parentElement!.contains(line),
    ).toBe(false);

    reject?.(new ConvexError("Two players are already called Mike Trout."));
    await screen.findByRole("alert");
    expect(line.textContent).toBe("");
  });

  it("keeps saying 'Creating player…' after the create lands, while the player loads", async () => {
    loadingIds.add("p-trout");
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Mike Trout");
    await waitFor(() => expect(mockCreateByAdmin).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "Creating player" });
    expect(formStatus("Creating player…")).toBeTruthy();
  });

  it("says 'Opening player…' for an Open, and marks the near-match rows disabled", async () => {
    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
      { _id: "p-griffey-sr", name: "Ken Griffey", confidence: "close" },
    ];
    loadingIds.add("p-griffey");
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });
    const open = await screen.findByRole("button", { name: "Open Ken Griffey Jr." });
    const row = screen.getByLabelText("Open Ken Griffey");
    expect(row.hasAttribute("aria-disabled")).toBe(false);

    fireEvent.click(open);

    expect(formStatus("Opening player…")).toBeTruthy();
    expect(screen.queryByText("Creating player…")).toBeNull();
    // The panel's rows say they are out of action, not just look it — and
    // stay focusable (no native `disabled`).
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.hasAttribute("disabled")).toBe(false);
    fireEvent.click(row);
    // Still waiting on the FIRST open: the second pick went nowhere.
    expect(lastArgs("players.getByIdParam")).toEqual({ id: "p-griffey" });
  });

  it("moves focus to the pressed Create before the fields lock", async () => {
    // Safari and Firefox on macOS do not focus a button on click, so focus
    // can still be in the name box — which the busy state disables.
    loadingIds.add("p-trout");
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    const nameBox = screen.getByLabelText("New player name");
    fireEvent.change(nameBox, { target: { value: "Mike Trout" } });
    nameBox.focus();
    expect(document.activeElement).toBe(nameBox);

    const create = screen.getByRole("button", { name: "Create player Mike Trout" });
    fireEvent.click(create);

    expect(document.activeElement).toBe(create);
    await screen.findByRole("button", { name: "Creating player" });
    expect(document.activeElement).toBe(create);
    expect(nameBox).toHaveProperty("disabled", true);
  });

  it("parks focus on the loading panel when Cancel is pressed during the wait", async () => {
    loadingIds.add("p-trout");
    const { container, rerender } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Mike Trout");
    await screen.findByRole("button", { name: "Creating player" });

    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);

    // The Cancel button is gone; focus waits on the skeleton, which carries
    // the "Loading player…" line — not on <body>.
    const holder = screen.getByText("Loading player…").parentElement!;
    expect(document.activeElement).toBe(holder);
    expect(holder.getAttribute("tabindex")).toBe("-1");

    loadingIds.delete("p-trout");
    rerender(<PlayerManagement />);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 3, name: "Mike Trout" }),
    );
  });

  it("leaves focus on a clicked row while it loads, then hands it to the heading", () => {
    loadingIds.add("p-griffey");
    const { rerender } = render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    row.focus();
    fireEvent.click(row);

    // Focus was not lost, so the skeleton does not take it.
    expect(screen.getByText("Loading player…")).toBeTruthy();
    expect(document.activeElement).toBe(row);

    loadingIds.delete("p-griffey");
    rerender(<PlayerManagement />);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 3, name: "Ken Griffey Jr." }),
    );
  });

  it("focuses the empty-state line when the hand-over resolves to nothing", async () => {
    mockCreateByAdmin.mockResolvedValue({ id: "p-vanished", created: true });
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Mike Trout");

    const line = await screen.findByText(PLACEHOLDER);
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(line.getAttribute("tabindex")).toBe("-1");
  });

  it("does not focus the empty-state line on an ordinary first paint", () => {
    render(<PlayerManagement />);
    expect(document.activeElement).not.toBe(screen.getByText(PLACEHOLDER));
    // The filter's own focus-on-load is what wins.
    expect(document.activeElement).toBe(screen.getByLabelText("Filter players"));
  });
});

describe("PlayerManagement — the detail panel", () => {
  it("names a stint's team in FULL while the master row is short", () => {
    // NEO-236, the whole contract of the split in one assertion. The Mariners
    // are stored as ("Seattle", "Mariners"), and the same screen has to say it
    // both ways at once: the master row is a nickname index and the stint is a
    // statement about which franchise, where "Giants · 1998-2002" would not say
    // which one. A single helper for both would get one of them wrong.
    render(<PlayerManagement />);
    selectGriffey();

    expect(
      screen.getByRole("button", { name: "Ken Griffey Jr. Baseball Mariners" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Seattle Mariners · 1989–1999"),
    ).toBeTruthy();
  });

  it("lists two stints at one team in career order", () => {
    render(<PlayerManagement />);
    selectGriffey();

    const rows = screen
      .getByRole("list", { name: "Career history" })
      .querySelectorAll("li");
    expect(Array.from(rows).map((li) => li.textContent)).toEqual([
      "Seattle Mariners · 1989–1999Remove stint",
      "Seattle Mariners · 2009–presentRemove stint",
    ]);
    // Each stint is removable on its own, so the labels must distinguish them.
    expect(
      screen.getByLabelText("Remove Seattle Mariners 1989 stint"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Remove Seattle Mariners 2009 stint"),
    ).toBeTruthy();
  });

  it("labels a manager stint and keeps a player-manager's two stints apart (NEO-678)", async () => {
    // A player-manager holds a playing stint and a manager stint at one team in
    // one season. The manager row says Manager; its
    // Remove label says so too, and the playing row stays exactly as it was.
    const withManagerStints = {
      ...GRIFFEY,
      teamYears: [
        { teamId: "t-reds", fromYear: 2026, toYear: 2026 },
        { teamId: "t-reds", fromYear: 2026, toYear: 2026, role: "manager" },
        { teamId: "t-reds", fromYear: 2027, toYear: 2028, role: "manager" },
      ],
    };
    management = { players: [withManagerStints], totalCount: 1, truncated: false };
    PLAYERS_BY_ID["p-griffey"] = withManagerStints;
    render(<PlayerManagement />);
    selectGriffey();

    const rows = screen
      .getByRole("list", { name: "Career history" })
      .querySelectorAll("li");
    expect(Array.from(rows).map((li) => li.querySelector("button")?.textContent)).toEqual([
      "Cincinnati Reds · 2026–2026",
      "Cincinnati Reds · 2026–2026 · Manager",
      "Cincinnati Reds · 2027–2028 · Manager",
    ]);
    expect(screen.getByLabelText("Remove Cincinnati Reds 2026 stint")).toBeTruthy();
    expect(screen.getByLabelText("Remove Cincinnati Reds 2026 manager stint")).toBeTruthy();

    // The round trip keeps the role: removing the playing row sends the manager
    // stints with their role intact.
    fireEvent.click(screen.getByLabelText("Remove Cincinnati Reds 2026 stint"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
    expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toEqual([
      { teamId: "t-reds", fromYear: 2026, toYear: 2026, role: "manager" },
      { teamId: "t-reds", fromYear: 2027, toYear: 2028, role: "manager" },
    ]);
  });

  it("calls a managing stint what the player's sport calls it (NEO-771)", () => {
    // Football's sport row says "Head coach"; the row, its Remove label and the
    // add row's box all read it. Baseball (no label) keeps "Manager" above.
    const coach = {
      ...GRIFFEY,
      sportId: "sport-football",
      teamYears: [{ teamId: "t-reds", fromYear: 2026, toYear: 2027, role: "manager" }],
    };
    management = { players: [coach], totalCount: 1, truncated: false };
    PLAYERS_BY_ID["p-griffey"] = coach;
    render(<PlayerManagement />);
    selectGriffey();

    const rows = screen
      .getByRole("list", { name: "Career history" })
      .querySelectorAll("li");
    expect(Array.from(rows).map((li) => li.querySelector("button")?.textContent)).toEqual([
      "Cincinnati Reds · 2026–2027 · Head coach",
    ]);
    expect(screen.getByLabelText("Remove Cincinnati Reds 2026 head coach stint")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Head coach" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Manager" })).toBeNull();
  });

  it("refuses a repeat managing stint in the sport's own word (NEO-771)", () => {
    const coach = {
      ...GRIFFEY,
      sportId: "sport-football",
      teamYears: [{ teamId: "t-reds", fromYear: 2026, toYear: 2027, role: "manager" }],
    };
    management = { players: [coach], totalCount: 1, truncated: false };
    PLAYERS_BY_ID["p-griffey"] = coach;
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("button", { name: "Pick Cincinnati Reds" }));
    fireEvent.change(screen.getByLabelText("Stint from year"), { target: { value: "2026" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Head coach" }));
    fireEvent.click(screen.getByRole("button", { name: "Add stint" }));

    expect(screen.getByRole("alert").textContent).toBe(
      "Cincinnati Reds already has a head coach stint starting in 2026.",
    );
  });

  it("makes each stint row a button that edits it, not a link (NEO-735)", () => {
    // Jason, 2026-12-05: "edit stint is more valuable as the default click
    // option rather than linking to team". The row text is one button, so the
    // row still reads as a single piece of text, and nothing in the list links
    // to /catalog/teams any more.
    render(<PlayerManagement />);
    selectGriffey();

    const list = screen.getByRole("list", { name: "Career history" });
    expect(list.querySelector("a")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Seattle Mariners · 1989–1999" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Seattle Mariners · 2009–present" }),
    ).toBeTruthy();
    expect(
      Array.from(list.querySelectorAll("li")).map((li) => li.textContent),
    ).toEqual([
      "Seattle Mariners · 1989–1999Remove stint",
      "Seattle Mariners · 2009–presentRemove stint",
    ]);
  });

  it("keeps each stint button a 24px target that wraps instead of clipping (NEO-645)", () => {
    // axe `target-size` failed on a phone: the row text was a bare ~20px line
    // inside a `truncate` span. happy-dom does not lay out, so this pins the
    // classes that carry the fix: a 24px floor on the button itself, and no
    // clipping ancestor between the button and its row.
    render(<PlayerManagement />);
    selectGriffey();

    const rows = screen
      .getByRole("list", { name: "Career history" })
      .querySelectorAll("li");
    expect(rows.length).toBeGreaterThan(0);
    for (const li of Array.from(rows)) {
      const button = li.querySelector("button");
      expect(button?.className).toContain("min-h-6");
      expect(button?.className).toContain("wrap-anywhere");
      expect(button?.parentElement).toBe(li);
      expect(li.querySelector(".truncate")).toBeNull();
    }
  });

  describe("NEO-735: editing a stint", () => {
    const fromField = () => screen.getByLabelText("Stint from year") as HTMLInputElement;
    const toField = () =>
      screen.getByLabelText("Stint to year (optional)") as HTMLInputElement;
    const managerBox = () =>
      screen.getByRole("checkbox", { name: "Manager" }) as HTMLInputElement;
    const careerRows = () =>
      Array.from(
        screen.getByRole("list", { name: "Career history" }).querySelectorAll("li"),
      ).map((li) => li.querySelector("button")?.textContent);
    const editRow = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));

    it("loads the stint into the add row, flips Add to Update and marks the row", () => {
      render(<PlayerManagement />);
      selectGriffey();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

      editRow("Seattle Mariners · 1989–1999");

      expect(fromField().value).toBe("1989");
      expect(toField().value).toBe("1999");
      expect(managerBox().checked).toBe(false);
      expect(document.activeElement).toBe(fromField());
      expect(screen.queryByRole("button", { name: "Add stint" })).toBeNull();
      expect(screen.getByRole("button", { name: "Update stint" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Seattle Mariners · 1989–1999" })
          .getAttribute("aria-current"),
      ).toBe("true");
      expect(
        screen
          .getByRole("button", { name: "Seattle Mariners · 2009–present" })
          .getAttribute("aria-current"),
      ).toBeNull();
    });

    it("Update replaces the stint in place, re-sorts, and saves the new history", async () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 2009–present");
      fireEvent.change(fromField(), { target: { value: "1990" } });
      fireEvent.change(toField(), { target: { value: "1995" } });
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(screen.queryByRole("alert")).toBeNull();
      // 1990 now sorts after 1989; there are still exactly two stints.
      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 1990–1995",
      ]);
      // Back to adding: the row is empty and the buttons are back.
      expect(fromField().value).toBe("");
      expect(toField().value).toBe("");
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-griffey",
        teamYears: [
          { teamId: "t-mariners", fromYear: 1989, toYear: 1999 },
          { teamId: "t-mariners", fromYear: 1990, toYear: 1995 },
        ],
      });
    });

    it("Update can change the team through the picker", async () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.click(screen.getByRole("button", { name: "Pick Cincinnati Reds" }));
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toEqual([
        { teamId: "t-reds", fromYear: 1989, toYear: 1999 },
        { teamId: "t-mariners", fromYear: 2009 },
      ]);
    });

    it("Cancel leaves the stint as it was and empties the row", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.change(toField(), { target: { value: "1991" } });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 2009–present",
      ]);
      expect(fromField().value).toBe("");
      expect(toField().value).toBe("");
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Seattle Mariners · 1989–1999" })
          .getAttribute("aria-current"),
      ).toBeNull();
      // Nothing was changed, so there is nothing to save.
      expect(
        (screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    it("an unchanged Update is not a repeat of itself", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(screen.queryByRole("alert")).toBeNull();
      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 2009–present",
      ]);
    });

    it("still refuses an Update that collides with a different stint", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 2009–present");
      fireEvent.change(fromField(), { target: { value: "1989" } });
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(screen.getByRole("alert").textContent).toBe(
        "Seattle Mariners already has a stint starting in 1989.",
      );
      // Still editing, nothing replaced.
      expect(screen.getByRole("button", { name: "Update stint" })).toBeTruthy();
      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 2009–present",
      ]);
    });

    it("Enter in a year field is Update while editing", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.change(toField(), { target: { value: "2000" } });
      fireEvent.keyDown(toField(), { key: "Enter" });

      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–2000",
        "Seattle Mariners · 2009–present",
      ]);
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
    });

    it("round-trips a manager stint's role", async () => {
      const withManager = {
        ...GRIFFEY,
        teamYears: [
          { teamId: "t-reds", fromYear: 2026, toYear: 2026 },
          { teamId: "t-reds", fromYear: 2026, toYear: 2026, role: "manager" },
        ],
      };
      management = { players: [withManager], totalCount: 1, truncated: false };
      PLAYERS_BY_ID["p-griffey"] = withManager;
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Cincinnati Reds · 2026–2026 · Manager");
      expect(managerBox().checked).toBe(true);
      fireEvent.change(toField(), { target: { value: "2027" } });
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));
      // The box resets with the row, as after an Add.
      expect(managerBox().checked).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toEqual([
        { teamId: "t-reds", fromYear: 2026, toYear: 2026 },
        { teamId: "t-reds", fromYear: 2026, toYear: 2027, role: "manager" },
      ]);

      // And editing the playing stint does not pick up the manager role.
      editRow("Cincinnati Reds · 2026–2026");
      expect(managerBox().checked).toBe(false);
    });

    it("Cancel hands focus to the edited row's button, not the page", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      const cancel = screen.getByRole("button", { name: "Cancel" });
      cancel.focus();
      fireEvent.click(cancel);

      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Seattle Mariners · 1989–1999" }),
      );
    });

    it("Escape in either year field cancels the edit and restores focus", () => {
      render(<PlayerManagement />);
      selectGriffey();

      for (const field of [fromField, toField]) {
        editRow("Seattle Mariners · 2009–present");
        fireEvent.change(toField(), { target: { value: "2012" } });
        fireEvent.keyDown(field(), { key: "Escape" });

        expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
        expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
        expect(fromField().value).toBe("");
        expect(toField().value).toBe("");
        expect(careerRows()).toEqual([
          "Seattle Mariners · 1989–1999",
          "Seattle Mariners · 2009–present",
        ]);
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: "Seattle Mariners · 2009–present" }),
        );
      }
    });

    it("Escape does nothing while adding", () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.change(fromField(), { target: { value: "2020" } });
      fireEvent.keyDown(fromField(), { key: "Escape" });

      expect(fromField().value).toBe("2020");
    });

    it("announces which stint is being edited, and stops when the edit ends", () => {
      render(<PlayerManagement />);
      selectGriffey();
      const said = () =>
        screen
          .getAllByRole("status")
          .map((el) => el.textContent)
          .filter((t) => t?.startsWith("Editing "));

      expect(said()).toEqual([]);

      editRow("Seattle Mariners · 1989–1999");
      expect(said()).toEqual(["Editing Seattle Mariners stint"]);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(said()).toEqual([]);

      editRow("Seattle Mariners · 1989–1999");
      expect(said()).toEqual(["Editing Seattle Mariners stint"]);
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));
      expect(said()).toEqual([]);

      editRow("Seattle Mariners · 2009–present");
      fireEvent.click(screen.getByLabelText("Remove Seattle Mariners 2009 stint"));
      expect(said()).toEqual([]);
    });

    it("describes every stint button by one line that does not touch its name", () => {
      render(<PlayerManagement />);
      selectGriffey();

      const hint = "Loads this stint into the form below to edit it";
      const buttons = [
        screen.getByRole("button", { name: "Seattle Mariners · 1989–1999" }),
        screen.getByRole("button", { name: "Seattle Mariners · 2009–present" }),
      ];
      const ids = buttons.map((b) => b.getAttribute("aria-describedby"));
      expect(ids[0]).toBeTruthy();
      expect(ids[1]).toBe(ids[0]);
      expect(document.getElementById(ids[0] as string)?.textContent).toBe(hint);
    });

    it("marks the edited row with a rule as well as the wash, without shifting the others", () => {
      render(<PlayerManagement />);
      selectGriffey();

      const rowOf = (name: string) =>
        screen.getByRole("button", { name }).closest("li") as HTMLElement;
      expect(rowOf("Seattle Mariners · 1989–1999").className).toContain(
        "border-l-transparent",
      );
      editRow("Seattle Mariners · 1989–1999");
      expect(rowOf("Seattle Mariners · 1989–1999").className).toContain(
        "border-l-neon-blue-text",
      );
      for (const name of [
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 2009–present",
      ]) {
        expect(rowOf(name).className).toContain("border-l-2");
      }
    });

    it("selecting another player mid-edit empties the row and ends the edit", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));

      expect(fromField().value).toBe("");
      expect(toField().value).toBe("");
      expect(managerBox().checked).toBe(false);
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Update stint" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(/^Editing /)).toBeNull();
    });

    it("a re-seed of the live row mid-edit ends the edit", () => {
      // The row grows a stint under the open panel (the NEO-235 enrichment
      // path); the draft was untouched, so it adopts the row, and the index the
      // edit held no longer names the same stint.
      const { rerender } = render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      PLAYERS_BY_ID["p-griffey"] = {
        ...GRIFFEY,
        teamYears: [
          { teamId: "t-reds", fromYear: 1980, toYear: 1985 },
          ...GRIFFEY.teamYears,
        ],
      };
      rerender(<PlayerManagement />);

      expect(careerRows()).toEqual([
        "Cincinnati Reds · 1980–1985",
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 2009–present",
      ]);
      expect(fromField().value).toBe("");
      expect(toField().value).toBe("");
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(/^Editing /)).toBeNull();
      expect(
        screen
          .getByRole("list", { name: "Career history" })
          .querySelector("[aria-current]"),
      ).toBeNull();
    });

    it("an undated stint loaded for editing refuses Update until it has a start year", () => {
      const withUndated = {
        ...GRIFFEY,
        teamYears: [{ teamId: "t-mariners" }, ...GRIFFEY.teamYears],
      };
      management = { players: [withUndated], totalCount: 1, truncated: false };
      PLAYERS_BY_ID["p-griffey"] = withUndated;
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · years unknown");
      expect(fromField().value).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(screen.getByRole("alert").textContent).toBe(
        "Pick a team and a whole start year.",
      );
      // Still editing, nothing replaced.
      expect(screen.getByRole("button", { name: "Update stint" })).toBeTruthy();
      expect(careerRows()).toContain("Seattle Mariners · years unknown");
    });

    it("Update can flip the Manager box to change the stint's role", async () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.click(managerBox());
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999 · Manager",
        "Seattle Mariners · 2009–present",
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toEqual([
        { teamId: "t-mariners", fromYear: 1989, toYear: 1999, role: "manager" },
        { teamId: "t-mariners", fromYear: 2009 },
      ]);
    });

    it("removing the stint under edit ends the edit", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 2009–present");
      fireEvent.click(screen.getByLabelText("Remove Seattle Mariners 2009 stint"));

      expect(careerRows()).toEqual(["Seattle Mariners · 1989–1999"]);
      expect(fromField().value).toBe("");
      expect(screen.getByRole("button", { name: "Add stint" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    });

    it("removing an earlier stint keeps the edit on the same stint", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 2009–present");
      fireEvent.click(screen.getByLabelText("Remove Seattle Mariners 1989 stint"));
      expect(
        screen
          .getByRole("button", { name: "Seattle Mariners · 2009–present" })
          .getAttribute("aria-current"),
      ).toBe("true");

      fireEvent.change(toField(), { target: { value: "2012" } });
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));
      expect(careerRows()).toEqual(["Seattle Mariners · 2009–2012"]);
    });

    it("removing a later stint leaves the edit where it was", () => {
      render(<PlayerManagement />);
      selectGriffey();

      editRow("Seattle Mariners · 1989–1999");
      fireEvent.click(screen.getByLabelText("Remove Seattle Mariners 2009 stint"));
      fireEvent.change(toField(), { target: { value: "2001" } });
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));

      expect(careerRows()).toEqual(["Seattle Mariners · 1989–2001"]);
    });
  });

  it("scopes the team picker to the player's sport", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(lastPickerSportId).toBe("sport-baseball");
  });

  it("asks the team picker for ONE team per stint (NEO-617)", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(lastPickerSingle).toBe(true);
  });

  it("a second pick replaces the first: the stint is added for the last team picked", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
    fireEvent.click(screen.getByRole("button", { name: "Pick Cincinnati Reds" }));
    fireEvent.change(screen.getByLabelText("Stint from year"), {
      target: { value: "2000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
    const sent = mockSavePlayerFields.mock.calls[0][0].teamYears;
    expect(sent).toContainEqual({ teamId: "t-reds", fromYear: 2000 });
    expect(sent).toHaveLength(3);
  });

  it("refuses a repeat (team, start year) inline and sends nothing", () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
    fireEvent.change(screen.getByLabelText("Stint from year"), {
      target: { value: "1989" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add stint" }));

    expect(screen.getByRole("alert").textContent).toBe(
      "Seattle Mariners already has a stint starting in 1989.",
    );
    expect(mockSavePlayerFields).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("list", { name: "Career history" })
        .querySelectorAll("li"),
    ).toHaveLength(2);
  });

  describe("NEO-678: the Manager box", () => {
    const careerLinks = () =>
      Array.from(
        screen.getByRole("list", { name: "Career history" }).querySelectorAll("li button:first-child"),
      ).map((a) => a.textContent);

    it("adds a manager stint, shows it as Manager, resets the box and saves the role", async () => {
      render(<PlayerManagement />);
      selectGriffey();

      const box = screen.getByRole("checkbox", { name: "Manager" }) as HTMLInputElement;
      expect(box.checked).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
      fireEvent.change(screen.getByLabelText("Stint from year"), {
        target: { value: "2010" },
      });
      fireEvent.click(box);
      fireEvent.click(screen.getByRole("button", { name: "Add stint" }));

      expect(careerLinks()).toContain("Seattle Mariners · 2010–present · Manager");
      expect(screen.getByLabelText("Remove Seattle Mariners 2010 manager stint")).toBeTruthy();
      expect(
        (screen.getByRole("checkbox", { name: "Manager" }) as HTMLInputElement).checked,
      ).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toContainEqual({
        teamId: "t-mariners",
        fromYear: 2010,
        role: "manager",
      });
    });

    it("a manager stint on a team-year the player played is not a repeat", () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
      fireEvent.change(screen.getByLabelText("Stint from year"), {
        target: { value: "1989" },
      });
      fireEvent.click(screen.getByRole("checkbox", { name: "Manager" }));
      fireEvent.click(screen.getByRole("button", { name: "Add stint" }));

      expect(screen.queryByRole("alert")).toBeNull();
      expect(careerLinks()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 1989–present · Manager",
        "Seattle Mariners · 2009–present",
      ]);
    });

    it("refuses a second manager stint on the same team and start year", () => {
      render(<PlayerManagement />);
      selectGriffey();

      for (let i = 0; i < 2; i++) {
        fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
        fireEvent.change(screen.getByLabelText("Stint from year"), {
          target: { value: "2012" },
        });
        fireEvent.click(screen.getByRole("checkbox", { name: "Manager" }));
        fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
      }

      expect(screen.getByRole("alert").textContent).toBe(
        "Seattle Mariners already has a manager stint starting in 2012.",
      );
      expect(careerLinks().filter((t) => t?.endsWith("· Manager"))).toHaveLength(1);
    });
  });

  describe("NEO-858: the Coach box", () => {
    const careerLinks = () =>
      Array.from(
        screen.getByRole("list", { name: "Career history" }).querySelectorAll("li button:first-child"),
      ).map((a) => a.textContent);
    const managerBox = () => screen.getByRole("checkbox", { name: "Manager" }) as HTMLInputElement;
    const coachBox = () => screen.getByRole("checkbox", { name: "Coach" }) as HTMLInputElement;

    it("sits right after Manager, unticked, and each box clears the other", () => {
      render(<PlayerManagement />);
      selectGriffey();

      const names = screen
        .getAllByRole("checkbox")
        .map((b) => b.closest("label")?.textContent)
        .filter((t) => t === "Manager" || t === "Coach");
      expect(names).toEqual(["Manager", "Coach"]);
      expect(coachBox().checked).toBe(false);
      fireEvent.click(managerBox());
      fireEvent.click(coachBox());
      expect(managerBox().checked).toBe(false);
      expect(coachBox().checked).toBe(true);
      fireEvent.click(managerBox());
      expect(managerBox().checked).toBe(true);
      expect(coachBox().checked).toBe(false);
      fireEvent.click(managerBox());
      expect(managerBox().checked).toBe(false);
      expect(coachBox().checked).toBe(false);
    });

    it("pairs the boxes in a Stint role group and says which one a tick unticked, and only then", () => {
      render(<PlayerManagement />);
      selectGriffey();

      const group = screen.getByRole("group", { name: "Stint role" });
      expect(within(group).getAllByRole("checkbox")).toHaveLength(2);
      const said = group.nextElementSibling as HTMLElement;
      expect(said.getAttribute("role")).toBe("status");
      expect(said.textContent).toBe("");

      fireEvent.click(managerBox());
      expect(said.textContent).toBe("");
      fireEvent.click(coachBox());
      expect(said.textContent).toBe("Manager unticked.");
      fireEvent.click(managerBox());
      expect(said.textContent).toBe("Coach unticked.");
      fireEvent.click(managerBox());
      expect(said.textContent).toBe("");

      // Update ends it too: a swap on an edited stint, then Update.
      fireEvent.click(coachBox());
      fireEvent.click(managerBox());
      expect(said.textContent).toBe("Coach unticked.");
      fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
      fireEvent.change(screen.getByLabelText("Stint from year"), { target: { value: "2010" } });
      fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
      expect(said.textContent).toBe("");
    });

    it("adds a coach stint, shows it as Coach, resets both boxes and saves the role", async () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
      fireEvent.change(screen.getByLabelText("Stint from year"), { target: { value: "2010" } });
      fireEvent.click(coachBox());
      fireEvent.click(screen.getByRole("button", { name: "Add stint" }));

      expect(careerLinks()).toContain("Seattle Mariners · 2010–present · Coach");
      expect(screen.getByLabelText("Remove Seattle Mariners 2010 coach stint")).toBeTruthy();
      expect(coachBox().checked).toBe(false);
      expect(managerBox().checked).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toContainEqual({
        teamId: "t-mariners",
        fromYear: 2010,
        role: "coach",
      });
    });

    it("a coach stint on a team-year the player played or managed is not a repeat", () => {
      render(<PlayerManagement />);
      selectGriffey();

      for (const box of [managerBox, coachBox]) {
        fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
        fireEvent.change(screen.getByLabelText("Stint from year"), { target: { value: "1989" } });
        fireEvent.click(box());
        fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
      }

      expect(screen.queryByRole("alert")).toBeNull();
      expect(careerLinks()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Seattle Mariners · 1989–present · Manager",
        "Seattle Mariners · 1989–present · Coach",
        "Seattle Mariners · 2009–present",
      ]);
    });

    it("refuses a second coach stint on the same team and start year", () => {
      render(<PlayerManagement />);
      selectGriffey();

      for (let i = 0; i < 2; i++) {
        fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
        fireEvent.change(screen.getByLabelText("Stint from year"), { target: { value: "2012" } });
        fireEvent.click(coachBox());
        fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
      }

      expect(screen.getByRole("alert").textContent).toBe(
        "Seattle Mariners already has a coach stint starting in 2012.",
      );
      expect(careerLinks().filter((t) => t?.endsWith("· Coach"))).toHaveLength(1);
    });

    it("a loaded coach stint opens with Coach ticked, and Update can flip it to Manager", async () => {
      const withCoach = {
        ...GRIFFEY,
        teamYears: [{ teamId: "t-reds", fromYear: 2026, toYear: 2026, role: "coach" }],
      };
      management = { players: [withCoach], totalCount: 1, truncated: false };
      PLAYERS_BY_ID["p-griffey"] = withCoach;
      render(<PlayerManagement />);
      selectGriffey();

      expect(careerLinks()).toEqual(["Cincinnati Reds · 2026–2026 · Coach"]);
      expect(screen.getByLabelText("Remove Cincinnati Reds 2026 coach stint")).toBeTruthy();
      fireEvent.click(screen.getByTitle("Edit Cincinnati Reds stint"));
      expect(coachBox().checked).toBe(true);
      expect(managerBox().checked).toBe(false);

      fireEvent.click(managerBox());
      expect(coachBox().checked).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Update stint" }));
      expect(careerLinks()).toEqual(["Cincinnati Reds · 2026–2026 · Manager"]);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
      expect(mockSavePlayerFields.mock.calls[0][0].teamYears).toEqual([
        { teamId: "t-reds", fromYear: 2026, toYear: 2026, role: "manager" },
      ]);
    });

    it("keeps its own word where the sport names the managing stint", () => {
      const football = {
        ...GRIFFEY,
        sportId: "sport-football",
        teamYears: [
          { teamId: "t-reds", fromYear: 2026, toYear: 2027, role: "manager" },
          { teamId: "t-reds", fromYear: 2026, toYear: 2027, role: "coach" },
        ],
      };
      management = { players: [football], totalCount: 1, truncated: false };
      PLAYERS_BY_ID["p-griffey"] = football;
      render(<PlayerManagement />);
      selectGriffey();

      expect(careerLinks()).toEqual([
        "Cincinnati Reds · 2026–2027 · Head coach",
        "Cincinnati Reds · 2026–2027 · Coach",
      ]);
      expect(screen.getByLabelText("Remove Cincinnati Reds 2026 head coach stint")).toBeTruthy();
      expect(screen.getByLabelText("Remove Cincinnati Reds 2026 coach stint")).toBeTruthy();
      expect(screen.getByRole("checkbox", { name: "Head coach" })).toBeTruthy();
      expect(coachBox()).toBeTruthy();
    });
  });

  it("sends the whole career history — both existing stints included", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("button", { name: "Pick Seattle Mariners" }));
    fireEvent.change(screen.getByLabelText("Stint from year"), {
      target: { value: "2010" },
    });
    fireEvent.change(screen.getByLabelText("Stint to year (optional)"), {
      target: { value: "2010" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add stint" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mockSavePlayerFields).toHaveBeenCalledTimes(1));
    expect(mockSavePlayerFields).toHaveBeenCalledWith({
      id: "p-griffey",
      teamYears: [
        { teamId: "t-mariners", fromYear: 1989, toYear: 1999 },
        { teamId: "t-mariners", fromYear: 2009 },
        { teamId: "t-mariners", fromYear: 2010, toYear: 2010 },
      ],
    });
  });

  /**
   * NEO-326 — Enter in a stint year field is "Add stint" for a valid entry and
   * nothing at all for an invalid one, with the default prevented either way.
   * `fireEvent.keyDown` returns `false` exactly when a handler called
   * `preventDefault`, which is what the `toBe(false)` reads.
   */
  describe("NEO-326: Enter in a stint year field", () => {
    const careerRows = () =>
      Array.from(
        screen
          .getByRole("list", { name: "Career history" })
          .querySelectorAll("li"),
      ).map((li) => li.querySelector("button")?.textContent);
    const fromField = () => screen.getByLabelText("Stint from year");
    const toField = () => screen.getByLabelText("Stint to year (optional)");
    const pressEnter = (el: HTMLElement) =>
      fireEvent.keyDown(el, { key: "Enter", code: "Enter" });

    it("adds the stint from the start-year field", () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.click(
        screen.getByRole("button", { name: "Pick Cincinnati Reds" }),
      );
      fireEvent.change(fromField(), { target: { value: "2000" } });

      expect(pressEnter(fromField())).toBe(false);

      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Cincinnati Reds · 2000–present",
        "Seattle Mariners · 2009–present",
      ]);
      // Reset exactly as the button resets, ready for the next stint.
      expect(fromField()).toHaveProperty("value", "");
      expect(toField()).toHaveProperty("value", "");
      expect(screen.queryByRole("alert")).toBeNull();
      // Staged, not saved: Enter is "Add stint", never "Save".
      expect(mockSavePlayerFields).not.toHaveBeenCalled();
    });

    it("adds the stint from the end-year field, end year included", () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.click(
        screen.getByRole("button", { name: "Pick Cincinnati Reds" }),
      );
      fireEvent.change(fromField(), { target: { value: "2000" } });
      fireEvent.change(toField(), { target: { value: "2008" } });

      expect(pressEnter(toField())).toBe(false);

      expect(careerRows()).toEqual([
        "Seattle Mariners · 1989–1999",
        "Cincinnati Reds · 2000–2008",
        "Seattle Mariners · 2009–present",
      ]);
      expect(fromField()).toHaveProperty("value", "");
      expect(toField()).toHaveProperty("value", "");
      expect(mockSavePlayerFields).not.toHaveBeenCalled();
    });

    it("does nothing on an invalid entry — no stint, no refusal — but still prevents the default", () => {
      render(<PlayerManagement />);
      selectGriffey();
      const before = careerRows();

      // No team picked yet: a start year alone is not a stint.
      fireEvent.change(fromField(), { target: { value: "2000" } });
      expect(pressEnter(fromField())).toBe(false);
      expect(pressEnter(toField())).toBe(false);

      // A team, but an end before the start.
      fireEvent.click(
        screen.getByRole("button", { name: "Pick Cincinnati Reds" }),
      );
      fireEvent.change(toField(), { target: { value: "1999" } });
      expect(pressEnter(fromField())).toBe(false);
      expect(pressEnter(toField())).toBe(false);

      // A literal repeat of an existing (team, start year).
      fireEvent.click(
        screen.getByRole("button", { name: "Pick Seattle Mariners" }),
      );
      fireEvent.change(fromField(), { target: { value: "1989" } });
      fireEvent.change(toField(), { target: { value: "" } });
      expect(pressEnter(fromField())).toBe(false);

      // A team and no start year.
      fireEvent.change(fromField(), { target: { value: "" } });
      expect(pressEnter(toField())).toBe(false);

      expect(careerRows()).toEqual(before);
      // Silent: the refusal line is the BUTTON's answer, not Enter's.
      expect(screen.queryByRole("alert")).toBeNull();
      expect(mockSavePlayerFields).not.toHaveBeenCalled();
      // And what was typed is left in place to be corrected.
      fireEvent.change(fromField(), { target: { value: "1989" } });
      pressEnter(fromField());
      expect(fromField()).toHaveProperty("value", "1989");
    });

    it("leaves every other key alone", () => {
      render(<PlayerManagement />);
      selectGriffey();

      fireEvent.click(
        screen.getByRole("button", { name: "Pick Cincinnati Reds" }),
      );
      fireEvent.change(fromField(), { target: { value: "2000" } });

      for (const key of ["Tab", "Escape", " ", "1"]) {
        expect(fireEvent.keyDown(fromField(), { key })).toBe(true);
      }
      expect(careerRows()).toHaveLength(2);
    });
  });

  it("sends only the fields that changed", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    // By role: the list's "HoF" badge now carries aria-label="Hall of Fame"
    // too (NEO-212 a11y), so a bare label lookup is ambiguous.
    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-griffey",
        isHallOfFame: false,
      }),
    );
  });

  it("keeps Save inert until something actually changed", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("offers to open the existing player when the name is taken", async () => {
    mockSavePlayerFields.mockRejectedValue(
      new ConvexError("NAME_TAKEN:p-trout"),
    );
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.change(screen.getByLabelText("Player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("That name already exists")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open the existing player" }),
    );
    expect(
      screen.getByRole("heading", { level: 3, name: "Mike Trout" }),
    ).toBeTruthy();
  });

  it("shows no Wikidata id, link or field: the id is a sync link, not something an admin edits (NEO-771)", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(screen.queryByRole("link", { name: /Wikidata/ })).toBeNull();
    expect(screen.queryByLabelText("Wikidata id")).toBeNull();
    expect(screen.queryByText(/Wikidata Q313256/)).toBeNull();
    // Even a stored id that is not a Q-number shows nothing to see or fix here.
    management = { players: [BAD_QID_PLAYER], totalCount: 1, truncated: false };
    cleanup();
    render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: /Dodgy Row/ }));
    expect(screen.queryByText(/javascript:alert/)).toBeNull();
    expect(screen.queryByLabelText("Wikidata id")).toBeNull();
  });

  it("offers Remove Sync Links beside the name only when the player holds a link (NEO-771)", () => {
    render(<PlayerManagement />);
    selectGriffey();
    // The preview is null: no link of any kind, so no button.
    expect(screen.queryByRole("button", { name: "Remove Sync Links" })).toBeNull();
    cleanup();

    removePreview = { stints: [] };
    render(<PlayerManagement />);
    selectGriffey();
    const buttons = screen.getAllByRole("button", { name: "Remove Sync Links" });
    expect(buttons).toHaveLength(1);
    // In the heading row, after the name's copy button; none of the old pink buttons.
    const heading = screen.getByRole("heading", { level: 3, name: "Ken Griffey Jr." });
    expect(heading.parentElement?.contains(buttons[0])).toBe(true);
    expect(screen.queryByRole("button", { name: /Take off|Undo link/ })).toBeNull();
    expect(screen.queryByText(/^Linked:/)).toBeNull();
  });

  it("Remove Sync Links confirms, sends what the dialog listed, and the note takes over (NEO-771)", async () => {
    removePreview = { birthDate: "1969-11-21", birthYear: 1969, stints: [] };
    mockRemoveSyncLinks.mockResolvedValue({ status: "removed", asked: false });
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.click(screen.getByRole("button", { name: "Remove Sync Links" }));
    expect(
      screen.getByRole("dialog", { name: "Remove sync links from Ken Griffey Jr.?" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove them" }));
    await waitFor(() =>
      expect(mockRemoveSyncLinks).toHaveBeenCalledWith({
        playerId: "p-griffey",
        expect: { birthDate: "1969-11-21", stints: [] },
      }),
    );
    expect(await screen.findByText("Sync links removed.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Saving never carries a Wikidata id from this panel.
    expect(mockSavePlayerFields).not.toHaveBeenCalled();
  });

  it("has no Re-enrich from Wikidata button (Jason, 2026-12-09)", () => {
    render(<PlayerManagement />);
    selectGriffey();

    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Re-enrich/ })).toBeNull();
  });

  it("confirms a save under the button that was pressed", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // Byte-identical text — including the doubled stop, because the fixture's
    // name already ends in one. The E2E flow waits on /.*Saved PM-….*/.
    const said = await screen.findByText("Saved Ken Griffey Jr..");
    expect(said.getAttribute("role")).toBe("status");
    expectBelowTheActionRow(said);
    // Exactly one live region says it — routing it to the panel must not also
    // leave a copy in the page-level line.
    expect(screen.getAllByText("Saved Ken Griffey Jr..")).toHaveLength(1);
  });

  it("reports a failed save where the operator can see the reason", async () => {
    // A plain Error, not a ConvexError: production redacts those, so the
    // fallback string is what a real operator would be reading.
    mockSavePlayerFields.mockRejectedValue(new Error("boom"));
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const said = await screen.findByText("Could not save that player.");
    expect(said.getAttribute("role")).toBe("alert");
    expectBelowTheActionRow(said);
  });

  it("clears the panel's status when a different player is opened", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved Ken Griffey Jr..")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));
    expect(screen.queryByText("Saved Ken Griffey Jr..")).toBeNull();
  });

  it("re-seeds the draft when a different player is opened", () => {
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.change(screen.getByLabelText("Player name"), {
      target: { value: "edited but never saved" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));
    expect(
      (screen.getByLabelText("Player name") as HTMLInputElement).value,
    ).toBe("Mike Trout");
  });
});

// ---------------------------------------------------------------------------
// NEO-235 — the panel follows the live row, and says so when it cannot
// ---------------------------------------------------------------------------

describe("PlayerManagement — an enrichment landing under an open panel", () => {
  /** Open Mike Trout, then let the scheduled enrichment write back. */
  function enrichUnderTheOpenPanel(
    rerender: ReturnType<typeof render>["rerender"],
  ) {
    PLAYERS_BY_ID["p-trout"] = ENRICHED_TROUT;
    rerender(<PlayerManagement />);
  }

  it("adopts the enriched row while the draft is untouched", () => {
    // The bug NEO-235 was filed for: `createByAdmin` schedules enrichment, the
    // row grows stints/QID/HoF seconds later, and every part of the screen
    // reading the row directly moved while the draft did not — so the header
    // link showed the QID over a box that was still empty.
    const { rerender } = render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));
    expect(screen.getByText("No stints recorded yet.")).toBeTruthy();

    enrichUnderTheOpenPanel(rerender);

    expect(
      (screen.getByRole("checkbox", { name: "Hall of Fame" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(screen.getByText("Cincinnati Reds · 2011–present")).toBeTruthy();
    // Adopted silently: nothing was at risk, so there is nothing to report...
    expect(screen.queryByText(/updated elsewhere/)).toBeNull();
    // ...and the draft now equals the row, so there is nothing to save either.
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps a dirty draft, and reloads it only when asked", () => {
    const { rerender } = render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));
    fireEvent.change(screen.getByLabelText("Player name"), {
      target: { value: "Michael Trout" },
    });

    enrichUnderTheOpenPanel(rerender);

    // Not one keystroke of the operator's is overwritten.
    expect(
      (screen.getByLabelText("Player name") as HTMLInputElement).value,
    ).toBe("Michael Trout");
    const notice = screen.getByText(
      "This player was updated elsewhere — Reload to see the latest.",
    );
    expect(notice.closest("[role='status']")).toBeTruthy();

    // Reload is the only thing that discards it, and it takes the whole row.
    fireEvent.click(screen.getByLabelText("Reload player Mike Trout"));
    expect(
      (screen.getByLabelText("Player name") as HTMLInputElement).value,
    ).toBe("Mike Trout");
    expect(
      (screen.getByRole("checkbox", { name: "Hall of Fame" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(screen.getByText("Cincinnati Reds · 2011–present")).toBeTruthy();
    expect(screen.queryByText(/updated elsewhere/)).toBeNull();
  });

  it("still saves the fields the operator changed afterwards", async () => {
    const { rerender } = render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: /Mike Trout/ }));
    enrichUnderTheOpenPanel(rerender);

    // Edit the value the enrichment just wrote — the case that proves the
    // re-seed rebased what "changed" means rather than merely repainting.
    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-trout",
        isHallOfFame: false,
      }),
    );
    expect(await screen.findByText("Saved Mike Trout.")).toBeTruthy();
  });

  it("never reports the panel's own save as a change from elsewhere", async () => {
    // The reactive write a save produces looks exactly like anyone else's. It
    // is told apart by the draft already matching it — not by a timer, and not
    // by assuming the mutation resolves before its own query update lands.
    const { rerender } = render(<PlayerManagement />);
    selectGriffey();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved Ken Griffey Jr..")).toBeTruthy();

    PLAYERS_BY_ID["p-griffey"] = { ...GRIFFEY, isHallOfFame: false };
    rerender(<PlayerManagement />);

    expect(screen.queryByText(/updated elsewhere/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// NEO-212 — accessibility fixes from the WCAG 2.2 AA audit
// ---------------------------------------------------------------------------

describe("PlayerManagement — accessibility", () => {
  it("NEO-462: lists the promoted exact row first in the panel, under a name of its own", async () => {
    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
      { _id: "p-griffey-sr", name: "Ken Griffey", confidence: "close" },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });

    // The primary keeps the bare name, and is the only control that has it...
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Open Ken Griffey Jr." }),
      ).toHaveLength(1),
    );
    // ...the same man is ALSO the first row of the list, tagged same name...
    const list = screen.getByRole("list", { name: "Possible player matches" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Open Ken Griffey Jr. · same name",
      "Open Ken Griffey",
    ]);
    // ...and picking that row opens him, as the primary would.
    fireEvent.click(rows[0]);
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 3, name: "Ken Griffey Jr." }),
    ).toBeTruthy();
  });

  it("NEO-462: the Tony Gwynn case lists both men, the one typed first, each described", async () => {
    // What Jason saw on the preview: the alias hit was the only row, and the
    // real Tony Gwynn sat on a bare green button that did not read as an option.
    // The server sends the alias row FIRST here, to prove the panel and the
    // primary both put the same-name man ahead of it regardless.
    nearMatches = [
      {
        _id: "p-gwynn-jr",
        name: "Tony Gwynn Jr.",
        confidence: "exact",
        matchedAlias: "Tony Gwynn",
        birthYear: 1982,
        career: {
          teams: [{ name: "Brewers", spans: [{ fromYear: 2006, toYear: 2008 }] }],
          moreTeams: 0,
        },
      },
      {
        _id: "p-gwynn",
        name: "Tony Gwynn",
        confidence: "exact",
        birthYear: 1960,
        career: {
          teams: [{ name: "Padres", spans: [{ fromYear: 1982, toYear: 2001 }] }],
          moreTeams: 0,
        },
      },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Tony Gwynn" },
    });

    const primary = await screen.findByRole("button", { name: "Open Tony Gwynn" });
    expect(primary.textContent).toBe("Open Tony Gwynn");

    const list = screen.getByRole("list", { name: "Possible player matches" });
    const names = within(list)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual([
      "Open Tony Gwynn, born 1960, Padres 1982 to 2001 · same name",
      "Open Tony Gwynn Jr., born 1982, Brewers 2006 to 2008",
    ]);
    // Never the primary's name on a row.
    expect(names).not.toContain("Open Tony Gwynn");
    // The row shows what the primary does not: who he is.
    expect(within(list).getByText(/b\. 1960/)).toBeTruthy();

    // Enter on the primary opens the man whose name was typed.
    fireEvent.click(primary);
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(lastArgs("players.getByIdParam")).toEqual({ id: "p-gwynn" });
  });

  it("NEO-462: an alias-only, fact-less primary row still reads differently from the primary", async () => {
    // The one row the panel adds nothing to: an alias hit (no same-name tag)
    // with nothing on file. It says what its second line shows.
    nearMatches = [
      {
        _id: "p-metta",
        name: "Metta World Peace",
        confidence: "exact",
        matchedAlias: "Ron Artest",
      },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ron Artest" },
    });

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Open Metta World Peace" }),
      ).toHaveLength(1),
    );
    expect(
      screen.getByRole("button", {
        name: "Open Metta World Peace, nothing on file yet",
      }),
    ).toBeTruthy();
  });

  it("keeps focus on the primary action when an exact match arrives", async () => {
    // `nearMatches` lands ~300ms after typing stops, so the primary can swap
    // roles while it already has focus. One element, props toggled — React
    // patches it instead of remounting, and focus does not fall to <body>.
    nearMatches = undefined;
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });

    const primary = screen.getByRole("button", {
      name: "Create player Ken Griffey Jr.",
    });
    primary.focus();
    expect(document.activeElement).toBe(primary);

    nearMatches = [
      { _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "exact" },
    ];
    // Any state change re-runs the mocked useQuery and re-renders the form.
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr. " },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open Ken Griffey Jr." }),
      ).toBe(primary),
    );
    expect(document.activeElement).toBe(primary);
    expect(document.activeElement?.tagName).toBe("BUTTON");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("announces the result counter as it changes", () => {
    // The counter is the only feedback a filter did anything. Silent for a
    // screen-reader user until it was a live region; the E2E flows wait on the
    // text, so the FORMAT must not move without them.
    render(<PlayerManagement />);
    const counter = screen.getByText("3 players");
    expect(counter.getAttribute("role")).toBe("status");
    expect(counter.getAttribute("aria-live")).toBe("polite");
  });

  it("reads the row out as a name, a sport and a team", () => {
    // NEO-235: the row used to end in two unexplained glyphs ("HoF", "Q…")
    // carrying their expansion as aria-labels. Both are gone, and what replaced
    // them needs no expansion — the separator between the sport and the team is
    // a CSS border, so it contributes nothing to the accessible name and the
    // button announces the three plain words a person would say out loud.
    management = { players: [GRIFFEY], totalCount: 1, truncated: false };
    render(<PlayerManagement />);
    expect(
      screen.getByRole("button", { name: "Ken Griffey Jr. Baseball Mariners" }),
    ).toBeTruthy();
  });

  it("renders the row's sport tag at a contrast-passing slate", () => {
    // happy-dom performs no layout and resolves no Tailwind, so the class that
    // produces the colour is the only observable — same idiom the wizard's
    // readability block uses. slate-500 on the row is 4.0:1, under SC 1.4.3;
    // `ink-3` is slate-400 in dark and 7.6:1 in light (NEO-356).
    render(<PlayerManagement />);
    // Scoped to the row: "Baseball" is also an <option> in the sport filter.
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    const tag = Array.from(row.querySelectorAll("span")).find(
      (el) => el.textContent === "Baseball",
    );
    expect(tag?.className).toContain("text-ink-3");
  });
});

// ---------------------------------------------------------------------------

/**
 * NEO-235 — `?player=<id>`, a link into this screen that opens one player.
 *
 * (The detail panel used to link every stint to `/catalog/teams?team=<id>`;
 * NEO-735 removed that.) A way back is only useful if this screen's own history
 * entry names the player who was open, which is why selecting writes the param
 * with `replace` rather than
 * pushing: the entry the operator leaves is the entry they come back to, and
 * they do not have to walk back through every row they looked at first.
 *
 * The deep link is deliberately NOT resolved against the master list. That
 * list is a 500-row page of a server-side query, so the player behind a shared
 * link is frequently not in it; the id goes to `players.getByIdParam` instead,
 * and the panel opens either way. That query takes the param as a raw STRING
 * and normalizes it server-side, so a hand-mangled `?player=` is an empty
 * panel rather than a rejected argument that throws the render away.
 */

// The URL is half of what is under test here, so it is rendered.
function LocationProbe() {
  return <span data-testid="search">{useLocation().search}</span>;
}

function renderAt(entry: string) {
  // A FRESH element each time, deliberately: handing `rerender` the identical
  // element object lets React bail out of the subtree entirely, and a rerender
  // that renders nothing proves nothing. The router itself stays mounted, so
  // the history it has accumulated survives — `initialEntries` only ever seeds
  // the first mount.
  const tree = () => (
    <MemoryRouter initialEntries={[entry]}>
      <PlayerManagement />
      <LocationProbe />
    </MemoryRouter>
  );
  // `renderBare`, not the file-level `render`: that one supplies its own
  // MemoryRouter at "/" and this needs the entry to carry a query string.
  const result = renderBare(tree());
  return { ...result, rerenderTree: () => result.rerender(tree()) };
}

const url = () => screen.getByTestId("search").textContent;
const listRow = (name: RegExp) => screen.getByRole("button", { name });

describe("PlayerManagement — the ?player deep link", () => {
  it("opens a player the master list has no row for", () => {
    // The case the id query exists for: a truncated page that does not contain
    // the linked player. Resolving the param against `visible` would answer
    // "no such player" for everyone past the cap — on the screen whose whole
    // job is to be reachable by id.
    management = { players: [RICE], totalCount: 500, truncated: true };
    renderAt("/catalog/players?player=p-griffey");

    expect(screen.getByLabelText("Player name")).toHaveProperty(
      "value",
      "Ken Griffey Jr.",
    );
    // No row was highlighted because there is no row — the panel came from
    // the id query alone.
    expect(document.querySelector('[aria-current="true"]')).toBeNull();
    expect(lastArgs("players.getByIdParam")).toEqual({ id: "p-griffey" });
  });

  it("selects and scrolls to the row when the list does have one", () => {
    // The scroll matters as much as the selection: the master list is a 32rem
    // scroller, so a selected row can land off-screen and the link would look
    // like it did nothing.
    //
    // NEO-319 — and it scrolls the LIST, never the page. This used to be the
    // row's own `scrollIntoView`, which moves every scrolling ancestor, the
    // window included; after a create that dragged the page up to the new
    // row while the operator was down at the form. happy-dom does no layout,
    // so the geometry is handed in: the list's box at y 100-612, Trout's row
    // 40px below its bottom edge.
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const box = (top: number, bottom: number) =>
      ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top }) as DOMRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.getAttribute("aria-current") === "true") return box(612, 652);
        if (this.className.includes("max-h-[32rem]")) return box(100, 612);
        return box(0, 0);
      },
    );

    renderAt("/catalog/players?player=p-trout");

    expect(listRow(/Mike Trout/).getAttribute("aria-current")).toBe("true");
    expect(listRow(/Ken Griffey Jr\./).getAttribute("aria-current")).toBeNull();
    expect(screen.getByLabelText("Player name")).toHaveProperty(
      "value",
      "Mike Trout",
    );
    const list = listRow(/Mike Trout/).closest("div")!;
    expect(list.className).toContain("max-h-[32rem]");
    expect(list.scrollTop).toBe(40);
    // Nothing asked the window to move to the ROW.
    expect(
      scrollIntoView.mock.contexts.some((el) => el === listRow(/Mike Trout/)),
    ).toBe(false);
  });

  it("leaves the screen alone for an id this deployment does not have", () => {
    // A stale link, or one copied from another deployment. Not an error state:
    // there is nothing an operator could do about it here, so the screen opens
    // exactly as it always does.
    renderAt("/catalog/players?player=p-gone");

    expect(document.querySelector('[aria-current="true"]')).toBeNull();
    expect(
      screen.getByText(
        "Select a player to see and edit everything we know about them.",
      ),
    ).toBeTruthy();
  });

  it("renders normally for a param that is not an id at all", () => {
    // Not the same case as the stale id above, and it used to have a very
    // different outcome. `?player=p-gone` is a WELL-FORMED id for a row this
    // deployment does not have; `?player=not-an-id` does not parse as an id of
    // any table. The screen used to hand the raw string to `players.get`, whose
    // argument is `v.id("players")`, so Convex refused it before the handler
    // ran and `useQuery` threw — replacing the whole admin screen with the
    // app-level error boundary because somebody mangled a query string.
    //
    // `players.getByIdParam` takes a string and normalizes it server-side, so
    // an unparseable id is answered `null` and lands in the SAME placeholder
    // branch as a deleted one. Asserted as "the page is still here", because
    // the defect's signature was the page not being here.
    renderAt("/catalog/players?player=not-an-id");

    expect(lastArgs("players.getByIdParam")).toEqual({ id: "not-an-id" });
    expect(document.querySelector('[aria-current="true"]')).toBeNull();
    expect(
      screen.getByText(
        "Select a player to see and edit everything we know about them.",
      ),
    ).toBeTruthy();
    // The master list is untouched: this is a normal render, not a recovery.
    expect(listRow(/Mike Trout/)).toBeTruthy();
  });

  it("writes the param when a row is picked", () => {
    renderAt("/catalog/players");
    expect(url()).toBe("");

    fireEvent.click(listRow(/Ken Griffey Jr\./));

    expect(listRow(/Ken Griffey Jr\./).getAttribute("aria-current")).toBe("true");
    expect(url()).toBe("?player=p-griffey");
  });

  it("writes the param for a player it has just created", async () => {
    // The new row is selected by `onCreated`, so the URL has to follow it
    // there too — an operator who adds a player and then clicks into their
    // first team must be able to come back to them.
    const { container } = renderAt("/catalog/players");
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Mike Trout" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Create player Mike Trout" }),
    );

    await waitFor(() => expect(screen.getByText("Added Mike Trout.")).toBeTruthy());
    // `waitFor` on the URL too, not a bare assertion after the toast — this
    // one flaked in CI (PR #226) roughly one run in three under load, always
    // as `expected '' to be '?player=p-trout'`.
    //
    // The two values settle at DIFFERENT React priorities. The toast is
    // ordinary state set when the create mutation resolves; the URL comes from
    // `setSearchParams`, which React Router applies inside `startTransition`
    // (see the long note above `useSearchParams` in PlayerManagement.tsx —
    // this screen relies on that lag, it is not an accident). `waitFor` returns
    // the instant its own condition holds, so it can return on the commit that
    // painted the toast while the lower-priority location update is still
    // queued, and the next line reads the URL one render too early.
    //
    // The file's three OTHER `expect(url())` assertions follow a synchronous
    // `fireEvent`, whose `act()` drains pending work including the transition,
    // which is why only this one — the only one behind an `await` — ever
    // flaked. Nothing is lost here, only late: `setSearchParams` is called
    // unconditionally in `selectPlayer` with nothing to interrupt or unmount
    // it, so the write always lands. Same assertion, same final state, minus
    // the assumption that a transition commits in lockstep with unrelated
    // ordinary state.
    await waitFor(() => expect(url()).toBe("?player=p-trout"));
  });

  it("clears the filter once for the link, and never again", async () => {
    // Two halves of one rule. The link CLEARS what is in the box, because a
    // filter left over from the last visit can hide the row it just selected.
    // A click does NOT, because the param a click writes is the operator's own
    // selection.
    //
    // The second half is the one that actually bites. React Router commits
    // location updates in a transition, so the render in which a click's new
    // selection lands is a render where the URL still names the PREVIOUS
    // player — indistinguishable, to a screen that remembers only the last id
    // it followed, from a fresh link back to them. It follows the stale param,
    // clears the filters as any link does, and the operator watches the word
    // they just typed vanish under their own click.
    management = undefined;
    const { rerenderTree } = renderAt("/catalog/players?player=p-griffey");

    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "Dodgy" },
    });
    expect(screen.getByLabelText("Filter players")).toHaveProperty(
      "value",
      "Dodgy",
    );

    // The list arrives; the link is followed now, and takes the box with it.
    management = { players: [RICE, GRIFFEY, TROUT], totalCount: 3, truncated: false };
    rerenderTree();

    expect(screen.getByLabelText("Filter players")).toHaveProperty("value", "");
    expect(listRow(/Ken Griffey Jr\./).getAttribute("aria-current")).toBe("true");

    // One character stays client-side, so the row list here is the loaded page
    // filtered in the browser — no debounce to wait on.
    fireEvent.change(screen.getByLabelText("Filter players"), {
      target: { value: "r" },
    });
    fireEvent.click(listRow(/Mike Trout/));

    expect(url()).toBe("?player=p-trout");
    expect(screen.getByLabelText("Filter players")).toHaveProperty("value", "r");
    expect(listRow(/Mike Trout/).getAttribute("aria-current")).toBe("true");
  });
});

// ---------------------------------------------------------------------------
// NEO-254 — birth year
// ---------------------------------------------------------------------------

/**
 * Render the screen with Gwynn in the list and his detail panel open.
 *
 * The list has to hold him BEFORE the first render — `management` is read
 * during render, and setting it afterwards leaves the row that the click is
 * looking for un-drawn.
 */
function renderWithGwynn() {
  management = {
    players: [GWYNN, GRIFFEY, TROUT],
    totalCount: 3,
    truncated: false,
  };
  const utils = render(<PlayerManagement />);
  fireEvent.click(screen.getByRole("button", { name: /Tony Gwynn/ }));
  return utils;
}

describe("NEO-254: birth year", () => {
  it("sends the birth year the add form was given", async () => {
    // Without this field a SECOND person with an existing name cannot be
    // created through the UI at all: `createByAdmin` refuses an ambiguous name,
    // and the form's own near-match hierarchy pushes creation behind
    // "Create anyway". The field IS the mechanism, not decoration on it.
    const { container } = render(<PlayerManagement />);
    openAddForm(container);

    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });
    fireEvent.change(screen.getByLabelText("Birth year (optional)"), {
      target: { value: "1937" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create player Bob Allen" }));

    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Bob Allen",
        sportId: "sport-baseball",
        birthYear: 1937,
      }),
    );
  });

  it("'Create anyway' carries the birth year — the fork path", async () => {
    /*
     * The exact UI path that was broken. With an exact match on screen the
     * primary flips to "Open {name}" and creation demotes to "Create anyway";
     * that button has to send the year, because the year is the only thing
     * that makes `createByAdmin` fork rather than hand the existing row back.
     */
    nearMatches = [
      { _id: "p-existing", name: "Bob Allen", confidence: "exact" },
    ];
    mockCreateByAdmin.mockResolvedValue({ id: "p-new", created: true });
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });
    fireEvent.change(screen.getByLabelText("Birth year (optional)"), {
      target: { value: "1975" },
    });

    // The primary is the safe move; creation is the deliberate second control.
    // `nearMatches` is debounced, so the demotion lands a tick later.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open Bob Allen" })).toBeTruthy(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Create player Bob Allen anyway" }),
    );

    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Bob Allen",
        sportId: "sport-baseball",
        birthYear: 1975,
      }),
    );
    // "Added", not "already exists" — the operator really did get a new row.
    await waitFor(() => expect(screen.getByText("Added Bob Allen.")).toBeTruthy());
  });

  it("gives two exact same-name rows DIFFERENT Open labels", async () => {
    /*
     * The collision a fork creates. `players.nearMatches` no longer reads the
     * exact key with `.first()`, so both Bob Allens come back `exact`: one is
     * promoted to the primary, the other renders in the panel, and a label
     * built from the name alone made both `Open Bob Allen` — two controls with
     * one accessible name on the screen meant to tell those people apart.
     */
    nearMatches = [
      { _id: "p-old", name: "Bob Allen", confidence: "exact", birthYear: 1960 },
      { _id: "p-new", name: "Bob Allen", confidence: "exact", birthYear: 1975 },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open Bob Allen, b. 1960" }),
      ).toBeTruthy(),
    );
    // The panel appends its own "· same name" tag to an exact row's
    // accessible name (NEO-212: a warning only sighted operators receive is
    // not a warning). Uniqueness holds with or without it.
    // NEO-462 — BOTH men are rows, the primary's included, in server order.
    expect(
      screen.getByRole("button", { name: "Open Bob Allen, born 1960 · same name" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open Bob Allen, born 1975 · same name" }),
    ).toBeTruthy();
    // The ambiguous label is gone entirely — including from the promoted
    // primary, which would otherwise not say which man it opens.
    expect(screen.queryByRole("button", { name: "Open Bob Allen" })).toBeNull();

    const openNames = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "")
      .filter((n) => n.startsWith("Open Bob Allen"));
    expect(openNames).toHaveLength(3);
    expect(new Set(openNames).size).toBe(3);

    // And the E2E-targeted create control is untouched.
    expect(
      screen.getByRole("button", { name: "Create player Bob Allen anyway" }),
    ).toBeTruthy();
  });

  it("falls back to an ordinal when neither same-name row has a birth year", async () => {
    // "no birth year" twice is the same collision in different words.
    nearMatches = [
      { _id: "p-a", name: "Bob Allen", confidence: "exact" },
      { _id: "p-b", name: "Bob Allen", confidence: "exact" },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Open Bob Allen, no birth year (1 of 2)",
        }),
      ).toBeTruthy(),
    );
    // NEO-462 — the primary's own row is listed too; the tag keeps it apart.
    expect(
      screen.getByRole("button", {
        name: "Open Bob Allen, no birth year (1 of 2) · same name",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Open Bob Allen, no birth year (2 of 2) · same name",
      }),
    ).toBeTruthy();
  });

  it("NEO-462: a fact-less panel row keeps its label; a row with only teams speaks them", async () => {
    // The panel speaks a row's facts itself, so a row WITH facts gets the
    // bare `Open {name}` (no birth year said twice); a row with none keeps
    // the "no birth year" label so it never reads as a prefix of the primary.
    nearMatches = [
      { _id: "p-old", name: "Bob Allen", confidence: "exact", birthYear: 1960 },
      { _id: "p-bare", name: "Bob Allen", confidence: "exact" },
      {
        _id: "p-teams",
        name: "Bob Allen",
        confidence: "exact",
        career: {
          teams: [{ name: "Padres", spans: [{ fromYear: 1961 }] }],
          moreTeams: 0,
        },
      },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open Bob Allen, b. 1960" }),
      ).toBeTruthy(),
    );
    expect(
      screen.getByRole("button", {
        name: "Open Bob Allen, no birth year (2 of 3) · same name",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Open Bob Allen, Padres 1961 to present · same name",
      }),
    ).toBeTruthy();
  });

  it("leaves the single-match label exactly as it was", async () => {
    // Not timidity about churn: with nothing to distinguish it from, the bare
    // label is the correct one — and the E2E flows target it.
    nearMatches = [
      {
        _id: "p-griffey",
        name: "Ken Griffey Jr.",
        confidence: "exact",
        birthYear: 1969,
      },
    ];
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Ken Griffey Jr." },
    });

    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: "Open Ken Griffey Jr." }),
      ).toHaveLength(1),
    );
    // The primary's TEXT is the bare label too; the year is the panel row's
    // to show (NEO-462 keeps that row in the list, described).
    expect(
      screen.getByRole("button", { name: "Open Ken Griffey Jr." }).textContent,
    ).toBe("Open Ken Griffey Jr.");
    expect(
      screen.getByRole("button", {
        name: "Open Ken Griffey Jr., born 1969 · same name",
      }),
    ).toBeTruthy();
  });

  it("omits the key entirely when the field is left blank", async () => {
    // Most players are the only one of their name, and demanding a year for
    // them would be a tax on the common case.
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Daulton Varsho" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Create player Daulton Varsho" }),
    );

    await waitFor(() => expect(mockCreateByAdmin).toHaveBeenCalledTimes(1));
    expect(Object.keys(mockCreateByAdmin.mock.calls[0][0])).toEqual([
      "name",
      "sportId",
    ]);
  });

  it("does NOT say 'already exists' when the create goes through", async () => {
    // `created: true` is the server saying it minted a new row — which is
    // exactly what a differing birth year buys against an existing same-name
    // player. Reporting "already exists" there would tell the operator their
    // second Bob Allen was not created when it was.
    mockCreateByAdmin.mockResolvedValue({ id: "p-new", created: true });
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });
    fireEvent.change(screen.getByLabelText("Birth year (optional)"), {
      target: { value: "1937" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create player Bob Allen" }));

    await waitFor(() => expect(screen.getByText("Added Bob Allen.")).toBeTruthy());
    expect(screen.queryByText(/already exists/)).toBeNull();
  });

  it("shows the server's ambiguity refusal verbatim", async () => {
    // The message IS the instruction — how many rows share the name, and that
    // the operator has to pick one. Swallowing it into "Could not add that
    // player" would say nothing they can act on.
    mockCreateByAdmin.mockRejectedValue(
      new ConvexError(
        "2 players are already filed under Bob Allen. Pick the right one instead of adding another.",
      ),
    );
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create player Bob Allen" }));

    await waitFor(() =>
      expect(
        screen.getByText(
          "2 players are already filed under Bob Allen. Pick the right one instead of adding another.",
        ),
      ).toBeTruthy(),
    );
  });

  it("refuses to send a birth year outside the bounds", async () => {
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: "Bob Allen" },
    });
    fireEvent.change(screen.getByLabelText("Birth year (optional)"), {
      target: { value: "1700" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create player Bob Allen" }));

    await new Promise((r) => setTimeout(r, 0));
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(screen.getByText(/Use a whole year between 1850 and/)).toBeTruthy();
  });

  it("shows the birth year on the list row", () => {
    // NEO-235 stripped this row back to "which of the people with similar
    // names is this?". A birth year is the one thing on a player that answers
    // it, so it belongs by that edit's own rule.
    renderWithGwynn();
    expect(
      within(screen.getByRole("button", { name: /Tony Gwynn/ })).getByText("b. 1960"),
    ).toBeTruthy();
  });

  it("edits the birth year from the detail panel", async () => {
    renderWithGwynn();
    fireEvent.change(screen.getByLabelText("Birth year"), {
      target: { value: "1961" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-gwynn",
        birthYear: 1961,
      }),
    );
  });

  it("clears the birth year with null when the field is emptied", async () => {
    // "" and "unset" are different states, and a year nobody is sure of is
    // better absent than wrong — the wizard's candidate list acts on it.
    renderWithGwynn();
    fireEvent.change(screen.getByLabelText("Birth year"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-gwynn",
        birthYear: null,
      }),
    );
  });

  it("will not save an out-of-bounds birth year", async () => {
    renderWithGwynn();
    fireEvent.change(screen.getByLabelText("Birth year"), {
      target: { value: "20999" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await new Promise((r) => setTimeout(r, 0));
    expect(mockSavePlayerFields).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// NEO-677 — the stored birth date, read-only, and the year note
// ---------------------------------------------------------------------------

describe("NEO-677: birth date", () => {
  afterEach(() => {
    PLAYERS_BY_ID["p-gwynn"] = GWYNN;
  });

  function renderPlayer(extra: Record<string, unknown>) {
    const player = { ...GWYNN, ...extra };
    PLAYERS_BY_ID["p-gwynn"] = player;
    management = {
      players: [player, GRIFFEY, TROUT],
      totalCount: 3,
      truncated: false,
    };
    render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: /Tony Gwynn/ }));
  }

  it("shows nothing when the player has no birth date", () => {
    renderPlayer({});
    expect(screen.queryByText(/Birth date/)).toBeNull();
    expect(screen.queryByText(/doesn't match the birth date/)).toBeNull();
  });

  it("writes the date for people, with no note when the years agree", () => {
    renderPlayer({ birthYear: 1994, birthDate: "1994-05-04" });
    expect(screen.getByText("Birth date: May 4, 1994")).toBeTruthy();
    expect(screen.queryByText(/doesn't match the birth date/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("shows no note when the player has a date but no birth year", () => {
    renderPlayer({ birthYear: undefined, birthDate: "1994-05-04" });
    expect(screen.getByText("Birth date: May 4, 1994")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
  });

  it("notes a disagreement and keeps both values until Use is pressed", async () => {
    renderPlayer({ birthYear: 1960, birthDate: "1961-05-04" });
    expect(screen.getByText("Birth date: May 4, 1961")).toBeTruthy();
    // No live-region role: the note is the Use button's description, and it
    // is on screen from the first render, so there is nothing to announce.
    const note = screen.getByText("Birth year doesn't match the birth date (1961)");
    expect(note.getAttribute("role")).toBeNull();
    const use = screen.getByRole("button", { name: "Use 1961" });
    expect(use.getAttribute("aria-describedby")).toBe(note.id);
    expect(use.getAttribute("aria-label")).toBeNull();
    // The field still holds what is stored; nothing was cleared.
    expect(screen.getByLabelText("Birth year")).toHaveProperty("value", "1960");
    expect(mockSavePlayerFields).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Use 1961" }));
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-gwynn",
        birthYear: 1961,
      }),
    );
    // The note and its button leave once the year agrees, so focus is parked
    // on the stored birth date, which stays.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByText("Birth date: May 4, 1961")),
    );
  });

  it("holds Use with aria-disabled while it saves, focus kept on it", async () => {
    let release: (v?: unknown) => void = () => {};
    mockSavePlayerFields.mockReturnValueOnce(new Promise((r) => (release = r)));
    renderPlayer({ birthYear: 1960, birthDate: "1961-05-04" });
    const use = screen.getByRole("button", { name: "Use 1961" });
    use.focus();
    fireEvent.click(use);
    const saving = screen.getByRole("button", { name: "Saving…" });
    expect(saving).toBe(use);
    expect((saving as HTMLButtonElement).disabled).toBe(false);
    expect(saving.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(saving);
    fireEvent.click(saving);
    expect(mockSavePlayerFields).toHaveBeenCalledTimes(1);
    await act(async () => release());
  });

  it("says why when the save is refused, beside the note", async () => {
    mockSavePlayerFields.mockRejectedValueOnce(new Error("nope"));
    renderPlayer({ birthYear: 1960, birthDate: "1961-05-04" });
    fireEvent.click(screen.getByRole("button", { name: "Use 1961" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use 1961" })).toBeTruthy();
    // Focus goes to the line that says why.
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
});

// ---------------------------------------------------------------------------
// NEO-677 — MLB suggestions: the toggle, the row glyph, the list, the block
// ---------------------------------------------------------------------------

describe("NEO-677: MLB suggestions", () => {
  const NAME_ROW = {
    _id: "s-name",
    kind: "playerName",
    targetId: "p-gwynn",
    targetName: "Tony Gwynn",
    season: 2026,
    mlbName: "Anthony Gwynn",
  };

  function renderScreen(entry = "/catalog/players") {
    const tree = () => (
      <MemoryRouter initialEntries={[entry]}>
        <PlayerManagement />
        <LocationProbe />
      </MemoryRouter>
    );
    return renderBare(tree());
  }

  it("keeps review mode in the URL beside ?player=, so refresh and a pasted link keep it", () => {
    mlbTargets = pendingTargetsOf(1);
    mlbList = { rows: [NAME_ROW], capped: false };
    mlbForTarget = { "p-gwynn": [NAME_ROW] };
    const { unmount } = renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Needs review (1)" }));
    expect(screen.getByTestId("search").textContent).toBe("?review=1");
    // Opening a pending player keeps it.
    fireEvent.click(screen.getByRole("button", { name: "Tony Gwynn" }));
    expect(screen.getByTestId("search").textContent).toBe("?player=p-gwynn&review=1");
    unmount();

    // A refresh (a fresh mount on the same URL) lands in review mode on that player.
    renderScreen("/catalog/players?player=p-gwynn&review=1");
    expect(screen.getByRole("button", { name: "Needs review (1)" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("heading", { name: "Tony Gwynn" })).toBeTruthy();
    // Leaving review keeps the player.
    fireEvent.click(screen.getByRole("button", { name: "Needs review (1)" }));
    expect(screen.getByTestId("search").textContent).toBe("?player=p-gwynn");
  });

  it("puts the birth-year note under MLB's birth-date question, about our stored date", async () => {
    const player = { ...GWYNN, birthYear: 1960, birthDate: "1961-05-04" };
    PLAYERS_BY_ID["p-gwynn"] = player;
    management = { players: [player, GRIFFEY, TROUT], totalCount: 3, truncated: false };
    mlbTargets = pendingTargetsOf(1);
    mlbForTarget = {
      "p-gwynn": [
        { _id: "s-born", kind: "playerBirthDate", targetId: "p-gwynn", targetName: "Tony Gwynn", season: 2026, mlbBirthDate: "1960-05-04" },
      ],
    };
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: /Tony Gwynn/ }));
    const group = screen.getByRole("group", { name: "MLB suggestion: birth date" });
    expect(group.textContent).toContain("Birth date: ours May 4, 1961, MLB May 4, 1960");
    const note = screen.getByText("Our birth year doesn't match our stored birth date (1961)");
    expect(group.contains(note)).toBe(false);
    expect(group.nextElementSibling?.contains(note)).toBe(true);
    // The old in-row wording is gone while the question is open; the stored date stays.
    expect(screen.queryByText("Birth year doesn't match the birth date (1961)")).toBeNull();
    expect(screen.getByText("Birth date: May 4, 1961")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use 1961" }));
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({ id: "p-gwynn", birthYear: 1961 }),
    );
    PLAYERS_BY_ID["p-gwynn"] = GWYNN;
  });

  it("keeps the note in the birth-date row when MLB has no birth-date question open", () => {
    const player = { ...GWYNN, birthYear: 1960, birthDate: "1961-05-04" };
    PLAYERS_BY_ID["p-gwynn"] = player;
    management = { players: [player, GRIFFEY, TROUT], totalCount: 3, truncated: false };
    mlbForTarget = {};
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: /Tony Gwynn/ }));
    expect(screen.getByText("Birth year doesn't match the birth date (1961)")).toBeTruthy();
    expect(screen.getByText("Birth date: May 4, 1961").className).toContain("text-sm");
    PLAYERS_BY_ID["p-gwynn"] = GWYNN;
  });

  it("keeps the toggle's slot but shows no button while nothing is pending", () => {
    render(<PlayerManagement />);
    expect(screen.queryByRole("button", { name: /^Needs review/ })).toBeNull();
    // The list is the ordinary one, and the review list is not even asked for.
    expect(screen.getByRole("button", { name: /Ken Griffey Jr\./ })).toBeTruthy();
    expect(lastArgs("mlbSyncSuggestions.listPending")).toBeUndefined();
  });

  it("Needs review (N) swaps the list for the pending players, all sports", () => {
    mlbTargets = pendingTargetsOf(2);
    mlbList = {
      rows: [
        NAME_ROW,
        { ...NAME_ROW, _id: "s-2", kind: "playerBirthDate", mlbBirthDate: "1960-05-04" },
        { ...NAME_ROW, _id: "s-3", targetId: "p-rice", targetName: "Jerry Rice" },
      ],
      capped: false,
    };
    render(<PlayerManagement />);
    const toggle = screen.getByRole("button", { name: "Needs review (2)" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(lastArgs("mlbSyncSuggestions.listPending")).toEqual({ screen: "players" });
    // One row per player, however many suggestions; the master rows are gone.
    expect(screen.getByRole("button", { name: "Tony Gwynn" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Jerry Rice" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ken Griffey Jr\./ })).toBeNull();
    expect(screen.getByText("Name, Birth date")).toBeTruthy();
    expect(screen.getByText("2 to review")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: /Ken Griffey Jr\./ })).toBeTruthy();
  });

  it("hands the Sport filter to the review list, keeping the toggle's count across sports (NEO-907)", () => {
    mlbTargets = pendingTargetsOf(2);
    mlbList = {
      rows: [
        { ...NAME_ROW, targetSportIds: ["sport-football"] },
        { ...NAME_ROW, _id: "s-3", targetId: "p-rice", targetName: "Jerry Rice", targetSportIds: ["sport-football"] },
      ],
      capped: false,
    };
    render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Needs review (2)" }));
    expect(lastArgs("mlbSyncSuggestions.listPending")).toEqual({ screen: "players" });

    const sport = screen.getByLabelText("Sport");
    fireEvent.change(sport, { target: { value: "sport-football" } });
    expect(lastArgs("mlbSyncSuggestions.listPending")).toEqual({
      screen: "players",
      sportId: "sport-football",
    });
    // The toggle still counts every sport, and the sport select keeps focus's place.
    expect(screen.getByRole("button", { name: "Needs review (2)" })).toBeTruthy();
    expect(screen.getByLabelText("Sport")).toBe(sport);

    fireEvent.change(sport, { target: { value: "all" } });
    expect(lastArgs("mlbSyncSuggestions.listPending")).toEqual({ screen: "players" });
  });

  it("says nothing matches the filter when the chosen sport has no questions (NEO-907)", () => {
    mlbTargets = pendingTargetsOf(2);
    mlbList = { rows: [], capped: false };
    render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Needs review (2)" }));
    expect(screen.getByText("Nothing to review.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Sport"), { target: { value: "sport-football" } });
    expect(screen.getByText("Nothing here matches that filter.")).toBeTruthy();
  });

  it("opens a pending player's panel from the review list, block on top", () => {
    mlbTargets = pendingTargetsOf(1);
    mlbList = { rows: [NAME_ROW], capped: false };
    mlbForTarget = { "p-gwynn": [NAME_ROW] };
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Needs review (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Tony Gwynn" }));
    expect(screen.getByTestId("search").textContent).toBe("?player=p-gwynn&review=1");
    const group = screen.getByRole("group", { name: "MLB suggestion: name" });
    expect(group.textContent).toContain("Name: ours Tony Gwynn, MLB Anthony Gwynn");
    // The block follows the panel's heading (which takes focus, so Tab lands
    // in the block next) and sits above the panel's own fields.
    const heading = screen.getByRole("heading", { name: "Tony Gwynn" });
    expect(
      heading.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      group.compareDocumentPosition(screen.getByLabelText("Player name")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("turns itself off when the last suggestion is settled", () => {
    mlbTargets = pendingTargetsOf(1);
    mlbList = { rows: [NAME_ROW], capped: false };
    const { rerender } = renderBare(<PlayerManagement />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByRole("button", { name: "Needs review (1)" }));
    mlbTargets = pendingTargetsOf(0);
    rerender(<PlayerManagement />);
    expect(screen.queryByRole("button", { name: /^Needs review/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Ken Griffey Jr\./ })).toBeTruthy();
  });

  it("names the source that is asking: nflverse, MLB, or both (NEO-771)", () => {
    mlbTargets = {
      targetIds: ["p-rice", "p-griffey"],
      targetSources: [
        { targetId: "p-rice", syncSource: "nflverse" },
        { targetId: "p-griffey" },
        { targetId: "p-griffey", syncSource: "nflverse" },
        { targetId: "p-griffey", syncSource: "cfbd" },
      ],
      capped: false,
    };
    render(<PlayerManagement />);
    const noteOf = (name: RegExp) => {
      const row = screen.getByRole("button", { name });
      const glyph = [...row.querySelectorAll("span[aria-hidden='true']")].find(
        (el) => el.textContent === "●",
      ) as HTMLElement;
      const note = document.getElementById(row.getAttribute("aria-describedby") as string);
      return { title: glyph.getAttribute("title"), note: note?.textContent };
    };
    expect(noteOf(/Jerry Rice/)).toEqual({
      title: "nflverse has a suggestion",
      note: "nflverse has a suggestion.",
    });
    expect(noteOf(/Ken Griffey Jr\./)).toEqual({
      title: "MLB, CFBD and nflverse have a suggestion",
      note: "MLB, CFBD and nflverse have a suggestion.",
    });
  });

  it("names CFBD for a cfbd-only row (NEO-772)", () => {
    mlbTargets = {
      targetIds: ["p-rice"],
      targetSources: [{ targetId: "p-rice", syncSource: "cfbd" }],
      capped: false,
    };
    render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Jerry Rice/ });
    const note = document.getElementById(row.getAttribute("aria-describedby") as string);
    expect(note?.textContent).toBe("CFBD has a suggestion.");
  });

  it("marks a row that has a suggestion without changing its name", () => {
    mlbTargets = { targetIds: ["p-griffey"], capped: false };
    render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    expect(row.textContent).toContain("●");
    // The glyph is aria-hidden and its sentence lives OUTSIDE the button, as
    // the description, so the name specs find the row by does not move.
    expect(
      screen.getByRole("button", { name: "Ken Griffey Jr. Baseball Mariners" }),
    ).toBe(row);
    const noteId = row.getAttribute("aria-describedby");
    expect(noteId).toBeTruthy();
    const note = document.getElementById(noteId as string) as HTMLElement;
    expect(note.textContent).toBe("MLB has a suggestion.");
    expect(row.contains(note)).toBe(false);
    // A row with none has no description at all.
    expect(
      screen.getByRole("button", { name: /Jerry Rice/ }).getAttribute("aria-describedby"),
    ).toBeNull();
  });

  it("approving an identity follows ?player to the player it names", async () => {
    mlbForTarget = {
      "p-gwynn": [
        {
          _id: "s-id",
          kind: "playerIdentity",
          targetId: "p-gwynn",
          targetName: "Tony Gwynn",
          season: 2026,
          mlbName: "Tony Gwynn Jr.",
          otherPlayers: [{ _id: "p-griffey", name: "Ken Griffey Jr." }],
        },
      ],
    };
    mockMlbApprove.mockResolvedValue({ status: "approved", playerId: "p-griffey" });
    renderAt("/catalog/players?player=p-gwynn");
    fireEvent.click(await screen.findByRole("radio", { name: "Ken Griffey Jr." }));
    fireEvent.click(screen.getByRole("button", { name: "Link Tony Gwynn Jr." }));
    await waitFor(() =>
      expect(screen.getByTestId("search").textContent).toBe("?player=p-griffey"),
    );
    expect(mockMlbApprove).toHaveBeenCalledWith({
      suggestionId: "s-id",
      choice: "p-griffey",
    });
    // The panel remounts on the other player, so the result is said at the head
    // of the panel it lands on rather than lost with the block.
    const notice = await screen.findByText("Linked Tony Gwynn Jr..");
    expect(notice.getAttribute("role")).toBe("status");
  });

  it("parks focus on the Sport select when the toggle goes away under focus", () => {
    mlbTargets = pendingTargetsOf(1);
    mlbList = { rows: [NAME_ROW], capped: false };
    const { rerender } = renderBare(<PlayerManagement />, { wrapper: MemoryRouter });
    const toggle = screen.getByRole("button", { name: "Needs review (1)" });
    fireEvent.click(toggle);
    act(() => toggle.focus());
    mlbTargets = pendingTargetsOf(0);
    rerender(<PlayerManagement />);
    expect(screen.queryByRole("button", { name: /^Needs review/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText("Sport"));
  });

  it("leaves the counter sentences alone when the toggle is off", () => {
    mlbTargets = pendingTargetsOf(2);
    render(<PlayerManagement />);
    expect(screen.getByText("3 players")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// NEO-313 — the multi-sport athlete: the Sports field and the Cards list
// ---------------------------------------------------------------------------

/** Bo Jackson: home sport Baseball, with Football as an added sport. */
const BO_JACKSON = {
  _id: "p-bo",
  _creationTime: 6,
  name: "Bo Jackson",
  nameNormalized: "bo jackson",
  sportId: "sport-baseball",
  alsoSportIds: ["sport-football"],
  lastUpdated: 1,
};

/** Render the screen with Bo in the list and his detail panel open. */
function renderWithBo() {
  management = {
    players: [BO_JACKSON, GRIFFEY, TROUT],
    totalCount: 3,
    truncated: false,
  };
  PLAYERS_BY_ID["p-bo"] = BO_JACKSON;
  const utils = render(<PlayerManagement />);
  fireEvent.click(screen.getByRole("button", { name: /Bo Jackson/ }));
  return utils;
}

describe("NEO-313: the Sports field", () => {
  it("adding a sport calls setAdditionalSports with home + new", async () => {
    render(<PlayerManagement />);
    selectGriffey();

    fireEvent.click(screen.getByRole("button", { name: "Add sport" }));
    fireEvent.click(screen.getByRole("button", { name: "Add sport Football" }));

    await waitFor(() => {
      expect(mockSetAdditionalSports).toHaveBeenCalledWith({
        playerId: "p-griffey",
        sportIds: ["sport-football"],
      });
    });
  });

  it("removing a held sport calls setAdditionalSports with it dropped", async () => {
    renderWithBo();

    fireEvent.click(screen.getByRole("button", { name: "Remove sport Football" }));

    await waitFor(() => {
      expect(mockSetAdditionalSports).toHaveBeenCalledWith({
        playerId: "p-bo",
        sportIds: [],
      });
    });
  });

  it("renders the SPORT_HAS_CARDS refusal's message verbatim", async () => {
    mockSetAdditionalSports.mockRejectedValue(
      new ConvexError({
        code: "SPORT_HAS_CARDS",
        sportId: "sport-football",
        count: 2,
      }),
    );
    renderWithBo();

    fireEvent.click(screen.getByRole("button", { name: "Remove sport Football" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "2 cards in Football sets still link to Bo Jackson. Unlink those first; they're listed under Cards.",
      );
    });
  });

  it("renders the SPORT_HAS_CARDS refusal for one card in the singular", async () => {
    mockSetAdditionalSports.mockRejectedValue(
      new ConvexError({
        code: "SPORT_HAS_CARDS",
        sportId: "sport-football",
        count: 1,
      }),
    );
    renderWithBo();

    fireEvent.click(screen.getByRole("button", { name: "Remove sport Football" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "1 card in Football sets still link to Bo Jackson. Unlink those first; they're listed under Cards.",
      );
    });
  });

  it("renders the SPORT_HAS_STINTS refusal's message verbatim", async () => {
    mockSetAdditionalSports.mockRejectedValue(
      new ConvexError({
        code: "SPORT_HAS_STINTS",
        sportId: "sport-football",
        count: 1,
      }),
    );
    renderWithBo();

    fireEvent.click(screen.getByRole("button", { name: "Remove sport Football" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe(
        "1 career stint is at a Football team. Remove it first; it's under Career history.",
      );
    });
  });
});

describe("NEO-313: the Cards list", () => {
  it("tags a card only when its sport is neither the home sport nor an added one", () => {
    cardsForPlayerById["p-bo"] = [
      {
        cardId: "c1",
        cardName: "1990 Score",
        cardNumber: "5",
        setLabel: "1990 Score Baseball",
        sportId: "sport-baseball",
        sportValue: "Baseball",
      },
      {
        cardId: "c2",
        cardName: "1990 Score Football",
        cardNumber: "12",
        setLabel: "1990 Score Football",
        sportId: "sport-football",
        sportValue: "Football",
      },
      {
        cardId: "c3",
        cardName: "Guest hockey card",
        cardNumber: "1",
        setLabel: "Upper Deck Hockey",
        sportId: "sport-hockey",
        sportValue: "Hockey",
      },
    ];
    renderWithBo();

    const list = screen.getByRole("list", { name: "Cards for Bo Jackson" });
    // Home sport (Baseball) and an added sport (Football) are never tagged —
    // both are ordinary membership, not a guest appearance.
    expect(within(list).queryByText("Baseball")).toBeNull();
    expect(within(list).queryByText("Football")).toBeNull();
    // A sport that is neither IS a guest appearance and gets the tag.
    expect(within(list).getByText("Hockey")).toBeTruthy();
  });

  // NEO-656: axe's scrollable-region-focusable. happy-dom has no layout, so the
  // box's heights are stubbed: a list that overflows takes a tab stop, one that
  // fits does not.
  it.each([
    { scrollHeight: 600, clientHeight: 288, tabStop: true },
    { scrollHeight: 120, clientHeight: 120, tabStop: false },
  ])(
    "the Cards box is a tab stop only when it scrolls ($scrollHeight over $clientHeight)",
    ({ scrollHeight, clientHeight, tabStop }) => {
      const sh = vi
        .spyOn(HTMLElement.prototype, "scrollHeight", "get")
        .mockReturnValue(scrollHeight);
      const ch = vi
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockReturnValue(clientHeight);
      try {
        cardsForPlayerById["p-bo"] = [
          {
            cardId: "c1",
            cardName: "1990 Score",
            cardNumber: "5",
            setLabel: "1990 Score Baseball",
            sportId: "sport-baseball",
            sportValue: "Baseball",
          },
        ];
        renderWithBo();
        const box = screen.getByRole("group", { name: "Cards" });
        expect(within(box).getByRole("list", { name: "Cards for Bo Jackson" })).toBeTruthy();
        expect(box.getAttribute("tabindex")).toBe(tabStop ? "0" : null);
      } finally {
        sh.mockRestore();
        ch.mockRestore();
      }
    },
  );

  it("shows the 'Also: {sport}' chip in the master list for a multi-sport player", () => {
    renderWithBo();

    const row = screen.getByRole("button", { name: /Bo Jackson/ });
    expect(within(row).getByText("Also: Football")).toBeTruthy();
  });

  it("shows no 'Also:' chip for a single-sport player", () => {
    render(<PlayerManagement />);
    const row = screen.getByRole("button", { name: /Ken Griffey Jr\./ });
    expect(within(row).queryByText(/^Also:/)).toBeNull();
  });
});

describe("playerCounterSentence (NEO-330)", () => {
  it("is a bare count of players with nothing typed", () => {
    expect(playerCounterSentence({ typed: "", matched: 2000, capped: false })).toBe(
      "2,000 players",
    );
    expect(playerCounterSentence({ typed: "", matched: 1, capped: false })).toBe(
      "1 player",
    );
  });

  it("counts matches once anything is typed", () => {
    expect(playerCounterSentence({ typed: "g", matched: 12, capped: false })).toBe(
      "12 matches",
    );
    expect(playerCounterSentence({ typed: "gr", matched: 1, capped: false })).toBe(
      "1 match",
    );
    expect(playerCounterSentence({ typed: "gr", matched: 0, capped: false })).toBe(
      "0 matches",
    );
  });

  it("says the search's limit with a plus when capped", () => {
    expect(playerCounterSentence({ typed: "gr", matched: 10, capped: true })).toBe(
      "10+ matches",
    );
  });

  it("never carries an 'of N' or a truncation note", () => {
    for (const sample of [
      playerCounterSentence({ typed: "", matched: 3, capped: false }),
      playerCounterSentence({ typed: "g", matched: 3, capped: false }),
      playerCounterSentence({ typed: "gr", matched: 10, capped: true }),
    ]) {
      expect(sample).not.toMatch(/of /);
      expect(sample).not.toMatch(/truncated|type to search|keep typing/);
    }
  });
});

describe("NEO-463: a one-word name that is a piece of a fuller one", () => {
  const GRIFFEY_FRAGMENT = {
    isFragment: true,
    matches: [{ _id: "p-griffey", name: "Ken Griffey Jr." }],
  };
  const QUESTION =
    "Just Griffey? We've got Ken Griffey Jr. Pick one, or add Griffey as a one-name player.";

  /** Type the name and wait until the debounced check has been asked about it. */
  async function typeChecked(container: HTMLElement, name: string) {
    openAddForm(container);
    fireEvent.change(screen.getByLabelText("New player name"), {
      target: { value: name },
    });
    await waitFor(() =>
      expect(lastArgs("players.nameFragmentCheck")).toEqual({
        name,
        sportId: "sport-baseball",
      }),
    );
  }

  it("stops Create on a fragment, shows the question focused, and writes nothing", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");

    fireEvent.click(screen.getByRole("button", { name: "Create player Griffey" }));

    const panel = screen.getByRole("group", { name: QUESTION });
    expect(document.activeElement).toBe(panel);
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
  });

  it("creates as usual when the check says the name is not a fragment", async () => {
    fragmentCheck = { isFragment: false, matches: [] };
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Ichiro");

    fireEvent.click(screen.getByRole("button", { name: "Create player Ichiro" }));

    expect(screen.queryByRole("group", { name: /^Just Ichiro\?/ })).toBeNull();
    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Ichiro",
        sportId: "sport-baseball",
      }),
    );
  });

  it("a choice opens the existing fuller-named player", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    fireEvent.click(screen.getByRole("button", { name: "Create player Griffey" }));

    fireEvent.click(screen.getByRole("button", { name: "Open Ken Griffey Jr." }));

    expect(mockCreateByAdmin).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("heading", { level: 3, name: "Ken Griffey Jr." }),
    ).toBeTruthy();
  });

  it("'Add as a one-name player' creates with oneNamePlayer: true", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    fireEvent.click(screen.getByRole("button", { name: "Create player Griffey" }));

    fireEvent.click(screen.getByRole("button", { name: "Add as a one-name player" }));

    await waitFor(() =>
      expect(mockCreateByAdmin).toHaveBeenCalledWith({
        name: "Griffey",
        sportId: "sport-baseball",
        oneNamePlayer: true,
      }),
    );
  });

  it("opens the question from the server's refusal when the check had not answered", async () => {
    mockCreateByAdmin.mockRejectedValue(
      new ConvexError({
        code: "PLAYER_NAME_FRAGMENT",
        message: "Griffey is part of a player NeonBinder already has.",
        matches: [{ _id: "p-griffey", name: "Ken Griffey Jr." }],
      }),
    );
    const { container } = render(<PlayerManagement />);
    openAddForm(container);
    pressCreate("Griffey");

    expect(await screen.findByRole("group", { name: QUESTION })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never lists a fuller name twice: Possible matches drops what the question owns", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    nearMatches = [{ _id: "p-griffey", name: "Ken Griffey Jr.", confidence: "close" }];
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    fireEvent.click(screen.getByRole("button", { name: "Create player Griffey" }));

    expect(
      screen.getAllByRole("button", { name: "Open Ken Griffey Jr." }),
    ).toHaveLength(1);
  });

  it("Escape shuts the question and returns focus to Create", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    const create = screen.getByRole("button", { name: "Create player Griffey" });
    fireEvent.click(create);

    fireEvent.keyDown(screen.getByRole("group", { name: QUESTION }), { key: "Escape" });

    expect(screen.queryByRole("group", { name: QUESTION })).toBeNull();
    expect(document.activeElement).toBe(create);
  });

  it("a repeat Create with the question already up moves focus back to it", async () => {
    fragmentCheck = GRIFFEY_FRAGMENT;
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    const create = screen.getByRole("button", { name: "Create player Griffey" });
    fireEvent.click(create);
    const panel = screen.getByRole("group", { name: QUESTION });

    // The operator tabs away and presses Create again: the panel is already
    // mounted, so its own autoFocus cannot answer the press.
    act(() => create.focus());
    expect(document.activeElement).toBe(create);
    fireEvent.click(create);

    expect(document.activeElement).toBe(panel);
    expect(screen.getAllByRole("group", { name: QUESTION })).toHaveLength(1);
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
  });

  it("a truncated read asks for the whole name, lists no choices, and keeps the one-name button", async () => {
    fragmentCheck = { isFragment: true, truncated: true, matches: [] };
    const { container } = render(<PlayerManagement />);
    await typeChecked(container, "Griffey");
    fireEvent.click(screen.getByRole("button", { name: "Create player Griffey" }));

    expect(
      screen.getByRole("group", {
        name: "Just Griffey? That's part of a fuller name we've got. Type the whole name to find them, or add Griffey as a one-name player.",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Fuller names for Griffey" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add as a one-name player" })).toBeTruthy();
    expect(mockCreateByAdmin).not.toHaveBeenCalled();
  });
});

/**
 * NEO-726 — after a merge the `Merged into {b} (b. {year}).` line owns focus. The kept
 * player's panel mounts in the same commit and its heading takes focus on
 * mount; StrictMode (dev) re-runs that heading effect after the screen's
 * notice focus, so the outcome used to depend on effect order. Rendered under
 * StrictMode on purpose.
 */
describe("NEO-726: the merged notice keeps focus", () => {
  it("focuses the notice, not the kept player's heading, under StrictMode", async () => {
    renderBare(<PlayerManagement />, {
      wrapper: ({ children }) => (
        <StrictMode>
          <MemoryRouter>{children}</MemoryRouter>
        </StrictMode>
      ),
    });
    fireEvent.click(screen.getByRole("button", { name: /Ken Griffey Jr\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Merge into…" }));
    fireEvent.click(screen.getByRole("button", { name: "Finish stub merge" }));

    const notice = await screen.findByText("Merged into Mike Trout (b. 1991).");
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(screen.getByRole("heading", { level: 3, name: "Mike Trout" })).toBeTruthy();
    expect(document.activeElement).toBe(notice);
  });
});

// ---------------------------------------------------------------------------
// NEO-792 — Country, League and Career years in the player panel
// ---------------------------------------------------------------------------

describe("NEO-792: country, league and career years", () => {
  const NAVRATILOVA = {
    _id: "p-nav",
    _creationTime: 7,
    name: "Martina Navratilova",
    nameNormalized: "martina navratilova",
    sportId: "sport-tennis",
    lastUpdated: 1,
  };

  function openPlayer(player: Record<string, unknown>, teamless: boolean) {
    sportsAnswer = teamless ? [...SPORTS, TENNIS] : SPORTS;
    PLAYERS_BY_ID[player._id as string] = player;
    management = { players: [player], totalCount: 1, truncated: false } as never;
    render(<PlayerManagement />);
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(player.name as string) }),
    );
  }
  const save = () => fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

  afterEach(() => {
    delete PLAYERS_BY_ID["p-nav"];
  });

  it("shows Country for every player but League and Career years only for a teamless sport", () => {
    openPlayer(TROUT, false);
    expect(screen.getByLabelText("Country")).toBeTruthy();
    expect(screen.queryByLabelText("League")).toBeNull();
    expect(screen.queryByLabelText("Career from year")).toBeNull();
    expect(screen.queryByRole("group", { name: "Career years" })).toBeNull();
    // No league read is made for a panel that does not show the field.
    expect(lastArgs("leagues.list")).toBeUndefined();
    cleanup();

    openPlayer(NAVRATILOVA, true);
    expect(screen.getByLabelText("Country")).toBeTruthy();
    expect(screen.getByLabelText("League")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Career years" })).toBeTruthy();
    expect(screen.getByLabelText("Career from year")).toBeTruthy();
    expect(screen.getByLabelText("Career to year")).toBeTruthy();
    // The league choices are the home sport's own.
    expect(lastArgs("leagues.list")).toEqual({ sportId: "sport-tennis" });
    const options = within(screen.getByLabelText("League"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["— none —", "ATP Tour (ATP)", "WTA Tour"]);
  });

  it("shows League and Career years on a team sport once the row holds a value", () => {
    openPlayer({ ...TROUT, leagueId: "lg-mlb" }, false);
    expect(screen.getByLabelText("League")).toHaveProperty("value", "lg-mlb");
    expect(screen.queryByLabelText("Career from year")).toBeNull();
    cleanup();

    openPlayer({ ...TROUT, careerYears: { from: 2011 } }, false);
    expect(screen.queryByLabelText("League")).toBeNull();
    expect(screen.getByLabelText("Career from year")).toHaveProperty("value", "2011");
    expect(screen.getByLabelText("Career to year")).toHaveProperty("value", "");
  });

  it("saves Country, League and Career years with the right arguments", async () => {
    openPlayer(NAVRATILOVA, true);
    fireEvent.change(screen.getByLabelText("Country"), {
      target: { value: "  Czechoslovakia " },
    });
    fireEvent.change(screen.getByLabelText("League"), { target: { value: "lg-wta" } });
    fireEvent.change(screen.getByLabelText("Career from year"), {
      target: { value: "1973" },
    });
    fireEvent.change(screen.getByLabelText("Career to year"), {
      target: { value: "2006" },
    });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-nav",
        country: "Czechoslovakia",
        leagueId: "lg-wta",
        careerYears: { from: 1973, to: 2006 },
      }),
    );
  });

  it("sends only a from year when To is left blank (still active)", async () => {
    openPlayer(NAVRATILOVA, true);
    fireEvent.change(screen.getByLabelText("Career from year"), {
      target: { value: "2015" },
    });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-nav",
        careerYears: { from: 2015 },
      }),
    );
  });

  it("sends null for each field that is cleared", async () => {
    openPlayer(
      {
        ...NAVRATILOVA,
        country: "Czechoslovakia",
        leagueId: "lg-wta",
        careerYears: { from: 1973, to: 2006 },
      },
      true,
    );
    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("League"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Career from year"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Career to year"), { target: { value: "" } });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-nav",
        country: null,
        leagueId: null,
        careerYears: null,
      }),
    );
  });

  it("sends only the field that changed", async () => {
    openPlayer({ ...NAVRATILOVA, country: "Czechoslovakia", careerYears: { from: 1973 } }, true);
    fireEvent.change(screen.getByLabelText("Career to year"), { target: { value: "2006" } });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-nav",
        careerYears: { from: 1973, to: 2006 },
      }),
    );
  });

  it("refuses a to year before the from year, and a year out of bounds, before anything is sent", async () => {
    openPlayer(NAVRATILOVA, true);
    fireEvent.change(screen.getByLabelText("Career from year"), { target: { value: "2000" } });
    fireEvent.change(screen.getByLabelText("Career to year"), { target: { value: "1990" } });
    expect(screen.getByText("The to year can't be before the from year.")).toBeTruthy();
    save();
    fireEvent.change(screen.getByLabelText("Career to year"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Career from year"), { target: { value: "20999" } });
    save();
    await new Promise((r) => setTimeout(r, 0));
    expect(mockSavePlayerFields).not.toHaveBeenCalled();
  });

  it("marks a bad career year invalid through the field's error, with one live region", () => {
    openPlayer(NAVRATILOVA, true);
    const from = screen.getByLabelText("Career from year");
    const to = screen.getByLabelText("Career to year");
    expect(from.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("");

    fireEvent.change(from, { target: { value: "2000" } });
    fireEvent.change(to, { target: { value: "1990" } });
    expect(to.getAttribute("aria-invalid")).toBe("true");
    expect(from.getAttribute("aria-invalid")).toBeNull();
    const message = screen.getByText("The to year can't be before the from year.");
    expect(message.className).toContain("text-notice-danger-ink");
    expect(to.getAttribute("aria-describedby")).toBe(message.id);
    expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("Career years need a fix.");

    fireEvent.change(to, { target: { value: "" } });
    expect(to.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("");
  });

  it("reads Loading… for a stored league the list has not brought yet, and locks League while saving", async () => {
    let release: () => void = () => {};
    mockSavePlayerFields.mockImplementationOnce(
      () => new Promise<null>((resolve) => { release = () => resolve(null); }),
    );
    openPlayer({ ...NAVRATILOVA, leagueId: "lg-not-loaded" }, true);
    const select = screen.getByLabelText("League") as HTMLSelectElement;
    expect(within(select).getByRole("option", { name: "Loading…" })).toBeTruthy();
    expect(select.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText("Country"), { target: { value: "USA" } });
    save();
    await waitFor(() => expect(select.disabled).toBe(true));
    release();
    await waitFor(() => expect(select.disabled).toBe(false));
  });
});

// ---------------------------------------------------------------------------
// NEO-856 — Short caption name in the player panel
// ---------------------------------------------------------------------------

describe("NEO-856: short caption name", () => {
  const field = () => screen.getByLabelText("Short caption name") as HTMLInputElement;
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));

  it("is a text field beside Country, empty for a player with none, and not on the add form", () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(field().value).toBe("");
    // Beside Country, in the same row of fields.
    expect(field().closest("div.grid")).toBe(screen.getByLabelText("Country").closest("div.grid"));
    cleanup();

    render(<PlayerManagement />);
    fireEvent.click(screen.getByRole("button", { name: "Add player" }));
    expect(screen.queryByLabelText("Short caption name")).toBeNull();
  });

  it("shows the stored value", () => {
    PLAYERS_BY_ID["p-griffey"] = { ...GRIFFEY, shortCaptionName: "KGJ" };
    render(<PlayerManagement />);
    selectGriffey();
    expect(field().value).toBe("KGJ");
  });

  it("sends only it when only it changed, trimmed, a run of spaces as one", async () => {
    render(<PlayerManagement />);
    selectGriffey();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(field(), { target: { value: "  KG   Jr " } });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({ id: "p-griffey", shortCaptionName: "KG Jr" }),
    );
  });

  it("sends null when it is cleared", async () => {
    PLAYERS_BY_ID["p-griffey"] = { ...GRIFFEY, shortCaptionName: "KGJ" };
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.change(field(), { target: { value: "" } });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({ id: "p-griffey", shortCaptionName: null }),
    );
  });

  it("is not sent when another field changed", async () => {
    PLAYERS_BY_ID["p-griffey"] = { ...GRIFFEY, shortCaptionName: "KGJ" };
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.click(screen.getByRole("checkbox", { name: "Hall of Fame" }));
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({ id: "p-griffey", isHallOfFame: false }),
    );
  });

  it("is sent in the same save as a rename", async () => {
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.change(screen.getByLabelText("Player name"), { target: { value: "Ken Griffey" } });
    fireEvent.change(field(), { target: { value: "KG" } });
    save();
    await waitFor(() =>
      expect(mockSavePlayerFields).toHaveBeenCalledWith({
        id: "p-griffey",
        name: "Ken Griffey",
        shortCaptionName: "KG",
      }),
    );
  });

  it("a server refusal shows at the field, which takes focus, and typing clears it", async () => {
    const refusal = `"Ken Griffey Jr." isn't shorter than "Ken Griffey Jr.", so it wouldn't shorten anything.`;
    mockSavePlayerFields.mockRejectedValue(
      new ConvexError({ code: "SHORT_CAPTION_NAME", message: refusal }),
    );
    render(<PlayerManagement />);
    selectGriffey();
    fireEvent.change(field(), { target: { value: "Ken Griffey Jr." } });
    save();
    const said = await screen.findByText(refusal);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toBe(said.id);
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field().value).toBe("Ken Griffey Jr.");
    fireEvent.change(field(), { target: { value: "KGJ" } });
    expect(screen.queryByText(refusal)).toBeNull();
    expect(field().getAttribute("aria-invalid")).toBeNull();
  });
});
