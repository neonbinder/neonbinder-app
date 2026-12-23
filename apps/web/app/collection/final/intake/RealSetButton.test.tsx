/**
 * NEO-939 — the signed-in set pick. With wide picks off it is the checklist
 * pick it was; with them on, any level can be used, "Any sport" heads the
 * sports, and an insert with parallels offers both readings. The drill and the
 * cascade are stand-ins: each has its own tests.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_DRILL, type Drill } from "../catalog/drill";
import type { DrillState } from "../catalog/useDrillState";
import { pickKeyOf } from "./heldIntake";
import RealSetButton, { type SetDrill } from "./RealSetButton";

const item = (id: string, level: string, name: string, extra: object = {}) => ({
  id,
  level,
  name,
  hasChildren: true,
  ...extra,
});
const SPORT = item("sport1", "sport", "Baseball");
const YEAR = item("year1", "year", "2001");
const SET = item("set1", "setName", "Acme", { brandId: "brand1" });
const TYPE = item("type1", "variantType", "Inserts");
const INSERT = item("insert1", "variant", "Gold", { variantId: "insert1" });

/** The stand-in drill: whatever rows the url names are picked. */
function drillState(drill: Drill): DrillState {
  const rows = [
    { step: "sport" as const, title: "Sports", row: SPORT },
    { step: "year" as const, title: "Years", row: YEAR },
    { step: "set" as const, title: "Sets", row: SET },
    { step: "type" as const, title: "Variant Types", row: TYPE },
    { step: "variant" as const, title: "Inserts", row: INSERT },
  ];
  const picked = [...rows].reverse().find((r) => drill[r.step]);
  const checklist = drill.variant ? INSERT : null;
  return {
    drill,
    columns: rows.map((r) => ({ step: r.step, title: r.title, items: [r.row], selectedId: drill[r.step] })),
    checklist: checklist as DrillState["checklist"],
    checklistTitle: checklist ? "2001 Acme Gold" : null,
    title: picked ? (picked.step === "sport" ? "Baseball" : picked.step === "year" ? "2001 Baseball" : "2001 Acme") : null,
    pending: false,
  } as DrillState;
}

vi.mock("../catalog/useDrillState", () => ({ useDrillState: (drill: Drill) => drillState(drill) }));
vi.mock("../catalog/Cascade", () => ({
  default: ({ state, onDrill }: { state: DrillState; onDrill: (next: Drill) => void }) => (
    <>
      {state.columns.flatMap((column) =>
        (column.items ?? []).map((row) => (
          <button
            key={row.id}
            type="button"
            aria-pressed={column.selectedId === row.id}
            onClick={() => onDrill({ ...state.drill, [column.step]: row.id })}
          >
            {row.name}
          </button>
        )),
      )}
    </>
  ),
}));

afterEach(cleanup);

function show({
  wide = true,
  current = null,
  currentKey = null,
  restore = null,
}: { wide?: boolean; current?: string | null; currentKey?: string | null; restore?: SetDrill | null } = {}) {
  const onPick = vi.fn(() => Promise.resolve(true));
  const onFold = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <RealSetButton
      open
      onOpenChange={onOpenChange}
      current={current}
      currentKey={currentKey}
      wide={wide}
      restore={restore}
      onPick={onPick}
      onFold={onFold}
      onReturn={() => false}
      buttonRef={createRef<HTMLButtonElement>()}
    />,
  );
  return { onPick, onFold, onOpenChange };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const uses = () => screen.queryAllByRole("button", { name: /^(Use|Only) / }).map((b) => b.textContent);

describe("RealSetButton (NEO-939)", () => {
  it("with wide picks off, only a checklist can be used and there is no Any sport", () => {
    show({ wide: false });
    expect(screen.queryByRole("button", { name: "Any sport" })).toBeNull();
    expect(screen.getByText("Pick the set down to the variant. Cards are matched in it.")).toBeDefined();
    press("Baseball");
    expect(uses()).toEqual([]);
    press("Gold");
    expect(uses()).toEqual(["Use 2001 Acme Gold"]);
  });

  it("offers Use at every level, and hands a wider pick over as a scope", () => {
    const { onPick, onFold, onOpenChange } = show();
    press("Baseball");
    expect(uses()).toEqual(["Use Baseball"]);
    press("2001");
    expect(uses()).toEqual(["Use 2001 Baseball"]);
    press("Acme");
    press("Inserts");
    expect(uses()).toEqual(["Use 2001 Acme"]);
    expect(onPick).not.toHaveBeenCalled();
    press("Use 2001 Acme");
    const pick = { scope: { kind: "row", rowId: "type1" }, title: "2001 Acme" };
    expect(onPick).toHaveBeenCalledWith(pick);
    expect(onFold).toHaveBeenCalledWith(pick);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("offers an insert with parallels both ways", () => {
    const { onPick } = show({ restore: { drill: { ...EMPTY_DRILL, sport: "sport1", variant: "insert1" }, anySport: false } });
    expect(uses()).toEqual(["Use 2001 Acme Gold and its parallels", "Only 2001 Acme Gold"]);
    press("Only 2001 Acme Gold");
    expect(onPick).toHaveBeenCalledWith({ variantId: "insert1", title: "2001 Acme Gold" });
  });

  it("names the wider of the two apart from the one checklist", () => {
    const { onPick } = show({ restore: { drill: { ...EMPTY_DRILL, sport: "sport1", variant: "insert1" }, anySport: false } });
    press("Use 2001 Acme Gold and its parallels");
    expect(onPick).toHaveBeenCalledWith({
      scope: { kind: "row", rowId: "insert1" },
      title: "2001 Acme Gold and its parallels",
    });
  });

  it("uses everything from Any sport", () => {
    const { onPick } = show();
    press("Any sport");
    expect(uses()).toEqual(["Use Any sport"]);
    press("Use Any sport");
    expect(onPick).toHaveBeenCalledWith({ scope: { kind: "any" }, title: "Any sport" });
  });

  it("says a wide pick made with Use once the open run has it, from outside the panel", () => {
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      current: "2001 Acme Gold",
      currentKey: "insert1",
      runOpen: true,
      wide: true,
      restore: null,
      onPick: vi.fn(() => Promise.resolve(true)),
      onFold: vi.fn(),
      onReturn: () => false,
      buttonRef: createRef<HTMLButtonElement>(),
    };
    const view = render(<RealSetButton {...props} />);
    press("Baseball");
    press("Use Baseball");
    const said = () => screen.queryAllByRole("status").map((n) => n.textContent).join("");
    expect(said()).not.toContain("Cards are matched in Baseball.");
    const [pick] = props.onPick.mock.calls[0] as unknown as [Parameters<typeof pickKeyOf>[0]];
    view.rerender(<RealSetButton {...props} open={false} current="Baseball" currentKey={pickKeyOf(pick)} />);
    expect(said()).toContain("Cards are matched in Baseball.");
  });

  it("reopens on the run's own pick, and using it again changes nothing", () => {
    const { onPick, onOpenChange } = show({
      current: "Any sport",
      currentKey: "any",
      restore: { drill: EMPTY_DRILL, anySport: true },
    });
    expect(screen.getByRole("button", { name: "Any sport" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
    press("Use Any sport");
    expect(onPick).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
