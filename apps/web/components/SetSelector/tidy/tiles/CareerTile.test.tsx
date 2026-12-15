/**
 * NEO-645 tile 4, "Career", as NEO-656 left it: blue, only while the live data
 * holds a career gap (the item comes from `careerCoverage.careerGaps`). Stints
 * are written to the PLAYER from the career form ("+ Add"); "Add to career"
 * (NEO-842) only opens that form, prefilled. There is no "Keep as is", no
 * new-player career review, and nothing records a look.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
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
              {
                get: (_t2, fn) => (typeof fn !== "string" || fn === "then" ? undefined : `${mod}.${fn}`),
              },
            ),
    },
  ),
}));

const queryResults: Record<string, unknown> = {};
const mutations: Record<string, ReturnType<typeof vi.fn>> = {};
const mutation = (ref: string) => (mutations[ref] ??= vi.fn().mockResolvedValue(null));
const mockConvexQuery = vi.fn();
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    const result = queryResults[ref];
    return typeof result === "function" ? (result as (a: unknown) => unknown)(args) : result;
  },
  useMutation: (ref: string) => mutation(ref),
  useConvex: () => ({ query: mockConvexQuery }),
}));

/**
 * The entry form owns its own tests; here it is one button that adds a known
 * team, plus what the prefilled form hands it (`load`, `onDraftChange`).
 */
vi.mock("../../CareerTeamEntry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../CareerTeamEntry")>()),
  default: function EntryStub({
    onAdd,
    onDone,
    load,
    onDraftChange,
    onEmptyChange,
  }: {
    onAdd: (e: { name: string; fromYear: number; teamId: string; role?: "manager" }) => void;
    onDone?: () => void;
    onEmptyChange?: (empty: boolean) => void;
    load?: { name: string; teamId?: string; fromYear: number; toYear?: number; role?: "manager" };
    onDraftChange?: (
      d: { name: string; fromYear: number; toYear?: number; teamId: string; role?: "manager" } | null,
    ) => void;
  }) {
    useEffect(() => {
      if (load && load.teamId) {
        onDraftChange?.({
          name: load.name,
          fromYear: load.fromYear,
          ...(load.toYear !== undefined ? { toYear: load.toYear } : {}),
          teamId: load.teamId,
        });
      }
      return () => onDraftChange?.(null);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return (
      <div>
        {load && <p>{`Prefilled ${load.name} ${load.fromYear}-${load.toYear ?? ""}`}</p>}
        {load?.role && <p>{`Prefilled role ${load.role}`}</p>}
        <button type="button" onClick={() => onAdd({ name: "Texas Rangers", fromYear: 2020, teamId: "team-tex" })}>
          Entry form stub
        </button>
        <button
          type="button"
          onClick={() => onAdd({ name: "Texas Rangers", fromYear: 2020, teamId: "team-tex", role: "manager" })}
        >
          Manager entry form stub
        </button>
        <button
          type="button"
          onClick={() =>
            onDraftChange?.({ name: "San Diego Padres", fromYear: 2024, toYear: 2024, teamId: "team-pad", role: "manager" })
          }
        >
          Tick Manager stub
        </button>
        <button
          type="button"
          onClick={() => onDraftChange?.({ name: "San Diego Padres", fromYear: 2023, toYear: 2024, teamId: "team-pad" })}
        >
          Edit the years stub
        </button>
        <button type="button" onClick={() => onDraftChange?.(null)}>
          Clear the form stub
        </button>
        {/* What the real form tells its host when it is emptied: Clear and by hand are the same. */}
        <button
          type="button"
          onClick={() => {
            onDraftChange?.(null);
            onEmptyChange?.(true);
          }}
        >
          Empty the form stub
        </button>
        <button
          type="button"
          onClick={() => {
            onDraftChange?.({ name: "Texas Rangers", fromYear: 2020, teamId: "team-tex" });
            onEmptyChange?.(false);
          }}
        >
          Refill the form stub
        </button>
        <button type="button" onClick={() => onDone?.()}>
          Close stub
        </button>
      </div>
    );
  },
}));

vi.mock("../../NewTeamForm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../NewTeamForm")>()),
  default: ({ onSubmit }: { onSubmit?: () => void }) => (
    <button type="button" onClick={() => onSubmit?.()}>
      Submit new team form
    </button>
  ),
}));

import { AnsweredProvider } from "../answered";
import { BeforeSaveProvider, createBeforeSaveRegistry, gapKey } from "../before-save";
import { WalkMemory, WalkMemoryProvider } from "../walk-memory";
import CareerTile from "./CareerTile";
import type { TidyAttention, TidyCardContext, TidyRow, TidyTileProps } from "../tile-types";

const CARD = "card-1";
const SPORT = "sport-1";

const card = (extra: Record<string, unknown> = {}) =>
  ({ _id: CARD, cardNumber: "USC42", cardName: "Jackson Merrill", playerIds: ["player-1"], ...extra }) as unknown as TidyRow;

const player = (extra: Record<string, unknown> = {}) => ({
  playerId: "player-1",
  name: "Jackson Merrill",
  sportId: SPORT,
  stints: [{ teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2022, toYear: 2023 }],
  stintsMore: false,
  ...extra,
});

const context = (over: Record<string, unknown> = {}) =>
  ({
    cardId: CARD,
    names: [],
    players: [player()],
    playersMore: false,
    teams: [{ teamId: "team-pad", name: "San Diego Padres", onCard: true, candidate: false }],
    linkedFor: [],
    ...over,
  }) as unknown as NonNullable<TidyCardContext>;

