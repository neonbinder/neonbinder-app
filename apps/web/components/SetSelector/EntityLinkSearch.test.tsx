/**
 * NEO-92 / NEO-212: coverage for `EntityLinkSearch` — the single-select
 * existing-player/team search used by EntityReviewWizard's "Link to Existing…"
 * action. Single-select and chip-free: there is deliberately NO "+ Create"
 * escape hatch here (the wizard's own "Add as New" action already covers that
 * case) — one test below locks that absence in explicitly.
 *
 * NEO-212 rewrote the data half. This file previously asserted the component
 * read `players.list` / `teams.list` with `limit: 500` and filtered in the
 * browser; it now asserts the search-index path, because the 500-row cap was a
 * correctness bug and not merely a slow one: past 500 players in a sport, the
 * row you needed was simply absent and the operator created a duplicate of
 * someone we already had.
 *
 * The tests that DO NOT change are the ones that matter most for E2E: every
 * accessible name here ("Search existing players", "Link to {name}", "Cancel
 * linking") is a Maestro matcher and is asserted unchanged below.
 *
 * --- Mocking strategy (identity-routed useQuery, per PlayerPicker.test.tsx /
 * TeamPicker.test.tsx conventions) ---
 * convex/react's useQuery is module-mocked, routed by the (string-mocked)
 * query reference, so `players.search` and `teams.pickerCandidates` resolve
 * independently depending on the `kind` prop (the component "skip"s whichever
 * one isn't relevant, and skips BOTH while the query is blank). The mock records
 * the args it was handed so the debounce and the sport filter can be asserted
 * directly rather than inferred from what rendered.
 *
 * NEO-331: teams come from `teams.pickerCandidates`, ranked by the set under
 * review and returned as `{ team, tier }` in final order. `currentTeams` holds
 * team rows in the server's order; the mock wraps each as `{ team, tier: 4 }`
 * unless a test hands it ranked rows itself.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";

// NEO-96: the sport-level selectorOptions ROW ID, not a display string.
const SPORT_ID = "selopt-sport-1" as unknown as Id<"selectorOptions">;
/** NEO-331: the set under review — its variant `selectorOptions` row. */
const SET_ID = "selopt-set-1" as unknown as Id<"selectorOptions">;

/** Matches SEARCH_DEBOUNCE_MS in the component. */
const DEBOUNCE_MS = 200;

// ---------------------------------------------------------------------------
// Module mocks — declared before the component import
// ---------------------------------------------------------------------------

vi.mock("../../convex/_generated/api", () => ({
  api: {
    players: { search: "players.search", list: "players.list" },
    teams: { pickerCandidates: "teams.pickerCandidates" },
    // NEO-254: leagues have no `search` — a sport's leagues fit on a screen, so
    // the component reads the whole list and filters client-side.
    leagues: { list: "leagues.list" },
  },
}));

let currentPlayers: unknown;
let currentTeams: unknown;
let currentLeagues: unknown;
/** Every (ref, args) pair useQuery was called with, in render order. */
let queryCalls: Array<{ ref: string; args: unknown }>;

vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    queryCalls.push({ ref, args });
    if (args === "skip") return undefined;
    if (ref === "players.search") return currentPlayers;
    if (ref === "teams.pickerCandidates") {
      if (!Array.isArray(currentTeams)) return currentTeams;
      return currentTeams.map((row: Record<string, unknown>) =>
        "team" in row ? row : { team: row, tier: 4 },
      );
    }
    if (ref === "leagues.list") return currentLeagues;
    return undefined;
  },
}));

// ---------------------------------------------------------------------------
// Component under test — imported after mocks
// ---------------------------------------------------------------------------

import EntityLinkSearch from "./EntityLinkSearch";

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

function makeCandidate(id: string, name: string) {
  return { _id: id, name };
}

function renderSearch(props: Partial<Parameters<typeof EntityLinkSearch>[0]> = {}) {
  const onSelect = vi.fn();
  const onCancel = vi.fn();
  const utils = render(
    <EntityLinkSearch
      kind="player"
      sportId={SPORT_ID}
      onSelect={onSelect}
      onCancel={onCancel}
      {...props}
    />,
  );
  return { ...utils, onSelect, onCancel };
}

