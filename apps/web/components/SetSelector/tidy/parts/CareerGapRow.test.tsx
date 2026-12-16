/**
 * NEO-842 — a career gap row with the REAL career form beneath it (the tile's
 * own tests stub the form): what the form's emptying means to the walk.
 *
 *  - "+ Add" empties the form because the stint was handed over, never because
 *    the operator cleared it: Save & next while the add is in flight, or after
 *    it failed, still names the gap.
 *  - Clear stays cleared through a part-way refill; only an addable draft (or a
 *    written stint, or "Add to career") un-clears it.
 *  - A form opened before the set's year arrived hears Clear too.
 *  - One player with two gaps: the team joins the names.
 *
 * "Names the gap" is the walk's own rule in `TidyUpWalk.save`: a gap is named to
 * the server unless a before-save hook wrote a stint for it or it was cleared.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: new Proxy(
    {},
    {
      get: (_t, mod) =>
        typeof mod !== "string" || mod === "then"
          ? undefined
          : new Proxy(
              {},
              { get: (_t2, fn) => (typeof fn !== "string" || fn === "then" ? undefined : `${mod}.${fn}`) },
            ),
    },
  ),
}));

const addStint = vi.fn();
let teamRows: Array<{ _id: string; name: string }> = [];
let mapped: { source: unknown; rows: unknown[] } | undefined;
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    if (ref === "teams.pickerCandidates") {
      // Stable between renders, as Convex's is.
      if (mapped?.source !== teamRows) mapped = { source: teamRows, rows: teamRows.map((team) => ({ team, tier: 4 })) };
      return mapped.rows;
    }
    return undefined;
  },
  useMutation: () => addStint,
}));

import { BeforeSaveProvider, createBeforeSaveRegistry, gapKey } from "../before-save";
import type { TidyCardContext, TidyRow } from "../tile-types";
import { WalkMemory, WalkMemoryProvider } from "../walk-memory";
import CareerGapRow from "./CareerGapRow";
import { useTidyWrite } from "./tidy-write";

const CARD = "card-1";
const PAD = { teamId: "team-pad", name: "San Diego Padres", onCard: true, candidate: false };
const TEX = { teamId: "team-tex", name: "Texas Rangers", onCard: true, candidate: false };
const row = { _id: CARD, cardNumber: "USC42", cardName: "Jackson Merrill", playerIds: ["player-1"] } as unknown as TidyRow;
const EL_PASO = { teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2022, toYear: 2023 };
const context = (teams = [PAD], stints: unknown[] = [EL_PASO]) =>
  ({
    cardId: CARD,
    names: [],
    players: [
      {
        playerId: "player-1",
        name: "Jackson Merrill",
        sportId: "sport-1",
        stints,
        stintsMore: false,
      },
    ],
    playersMore: false,
    teams,
    linkedFor: [],
  }) as unknown as NonNullable<TidyCardContext>;

const LEAVES = "Save & next leaves the career as it is.";

/** One gap row per team, inside a walk's memory and before-save registry. */
function Rows({
  setYear,
  teams = [PAD],
  multi = false,
  stints,
}: {
  setYear: number | undefined;
  teams?: typeof PAD[];
  multi?: boolean;
  stints?: unknown[];
}) {
  const write = useTidyWrite();
  return (
    <>
      {teams.map((t) => (
        <CareerGapRow
          key={t.teamId}
          row={row}
          context={context(teams, stints)}
          playerId="player-1"
          teamId={t.teamId}
          setYear={setYear}
          leafId={"leaf-1" as never}
          multi={multi}
          sameTeamNames={multi}
          write={write}
        />
      ))}
    </>
  );
}

