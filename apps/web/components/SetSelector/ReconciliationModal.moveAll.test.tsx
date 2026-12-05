/**
 * NEO-729 (Jason, 2026-12-04) — "Move all to Inserts", inside a column's opened
 * "don't match the Base" group. It files, as new inserts, only the sets still
 * left in that group; a set already made its own set is no longer in it.
 *
 * A fake Convex client answers the Base check from a per-id verdict table
 * (the rules are `lib/cards/base-match.test.ts`; the probe queue is
 * `base-match-probe.test.tsx`).
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { getFunctionName } from "convex/server";
import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { BASE_MATCH_COPY } from "@/lib/cards/base-match";
import ReconciliationModal, {
  type InsertPlacementOptions,
  type PlatformItem,
} from "./ReconciliationModal";

const VT = "vt1" as Id<"selectorOptions">;
const PLACEMENT: InsertPlacementOptions = {
  insertTypeId: "vtInsert" as Id<"selectorOptions">,
  inserts: [],
};

const TROUT = { cardNumber: "1", cardName: "Mike Trout" };
const NOBODY = { cardNumber: "99", cardName: "Nobody" };

function signature() {
  const first = {
    cardNumber: "1",
    cardName: "Mike Trout",
    namesOnCard: ["Mike Trout"],
    isTeamCard: false,
  };
  return {
    status: "ok",
    baseId: "base1",
    baseName: "Base",
    first,
    perSide: { bsc: 0, sportlots: 0 },
    cards: [first],
  };
}

/** Every id answers "match" unless `mismatched` lists it. */
function fakeClient(mismatched: string[]) {
  return {
    query: vi.fn((ref: never) => {
      expect(getFunctionName(ref)).toBe("baseMatchProbe:getBaseSignatureForVariantType");
      return Promise.resolve(signature());
    }),
    action: vi.fn((ref: never, args: { setIds?: string[]; variantNameIds?: string[] }) => {
      const ids = args.setIds ?? args.variantNameIds ?? [];
      const bscCall = getFunctionName(ref) === "baseMatchProbe:probeBscSets";
      return Promise.resolve(
        ids.map((id) => {
          const first = mismatched.includes(id) ? NOBODY : TROUT;
          return bscCall
            ? { id, status: "ok", count: 0, first }
            : { id, status: "ok", first, nonVariationRowsOnPage: 1, pageHadRows: true };
        }),
      );
    }),
    watchQuery: vi.fn(() => ({
      onUpdate: () => () => undefined,
      localQueryResult: () => undefined,
      journal: () => undefined,
    })),
  };
}

const sl = (value: string, platformValue: string): PlatformItem => ({ value, platformValue });
const OK = sl("Sl Ok", "sl-ok");
const BAD1 = sl("Sl Bad One", "sl-bad1");
const BAD2 = sl("Sl Bad Two", "sl-bad2");
const BAD3 = sl("Sl Bad Three", "sl-bad3");
const BAD_IDS = ["sl-bad1", "sl-bad2", "sl-bad3"];