/** Type into the search field and let the debounce elapse. */
function typeAndSettle(label: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: label }), {
    target: { value },
  });
  act(() => {
    vi.advanceTimersByTime(DEBOUNCE_MS);
  });
}

/** Args of the LAST call for a given query ref, or undefined if never called. */
function lastArgsFor(ref: string): unknown {
  const calls = queryCalls.filter((c) => c.ref === ref);
  return calls.length > 0 ? calls[calls.length - 1].args : undefined;
}

beforeEach(() => {
  vi.useFakeTimers();
  currentPlayers = undefined;
  currentTeams = undefined;
  currentLeagues = undefined;
  queryCalls = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// NEO-212 — the search-index data path
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — search source", () => {
  it("queries players.search (never players.list) for kind='player'", () => {
    currentPlayers = [makeCandidate("p1", "Mike Trout")];
    renderSearch({ kind: "player" });
    typeAndSettle("Search existing players", "Trout");

    expect(lastArgsFor("players.search")).toEqual({
      query: "Trout",
      sportId: SPORT_ID,
      allNamesakes: true,
    });
    // The 500-row list path is gone entirely — not merely unused.
    expect(queryCalls.some((c) => c.ref === "players.list")).toBe(false);
  });

  it("queries teams.pickerCandidates for kind='team', and skips the player query", () => {
    currentTeams = [makeCandidate("t1", "Los Angeles Angels")];
    renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "Angels");

    expect(lastArgsFor("teams.pickerCandidates")).toEqual({
      query: "Angels",
      sportId: SPORT_ID,
      contextOptionId: undefined,
    });
    expect(lastArgsFor("players.search")).toBe("skip");
  });

  it("NEO-331: hands a team search the set under review as contextOptionId", () => {
    currentTeams = [makeCandidate("t1", "Los Angeles Angels")];
    renderSearch({ kind: "team", contextOptionId: SET_ID });
    typeAndSettle("Search existing teams", "Angels");

    expect(lastArgsFor("teams.pickerCandidates")).toEqual({
      query: "Angels",
      sportId: SPORT_ID,
      contextOptionId: SET_ID,
    });
  });

  it("NEO-331: a player search is unchanged by a set context", () => {
    currentPlayers = [makeCandidate("p1", "Mike Trout")];
    renderSearch({ kind: "player", contextOptionId: SET_ID });
    typeAndSettle("Search existing players", "Trout");

    expect(lastArgsFor("players.search")).toEqual({
      query: "Trout",
      sportId: SPORT_ID,
      allNamesakes: true,
    });
    expect(lastArgsFor("teams.pickerCandidates")).toBe("skip");
  });

  it("trims the query before sending it", () => {
    currentPlayers = [];
    renderSearch();
    typeAndSettle("Search existing players", "  Trout  ");

    expect(lastArgsFor("players.search")).toEqual({
      query: "Trout",
      sportId: SPORT_ID,
      allNamesakes: true,
    });
  });

  it("debounces: one search for a typing burst, not one per keystroke", () => {
    currentPlayers = [];
    renderSearch();

    const input = screen.getByRole("textbox", { name: "Search existing players" });
    for (const value of ["T", "Tr", "Tro", "Trou", "Trout"]) {
      fireEvent.change(input, { target: { value } });
      act(() => {
        vi.advanceTimersByTime(DEBOUNCE_MS / 4);
      });
    }
    act(() => {
      vi.advanceTimersByTime(DEBOUNCE_MS);
    });

    const searched = queryCalls
      .filter((c) => c.ref === "players.search" && c.args !== "skip")
      .map((c) => (c.args as { query: string }).query);
    // Only the settled value ever reaches Convex; the intermediate prefixes
    // would each have opened their own reactive subscription.
    expect(new Set(searched)).toEqual(new Set(["Trout"]));
  });

  it("skips the query entirely while the field is blank", () => {
    renderSearch();

    expect(lastArgsFor("players.search")).toBe("skip");
    expect(lastArgsFor("teams.pickerCandidates")).toBe("skip");
  });

  it("skips the team query while the field is blank, set context or not", () => {
    renderSearch({ kind: "team", contextOptionId: SET_ID });

    expect(lastArgsFor("teams.pickerCandidates")).toBe("skip");
  });
});

