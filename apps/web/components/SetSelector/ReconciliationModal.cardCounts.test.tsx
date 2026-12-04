/**
 * NEO-729 — the Reconcile dialog's column rows carry no visible source tag (the
 * column's heading says it), while their accessible names still begin with the
 * source; Ready chips and the picks bar keep their tags.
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