function mount(setYear: number | null = 2024, opts: { teams?: typeof PAD[]; multi?: boolean; stints?: unknown[] } = {}) {
  const memory = new WalkMemory();
  const { registry, run } = createBeforeSaveRegistry();
  const tree = (year: number | null) => (
    <WalkMemoryProvider value={memory}>
      <BeforeSaveProvider value={registry}>
        <Rows setYear={year ?? undefined} {...opts} />
      </BeforeSaveProvider>
    </WalkMemoryProvider>
  );
  const view = render(tree(setYear));
  return {
    memory,
    setYear: (year: number | null) => view.rerender(tree(year)),
    /** Save & next: the hooks run, then the walk names every gap it neither wrote nor cleared. */
    save: async (teamId = "team-pad") => {
      const wrote = new Set<string>();
      await act(async () => {
        await run(wrote);
      });
      return { named: !wrote.has(gapKey("player-1", teamId)) && !memory.gapCleared(CARD, "player-1", teamId), wrote };
    },
  };
}

const press = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** The search debounce, then the answer. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    cb();
    return 0;
  });
  addStint.mockReset();
  addStint.mockResolvedValue(null);
  teamRows = [{ _id: "team-pad", name: "San Diego Padres" }];
  mapped = undefined;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a gap form's own emptying after + Add is no clear (NEO-842)", () => {
  it("while the add is in flight, Save & next still names the gap, and the hint does not change", async () => {
    addStint.mockReturnValue(new Promise(() => {}));
    const { save, memory } = mount();
    await press("Add to career");
    await press("Add career team for Jackson Merrill");
    expect(addStint).toHaveBeenCalledTimes(1);
    expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
    expect(screen.queryByText(LEAVES)).toBeNull();
    expect((await save()).named).toBe(true);
  });

  it("after the add failed, Save & next still names the gap", async () => {
    addStint.mockRejectedValue(new Error("nope"));
    const { save, memory } = mount();
    await press("Add to career");
    await press("Add career team for Jackson Merrill");
    expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
    expect(screen.queryByText(LEAVES)).toBeNull();
    expect((await save()).named).toBe(true);
  });

  it("a genuine Clear straight after is still a clear", async () => {
    addStint.mockRejectedValue(new Error("nope"));
    const { save } = mount();
    await press("Add to career");
    await press("Add career team for Jackson Merrill");
    // The failed add left the form empty; the operator types and clears it.
    type(/^From year/, "2020");
    await press("Clear career team for Jackson Merrill");
    expect(screen.getByText(LEAVES)).toBeTruthy();
    expect((await save()).named).toBe(false);
  });
});

describe("Clear stays cleared through a part-way refill (NEO-842)", () => {
  it("typing part of a team name does not un-clear it", async () => {
    const { save } = mount();
    await press("Add to career");
    await press("Clear career team for Jackson Merrill");
    type(/^Career team name/, "San D");
    await settle();
    expect(screen.getByText(LEAVES)).toBeTruthy();
    expect((await save()).named).toBe(false);
    expect(addStint).not.toHaveBeenCalled();
  });

  it("ticking Manager alone does not un-clear it", async () => {
    const { save } = mount();
    await press("Add to career");
    await press("Clear career team for Jackson Merrill");
    fireEvent.click(screen.getByRole("checkbox", { name: "Manager for Jackson Merrill" }));
    expect(screen.getByText(LEAVES)).toBeTruthy();
    expect((await save()).named).toBe(false);
    expect(addStint).not.toHaveBeenCalled();
  });

  it("the career chips label a coach stint 'Coach' and a manager stint 'Manager' (NEO-858)", () => {
    mount(2024, {
      stints: [
        { ...EL_PASO, role: "coach" },
        { teamId: "t-reds", teamName: "Cincinnati Reds", fromYear: 2020, toYear: 2021, role: "manager" },
      ],
    });
    const chips = screen.getByRole("list", { name: "Career on file for Jackson Merrill" }).textContent;
    expect(chips).toContain("El Paso Chihuahuas");
    expect(chips).toContain("· Coach");
    expect(chips).toContain("· Manager");
  });

  it("ticking Coach alone does not un-clear it (NEO-858)", async () => {
    const { save } = mount();
    await press("Add to career");
    await press("Clear career team for Jackson Merrill");
    fireEvent.click(screen.getByRole("checkbox", { name: "Coach for Jackson Merrill" }));
    expect(screen.getByText(LEAVES)).toBeTruthy();
    expect((await save()).named).toBe(false);
    expect(addStint).not.toHaveBeenCalled();
  });

  it("a full valid refill is saved as shown, and the gap is not named on top of it", async () => {
    const { save, memory } = mount();
    await press("Add to career");
    await press("Clear career team for Jackson Merrill");
    type(/^Career team name/, "San Diego Padres");
    await settle();
    type(/^From year/, "2023");
    expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
    expect(screen.queryByText(LEAVES)).toBeNull();
    const { named, wrote } = await save();
    expect(named).toBe(false);
    expect([...wrote]).toEqual([gapKey("player-1", "team-pad")]);
    expect(addStint).toHaveBeenCalledWith({ playerId: "player-1", teamId: "team-pad", fromYear: 2023 });
  });
});