// ---------------------------------------------------------------------------
// The three empty states — conflating any two of them is how a typeahead lies
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — empty states", () => {
  it("says 'Type to search' before anything is typed", () => {
    renderSearch();

    expect(screen.getByText("Type to search")).toBeTruthy();
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("says 'Loading…' while a typed search is in flight", () => {
    currentPlayers = undefined; // query still resolving
    renderSearch();
    typeAndSettle("Search existing players", "Trout");

    expect(screen.getByText("Loading…")).toBeTruthy();
    // "No matches" here would be a lie — nothing has come back yet.
    expect(screen.queryByText("No matches")).toBeNull();
  });

  it("says 'No matches' only once the search returned nothing", () => {
    currentPlayers = [];
    renderSearch();
    typeAndSettle("Search existing players", "Zzzznomatch");

    expect(screen.getByText("No matches")).toBeTruthy();
    expect(screen.queryByText("Type to search")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Results, ranking and selection — labels UNCHANGED (Maestro contract)
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — results", () => {
  it("renders each result as a 'Link to {name}' option", () => {
    currentPlayers = [makeCandidate("p1", "Mike Trout"), makeCandidate("p2", "Aaron Judge")];
    renderSearch();
    typeAndSettle("Search existing players", "a");

    expect(screen.getByLabelText("Link to Mike Trout")).toBeTruthy();
    expect(screen.getByLabelText("Link to Aaron Judge")).toBeTruthy();
  });

  it("keeps the listbox/input accessible names ('Search existing players'/'…teams')", () => {
    renderSearch({ kind: "player" });
    expect(screen.getByRole("listbox", { name: "Search existing players" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Search existing players" })).toBeTruthy();

    renderSearch({ kind: "team" });
    expect(screen.getByRole("listbox", { name: "Search existing teams" })).toBeTruthy();
  });

  it("owns only options in its listbox: the search box and Cancel sit outside it (NEO-341)", () => {
    // axe aria-required-children: a listbox may own only options.
    currentPlayers = [makeCandidate("p1", "Mike Trout")];
    renderSearch({ kind: "player" });
    typeAndSettle("Search existing players", "Trout");

    const listbox = screen.getByRole("listbox", { name: "Search existing players" });
    expect(listbox.contains(screen.getByRole("textbox", { name: "Search existing players" }))).toBe(false);
    expect(listbox.contains(screen.getByRole("button", { name: "Cancel linking" }))).toBe(false);
    expect(listbox.children.length).toBeGreaterThan(0);
    for (const child of Array.from(listbox.children)) {
      expect(child.getAttribute("role")).toBe("option");
    }
  });

  it("ranks prefix matches above non-prefix matches for the typed query", () => {
    // The search index orders by relevance; "starts with what I typed" is what
    // a typeahead user expects to see first, so the component re-sorts.
    currentPlayers = [
      makeCandidate("p1", "Brand Newington"), // contains "new", not a prefix
      makeCandidate("p2", "Newt Adamson"), // prefix match
      makeCandidate("p3", "New York Slugger"), // prefix match, alphabetically first
    ];
    renderSearch();
    typeAndSettle("Search existing players", "New");

    const options = screen.getAllByRole("option").map((el) => el.textContent);
    expect(options).toEqual(["New York Slugger", "Newt Adamson", "Brand Newington"]);
  });

  it("clicking a candidate calls onSelect(id, name)", () => {
    currentPlayers = [makeCandidate("p1", "Mike Trout")];
    const { onSelect } = renderSearch();
    typeAndSettle("Search existing players", "Trout");

    fireEvent.click(screen.getByLabelText("Link to Mike Trout"));

    expect(onSelect).toHaveBeenCalledWith("p1", "Mike Trout");
  });

  it("caps the rendered list at 8 results", () => {
    currentPlayers = Array.from({ length: 12 }, (_, i) => makeCandidate(`p${i}`, `Player ${i}`));
    renderSearch();
    typeAndSettle("Search existing players", "Player");

    expect(screen.getAllByRole("option")).toHaveLength(8);
  });

  // NEO-865 — every exact namesake stays; the rest fill what is left of 8.
  it("lists all 13 namesakes the server marks exact, though the list is capped at 8", () => {
    currentPlayers = Array.from({ length: 13 }, (_, i) => ({
      ...makeCandidate(`p${i}`, "Chris Jones"),
      exactName: true,
    }));
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    expect(screen.getAllByRole("option")).toHaveLength(13);
    expect(screen.getAllByLabelText("Link to Chris Jones")).toHaveLength(13);
  });

  it("with 3 namesakes the other rows fill only the 5 places left", () => {
    currentPlayers = [
      ...Array.from({ length: 6 }, (_, i) => makeCandidate(`o${i}`, `Chris Jonesy ${i}`)),
      ...Array.from({ length: 3 }, (_, i) => ({
        ...makeCandidate(`p${i}`, "Chris Jones"),
        exactName: true,
      })),
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(8);
    expect(screen.getAllByLabelText("Link to Chris Jones")).toHaveLength(3);
    expect(screen.queryByLabelText("Link to Chris Jonesy 5")).toBeNull();
  });

  it("keeps a namesake that answers through an alias under its own, different name", () => {
    currentPlayers = [
      ...Array.from({ length: 9 }, (_, i) => makeCandidate(`o${i}`, `Chris Jones ${i}`)),
      { ...makeCandidate("alias", "Zed Holder"), exactName: true },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    expect(screen.getAllByRole("option")).toHaveLength(8);
    expect(screen.getByLabelText("Link to Zed Holder")).toBeTruthy();
  });

  it("with no namesake marked the list is the first 8, as before", () => {
    currentPlayers = Array.from({ length: 13 }, (_, i) => makeCandidate(`p${i}`, "Chris Jones"));
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    expect(screen.getAllByRole("option")).toHaveLength(8);
  });

  // -------------------------------------------------------------------------
  // No create/chip affordance — deliberately absent, unlike PlayerPicker/
  // TeamPicker (the wizard's own "Add as New" action covers that case).
  // -------------------------------------------------------------------------

  it("never shows a '+ Create' option, even for a completely unmatched query", () => {
    currentPlayers = [];
    renderSearch();
    typeAndSettle("Search existing players", "Someone Totally New");

    expect(screen.queryByText(/create/i)).toBeNull();
    expect(screen.queryByLabelText(/^Create/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Keyboard contract
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — keyboard", () => {
  it("ArrowDown/ArrowUp move the highlighted option", () => {
    currentPlayers = [makeCandidate("p1", "Aaron Judge"), makeCandidate("p2", "Mike Trout")];
    renderSearch();
    typeAndSettle("Search existing players", "a");

    const input = screen.getByRole("textbox", { name: "Search existing players" });
    expect(screen.getByLabelText("Link to Aaron Judge").getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByLabelText("Link to Mike Trout").getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByLabelText("Link to Aaron Judge").getAttribute("aria-selected")).toBe("true");
  });

  it("NEO-865: arrowing scrolls the highlighted option into view, nearest; hover does not", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    try {
      currentPlayers = Array.from({ length: 13 }, (_, i) => ({
        ...makeCandidate(`p${i}`, "Chris Jones"),
        exactName: true,
      }));
      renderSearch();
      typeAndSettle("Search existing players", "Chris Jones");
      const input = screen.getByRole("textbox", { name: "Search existing players" });
      const options = screen.getAllByRole("option");

      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
      expect(scrollIntoView.mock.contexts[1]).toBe(options[2]);

      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(scrollIntoView.mock.contexts[2]).toBe(options[1]);

      fireEvent.mouseEnter(options[7]);
      expect(options[7].getAttribute("aria-selected")).toBe("true");
      expect(scrollIntoView).toHaveBeenCalledTimes(3);
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });

  it("Enter selects the highlighted candidate", () => {
    currentPlayers = [makeCandidate("p1", "Aaron Judge"), makeCandidate("p2", "Mike Trout")];
    const { onSelect } = renderSearch();
    typeAndSettle("Search existing players", "a");

    const input = screen.getByRole("textbox", { name: "Search existing players" });
    fireEvent.keyDown(input, { key: "ArrowDown" }); // highlight Mike Trout
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSelect).toHaveBeenCalledWith("p2", "Mike Trout");
  });

  it("Escape on an empty field closes the panel", () => {
    const { onCancel } = renderSearch();

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search existing players" }), {
      key: "Escape",
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Escape CLEARS a typed query before it closes anything (NEO-220)", () => {
    // One level at a time. Escape on a mistyped search used to close the whole
    // panel, losing the row context the operator had navigated to.
    const { onCancel } = renderSearch();
    typeAndSettle("Search existing players", "Troutt");

    const input = screen.getByRole("textbox", {
      name: "Search existing players",
    }) as HTMLInputElement;
    fireEvent.keyDown(input, { key: "Escape" });

    expect(input.value).toBe("");
    expect(onCancel).not.toHaveBeenCalled();

    // A second Escape, now that there is nothing left to clear, closes.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("never lets Escape reach the dialog behind it", () => {
    // The old handler relied on the WIZARD skipping Escape while the search was
    // open — a guarantee living in the wrong component. Anything that changed
    // the root's condition would have turned "clear my search" into "discard
    // the review batch", silently.
    const onRootEscape = vi.fn();
    const onCancel = vi.fn();
    render(
      <div onKeyDown={onRootEscape}>
        <EntityLinkSearch
          kind="player"
          sportId={SPORT_ID}
          onSelect={vi.fn()}
          onCancel={onCancel}
        />
      </div>,
    );

    const input = screen.getByRole("textbox", { name: "Search existing players" });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onRootEscape).not.toHaveBeenCalled();
  });

  it("clicking the Cancel (Esc) button calls onCancel", () => {
    const { onCancel } = renderSearch();

    fireEvent.click(screen.getByLabelText("Cancel linking"));

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("draws the Esc hint out of sight on a coarse pointer but keeps it in the button's text (NEO-645)", () => {
    renderSearch();
    const cancel = screen.getByLabelText("Cancel linking");
    expect(cancel.textContent).toBe("Cancel (Esc)");
    expect((cancel.querySelector("span") as HTMLElement).className).toContain(
      "[@media(pointer:coarse)]:sr-only",
    );
  });
});

// ---------------------------------------------------------------------------
// NEO-236 — a team is offered by its FULL name
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — split team names", () => {
  it("labels, names and selects a split team by its whole name", () => {
    currentTeams = [{ _id: "t1", name: "Padres", location: "San Diego" }];
    const { onSelect } = renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "Padres");

    // "Link to Padres" would be ambiguous the moment a second franchise shares
    // the nickname, and it does not tell the operator which row they are about
    // to reuse.
    const option = screen.getByRole("option", { name: "Link to San Diego Padres" });
    expect(option.textContent).toBe("San Diego Padres");

    fireEvent.click(option);
    expect(onSelect).toHaveBeenCalledWith("t1", "San Diego Padres");
  });

  it("tells same-name teams apart by league and years (NEO-645), keeping the option's name", () => {
    currentLeagues = [
      { _id: "l-mlb", name: "Major League Baseball", abbreviation: "MLB" },
      { _id: "l-il", name: "International League" },
    ];
    currentTeams = [
      { _id: "o1", name: "Orioles", location: "Baltimore", leagueId: "l-mlb", yearsActive: { from: 1954 } },
      { _id: "o2", name: "Orioles", location: "Baltimore", leagueId: "l-mlb", yearsActive: { from: 1901, to: 1953 } },
      { _id: "o3", name: "Orioles", location: "Baltimore", leagueId: "l-il", yearsActive: { from: 1884, to: 1902 } },
    ];
    const { onSelect } = renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "Orioles");

    // The league list is read for a team search too, with the sport.
    expect(lastArgsFor("leagues.list")).toEqual({ sportId: SPORT_ID });
    const options = screen.getAllByRole("option", { name: "Link to Baltimore Orioles" });
    // The accessible name is the E2E contract and does not move; the line under it is described by.
    expect(options).toHaveLength(3);
    const lines = options.map((o) => o.querySelector("span.block")?.textContent);
    expect(lines).toEqual([
      "MLB · 1954–present",
      "MLB · 1901–1953",
      "International League · 1884–1902",
    ]);
    for (const option of options) {
      const describedBy = option.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent).toBe(option.querySelector("span.block")?.textContent);
    }
    fireEvent.click(options[1]);
    expect(onSelect).toHaveBeenCalledWith("o2", "Baltimore Orioles");
  });

  it("says only the years while the league list is still loading, and nothing for a team with neither", () => {
    currentLeagues = undefined;
    currentTeams = [
      { _id: "o1", name: "Orioles", location: "Baltimore", leagueId: "l-mlb", yearsActive: { from: 1954 } },
      { _id: "o2", name: "Club Z" },
    ];
    renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "o");

    const [first, second] = screen.getAllByRole("option");
    expect(first.querySelector("span.block")?.textContent).toBe("1954–present");
    expect(second.querySelector("span.block")).toBeNull();
    expect(second.getAttribute("aria-describedby")).toBeNull();
  });

  it("leaves a location-less team exactly as it is", () => {
    currentTeams = [{ _id: "t2", name: "Orix Buffaloes" }];
    renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "Orix");

    expect(
      screen.getByRole("option", { name: "Link to Orix Buffaloes" }),
    ).toBeTruthy();
  });

  it("lists teams in the server's order — the full-name prefix rule is the server's", () => {
    // NEO-331: "starts with what I typed", on the FULL name, is now applied by
    // `rankTeamsForContext` (lib/teams/team-rank.test.ts) inside each tier.
    // The component shows the answer as it arrives, so an order no client sort
    // would produce must survive verbatim.
    currentTeams = [
      { _id: "t3", name: "Mariners", location: "Seattle" },
      { _id: "t1", name: "Padres", location: "San Diego" },
      { _id: "t2", name: "Sandlot Club" },
    ];
    renderSearch({ kind: "team" });
    typeAndSettle("Search existing teams", "San");

    const names = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual([
      "Link to Seattle Mariners",
      "Link to San Diego Padres",
      "Link to Sandlot Club",
    ]);
  });
});

// ---------------------------------------------------------------------------
// NEO-331 — teams keep the server's set-ranked order
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — set-ranked teams (NEO-331)", () => {
  const SAN_DIEGO = { _id: "t-sd", location: "San Diego", name: "Padres" };
  const ARIZONA_LEAGUE = {
    _id: "t-azl",
    location: "Arizona League",
    name: "Padres",
  };
  const PADUCAH = { _id: "t-pad", location: "Paducah", name: "Chiefs" };

  it("lists a tier-1 team first even though a tier-4 one sorts ahead of it A–Z", () => {
    currentTeams = [
      { team: SAN_DIEGO, tier: 1 },
      { team: ARIZONA_LEAGUE, tier: 4 },
    ];
    renderSearch({ kind: "team", contextOptionId: SET_ID });
    typeAndSettle("Search existing teams", "pad");

    expect(
      screen.getAllByRole("option").map((el) => el.getAttribute("aria-label")),
    ).toEqual(["Link to San Diego Padres", "Link to Arizona League Padres"]);
  });

  it("never lifts a client-side prefix match over a higher tier", () => {
    // "Paducah Chiefs" starts with "pad"; "San Diego Padres" does not.
    currentTeams = [
      { team: SAN_DIEGO, tier: 1 },
      { team: PADUCAH, tier: 4 },
      { team: ARIZONA_LEAGUE, tier: 4 },
    ];
    renderSearch({ kind: "team", contextOptionId: SET_ID });
    typeAndSettle("Search existing teams", "pad");

    expect(
      screen.getAllByRole("option").map((el) => el.getAttribute("aria-label")),
    ).toEqual([
      "Link to San Diego Padres",
      "Link to Paducah Chiefs",
      "Link to Arizona League Padres",
    ]);
  });

  it("Enter links the top-ranked team", () => {
    currentTeams = [
      { team: SAN_DIEGO, tier: 1 },
      { team: ARIZONA_LEAGUE, tier: 4 },
    ];
    const { onSelect } = renderSearch({ kind: "team", contextOptionId: SET_ID });
    typeAndSettle("Search existing teams", "pad");

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Search existing teams" }), {
      key: "Enter",
    });

    expect(onSelect).toHaveBeenCalledWith("t-sd", "San Diego Padres");
  });

  it("still caps the ranked list at 8, keeping its head", () => {
    currentTeams = Array.from({ length: 12 }, (_, i) => ({
      team: { _id: `t${i}`, name: `Club ${String.fromCharCode(90 - i)}` },
      tier: i < 2 ? 1 : 4,
    }));
    renderSearch({ kind: "team", contextOptionId: SET_ID });
    typeAndSettle("Search existing teams", "Club");

    const names = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("aria-label"));
    expect(names).toHaveLength(8);
    expect(names.slice(0, 2)).toEqual(["Link to Club Z", "Link to Club Y"]);
  });
});