async function settle() {
  for (let i = 0; i < 12; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function flushFrame() {
  await act(async () => {
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  });
}

async function renderModal(insertPlacement: InsertPlacementOptions | null = PLACEMENT) {
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <ConvexProvider client={fakeClient(BAD_IDS) as never}>
      <ReconciliationModal
        isOpen
        onClose={vi.fn()}
        onConfirm={onConfirm}
        level="insert"
        baseCheck={{ variantTypeId: VT }}
        insertPlacement={insertPlacement ?? undefined}
        initialData={{
          autoMatched: [],
          unmatchedBsc: [],
          unmatchedSl: [OK, BAD1, BAD2, BAD3],
          slCandidates: [],
        }}
      />
    </ConvexProvider>,
  );
  await settle();
  return { onConfirm };
}

const toggle = () => screen.getByRole("button", { name: /that don't match the Base, SportLots$/ });
const moveAll = (name = "Move all to Inserts, SportLots sets") =>
  screen.queryByRole("button", { name });
// The footer's own sr-only status, just before the title-clash one.
const movedNote = (regions: HTMLElement[]) =>
  regions.find((r) => r.classList.contains("sr-only") && r.nextElementSibling?.className.includes("text-neon-pink-text"))!;
const ownSet = (label: string) => screen.queryByLabelText(`Make its own set: ${label}`);
const filter = () => screen.getByLabelText("Search SportLots items") as HTMLInputElement;

async function savedItems(onConfirm: ReturnType<typeof vi.fn>) {
  fireEvent.click(screen.getByText(/^Save \d+ sets?$/));
  await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  return onConfirm.mock.calls[0][0].items as Array<{
    value: string;
    placement?: unknown;
    platformData: { sportlots?: string[] };
  }>;
}

describe("Move all to Inserts (NEO-729)", () => {
  test("is hidden while the group is folded", async () => {
    await renderModal();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(moveAll()).toBeNull();
    expect(screen.queryByText("Move all to Inserts")).toBeNull();
  });

  test("shows once the group is open, as its first child, named for the column", async () => {
    await renderModal();
    fireEvent.click(toggle());
    const button = moveAll()!;
    expect(button.textContent).toBe("Move all to Inserts");
    expect(button.getAttribute("aria-label")).toBe("Move all to Inserts, SportLots sets");
    const group = screen.getByRole("group", { name: /that don't match the Base/ });
    expect(group.firstElementChild).toBe(button);
    // Folding it again takes it away.
    fireEvent.click(toggle());
    expect(moveAll()).toBeNull();
  });

  test("is absent without insertPlacement, open or not", async () => {
    await renderModal(null);
    fireEvent.click(toggle());
    expect(ownSet("Sl Bad One")).toBeTruthy();
    expect(moveAll()).toBeNull();
    expect(screen.queryByText(/Move all/)).toBeNull();
  });

  test("moves the group's sets, each as its own set filed as a new insert", async () => {
    const { onConfirm } = await renderModal();
    fireEvent.click(toggle());
    fireEvent.click(moveAll()!);

    expect(screen.getByRole("heading", { name: "Ready (3)" })).toBeTruthy();
    // The set that matched the Base stays in Pending, and the group is gone.
    expect(ownSet("Sl Ok")).toBeTruthy();
    expect(ownSet("Sl Bad One")).toBeNull();
    expect(screen.queryByRole("button", { name: /that don't match the Base/ })).toBeNull();

    const items = await savedItems(onConfirm);
    expect(items.map((i) => [i.value, i.platformData.sportlots, i.placement])).toEqual([
      ["Sl Bad One", ["sl-bad1"], { kind: "newInsert" }],
      ["Sl Bad Two", ["sl-bad2"], { kind: "newInsert" }],
      ["Sl Bad Three", ["sl-bad3"], { kind: "newInsert" }],
    ]);
  });

  test("moves only what the search leaves in the group, and says how many", async () => {
    const { onConfirm } = await renderModal();
    fireEvent.click(toggle());
    fireEvent.change(filter(), { target: { value: "two" } });

    const button = moveAll("Move all 1 to Inserts, SportLots set")!;
    expect(button.textContent).toBe("Move all 1 to Inserts");
    fireEvent.click(button);

    // The others still sit set aside, and the button is back to its plain name.
    fireEvent.change(filter(), { target: { value: "" } });
    expect(screen.getByRole("heading", { name: "Ready (1)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^2 that don't match the Base/ })).toBeTruthy();
    expect(ownSet("Sl Bad One")).toBeTruthy();
    expect(ownSet("Sl Bad Three")).toBeTruthy();
    expect(moveAll()).toBeTruthy();

    const items = await savedItems(onConfirm);
    expect(items.map((i) => [i.value, i.placement])).toEqual([
      ["Sl Bad Two", { kind: "newInsert" }],
    ]);
  });

  test("leaves a set already made its own set alone", async () => {
    const { onConfirm } = await renderModal();
    fireEvent.click(toggle());
    // "Make its own set" on one of them first: it is a parallel, the default.
    fireEvent.click(screen.getByLabelText("Make its own set: Sl Bad One"));
    expect(screen.getByRole("heading", { name: "Ready (1)" })).toBeTruthy();

    fireEvent.click(moveAll()!);
    expect(screen.getByRole("heading", { name: "Ready (3)" })).toBeTruthy();

    const items = await savedItems(onConfirm);
    expect(items.map((i) => [i.value, i.placement])).toEqual([
      ["Sl Bad One", undefined],
      ["Sl Bad Two", { kind: "newInsert" }],
      ["Sl Bad Three", { kind: "newInsert" }],
    ]);
  });

  test("the moved sets count in the discard confirm", async () => {
    await renderModal();
    fireEvent.click(toggle());
    fireEvent.click(moveAll()!);

    fireEvent.keyDown(screen.getByRole("dialog", { name: /Reconcile/ }), { key: "Escape" });
    // Each moved set is one made set and one set filed as an insert: 3 + 3.
    expect(screen.getByRole("dialog", { name: "Discard 6 set changes?" })).toBeTruthy();
  });

  test("hands focus to the column's search box", async () => {
    await renderModal();
    fireEvent.click(toggle());
    moveAll()!.focus();
    fireEvent.click(moveAll()!);
    await flushFrame();
    expect(document.activeElement).toBe(filter());
  });

  test("says what it did in its own status region, before focus moves", async () => {
    await renderModal();
    fireEvent.click(toggle());
    const regions = screen.getAllByRole("status");
    const spoken = movedNote(regions);
    expect(spoken.textContent).toBe("");
    fireEvent.click(moveAll()!);
    // Set with the dispatch: before the frame that moves focus has run.
    expect(spoken.textContent).toBe("3 sets moved to Inserts");
    expect(document.activeElement).not.toBe(filter());
    await flushFrame();
    expect(document.activeElement).toBe(filter());
    // Apart from the footer's title-clash status.
    expect(regions.filter((r) => r !== spoken).every((r) => !r.textContent?.includes("moved"))).toBe(true);
    // The next press clears it.
    fireEvent.pointerDown(filter());
    expect(spoken.textContent).toBe("");
  });

  test("says '1 set' for one", async () => {
    await renderModal();
    fireEvent.click(toggle());
    fireEvent.change(filter(), { target: { value: "two" } });
    fireEvent.click(moveAll("Move all 1 to Inserts, SportLots set")!);
    const spoken = movedNote(screen.getAllByRole("status"));
    expect(spoken.textContent).toBe("1 set moved to Inserts");
  });

  test("its words come from BASE_MATCH_COPY", () => {
    expect(BASE_MATCH_COPY.moveAllText(null)).toBe("Move all to Inserts");
    expect(BASE_MATCH_COPY.moveAllText(4)).toBe("Move all 4 to Inserts");
    expect(BASE_MATCH_COPY.moveAllName(null, "BSC")).toBe("Move all to Inserts, BSC sets");
    expect(BASE_MATCH_COPY.moveAllName(1, "BSC")).toBe("Move all 1 to Inserts, BSC set");
    expect(BASE_MATCH_COPY.moveAllName(4, "SportLots")).toBe(
      "Move all 4 to Inserts, SportLots sets",
    );
  });
});
