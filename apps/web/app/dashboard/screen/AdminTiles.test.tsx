/**
 * NEO-677, NEO-780, NEO-853 — an admin's to-do tiles, in one section: Players
 * and Teams (what the MLB sync left to review) then the sets to build. Only the
 * tiles that exist are drawn, left to right, no column held for an absent one; a
 * non-admin, the demo (no provider) and a page with nothing to do draw nothing.
 * While an admin's counts load, blank silent tiles stand for what is unknown.
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import AdminTiles from "./AdminTiles";
import { MLB_REVIEW_PLAYERS_HREF, MLB_REVIEW_TEAMS_HREF, MlbReviewProvider, type MlbReviewCounts } from "./mlbReview";
import { SETS_TO_BUILD_HREF, SetsToBuildProvider, type SetsToBuildCount, type SetsToBuildLoading } from "./setsToBuild";

afterEach(cleanup);

function draw(mlb: MlbReviewCounts | null, sets: SetsToBuildCount | SetsToBuildLoading | null) {
  let tree = (
    <MemoryRouter>
      <AdminTiles />
    </MemoryRouter>
  );
  if (sets) tree = <SetsToBuildProvider value={sets}>{tree}</SetsToBuildProvider>;
  if (mlb) tree = <MlbReviewProvider value={mlb}>{tree}</MlbReviewProvider>;
  return render(tree);
}

const heading = () => screen.queryByRole("heading", { name: "Admin to-do" });
const none = { players: undefined, teams: undefined } as const;

describe("the admin tiles", () => {
  it("draw every tile that exists, in one named section, in order: Players, Teams, then sets to build", () => {
    draw({ players: { count: 12, capped: false }, teams: { count: 3, capped: false } }, { count: 648, truncated: false });
    expect(heading()).toBeTruthy();
    const section = screen.getByRole("region", { name: "Admin to-do" });
    const links = within(section).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([MLB_REVIEW_PLAYERS_HREF, MLB_REVIEW_TEAMS_HREF, SETS_TO_BUILD_HREF]);
    expect(links.map((l) => l.textContent)).toEqual(["MLB players 12 to review", "MLB teams 3 to review", "648 sets to build Open Sets to Build"]);
    expect(links[0].getAttribute("href")).toBe("/catalog/players?review=1");
    expect(links[1].getAttribute("href")).toBe("/catalog/teams?review=1");
    expect(links[2].getAttribute("href")).toBe("/catalog/sets-to-build");
    // One section, one heading, one list: the tiles are not scattered across the page.
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getAllByRole("list")).toHaveLength(1);
  });

  it("keeps the sets tile's link name exactly: the count, then Open Sets to Build", () => {
    draw(none, { count: 12, truncated: false });
    expect(screen.getByRole("link", { name: "12 sets to build Open Sets to Build" })).toBeTruthy();
  });

  it("says 1 set to build in the singular, and 357+ sets only when the walk stopped early", () => {
    draw(none, { count: 1, truncated: false });
    expect(screen.getByRole("link", { name: "1 set to build Open Sets to Build" })).toBeTruthy();
    cleanup();
    draw(none, { count: 357, truncated: true });
    expect(screen.getByRole("link", { name: "357+ sets to build Open Sets to Build" })).toBeTruthy();
  });

  it("says 100+ when a review count is a floor", () => {
    draw({ players: { count: 100, capped: true }, teams: { count: 1, capped: false } }, null);
    expect(screen.getByRole("link", { name: "MLB players 100+ to review" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "MLB teams 1 to review" })).toBeTruthy();
  });

  it("holds no place for a tile with nothing to do: the others stand alone in the list", () => {
    draw({ players: { count: 0, capped: false }, teams: { count: 4, capped: false } }, { count: 0, truncated: false });
    expect(screen.queryByRole("link", { name: /players/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /sets to build/ })).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "MLB teams 4 to review" })).toBeTruthy();
  });

  it("fills left to right and wraps only when it must: a wrapping line of 14rem tiles that grow, no early cap, tiles stretched to a shared row height", () => {
    const { container } = draw({ players: { count: 5, capped: false }, teams: undefined }, { count: 3, truncated: false });
    const list = container.querySelector("ul")!;
    expect(list.className).toContain("flex-wrap");
    expect(container.innerHTML).not.toContain("max-w-2xl");
    // Each cell is a flex box and its link grows, so the tiles in a row are one height.
    for (const li of Array.from(list.children)) {
      expect(li.className.split(" ")).toEqual(expect.arrayContaining(["flex", "grow", "basis-56"]));
      expect(li.firstElementChild?.className).toContain("flex-1");
    }
  });

  it("draws nothing, heading included, when every count is zero", () => {
    const { container } = draw({ players: { count: 0, capped: false }, teams: { count: 0, capped: false } }, { count: 0, truncated: false });
    expect(heading()).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing for a non-admin", () => {
    const { container } = draw(none, null);
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing on a page with no counts (the demo)", () => {
    const { container } = draw(null, null);
    expect(container.innerHTML).toBe("");
  });

  it("holds the places with blank, silent blocks while an admin's counts load", () => {
    const { container } = draw({ ...none, loading: true }, { loading: true });
    expect(heading()).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(container.textContent).toBe("");
    // Two for Players and Teams, one for the sets, under a blank heading: the section's own height.
    expect(container.querySelectorAll("li")).toHaveLength(3);
    // A phone stacks two blanks, as it did before the tiles shared a section.
    expect(container.querySelectorAll("li.max-sm\\:hidden")).toHaveLength(1);
    expect(container.querySelector("section")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows the counts that have answered while another is still loading, the pending one blank and silent", () => {
    const { container } = draw({ players: { count: 2, capped: false }, teams: undefined }, { loading: true });
    expect(heading()).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "MLB players 2 to review" })).toBeTruthy();
    const blank = Array.from(container.querySelectorAll("li")).filter((li) => li.getAttribute("aria-hidden") === "true");
    expect(blank).toHaveLength(1);
    expect(container.querySelector("section")?.getAttribute("aria-hidden")).toBeNull();
  });
});