// ---------------------------------------------------------------------------
// NEO-254 — leagues
// ---------------------------------------------------------------------------

describe("EntityLinkSearch — leagues", () => {
  it("reads the sport's whole league list, not a search query", () => {
    // `players`/`teams` have search indexes because they hold tens of
    // thousands of rows. A sport's leagues are a couple of dozen, so the whole
    // list is one indexed read — a second server-side search would be another
    // thing to keep in step for nothing.
    currentLeagues = [{ _id: "l1", name: "National Hockey League" }];
    renderSearch({ kind: "league" });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search existing leagues" }),
      { target: { value: "hockey" } },
    );
    act(() => {
      vi.advanceTimersByTime(500);
    });

    const refs = queryCalls.map((c) => c.ref);
    expect(refs).toContain("leagues.list");
    // The LAST call: the first render skips (nothing typed yet), and the
    // debounce is what turns it into a real subscription.
    const leagueCalls = queryCalls.filter((c) => c.ref === "leagues.list");
    expect(leagueCalls[leagueCalls.length - 1]?.args).toEqual({
      sportId: SPORT_ID,
    });
  });

  it("matches a substring, so a league's distinguishing word need not lead", () => {
    currentLeagues = [
      { _id: "l1", name: "National Hockey League" },
      { _id: "l2", name: "American Hockey League" },
      { _id: "l3", name: "Major League Baseball" },
    ];
    renderSearch({ kind: "league" });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Search existing leagues" }),
      { target: { value: "hockey" } },
    );
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(screen.getByRole("option", { name: "Link to National Hockey League" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Link to American Hockey League" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Link to Major League Baseball" })).toBeNull();
  });

  it("names itself a league search", () => {
    currentLeagues = [];
    renderSearch({ kind: "league" });
    // Both the input and the listbox carry the name, so ask by role.
    expect(
      screen.getByRole("textbox", { name: "Search existing leagues" }),
    ).toBeTruthy();
  });
});

