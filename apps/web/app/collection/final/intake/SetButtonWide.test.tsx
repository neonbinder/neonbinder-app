/**
 * NEO-939 — the demo's set pick on the real cascade and fixture catalog: the
 * green button at every level, "Any sport" at the top of the sports, and an
 * insert with parallels offering both readings.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { Theme } from "@radix-ui/themes";
import PublicCollectionDemo from "../PublicCollectionDemo";

vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false, userId: null }) }));

const AUTOS = "2024 Topps Chrome Chrome Rookie Autographs";

// The page loads the tab on first use: load it here, or the first test to open one waits out the load.
beforeAll(async () => {
  await import("./AddCardsTab");
}, 60_000);
beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const press = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const option = (list: string, name: string) =>
  within(screen.getByRole("listbox", { name: list })).getByRole("option", { name });

async function openSet() {
  render(
    <Theme>
      <MemoryRouter initialEntries={["/binder-tracking?demo=on&tab=add&side=collection"]}>
        <Routes>
          <Route path="/binder-tracking" element={<PublicCollectionDemo onExit={vi.fn()} keepParams={{ demo: "on" }} />} />
        </Routes>
      </MemoryRouter>
    </Theme>,
  );
  await press(await screen.findByRole("button", { name: /^Set: / }));
}

describe("the demo's set pick at every level (NEO-939)", () => {
  it("opens on the pile's own checklist with its Use button, as before", async () => {
    await openSet();
    expect(button("Use 2024 Topps Chrome Base")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save \d+ Likely Base$/ })).toBeNull();
  });

  it("offers Use for a sport, a year, a brand, a set and a variant type", async () => {
    await openSet();
    await press(button("Sports: Baseball, change"));
    await press(option("Sports", "Baseball"));
    expect(button("Use Baseball")).toBeTruthy();
    await press(option("Years", "2024"));
    expect(button("Use 2024 Baseball")).toBeTruthy();
    await press(option("Brands", "Topps"));
    expect(button("Use 2024 Topps")).toBeTruthy();
    await press(option("Sets", "Topps Chrome"));
    expect(button("Use 2024 Topps Chrome")).toBeTruthy();
    await press(option("Variant Types", "Inserts"));
    await press(button("Use 2024 Topps Chrome Inserts"));
    expect(button("Set: 2024 Topps Chrome Inserts")).toBeTruthy();
    expect(button("Save 0 Likely Base")).toBeTruthy();
  });

  it("lists Any sport first and runs the pile in it", async () => {
    await openSet();
    await press(button("Sports: Baseball, change"));
    const options = within(screen.getByRole("listbox", { name: "Sports" })).getAllByRole("option");
    expect(options[0].textContent).toBe("Any sport");
    await press(options[0]);
    expect(button("Sports: Any sport, change")).toBeTruthy();
    await press(button("Use Any sport"));
    expect(button("Set: Any sport")).toBeTruthy();
    expect(button("Save 0 Likely Base")).toBeTruthy();
  });

  it("an insert with parallels waits for one of its two buttons", async () => {
    await openSet();
    await press(button("Variant Types: Base, change"));
    await press(option("Variant Types", "Inserts"));
    await press(option("Inserts", "Chrome Rookie Autographs"));
    // Still open: neither reading is taken for the collector.
    expect(button(`Use ${AUTOS} and its parallels`)).toBeTruthy();
    expect(screen.getByText("Still matching in 2024 Topps Chrome Base.")).toBeTruthy();
    await press(button(`Only ${AUTOS}`));
    expect(button(`Set: ${AUTOS}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save \d+ Likely Base$/ })).toBeNull();

    await press(button(`Set: ${AUTOS}`));
    // Back on the insert it was given alone: nothing has moved off the run's pick.
    expect(screen.queryByText(/^Still matching in/)).toBeNull();
    await press(button(`Use ${AUTOS} and its parallels`));
    expect(button(`Set: ${AUTOS} and its parallels`)).toBeTruthy();
    expect(button("Save 0 Likely Base")).toBeTruthy();
  });
});
