/**
 * NEO-681 — the demo wizard on the shared shell: the rail names every step,
 * the step is in the URL, and one footer (Back, Next) is drawn for the step
 * on screen.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import SetUpDemoPage from "./page";
import { BUILD_ROWS, ROW_BY_ID } from "./fixture";
import { parsePublishedChecklist } from "@/lib/testing/checklist-parse-starting-tags";

// The theme switch reads Clerk; it is not what these tests are about.
vi.mock("@/app/collection/final/DemoThemeToggle", () => ({ default: () => null }));

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <SetUpDemoPage />
      <Where />
    </MemoryRouter>,
  );
}

describe("Set Up demo on the shared shell", () => {
  it("lists the eight steps in the rail and marks the one in the URL", () => {
    renderAt("/demo/set-up?step=fetch");
    const rail = screen.getByRole("navigation", { name: "Set up steps" });
    expect(rail.querySelectorAll("li")).toHaveLength(8);
    const current = rail.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Fetch from marketplaces");
    expect(screen.getByText("Step 2 of 8")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Set up 2026 Bowman Chrome" })).toBeTruthy();
  });

  it("draws the one wizard footer on the step on screen", async () => {
    renderAt("/demo/set-up?step=fetch");
    expect(await screen.findByRole("group", { name: "Wizard actions" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Next" })).toHaveLength(1);
  });

  it("opens on the checklist without a step", () => {
    renderAt("/demo/set-up");
    expect(screen.getByText("Step 1 of 8")).toBeTruthy();
  });

  it("opens the paste preview and takes a staff code off a name, with no backend (NEO-915)", async () => {
    // The demo's fake client has no `attributeTags.list` unless it is answered: the preview
    // would stay on "Reading the checklist…" for good, or throw on the first read.
    renderAt("/demo/set-up");
    fireEvent.click(await screen.findByRole("button", { name: "Paste a replacement" }));
    const dialog = await screen.findByRole("dialog", { name: "Checklist preview" });
    fireEvent.change(within(dialog).getByLabelText("Paste the set's checklist"), {
      target: { value: ["BASE CARDS", "1 Pete Rose MGR - Cincinnati Reds"].join("\n") },
    });
    const sections = await within(dialog).findByRole("table", { name: "Sections the checklist will save" });
    expect(within(sections).getByText("BASE CARDS")).toBeTruthy();
    expect(within(dialog).getByText("1 section")).toBeTruthy();
    expect(within(dialog).queryByText("Reading the checklist…")).toBeNull();
  });

  it("reads a card-type chip off a name and a team card's TC as a chip, never as an attribute line (NEO-915)", async () => {
    // The demo's preview shows counts, not names, so the reading is pinned on the parser it runs.
    const parsed = parsePublishedChecklist(
      ["BASE CARDS", "1 Pete Rose LL - Cincinnati Reds", "2 Cincinnati Reds TC"].join("\n"),
    );
    expect(parsed.rows[0]).toMatchObject({ players: ["Pete Rose"], teams: ["Cincinnati Reds"], chips: ["LL"] });
    expect(parsed.rows[1]).toMatchObject({ cardName: "Cincinnati Reds", chips: ["TC"] });

    renderAt("/demo/set-up");
    fireEvent.click(await screen.findByRole("button", { name: "Paste a replacement" }));
    const dialog = await screen.findByRole("dialog", { name: "Checklist preview" });
    fireEvent.change(within(dialog).getByLabelText("Paste the set's checklist"), {
      target: { value: ["BASE CARDS", "1 Pete Rose LL - Cincinnati Reds", "2 Cincinnati Reds TC"].join("\n") },
    });
    await within(dialog).findByRole("table", { name: "Sections the checklist will save" });
    expect(within(dialog).getByText("2 cards")).toBeTruthy();
    expect(within(dialog).getByText("None. Every line made it.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Attribute:");
  });

  it("offers Tidy Up All on the Build step, and it opens the first tidy row's walk in the URL (NEO-681)", async () => {
    // A run that has already built every row, so the rows that need Tidy Up show their buttons at once.
    window.sessionStorage.setItem(
      "nb.setUpDemo.wizard.v2",
      JSON.stringify({
        done: ["checklist", "base", "group", "attributes", "fetch", "reconcile"],
        fetch: { started: true, status: {}, failedOnce: [] },
        run: {
          started: true,
          status: Object.fromEntries(BUILD_ROWS.map((row) => [row.id, "built"])),
          matched: BUILD_ROWS.map((row) => row.id),
          failedOnce: BUILD_ROWS.map((row) => row.id),
        },
        passAt: "9:00 AM",
      }),
    );
    try {
      renderAt("/demo/set-up?step=build");
      const all = await screen.findByRole("button", { name: "Tidy Up All" });
      expect(all.textContent).toBe("Tidy Up All");
      fireEvent.click(all);
      expect(await screen.findByRole("dialog", { name: /Tidy up/ })).toBeTruthy();
      expect(screen.getByTestId("where").textContent).toMatch(/tidyAll=1/);
      expect(screen.getByTestId("where").textContent).toMatch(/row=/);
    } finally {
      window.sessionStorage.clear();
    }
  });

  it("Skip beside Try again sets a failed row and the parallels built from it aside (NEO-681)", async () => {
    const status = Object.fromEntries(BUILD_ROWS.map((row) => [row.id, "queued"]));
    status.base = "failed";
    window.sessionStorage.setItem(
      "nb.setUpDemo.wizard.v2",
      JSON.stringify({
        done: ["checklist", "base", "group", "attributes", "fetch", "reconcile"],
        fetch: { started: true, status: {}, failedOnce: [] },
        run: { started: true, status, matched: [], failedOnce: ["base"] },
        passAt: "9:00 AM",
      }),
    );
    try {
      renderAt("/demo/set-up?step=build");
      const baseName = ROW_BY_ID.get("base")!.name;
      const skip = await screen.findByRole("button", { name: `Skip ${baseName}` });
      expect(skip.textContent).toBe("Skip");
      expect(screen.getByRole("button", { name: `Try again for ${baseName}` })).toBeTruthy();
      fireEvent.click(skip);
      const list = screen.getByRole("list", { name: "Build results" });
      await waitFor(() => expect(list.textContent).toContain(`${baseName}: Skipped`));
      expect(screen.queryByRole("button", { name: `Skip ${baseName}` })).toBeNull();
      // The base parallels cannot build without it; the other rows are untouched.
      const children = BUILD_ROWS.filter((row) => row.parentId === "base");
      expect(children.length).toBeGreaterThan(0);
      for (const child of children) expect(list.textContent).toContain(`${child.name}: Skipped`);
      expect(list.textContent).not.toContain(`${ROW_BY_ID.get("prospects")!.name}: Skipped`);
      // The build ledger is the region that holds the results list (the wizard card is a region too, NEO-724).
      expect(list.closest("section")?.textContent).toContain(`${children.length + 1} skipped`);
    } finally {
      window.sessionStorage.clear();
    }
  });

  it("deletes a card from Tidy Up with Delete card then Confirm delete, and the walk moves on and counts one fewer (NEO-681)", async () => {
    window.sessionStorage.setItem(
      "nb.setUpDemo.wizard.v2",
      JSON.stringify({
        done: ["checklist", "base", "group", "attributes", "fetch", "reconcile"],
        fetch: { started: true, status: {}, failedOnce: [] },
        run: {
          started: true,
          status: Object.fromEntries(BUILD_ROWS.map((row) => [row.id, "built"])),
          matched: BUILD_ROWS.map((row) => row.id),
          failedOnce: BUILD_ROWS.map((row) => row.id),
        },
        passAt: "9:00 AM",
      }),
    );
    try {
      renderAt("/demo/set-up?step=build");
      fireEvent.click(await screen.findByRole("button", { name: "Tidy Up All" }));
      const dialog = await screen.findByRole("dialog", { name: /Tidy up/ });
      const bar = () => Number(within(dialog).getByRole("progressbar", { name: "Wizard progress" }).getAttribute("aria-valuenow"));
      expect(dialog.textContent).not.toMatch(/cards? left/);
      await screen.findByRole("button", { name: "Delete card" });
      // Move past one card so the bar has something done, then read it.
      fireEvent.click(screen.getByRole("button", { name: /^Skip/ }));
      await waitFor(() => expect(bar()).toBeGreaterThan(0));
      await screen.findByRole("button", { name: "Delete card" });
      const before = bar();
      const header = () => screen.getByRole("group", { name: /^#/ }).textContent;
      const first = header();
      fireEvent.click(screen.getByRole("button", { name: "Delete card" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
      // One card fewer to tidy: the plan shrinks, so the bar moves up.
      await waitFor(() => expect(bar()).toBeGreaterThan(before));
      await waitFor(() => expect(header()).not.toBe(first));
    } finally {
      window.sessionStorage.clear();
    }
  });

  /** NEO-854: the demo plays the strict wizard, and still suggests what it always did. */
  it("the Group step still suggests Gold Refractor under Chrome Prospects, as before the count check", async () => {
    window.sessionStorage.clear();
    renderAt("/demo/set-up?step=group");
    expect(await screen.findByText("Accept all suggestions (1)")).toBeTruthy();
    const box = screen.getByRole("group", { name: 'Parallels of "Chrome Prospects"' });
    expect(within(box).getByText("Chrome Prospects Gold Refractor /50")).toBeTruthy();
    expect(within(box).getByText("Suggested")).toBeTruthy();
    // And nothing else: the other inserts share no name prefix.
    expect(screen.getByText("1 promotion, 0 demotions")).toBeTruthy();
  });
});
