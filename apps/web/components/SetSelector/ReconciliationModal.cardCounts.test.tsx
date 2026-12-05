/**
 * NEO-729 — the Reconcile dialog, inside the Set Up wizard: the source tag is
 * off the column rows (the column's heading says it), and every row and Ready
 * chip shows how many cards it has when the host hands `cardCounts`.
 */

import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import ReconciliationModal, { type PlatformItem } from "./ReconciliationModal";

const BSC_A: PlatformItem = { value: "Refractor", platformValue: "bsc-refractor" };
const BSC_B: PlatformItem = { value: "Gold Wave", platformValue: "bsc-gold-wave" };
const SL_A: PlatformItem = { value: "Anime", platformValue: "sl-anime" };

type Props = Parameters<typeof ReconciliationModal>[0];

function renderModal(extra: Partial<Props> = {}, initialData?: Props["initialData"]) {
  return render(
    <ReconciliationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn().mockResolvedValue(undefined)}
      level="insert"
      initialData={
        initialData ?? {
          autoMatched: [],
          unmatchedBsc: [BSC_A, BSC_B],
          unmatchedSl: [SL_A],
          slCandidates: [],
        }
      }
      {...extra}
    />,
  );
}

const rowOf = (label: string) =>
  screen.getByLabelText(`Make its own set: ${label}`).closest("div.group") as HTMLElement;
const handleOf = (row: HTMLElement) => row.querySelector('[aria-pressed]') as HTMLElement;

const COUNTS = new Map([
  ["bsc:bsc-refractor", 1],
  ["sportlots:sl-anime", 1204],
]);

describe("ReconciliationModal — card counts (NEO-729)", () => {
  test("without cardCounts no row draws a count", () => {
    renderModal();
    expect(screen.queryByText(/\bcards?\b/)).toBeNull();
  });

  test("with cardCounts a row shows its count beside the handle, never inside it", () => {
    renderModal({ cardCounts: COUNTS });
    const row = rowOf("Refractor");
    const count = within(row).getByText("1 card");
    const handle = handleOf(row);
    expect(handle.contains(count)).toBe(false);
    expect(handle.getAttribute("aria-describedby")).toContain(count.id);
    // The handle is still named for the row alone.
    expect(handle.textContent).toBe("BSCRefractor");
    // A marketplace id the map keys by its own side: SportLots reads `sportlots:`.
    expect(within(rowOf("Anime")).getByText("1,204 cards")).toBeTruthy();
  });

  test("a row with no entry draws nothing", () => {
    renderModal({ cardCounts: COUNTS });
    const row = rowOf("Gold Wave");
    expect(within(row).queryByText(/cards?$/)).toBeNull();
    expect(handleOf(row).getAttribute("aria-describedby")).not.toContain("count");
  });

  test("the count follows the row into the already-mapped reveal", () => {
    renderModal({ cardCounts: COUNTS });
    fireEvent.click(screen.getByLabelText("Make its own set: Refractor"));
    fireEvent.click(screen.getByLabelText("Show BSC sets already mapped"));
    const mapped = screen.getByText("mapped to Refractor").parentElement as HTMLElement;
    expect(within(mapped).getByText("1 card")).toBeTruthy();
  });

  test("a checklist section shows its rowCount only when cardCounts is passed", () => {
    const checklist: Props["checklist"] = {
      sections: [{ sectionKey: "sec-1", name: "Future Stars", rowCount: 40, kind: "other" }],
      matches: [],
      scope: "all",
    };
    const { unmount } = renderModal({ checklist });
    expect(screen.queryByText("40 cards")).toBeNull();
    unmount();
    renderModal({ checklist, cardCounts: new Map() });
    expect(screen.getByText("40 cards")).toBeTruthy();
  });

  test("a Ready chip shows its count after the name; with the tag kept", () => {
    renderModal({ cardCounts: COUNTS });
    fireEvent.click(screen.getByLabelText("Make its own set: Refractor"));
    const remove = screen.getByRole("button", { name: /^Remove Refractor from / });
    const chip = remove.closest("span") as HTMLElement;
    const kids = [...chip.children].map((el) => el.textContent);
    expect(kids).toEqual(["BSC", "Refractor", "1 card", "✕"]);
  });

  test("a Ready chip draws no count without cardCounts, or for an item with none", () => {
    renderModal();
    fireEvent.click(screen.getByLabelText("Make its own set: Refractor"));
    expect(screen.queryByText(/\bcards?\b/)).toBeNull();
  });

  test("an unknown count draws no chip count", () => {
    renderModal({ cardCounts: COUNTS });
    fireEvent.click(screen.getByLabelText("Make its own set: Gold Wave"));
    const chip = screen.getByRole("button", { name: /^Remove Gold Wave from / }).closest("span") as HTMLElement;
    expect([...chip.children].map((el) => el.textContent)).toEqual(["BSC", "Gold Wave", "✕"]);
  });
});

describe("ReconciliationModal — source tags (NEO-729)", () => {
  test("a column row shows no visible tag but its handle still starts with the source", () => {
    renderModal();
    const row = rowOf("Refractor");
    const tagged = [...row.querySelectorAll("span")].filter((el) => el.textContent === "BSC");
    expect(tagged).toHaveLength(1);
    expect(tagged[0].className).toContain("sr-only");
    expect(screen.getByRole("button", { name: /^BSC Refractor$/ })).toBeTruthy();
    const sl = [...rowOf("Anime").querySelectorAll("span")].filter((el) => el.textContent === "SL");
    expect(sl).toHaveLength(1);
    expect(sl[0].className).toContain("sr-only");
  });

  test("the already-mapped reveal rows carry no visible tag either", () => {
    renderModal();
    fireEvent.click(screen.getByLabelText("Make its own set: Refractor"));
    fireEvent.click(screen.getByLabelText("Show BSC sets already mapped"));
    const mapped = screen.getByText("mapped to Refractor").parentElement as HTMLElement;
    const tagged = [...mapped.querySelectorAll("span")].filter((el) => el.textContent === "BSC");
    expect(tagged.every((el) => el.className.includes("sr-only"))).toBe(true);
  });

  test("a Ready chip keeps its visible tag", () => {
    renderModal();
    fireEvent.click(screen.getByLabelText("Make its own set: Refractor"));
    const chip = screen.getByRole("button", { name: /^Remove Refractor from / }).closest("span") as HTMLElement;
    const tag = within(chip).getByText("BSC");
    expect(tag.className).not.toContain("sr-only");
  });

  test("the picks bar keeps its tags", () => {
    // Three columns: two picks wait for the third, so the bar is up.
    renderModal({
      checklist: {
        sections: [{ sectionKey: "sec-1", name: "Future Stars", kind: "other" }],
        matches: [],
        scope: "all",
        rowLinks: [],
      },
    });
    fireEvent.click(handleOf(rowOf("Refractor")));
    fireEvent.click(handleOf(rowOf("Anime")));
    const bar = screen.getByRole("group", { name: "Picked items" });
    expect(within(bar).getByText("BSC").className).not.toContain("sr-only");
    expect(within(bar).getByText("SL").className).not.toContain("sr-only");
  });
});
