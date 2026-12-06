/**
 * NEO-734 (Jason, 2026-12-05) — "every column should be in alphabetical order
 * in these screens". Every Pending column lists its rows by their visible
 * label, case-insensitive and with numbers as numbers, whatever source it is;
 * the "already mapped" reveal is sorted the same way. Display only.
 */

import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReconciliationModal, {
  type PlatformItem,
  type ReconcileChecklistSection,
} from "./ReconciliationModal";

type Props = Parameters<typeof ReconciliationModal>[0];

const item = (value: string): PlatformItem => ({
  value,
  platformValue: value.toLowerCase().replace(/\s+/g, "-"),
});

const section = (name: string): ReconcileChecklistSection => ({
  sectionKey: name.toLowerCase(),
  name,
  rowCount: 10,
  kind: "other",
});

function renderModal(extra: Partial<Props> = {}, bsc: PlatformItem[] = []) {
  render(
    <ReconciliationModal
      isOpen
      onClose={vi.fn()}
      onConfirm={vi.fn().mockResolvedValue(undefined)}
      level="insert"
      initialData={{
        autoMatched: [],
        unmatchedBsc: bsc,
        unmatchedSl: [],
        slCandidates: [],
      }}
      {...extra}
    />,
  );
}

/** The names on a column's "Make its own set" buttons, top to bottom. */
const ownSetNames = (prefix: string) =>
  screen
    .getAllByLabelText(new RegExp(`^${prefix}`))
    .map((el) => el.getAttribute("aria-label")!.slice(prefix.length));

describe("ReconciliationModal — columns are alphabetical (NEO-734)", () => {
  test("the checklist column lists sections alphabetically, not in file order", () => {
    renderModal({
      checklist: {
        sections: [
          section("WORLD CHAMPION"),
          section("First Pitch"),
          section("1991 Topps"),
          section("base card Rookie"),
          section("Autograph Variation"),
          section("2 Years"),
          section("10 Years"),
        ],
        matches: [],
        scope: "all",
      },
    });
    expect(ownSetNames("Make its own set from checklist section: ")).toEqual([
      "2 Years",
      "10 Years",
      "1991 Topps",
      "Autograph Variation",
      "base card Rookie",
      "First Pitch",
      "WORLD CHAMPION",
    ]);
  });

  test("a marketplace column is sorted too, whatever order it arrives in", () => {
    renderModal({}, [item("Refractor"), item("anime"), item("Gold Wave")]);
    expect(ownSetNames("Make its own set: ")).toEqual([
      "anime",
      "Gold Wave",
      "Refractor",
    ]);
  });

  test("the already-mapped reveal is sorted within its own group", () => {
    renderModal({}, [item("Zeta"), item("alpha"), item("10 Up"), item("2 Up"), item("Rest")]);
    for (const name of ["Zeta", "alpha", "10 Up", "2 Up"]) {
      fireEvent.click(screen.getByLabelText(`Make its own set: ${name}`));
    }
    fireEvent.click(screen.getByLabelText("Show BSC sets already mapped"));
    const mappedTo = screen
      .getAllByText(/^mapped to /)
      .map((el) => el.textContent!.replace("mapped to ", ""));
    expect(mappedTo).toEqual(["2 Up", "10 Up", "alpha", "Zeta"]);
    // The pending row stays above the reveal.
    expect(ownSetNames("Make its own set: ")).toEqual(["Rest"]);
  });

  test("pressing a row's button leaves focus on the row that took its place", async () => {
    renderModal({}, [item("Charlie"), item("alpha"), item("Bravo")]);
    fireEvent.click(screen.getByLabelText("Make its own set: alpha"));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe(
        "Make its own set: Bravo",
      ),
    );
    expect(ownSetNames("Make its own set: ")).toEqual(["Bravo", "Charlie"]);
  });
});