describe("EntityLinkSearch — the highlighted row's quiet text (NEO-645)", () => {
  it("paints the sport badge and the career line in ink-2 on the highlighted row, ink-3 on the others", () => {
    currentPlayers = [
      {
        _id: "p1",
        name: "Mike Trout",
        sportValue: "Baseball",
        stints: [{ label: "Angels", fromYear: 2011 }],
      },
      {
        _id: "p2",
        name: "Mike Trout Jr",
        sportValue: "Football",
        stints: [{ label: "Chargers", fromYear: 2020, toYear: 2021 }],
      },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Trout");
    const [first, second] = screen.getAllByRole("option");
    expect(first.getAttribute("aria-selected")).toBe("true");
    // The 10px sport badge and the line under the name: ink-3 misses 4.5:1 on
    // the green wash over a tile in dark (tokens.test.tsx), ink-2 clears it.
    expect(screen.getByText("Baseball").className).toContain("text-ink-2");
    expect(screen.getByText("Baseball").className).not.toContain("text-ink-3");
    expect(first.querySelector("span.block")?.className).toContain("text-ink-2");
    expect(screen.getByText("Football").className).toContain("text-ink-3");
    expect(second.querySelector("span.block")?.className).toContain("text-ink-3");
  });
});

describe("EntityLinkSearch — namesakes told apart (NEO-865)", () => {
  it("points a player row at its sport and career lines, and leaves its name 'Link to {name}'", () => {
    currentPlayers = [
      {
        _id: "p1",
        name: "Chris Jones",
        sportValue: "Football",
        exactName: true,
        stints: [{ label: "Chiefs", fromYear: 2016 }],
      },
      { _id: "p2", name: "Chris Jones", sportValue: "Football", exactName: true, stints: [] },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    const [first, second] = screen.getAllByRole("option");
    expect(first.getAttribute("aria-label")).toBe("Link to Chris Jones");
    const described = (first.getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toHaveLength(2);
    const text = described.map((id) => document.getElementById(id)?.textContent);
    expect(text[0]).toBe("Football");
    expect(text[1]).toContain("Chiefs");
    // No career line: only the sport badge is described.
    expect((second.getAttribute("aria-describedby") ?? "").split(" ")).toHaveLength(1);
  });

  it("leads the career line with the birth year, before the teams", () => {
    currentPlayers = [
      {
        _id: "p1",
        name: "Chris Jones",
        sportValue: "Football",
        exactName: true,
        birthYear: 1984,
        stints: [{ label: "Chiefs", fromYear: 2016 }],
      },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    const option = screen.getByRole("option", { name: "Link to Chris Jones" });
    const line = option.querySelector("span.block") as HTMLElement;
    // Visible: "b. 1984 · Chiefs 2016–present", the year first.
    const visible = Array.from(line.childNodes)
      .filter((n) => !(n instanceof HTMLElement && n.classList.contains("sr-only")))
      .map((n) => n.textContent)
      .join("");
    expect(visible).toBe("b. 1984 · Chiefs 2016–present");
    // Spoken: "born 1984, Chiefs ...", and the line is described.
    expect(line.querySelector(".sr-only")?.textContent).toBe("born 1984, ");
    const described = (option.getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toContain(line.id);
  });

  it("with a birth year and no teams the line is just 'b. 1984', and it is described", () => {
    currentPlayers = [
      { _id: "p1", name: "Chris Jones", sportValue: "Football", exactName: true, birthYear: 1984, stints: [] },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    const option = screen.getByRole("option", { name: "Link to Chris Jones" });
    const line = option.querySelector("span.block") as HTMLElement;
    expect(line.querySelector("[aria-hidden='true']")?.textContent).toBe("b. 1984");
    expect(line.querySelector(".sr-only")?.textContent).toBe("born 1984");
    expect(line.textContent).toBe("b. 1984born 1984");
    const described = (option.getAttribute("aria-describedby") ?? "").split(" ");
    expect(described).toEqual([expect.any(String), line.id]);
    expect(option.getAttribute("aria-label")).toBe("Link to Chris Jones");
  });

  it("with no birth year the career line is exactly as before", () => {
    currentPlayers = [
      {
        _id: "p1",
        name: "Chris Jones",
        sportValue: "Football",
        exactName: true,
        stints: [{ label: "Chiefs", fromYear: 2016 }],
      },
    ];
    renderSearch();
    typeAndSettle("Search existing players", "Chris Jones");

    const line = screen
      .getByRole("option", { name: "Link to Chris Jones" })
      .querySelector("span.block") as HTMLElement;
    expect(line.textContent).toBe("Chiefs 2016–present");
    expect(line.querySelector(".sr-only")).toBeNull();
    expect(screen.queryByText(/b\. /)).toBeNull();
  });

  it("a row with neither sport nor career has no description", () => {
    currentPlayers = [makeCandidate("p1", "Mike Trout")];
    renderSearch();
    typeAndSettle("Search existing players", "Trout");

    expect(screen.getByRole("option").hasAttribute("aria-describedby")).toBe(false);
  });
});