describe("a form opened before the set's year arrived (NEO-842)", () => {
  it("hears Clear once the year is known", async () => {
    const { save, setYear, memory } = mount(null);
    await press("+ Add stint for Jackson Merrill");
    // Nothing typed yet: an empty form is not a clear.
    expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
    type(/^From year/, "2020");
    setYear(2024);
    await settle();
    await press("Clear career team for Jackson Merrill");
    expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
    expect(screen.getByText(LEAVES)).toBeTruthy();
    expect((await save()).named).toBe(false);
  });

  it("an addable draft in it is saved as shown", async () => {
    const { save, setYear } = mount(null);
    await press("+ Add stint for Jackson Merrill");
    type(/^Career team name/, "San Diego Padres");
    await settle();
    type(/^From year/, "2023");
    setYear(2024);
    await settle();
    const { named, wrote } = await save();
    expect(named).toBe(false);
    expect([...wrote]).toEqual([gapKey("player-1", "team-pad")]);
    expect(addStint).toHaveBeenCalledWith({ playerId: "player-1", teamId: "team-pad", fromYear: 2023 });
  });
});

describe("one player with two gaps: the team joins the names (NEO-842)", () => {
  const two = () => mount(2024, { teams: [PAD, TEX], multi: true });

  it("names the row, the button, the form and its controls by team", async () => {
    two();
    expect(screen.getByRole("group", { name: "Career Jackson Merrill, San Diego Padres" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Career Jackson Merrill, Texas Rangers" })).toBeTruthy();
    await press("Add to career for Jackson Merrill, San Diego Padres");
    expect(screen.getByRole("group", { name: "New stint for Jackson Merrill, San Diego Padres, prefilled from the card" })).toBeTruthy();
    for (const name of [
      "Career team name for Jackson Merrill, San Diego Padres",
      "From year for Jackson Merrill, San Diego Padres",
      "To year (optional) for Jackson Merrill, San Diego Padres",
      "Manager for Jackson Merrill, San Diego Padres",
      "Coach for Jackson Merrill, San Diego Padres",
      "Add career team for Jackson Merrill, San Diego Padres",
      "Clear career team for Jackson Merrill, San Diego Padres",
    ]) {
      expect(screen.getAllByLabelText(name).length).toBe(1);
    }
    // The other row's button is untouched by it.
    expect(screen.getByRole("button", { name: "Add to career for Jackson Merrill, Texas Rangers" })).toBeTruthy();
  });

  it("the cleared hint names the team, on that row only", async () => {
    two();
    await press("Add to career for Jackson Merrill, San Diego Padres");
    await press("Clear career team for Jackson Merrill, San Diego Padres");
    expect(screen.getAllByText("Save & next leaves the career as it is for San Diego Padres.")).toHaveLength(1);
    expect(screen.queryByText(LEAVES)).toBeNull();
  });

  it("with no set year, '+ Add stint' carries the team too", () => {
    mount(null, { teams: [PAD, TEX], multi: true });
    expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill, San Diego Padres" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill, Texas Rangers" })).toBeTruthy();
  });

  it("a single gap keeps today's strings", async () => {
    mount();
    expect(screen.getByRole("group", { name: "Career Jackson Merrill" })).toBeTruthy();
    await press("Add to career");
    expect(screen.getByLabelText("Career team name for Jackson Merrill")).toBeTruthy();
    await press("Clear career team for Jackson Merrill");
    expect(screen.getByText(LEAVES)).toBeTruthy();
  });
});