const gapItem = { level: "check", kind: "careerGap", playerId: "player-1", teamId: "team-pad", key: "careerGap:x" } as const;

/** A walk memory in which "Add as new player" has made player-1 on this card. */
const madeHere = () => {
  const memory = new WalkMemory();
  memory.rememberMadePlayer(CARD, "player-1");
  return memory;
};

function renderTile(
  items: TidyAttention["items"],
  ctx: TidyCardContext | undefined = context(),
  memory?: WalkMemory,
  row: TidyRow = card(),
) {
  const props: TidyTileProps = {
    row,
    context: ctx,
    attention: { level: "check", items },
    leafId: "leaf-1" as never,
    sportId: SPORT as never,
    leafCards: [],
    setName: "Set",
  };
  return render(
    memory ? (
      <WalkMemoryProvider value={memory}>
        <CareerTile {...props} />
      </WalkMemoryProvider>
    ) : (
      <CareerTile {...props} />
    ),
  );
}

const click = (el: HTMLElement) => act(async () => fireEvent.click(el));

beforeEach(() => {
  for (const k of Object.keys(queryResults)) delete queryResults[k];
  for (const k of Object.keys(mutations)) delete mutations[k];
  mockConvexQuery.mockReset();
  queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "2024" }];
});

describe("CareerTile", () => {
  it("renders nothing when the card has no career item", () => {
    const { container } = renderTile([]);
    expect(container.textContent).toBe("");
  });

  describe("a career gap on an existing player", () => {
    it("is blue and says which team is missing by which year", () => {
      renderTile([gapItem]);
      expect(screen.getByRole("group", { name: "Career" }).getAttribute("data-tidy-level")).toBe("check");
      expect(screen.getByText("No San Diego Padres in the career by 2024.")).toBeTruthy();
      expect(screen.getByRole("list", { name: "Career on file for Jackson Merrill" })).toBeTruthy();
      expect(screen.getByText("El Paso Chihuahuas · 2022–2023")).toBeTruthy();
    });

    it("lists a managing stint among the chips, in career order, labelled Manager (NEO-678)", () => {
      renderTile(
        [gapItem],
        context({
          players: [
            player({
              stints: [
                { teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2022, toYear: 2023 },
                { teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2018, toYear: 2019, role: "manager" },
              ],
            }),
          ],
        }),
      );
      const chips = within(screen.getByRole("list", { name: "Career on file for Jackson Merrill" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent);
      expect(chips).toEqual(["San Diego Padres · 2018–2019 · Manager", "El Paso Chihuahuas · 2022–2023"]);
      // Still a gap for 2024: the Padres stint (managing, 2018-2019) ends before the set's year window.
      expect(screen.getByText("No San Diego Padres in the career by 2024.")).toBeTruthy();
    });

    it("a sport with its own word for a managing stint labels the chips and the hint with it (NEO-771)", () => {
      queryResults["selectorOptions.getSelectorOptions"] = [
        { _id: SPORT, level: "sport", value: "Football", sportConfig: { managingStintLabel: "Head coach" } },
      ];
      renderTile(
        [gapItem],
        context({
          players: [
            player({
              stints: [{ teamId: "t-old", teamName: "Las Vegas Raiders", fromYear: 2018, toYear: 2019, role: "manager" }],
            }),
          ],
        }),
        undefined,
        card({ attributes: ["MGR"] }),
      );
      expect(screen.getByText("Las Vegas Raiders · 2018–2019 · Head coach")).toBeTruthy();
      expect(screen.getByText("Save & next adds it to the career as a head coach.")).toBeTruthy();
    });

    it("a player with no stints at all has 'No career on file yet.'", () => {
      renderTile([gapItem], context({ players: [player({ stints: [] })] }));
      expect(screen.getByText("No career on file yet.")).toBeTruthy();
    });

    it("a player who has only managed has a career: the normal gap line beside the Manager chips (NEO-738)", () => {
      renderTile(
        [gapItem],
        context({
          players: [
            player({
              stints: [{ teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2018, toYear: 2019, role: "manager" }],
            }),
          ],
        }),
      );
      expect(screen.getByText("No San Diego Padres in the career by 2024.")).toBeTruthy();
      expect(screen.queryByText("No career on file yet.")).toBeNull();
      expect(screen.queryByText("No playing career on file yet.")).toBeNull();
      expect(screen.getByText("El Paso Chihuahuas · 2018–2019 · Manager")).toBeTruthy();
    });

    it("more stints than the page holds still count as a career (NEO-738)", () => {
      renderTile([gapItem], context({ players: [player({ stints: [], stintsMore: true })] }));
      expect(screen.getByText("No San Diego Padres in the career by 2024.")).toBeTruthy();
      expect(screen.queryByText("No career on file yet.")).toBeNull();
    });

    describe("'Add to career' opens the career form holding the gap's team and the default stint (NEO-842)", () => {
      beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
      afterEach(() => vi.useRealTimers());

      it("a set from a past year: that one season, 2024-2024, and nothing is written", async () => {
        renderTile([gapItem]);
        await click(screen.getByRole("button", { name: "Add to career" }));
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      it("a set from this year, or later: From the set's year alone, open ('present')", async () => {
        queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "2026" }];
        renderTile([gapItem]);
        await click(screen.getByRole("button", { name: "Add to career" }));
        expect(screen.getByText("Prefilled San Diego Padres 2026-")).toBeTruthy();
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      it("replaces '+ Add stint' on the gap row: one button opens the form", () => {
        renderTile([gapItem]);
        expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: /\+ Add stint/ })).toBeNull();
      });

      it("is not rendered while the form is open, and is back once it closes", async () => {
        renderTile([gapItem]);
        await click(screen.getByRole("button", { name: "Add to career" }));
        expect(screen.queryByRole("button", { name: "Add to career" })).toBeNull();
        expect(screen.queryByRole("button", { name: /\+ Add stint/ })).toBeNull();
        await click(screen.getByRole("button", { name: "Close stub" }));
        expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add to career" })));
      });

      it("is not rendered while a form that opened by itself is open", () => {
        renderTile([gapItem], context(), madeHere());
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Add to career" })).toBeNull();
      });

      it("the form's '+ Add' writes the stint to the player and tells the walk it was answered", async () => {
        const onAnswered = vi.fn();
        const props: TidyTileProps = {
          row: card(),
          context: context(),
          attention: { level: "check", items: [gapItem] },
          leafId: "leaf-1" as never,
          sportId: SPORT as never,
          leafCards: [],
          setName: "Set",
        };
        render(
          <AnsweredProvider value={onAnswered}>
            <CareerTile {...props} />
          </AnsweredProvider>,
        );
        await click(screen.getByRole("button", { name: "Add to career" }));
        expect(onAnswered).not.toHaveBeenCalled();
        await click(screen.getByRole("button", { name: "Entry form stub" }));
        expect(onAnswered).toHaveBeenCalledTimes(1);
      });

      it("names the player when two gaps are on the card", () => {
        renderTile(
          [gapItem, { ...gapItem, playerId: "player-2", key: "careerGap:y" }],
          context({ players: [player(), player({ playerId: "player-2", name: "Fernando Tatis" })] }),
          undefined,
          card({ playerIds: ["player-1", "player-2"] }),
        );
        expect(screen.getByRole("button", { name: "Add to career for Jackson Merrill" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Add to career for Fernando Tatis" })).toBeTruthy();
      });
    });

    it("says what Save & next will do while the gap is open, when the set's year is known (A8)", () => {
      renderTile([gapItem]);
      expect(screen.getByText("Save & next adds it to the career.")).toBeTruthy();
    });

    it("says nothing of it when the set has no year: there is no stint to add", () => {
      queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "Unknown" }];
      renderTile([gapItem]);
      expect(screen.queryByText(/Save & next adds it/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Add to career" })).toBeNull();
      // With no year there is nothing to prefill: "+ Add stint" stays.
      expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
    });

    describe("points at the Team tile's swap pills (NEO-672)", () => {
      it("says 'Or swap the card's team below.' while the gap is open and a career team covers the set's year", () => {
        // The default player's El Paso stint (2022–2023) is inside a 2024 set's window.
        renderTile([gapItem]);
        expect(screen.getByText("Or swap the card's team below.")).toBeTruthy();
      });

      it("a managing stint covering the set's year offers the swap too (NEO-738)", () => {
        renderTile(
          [gapItem],
          context({
            players: [
              player({
                stints: [{ teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2023, toYear: 2024, role: "manager" }],
              }),
            ],
          }),
        );
        expect(screen.getByText("Or swap the card's team below.")).toBeTruthy();
      });

      it("says nothing of it when no career stint covers the set's year (no pill is offered)", () => {
        renderTile(
          [gapItem],
          context({ players: [player({ stints: [{ teamId: "t-old", teamName: "El Paso Chihuahuas", fromYear: 2010, toYear: 2012 }] })] }),
        );
        expect(screen.queryByText(/Or swap the card/)).toBeNull();
      });

      it("says nothing of it when the only covering team is already on the card (no pill is offered)", () => {
        renderTile([gapItem], context(), undefined, card({ teamOnCardIds: ["team-pad", "t-old"] }));
        expect(screen.queryByText(/Or swap the card/)).toBeNull();
      });

      it("says nothing of it for a player with no career", () => {
        renderTile([gapItem], context({ players: [player({ stints: [] })] }));
        expect(screen.queryByText(/Or swap the card/)).toBeNull();
      });

      it("says nothing of it when the set has no year", () => {
        queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "Unknown" }];
        renderTile([gapItem]);
        expect(screen.queryByText(/Or swap the card/)).toBeNull();
      });

      it("is gone with the gap", () => {
        renderTile([]);
        expect(screen.queryByText(/Or swap the card/)).toBeNull();
      });
    });

    it("offers no 'Keep as is': nothing records that a gap was seen, so the only ways out are the data", () => {
      renderTile([gapItem]);
      expect(screen.queryByRole("button", { name: "Keep as is" })).toBeNull();
    });

    it("'+ Add stint' (a set with no year) adds a team NB holds, with its years", async () => {
      queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "Unknown" }];
      renderTile([gapItem]);
      await click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
      await click(screen.getByRole("button", { name: "Entry form stub" }));
      expect(mutation("players.addStint")).toHaveBeenCalledWith({
        playerId: "player-1",
        teamId: "team-tex",
        fromYear: 2020,
      });
    });

    it("the form with Manager ticked adds a manager stint (NEO-678)", async () => {
      renderTile([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      await click(screen.getByRole("button", { name: "Manager entry form stub" }));
      expect(mutation("players.addStint")).toHaveBeenCalledWith({
        playerId: "player-1",
        teamId: "team-tex",
        fromYear: 2020,
        role: "manager",
      });
    });

    it("shows a refused write inline", async () => {
      mutation("players.addStint").mockRejectedValueOnce(new Error("Server Error"));
      renderTile([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      await click(screen.getByRole("button", { name: "Entry form stub" }));
      expect(screen.getByRole("alert").textContent).toBe("Couldn't add that stint. Try again.");
    });
  });

    describe("a card carrying the MGR chip is a manager career question (NEO-715)", () => {
      const mgrCard = () => card({ attributes: ["MGR"] });

      describe("'Add to career' opens the form as a manager stint", () => {
        beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
        afterEach(() => vi.useRealTimers());

        it("the Manager box opens ticked, and nothing is written", async () => {
          renderTile([gapItem], context(), undefined, mgrCard());
          await click(screen.getByRole("button", { name: "Add to career" }));
          expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
          expect(screen.getByText("Prefilled role manager")).toBeTruthy();
          expect(mutation("players.addStint")).not.toHaveBeenCalled();
        });

        it("a card without the chip opens a playing stint, as before", async () => {
          renderTile([gapItem], context(), undefined, card({ attributes: ["RC"] }));
          await click(screen.getByRole("button", { name: "Add to career" }));
          expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
          expect(screen.queryByText(/Prefilled role/)).toBeNull();
        });
      });

      it("the hint says the stint is a manager's, and the 'Add to career' button is described by it", () => {
        renderTile([gapItem], context(), undefined, mgrCard());
        const hint = screen.getByText("Save & next adds it to the career as a manager.");
        expect(screen.queryByText("Save & next adds it to the career.")).toBeNull();
        const button = screen.getByRole("button", { name: "Add to career" });
        expect(hint.id).not.toBe("");
        expect(button.getAttribute("aria-describedby")).toBe(hint.id);
      });

      it("a card without the chip keeps the plain hint and no description on the button", () => {
        renderTile([gapItem], context(), undefined, card({ attributes: ["RC"] }));
        expect(screen.getByText("Save & next adds it to the career.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Add to career" }).hasAttribute("aria-describedby")).toBe(false);
      });

      it("the '+ Add stint' prefill opens with the manager role", () => {
        renderTile([gapItem], context(), madeHere(), mgrCard());
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(screen.getByText("Prefilled role manager")).toBeTruthy();
      });

      it("a card without the chip prefills no role", () => {
        renderTile([gapItem], context(), madeHere());
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(screen.queryByText(/Prefilled role/)).toBeNull();
      });

      it("a PLAYING stint for the team in the year covers it: the form stays closed", () => {
        renderTile(
          [gapItem],
          context({
            players: [player({ stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2020, toYear: 2021 }] })],
          }),
          madeHere(),
          mgrCard(),
        );
        expect(screen.queryByText(/Prefilled/)).toBeNull();
      });

      it("a MANAGING stint for the team in the year covers it too: the form stays closed", () => {
        renderTile(
          [gapItem],
          context({
            players: [
              player({
                stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2024, toYear: 2024, role: "manager" }],
              }),
            ],
          }),
          madeHere(),
          mgrCard(),
        );
        expect(screen.queryByText(/Prefilled/)).toBeNull();
      });

      it("a managing stint outside the year does not cover it", () => {
        renderTile(
          [gapItem],
          context({
            players: [
              player({
                stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2025, role: "manager" }],
              }),
            ],
          }),
          madeHere(),
          mgrCard(),
        );
        expect(screen.getByText("Prefilled role manager")).toBeTruthy();
      });
    });

    describe("a player made on this card: the card's team, as a stint for the card's year (NEO-657)", () => {
      const renderWithSave = (ctx: TidyCardContext) => {
        const { registry, run } = createBeforeSaveRegistry();
        const props: TidyTileProps = {
          row: card(),
          context: ctx,
          attention: { level: "check", items: [gapItem] },
          leafId: "leaf-1" as never,
          sportId: SPORT as never,
          leafCards: [],
          setName: "Set",
        };
        render(
          <WalkMemoryProvider value={madeHere()}>
            <BeforeSaveProvider value={registry}>
              <CareerTile {...props} />
            </BeforeSaveProvider>
          </WalkMemoryProvider>,
        );
        return run;
      };

      it("opens '+ Add stint' already holding the card's team and the year as both From and To", () => {
        renderTile([gapItem], context(), madeHere());
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeNull();
      });

      it("a stint for that team that already counts for the year leaves the form closed", () => {
        renderTile(
          [gapItem],
          context({
            players: [player({ stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2020, toYear: 2021 }] })],
          }),
          madeHere(),
        );
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
      });

      it("a MANAGING stint for that team in the year leaves the form closed: it counts like a playing one (NEO-738)", () => {
        renderTile(
          [gapItem],
          context({
            players: [
              player({
                stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2024, toYear: 2024, role: "manager" }],
              }),
            ],
          }),
          madeHere(),
        );
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
      });

      it("a stint for that team that starts after the year does not count", () => {
        renderTile(
          [gapItem],
          context({
            players: [player({ stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2025 }] })],
          }),
          madeHere(),
        );
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
      });

      it.each([
        // The context does not name the gap's team, so there is nothing to prefill: "+ Add stint".
        ["no team on the card", { teams: [] }, "+ Add stint for Jackson Merrill"],
        [
          "two teams on the card",
          {
            teams: [
              { teamId: "team-pad", name: "San Diego Padres", onCard: true, candidate: false },
              { teamId: "team-tex", name: "Texas Rangers", onCard: true, candidate: false },
            ],
          },
          "Add to career",
        ],
        [
          "a team only a name row offered",
          { teams: [{ teamId: "team-pad", name: "San Diego Padres", onCard: false, candidate: true }] },
          "Add to career",
        ],
      ])("%s: nothing opens by itself", (_label, over, button) => {
        renderTile([gapItem], context(over), madeHere());
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        expect(screen.getByRole("button", { name: button })).toBeTruthy();
      });

      it("a set with no year: nothing is prefilled", () => {
        queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "Unknown" }];
        renderTile([gapItem], context(), madeHere());
        expect(screen.queryByText(/Prefilled/)).toBeNull();
      });

      it("the team arriving later (answered on the Team tile) opens the form then", () => {
        const memory = madeHere();
        const { rerender } = renderTile([gapItem], context({ teams: [] }), memory);
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        const props: TidyTileProps = {
          row: card(),
          context: context(),
          attention: { level: "check", items: [gapItem] },
          leafId: "leaf-1" as never,
          sportId: SPORT as never,
          leafCards: [],
          setName: "Set",
        };
        rerender(
          <WalkMemoryProvider value={memory}>
            <CareerTile {...props} />
          </WalkMemoryProvider>,
        );
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
      });

      it("Save & next with the form still open adds the stint as it shows, years the operator changed included", async () => {
        const run = renderWithSave(context());
        await click(screen.getByRole("button", { name: "Edit the years stub" }));
        let ok = false;
        const wrote = new Set<string>();
        await act(async () => {
          ok = await run(wrote);
        });
        expect(ok).toBe(true);
        // The walk is told which gap (player and the row's team) was written, so it adds no default stint on top.
        expect([...wrote]).toEqual([gapKey("player-1", "team-pad")]);
        expect(mutation("players.addStint")).toHaveBeenCalledTimes(1);
        expect(mutation("players.addStint")).toHaveBeenCalledWith({
          playerId: "player-1",
          teamId: "team-pad",
          fromYear: 2023,
          toYear: 2024,
          });
      });

      it("Save & next with Manager ticked on the open form adds a manager stint (NEO-678)", async () => {
        const run = renderWithSave(context());
        await click(screen.getByRole("button", { name: "Tick Manager stub" }));
        await act(async () => {
          await run(new Set<string>());
        });
        expect(mutation("players.addStint")).toHaveBeenCalledWith({
          playerId: "player-1",
          teamId: "team-pad",
          fromYear: 2024,
          toYear: 2024,
          role: "manager",
        });
      });

      it("Save & next holds the card when the stint will not write", async () => {
        mutation("players.addStint").mockRejectedValueOnce(new Error("Server Error"));
        const run = renderWithSave(context());
        let ok = true;
        await act(async () => {
          ok = await run();
        });
        expect(ok).toBe(false);
      });

      it("closing the form writes nothing at the tile; Save & next then adds only what is open", async () => {
        const run = renderWithSave(context());
        await click(screen.getByRole("button", { name: "Close stub" }));
        expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
        await act(async () => {
          await run();
        });
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      describe("a card with two players made on it: the prefill needs one team on the card, not one player", () => {
        const second = player({ playerId: "player-2", name: "Fernando Tatis" });
        const twoPlayerCard = () =>
          card({ playerIds: ["player-1", "player-2"], cardName: "Jackson Merrill / Fernando Tatis" });
        const twoPlayers = (over: Record<string, unknown> = {}) => context({ players: [player(), second], ...over });
        const madeBoth = () => {
          const memory = madeHere();
          memory.rememberMadePlayer(CARD, "player-2");
          return memory;
        };

        it("each player made here gets the prefilled form, with no career gap shown (the live gap is one-player only)", () => {
          renderTile([], twoPlayers(), madeBoth(), twoPlayerCard());
          expect(screen.getAllByText("Prefilled San Diego Padres 2024-2024")).toHaveLength(2);
          expect(screen.getByRole("group", { name: "Career Jackson Merrill" })).toBeTruthy();
          expect(screen.getByRole("group", { name: "Career Fernando Tatis" })).toBeTruthy();
          expect(screen.getByRole("group", { name: "Career" }).getAttribute("data-tidy-level")).toBe("check");
        });

        it("a player not made on this card has none, and a player whose career already counts has none", () => {
          const memory = madeHere();
          renderTile([], twoPlayers(), memory, twoPlayerCard());
          expect(screen.getAllByText("Prefilled San Diego Padres 2024-2024")).toHaveLength(1);
          expect(screen.queryByRole("group", { name: "Career Fernando Tatis" })).toBeNull();
        });

        it("a gap on one player and a made player without one: both are prefilled, each once", () => {
          renderTile([gapItem], twoPlayers(), madeBoth(), twoPlayerCard());
          expect(screen.getAllByText("Prefilled San Diego Padres 2024-2024")).toHaveLength(2);
          expect(screen.getAllByRole("group", { name: "Career Jackson Merrill" })).toHaveLength(1);
        });

        it("two teams on the card: nothing is prefilled, and with no gap there is no tile", () => {
          const { container } = renderTile(
            [],
            twoPlayers({
              teams: [
                { teamId: "team-pad", name: "San Diego Padres", onCard: true, candidate: false },
                { teamId: "team-tex", name: "Texas Rangers", onCard: true, candidate: false },
              ],
            }),
            madeBoth(),
            twoPlayerCard(),
          );
          expect(container.textContent).toBe("");
        });

        it("Save & next adds what each open form shows and reports both players", async () => {
          const { registry, run } = createBeforeSaveRegistry();
          const props: TidyTileProps = {
            row: twoPlayerCard(),
            context: twoPlayers(),
            attention: { level: "check", items: [] },
            leafId: "leaf-1" as never,
            sportId: SPORT as never,
            leafCards: [],
            setName: "Set",
          };
          render(
            <WalkMemoryProvider value={madeBoth()}>
              <BeforeSaveProvider value={registry}>
                <CareerTile {...props} />
              </BeforeSaveProvider>
            </WalkMemoryProvider>,
          );
          const wrote = new Set<string>();
          await act(async () => {
            await run(wrote);
          });
          expect(mutation("players.addStint")).toHaveBeenCalledTimes(2);
          expect(mutation("players.addStint")).toHaveBeenCalledWith({
            playerId: "player-2",
            teamId: "team-pad",
            fromYear: 2024,
            toYear: 2024,
          });
          expect([...wrote].sort()).toEqual([gapKey("player-1", "team-pad"), gapKey("player-2", "team-pad")]);
        });
      });

      it("'Add to career' after closing the form opens it prefilled again, and Save & next adds what it shows (NEO-842)", async () => {
        const run = renderWithSave(context());
        await click(screen.getByRole("button", { name: "Close stub" }));
        await click(screen.getByRole("button", { name: "Add to career" }));
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        await act(async () => {
          await run();
        });
        expect(mutation("players.addStint")).toHaveBeenCalledTimes(1);
        expect(mutation("players.addStint")).toHaveBeenCalledWith({
          playerId: "player-1",
          teamId: "team-pad",
          fromYear: 2024,
          toYear: 2024,
        });
      });

      it("a plain '+ Add stint' form (a made player with no gap row) is not added by Save & next", async () => {
        const { registry, run } = createBeforeSaveRegistry();
        const props: TidyTileProps = {
          row: card(),
          context: context(),
          attention: { level: "check", items: [] },
          leafId: "leaf-1" as never,
          sportId: SPORT as never,
          leafCards: [],
          setName: "Set",
        };
        render(
          <WalkMemoryProvider value={madeHere()}>
            <BeforeSaveProvider value={registry}>
              <CareerTile {...props} />
            </BeforeSaveProvider>
          </WalkMemoryProvider>,
        );
        await click(screen.getByRole("button", { name: "Close stub" }));
        await click(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" }));
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        await act(async () => {
          await run();
        });
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      it("a stint for that team that ended before the year still counts (the career-gap rule ignores the end year), so the form stays closed", () => {
        renderTile(
          [gapItem],
          context({
            players: [player({ stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2018, toYear: 2020 }] })],
          }),
          madeHere(),
        );
        expect(screen.queryByText(/Prefilled/)).toBeNull();
      });

      it("a stint for a different team does not block the prefill, even one spanning the year", () => {
        renderTile(
          [gapItem],
          context({
            players: [player({ stints: [{ teamId: "team-tex", teamName: "Texas Rangers", fromYear: 2020, toYear: 2026 }] })],
          }),
          madeHere(),
        );
        expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
      });

      it("a player not made on this card (an existing player's gap) gets no prefilled form", () => {
        renderTile([gapItem], context({ players: [player({ stints: [] })] }));
        expect(screen.queryByText(/Prefilled/)).toBeNull();
      });

      it("Save & next after the form became unaddable adds nothing and lets the card move on", async () => {
        const run = renderWithSave(context());
        await click(screen.getByRole("button", { name: "Clear the form stub" }));
        let ok = false;
        await act(async () => {
          ok = await run();
        });
        expect(ok).toBe(true);
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      it("'+ Add' writes the stint now and the form closes", async () => {
        renderTile([gapItem], context(), madeHere());
        await click(screen.getByRole("button", { name: "Entry form stub" }));
        expect(mutation("players.addStint")).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/Prefilled/)).toBeNull();
        // NEO-657: one instance, so focus lands on the button the form closed into.
        await waitFor(() =>
          expect(document.activeElement).toBe(
            screen.getByRole("button", { name: "Add to career" }),
          ),
        );
      });
    });

  describe("Clear: the card keeps its team and the career gets no stint (NEO-842)", () => {
    const LEAVES = "Save & next leaves the career as it is.";
    const ADDS = "Save & next adds it to the career.";
    const twoTeams = () =>
      context({
        teams: [
          { teamId: "team-pad", name: "San Diego Padres", onCard: true, candidate: false },
          { teamId: "team-tex", name: "Texas Rangers", onCard: true, candidate: false },
        ],
      });
    const texGap = { ...gapItem, teamId: "team-tex", key: "careerGap:tex" } as const;

    /** The tile inside a walk's memory and before-save registry; `run` is the walk's Save & next hook run. */
    function renderWalk(
      items: TidyAttention["items"],
      opts: { memory?: WalkMemory; ctx?: TidyCardContext; row?: TidyRow } = {},
    ) {
      const memory = opts.memory ?? new WalkMemory();
      const { registry, run } = createBeforeSaveRegistry();
      const props: TidyTileProps = {
        row: opts.row ?? card(),
        context: opts.ctx ?? context(),
        attention: { level: "check", items },
        leafId: "leaf-1" as never,
        sportId: SPORT as never,
        leafCards: [],
        setName: "Set",
      };
      const view = render(
        <WalkMemoryProvider value={memory}>
          <BeforeSaveProvider value={registry}>
            <CareerTile {...props} />
          </BeforeSaveProvider>
        </WalkMemoryProvider>,
      );
      return { memory, run, view };
    }
    const save = async (run: (wrote?: Set<string>) => Promise<boolean>) => {
      const wrote = new Set<string>();
      let ok = false;
      await act(async () => {
        ok = await run(wrote);
      });
      return { ok, wrote };
    };

    it("a form opened with 'Add to career' is added as it shows by Save & next", async () => {
      const { run } = renderWalk([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      const { ok, wrote } = await save(run);
      expect(ok).toBe(true);
      expect([...wrote]).toEqual([gapKey("player-1", "team-pad")]);
      expect(mutation("players.addStint")).toHaveBeenCalledWith({
        playerId: "player-1",
        teamId: "team-pad",
        fromYear: 2024,
        toYear: 2024,
      });
    });

    it("emptied (Clear): the hint changes, the form stays open, Save & next writes nothing and names no gap", async () => {
      const { run, memory } = renderWalk([gapItem], { memory: madeHere() });
      expect(screen.getByText(ADDS)).toBeTruthy();
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      expect(screen.getByText(LEAVES).getAttribute("role")).toBe("status");
      expect(screen.queryByText(ADDS)).toBeNull();
      expect(screen.getByRole("button", { name: "Close stub" })).toBeTruthy();
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
      const { ok, wrote } = await save(run);
      expect(ok).toBe(true);
      expect(wrote.size).toBe(0);
      expect(mutation("players.addStint")).not.toHaveBeenCalled();
    });

    it("emptied by hand reads the same as Clear: the form tells its host it is empty", async () => {
      // The stub's button is what the real form does for both (see AddStintEntry.test, with the real form).
      const { memory } = renderWalk([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
      expect(screen.getByText(LEAVES)).toBeTruthy();
    });

    it("Esc after Clear: the form closes, and the gap is still left alone", async () => {
      const { run, memory } = renderWalk([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      await click(screen.getByRole("button", { name: "Close stub" }));
      expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
      expect(screen.getByText(LEAVES)).toBeTruthy();
      await save(run);
      expect(mutation("players.addStint")).not.toHaveBeenCalled();
    });

    it("a form that was NOT cleared and is closed with Esc keeps the default: the hint still says it is added", async () => {
      const { memory } = renderWalk([gapItem]);
      await click(screen.getByRole("button", { name: "Add to career" }));
      await click(screen.getByRole("button", { name: "Close stub" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
      expect(screen.getByText(ADDS)).toBeTruthy();
    });

    it("Back to the card in the same sitting: the form does not open by itself, and the clear holds", async () => {
      const first = renderWalk([gapItem], { memory: madeHere() });
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      first.view.unmount();
      // The walk left the card (its made-player record goes) and came back to it.
      first.memory.leaveCard(CARD);
      first.memory.rememberMadePlayer(CARD, "player-1");
      const again = renderWalk([gapItem], { memory: first.memory });
      expect(screen.queryByText(/Prefilled/)).toBeNull();
      expect(screen.getByRole("button", { name: "Add to career" })).toBeTruthy();
      expect(screen.getByText(LEAVES)).toBeTruthy();
      await save(again.run);
      expect(mutation("players.addStint")).not.toHaveBeenCalled();
    });

    it("a cleared gap is not forgotten when the walk leaves the card", () => {
      const memory = new WalkMemory();
      memory.setGapCleared(CARD, "player-1", "team-pad", true);
      memory.leaveCard(CARD);
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
    });

    it("'Add to career' after a clear forgets it and prefills again", async () => {
      const { run, memory } = renderWalk([gapItem], { memory: madeHere() });
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      await click(screen.getByRole("button", { name: "Close stub" }));
      await click(screen.getByRole("button", { name: "Add to career" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
      expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
      expect(screen.getByText(ADDS)).toBeTruthy();
      await save(run);
      expect(mutation("players.addStint")).toHaveBeenCalledWith({
        playerId: "player-1",
        teamId: "team-pad",
        fromYear: 2024,
        toYear: 2024,
      });
    });

    it("a cleared form the operator refills with a valid stint is added as it shows", async () => {
      const { run, memory } = renderWalk([gapItem], { memory: madeHere() });
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      await click(screen.getByRole("button", { name: "Refill the form stub" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
      expect(screen.getByText(ADDS)).toBeTruthy();
      const { wrote } = await save(run);
      expect(mutation("players.addStint")).toHaveBeenCalledWith({ playerId: "player-1", teamId: "team-tex", fromYear: 2020 });
      // The form belongs to the row's gap, not to the team it was changed to.
      expect([...wrote]).toEqual([gapKey("player-1", "team-pad")]);
    });

    it("a stint written with '+ Add' from a form that was emptied on the way is no clear", async () => {
      const { memory } = renderWalk([gapItem], { memory: madeHere() });
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      await click(screen.getByRole("button", { name: "Entry form stub" }));
      expect(mutation("players.addStint")).toHaveBeenCalledTimes(1);
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(false);
    });

    it("a made player with no gap: Clear keeps the form from opening again, and Save & next writes nothing", async () => {
      const { run, memory } = renderWalk([], { memory: madeHere() });
      await click(screen.getByRole("button", { name: "Empty the form stub" }));
      expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
      await click(screen.getByRole("button", { name: "Close stub" }));
      expect(screen.getByRole("button", { name: "+ Add stint for Jackson Merrill" })).toBeTruthy();
      await save(run);
      expect(mutation("players.addStint")).not.toHaveBeenCalled();
    });

    describe("a card with two teams: each gap is its own", () => {
      const twoGapRows = () => {
        const w = renderWalk([gapItem, texGap], { ctx: twoTeams() });
        // One player, two gaps: the team tells the rows apart.
        const pad = screen.getByRole("group", { name: "Career Jackson Merrill, San Diego Padres" });
        const tex = screen.getByRole("group", { name: "Career Jackson Merrill, Texas Rangers" });
        return { ...w, pad: within(pad), tex: within(tex) };
      };

      it("each row's 'Add to career' opens a form holding its own team", async () => {
        const { pad, tex } = twoGapRows();
        await click(pad.getByRole("button", { name: "Add to career for Jackson Merrill, San Diego Padres" }));
        expect(pad.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
        expect(tex.queryByText(/Prefilled/)).toBeNull();
        await click(tex.getByRole("button", { name: "Add to career for Jackson Merrill, Texas Rangers" }));
        expect(tex.getByText("Prefilled Texas Rangers 2024-2024")).toBeTruthy();
      });

      it("two forms open at once: both are saved", async () => {
        const { run, pad, tex } = twoGapRows();
        await click(pad.getByRole("button", { name: "Add to career for Jackson Merrill, San Diego Padres" }));
        await click(tex.getByRole("button", { name: "Add to career for Jackson Merrill, Texas Rangers" }));
        const { wrote } = await save(run);
        expect(mutation("players.addStint")).toHaveBeenCalledTimes(2);
        expect([...wrote].sort()).toEqual([gapKey("player-1", "team-pad"), gapKey("player-1", "team-tex")]);
      });

      it("clearing one team's form leaves the other's default to the walk, and says so on its own row only", async () => {
        const { run, memory, pad, tex } = twoGapRows();
        await click(pad.getByRole("button", { name: "Add to career for Jackson Merrill, San Diego Padres" }));
        await click(pad.getByRole("button", { name: "Empty the form stub" }));
        expect(memory.gapCleared(CARD, "player-1", "team-pad")).toBe(true);
        expect(memory.gapCleared(CARD, "player-1", "team-tex")).toBe(false);
        expect(pad.getByText("Save & next leaves the career as it is for San Diego Padres.")).toBeTruthy();
        expect(tex.getByText(ADDS)).toBeTruthy();
        const { wrote } = await save(run);
        // Nothing written, and the other team's gap is not marked as written: its default is the walk's.
        expect(wrote.size).toBe(0);
        expect(mutation("players.addStint")).not.toHaveBeenCalled();
      });

      it("writing one team's form does not silence the other team's default", async () => {
        const { run, pad, tex } = twoGapRows();
        await click(tex.getByRole("button", { name: "Add to career for Jackson Merrill, Texas Rangers" }));
        // The form's team is changed to the Padres (the stub's draft names team-pad): still the Rangers row's gap.
        await click(tex.getByRole("button", { name: "Edit the years stub" }));
        const { wrote } = await save(run);
        expect([...wrote]).toEqual([gapKey("player-1", "team-tex")]);
        expect(wrote.has(gapKey("player-1", "team-pad"))).toBe(false);
      });
    });

    describe("an MGR card", () => {
      it("a cleared gap says the career is left alone, and the button is no longer described by the manager line", async () => {
        const { memory } = renderWalk([gapItem], { row: card({ attributes: ["MGR"] }) });
        const button = screen.getByRole("button", { name: "Add to career" });
        expect(button.getAttribute("aria-describedby")).not.toBeNull();
        memory.setGapCleared(CARD, "player-1", "team-pad", true);
        await waitFor(() => expect(screen.getByText(LEAVES)).toBeTruthy());
        expect(screen.getByRole("button", { name: "Add to career" }).hasAttribute("aria-describedby")).toBe(false);
        expect(screen.queryByText(/as a manager/)).toBeNull();
      });
    });
  });

  describe("a player made on this card: the form opens with the gap's default stint (NEO-842)", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-06-01T12:00:00Z") }));
    afterEach(() => vi.useRealTimers());

    it("a set from this year: From only", () => {
      queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "2026" }];
      renderTile([gapItem], context(), madeHere());
      expect(screen.getByText("Prefilled San Diego Padres 2026-")).toBeTruthy();
    });

    it("a set from a past year: the single season", () => {
      renderTile([gapItem], context(), madeHere());
      expect(screen.getByText("Prefilled San Diego Padres 2024-2024")).toBeTruthy();
    });

    it("a stint that starts in the set's year still counts for it, so the open-ended default never reopens the form", () => {
      queryResults["selectorOptions.getAncestorChain"] = [{ _id: "y", level: "year", value: "2026" }];
      renderTile(
        [],
        context({ players: [player({ stints: [{ teamId: "team-pad", teamName: "San Diego Padres", fromYear: 2026 }] })] }),
        madeHere(),
      );
      expect(screen.queryByText(/Prefilled/)).toBeNull();
    });
  });
});
