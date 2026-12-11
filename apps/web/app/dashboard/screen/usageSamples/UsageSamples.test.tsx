/**
 * NEO-787 — the five temporary chart samples under the usage counts: drawn only
 * when the snapshot carries the days and the daily numbers, each with a heading
 * and a text alternative, and the Everyone / Without admins toggle switches them.
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import UsageCounts from "../UsageCounts";
import { UsageProvider, type UsageSnapshot, type UsageView } from "../usage";

afterEach(cleanup);

const view = (users: number[], collection: number[], inventory: number[]): UsageView => ({
  users: { total: 8, new7d: users.reduce((a, b) => a + b, 0), partial: false, daily: users },
  collection: { total: 1234, new7d: collection.reduce((a, b) => a + b, 0), partial: false, daily: collection },
  inventory: { total: 56, new7d: inventory.reduce((a, b) => a + b, 0), partial: false, daily: inventory },
});

const snapshot: UsageSnapshot = {
  computedAt: Date.UTC(2026, 11, 10, 6, 0),
  days: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"],
  everyone: view([1, 0, 3, 2, 1, 4, 1], [5, 0, 12, 3, 8, 2, 7], [0, 2, 1, 0, 5, 3, 0]),
  withoutAdmins: view([1, 0, 2, 2, 1, 3, 1], [4, 0, 10, 2, 6, 2, 6], [0, 2, 1, 0, 3, 2, 0]),
};

function draw(snap: UsageSnapshot) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <UsageProvider value={{ status: "ready", snapshot: snap }}>
            <UsageCounts />
          </UsageProvider>
        ),
      },
    ],
    { initialEntries: ["/dashboard"] },
  );
  render(<RouterProvider router={router} />);
}

describe("the daily chart samples", () => {
  it("draws five samples, each headed Sample 1 to 5 with its own table of numbers", () => {
    draw(snapshot);
    const headings = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Sample 1", "Sample 2", "Sample 3", "Sample 4", "Sample 5"]);
    for (const n of [1, 2, 3, 4, 5]) {
      const table = screen.getByRole("table", { name: `Sample ${n}, new per day over the last 7 days` });
      expect(within(table).getAllByRole("row")).toHaveLength(n === 5 ? 4 : 8);
    }
  });

  it("gives a zero day as a 0 in the table, not a gap", () => {
    draw(snapshot);
    const table = screen.getByRole("table", { name: "Sample 1, new per day over the last 7 days" });
    const thu = within(table).getByRole("row", { name: /Thu Dec 3/ });
    expect(within(thu).getAllByRole("cell").map((c) => c.textContent)).toEqual(["0", "0", "2"]);
  });

  it("labels the weekdays from the dates, the heat table's columns included", () => {
    draw(snapshot);
    const heat = screen.getByRole("table", { name: "Sample 5, new per day over the last 7 days" });
    expect(within(heat).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "WedWed Dec 2",
      "ThuThu Dec 3",
      "FriFri Dec 4",
      "SatSat Dec 5",
      "SunSun Dec 6",
      "MonMon Dec 7",
      "TueTue Dec 8",
    ]);
  });

  it("switches to the Without admins numbers with the toggle", () => {
    draw(snapshot);
    const table = () => screen.getByRole("table", { name: "Sample 1, new per day over the last 7 days" });
    expect(within(within(table()).getByRole("row", { name: /Fri Dec 4/ })).getAllByRole("cell").map((c) => c.textContent)).toEqual(["3", "12", "1"]);
    fireEvent.click(screen.getByRole("radio", { name: "Without admins" }));
    expect(within(within(table()).getByRole("row", { name: /Fri Dec 4/ })).getAllByRole("cell").map((c) => c.textContent)).toEqual(["2", "10", "1"]);
  });

  it("draws no samples for a snapshot without the days or the daily numbers", () => {
    const { days: _days, ...noDays } = snapshot;
    draw(noDays);
    expect(screen.queryByRole("heading", { name: "Sample 1" })).toBeNull();
    cleanup();
    const bare: UsageView = {
      users: { total: 8, new7d: 1, partial: false },
      collection: { total: 9, new7d: 1, partial: false },
      inventory: { total: 7, new7d: 1, partial: false },
    };
    draw({ computedAt: snapshot.computedAt, days: snapshot.days ?? [], everyone: bare });
    expect(screen.queryByRole("heading", { name: "Sample 1" })).toBeNull();
    expect(screen.getAllByRole("term")).toHaveLength(3);
  });
});
