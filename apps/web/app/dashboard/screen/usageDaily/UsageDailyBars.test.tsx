/**
 * NEO-787 — the daily bars under the usage counts: drawn only when the snapshot
 * carries the days and the daily numbers, with one table as their text
 * alternative, and the Everyone / Without admins toggle switches them.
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

const TABLE = "New per day over the last 7 days";

describe("the daily usage bars", () => {
  it("draws one table of numbers, a row a day and a column a count, with no sample headings", () => {
    draw(snapshot);
    expect(screen.queryAllByRole("heading", { level: 3 })).toEqual([]);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    const table = screen.getByRole("table", { name: TABLE });
    expect(within(table).getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Day",
      "Users",
      "Cards in collections",
      "Cards in inventory",
    ]);
    expect(within(table).getAllByRole("row")).toHaveLength(8);
  });

  it("gives a zero day as a 0 in the table, not a gap", () => {
    draw(snapshot);
    const thu = within(screen.getByRole("table", { name: TABLE })).getByRole("row", { name: /Thu Dec 3/ });
    expect(within(thu).getAllByRole("cell").map((c) => c.textContent)).toEqual(["0", "0", "2"]);
  });

  it("prints each day's number over its bar and the weekday from the date under it, in three charts", () => {
    draw(snapshot);
    const sheet = screen.getByText("New per day, last 7 days").parentElement as HTMLElement;
    expect(sheet.getAttribute("aria-hidden")).toBe("true");
    const charts = ["Users", "Cards in collections", "Cards in inventory"].map(
      (label) => within(sheet).getByText(label).parentElement as HTMLElement,
    );
    const days = ["Wed", "Thu", "Fri", "Sat", "Sun", "Mon", "Tue"];
    for (const chart of charts) {
      for (const day of days) expect(within(chart).getByText(day).className).toContain("whitespace-nowrap");
    }
    expect(charts.map((c) => within(c).getAllByText(/^\d+$/).map((n) => n.textContent))).toEqual([
      ["1", "0", "3", "2", "1", "4", "1"],
      ["5", "0", "12", "3", "8", "2", "7"],
      ["0", "2", "1", "0", "5", "3", "0"],
    ]);
  });

  it("switches to the Without admins numbers with the toggle", () => {
    draw(snapshot);
    const fri = () => within(within(screen.getByRole("table", { name: TABLE })).getByRole("row", { name: /Fri Dec 4/ })).getAllByRole("cell");
    expect(fri().map((c) => c.textContent)).toEqual(["3", "12", "1"]);
    fireEvent.click(screen.getByRole("radio", { name: "Without admins" }));
    expect(fri().map((c) => c.textContent)).toEqual(["2", "10", "1"]);
  });

  it("groups thousands in the day's number and in the table, as the tiles do", () => {
    const big = { ...snapshot, everyone: view([1, 0, 3, 2, 1, 4, 1], [5, 0, 12345, 3, 8, 2, 7], [0, 2, 1, 0, 5, 3, 0]) };
    draw(big);
    const fri = within(within(screen.getByRole("table", { name: TABLE })).getByRole("row", { name: /Fri Dec 4/ })).getAllByRole("cell");
    expect(fri.map((c) => c.textContent)).toEqual(["3", "12,345", "1"]);
    const sheet = screen.getByText("New per day, last 7 days").parentElement as HTMLElement;
    expect(within(sheet).getByText("12,345")).toBeTruthy();
  });

  it("marks every day of a partial count as a lower bound: N+ over the bar, N or more in the table, and only that count", () => {
    const everyone = view([1, 0, 3, 2, 1, 4, 1], [5, 0, 12345, 3, 8, 2, 7], [0, 2, 1, 0, 5, 3, 0]);
    draw({ ...snapshot, everyone: { ...everyone, collection: { ...everyone.collection, partial: true } } });
    const sheet = screen.getByText("New per day, last 7 days").parentElement as HTMLElement;
    const chart = (label: string) => within(sheet).getByText(label).parentElement as HTMLElement;
    expect(within(chart("Cards in collections")).getAllByText(/^[\d,]+\+$/).map((n) => n.textContent)).toEqual([
      "5+", "0+", "12,345+", "3+", "8+", "2+", "7+",
    ]);
    expect(within(chart("Users")).queryAllByText(/\+/)).toEqual([]);
    expect(within(chart("Cards in inventory")).queryAllByText(/\+/)).toEqual([]);
    const table = within(screen.getByRole("table", { name: TABLE }));
    expect(within(table.getByRole("row", { name: /Fri Dec 4/ })).getAllByRole("cell").map((c) => c.textContent)).toEqual([
      "3",
      "12,345 or more",
      "1",
    ]);
  });

  it("draws no bars for a snapshot without the days or the daily numbers, the totals stay", () => {
    const { days: _days, ...noDays } = snapshot;
    draw(noDays);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("New per day, last 7 days")).toBeNull();
    cleanup();
    const bare: UsageView = {
      users: { total: 8, new7d: 1, partial: false },
      collection: { total: 9, new7d: 1, partial: false },
      inventory: { total: 7, new7d: 1, partial: false },
    };
    draw({ computedAt: snapshot.computedAt, days: snapshot.days ?? [], everyone: bare });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("term")).toHaveLength(3);
  });
});
