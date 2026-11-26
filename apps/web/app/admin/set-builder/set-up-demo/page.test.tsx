/**
 * NEO-681 — the demo wizard on the shared shell: the rail names every step,
 * the step is in the URL, and one footer (Back, Next) is drawn for the step
 * on screen.
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import SetUpDemoPage from "./page";

// The theme switch reads Clerk; it is not what these tests are about.
vi.mock("@/app/collection/final/DemoThemeToggle", () => ({ default: () => null }));

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SetUpDemoPage />
    </MemoryRouter>,
  );
}

describe("Set Up demo on the shared shell", () => {
  it("lists the nine steps in the rail and marks the one in the URL", () => {
    renderAt("/demo/set-up?step=fetch");
    const rail = screen.getByRole("navigation", { name: "Set up steps" });
    expect(rail.querySelectorAll("li")).toHaveLength(9);
    const current = rail.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Fetch from marketplaces");
    expect(screen.getByText("Step 2 of 9")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Set up 2026 Bowman Chrome" })).toBeTruthy();
  });

  it("draws the one wizard footer on the step on screen", async () => {
    renderAt("/demo/set-up?step=fetch");
    expect(await screen.findByRole("contentinfo", { name: "Wizard actions" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Next" })).toHaveLength(1);
  });

  it("opens on the checklist without a step", () => {
    renderAt("/demo/set-up");
    expect(screen.getByText("Step 1 of 9")).toBeTruthy();
  });
});
