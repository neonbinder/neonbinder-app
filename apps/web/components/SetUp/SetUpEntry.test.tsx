/**
 * NEO-681 — the Set Builder's door to the wizard: Set up this set on a brand-new
 * set, Continue set up while a run has jobs to finish, and nothing once every job
 * of the run is built (or while the jobs are still loading).
 */
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import SetUpEntry from "./SetUpEntry";

const hoisted = vi.hoisted(() => ({
  eligibility: undefined as undefined | { eligible: boolean; hasRun: boolean },
  jobs: undefined as undefined | Array<{ status: string }>,
  jobsArg: undefined as unknown,
}));

vi.mock("./setUpApi", () => ({
  useSetUpEligibility: () => hoisted.eligibility,
  useSetUpJobStatuses: (setId: unknown) => {
    hoisted.jobsArg = setId;
    return setId === undefined ? undefined : hoisted.jobs;
  },
}));

// NEO-739: a finished run hands over to Tidy Up All, which reads each built row's cards (its own tests).
vi.mock("./SetTidyUpAll", () => ({ default: () => null }));

const SET = "set1" as Id<"selectorOptions">;

function renderEntry() {
  return render(
    <MemoryRouter>
      <SetUpEntry setId={SET} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  hoisted.eligibility = undefined;
  hoisted.jobs = undefined;
  hoisted.jobsArg = undefined;
});

describe("SetUpEntry", () => {
  it("offers Set up this set on a brand-new set, and reads no jobs", () => {
    hoisted.eligibility = { eligible: true, hasRun: false };
    renderEntry();
    const link = screen.getByRole("link", { name: "Set up this set" });
    expect(link.getAttribute("href")).toBe("/admin/set-builder/set-up?set=set1");
    expect(hoisted.jobsArg).toBeUndefined();
  });

  it("draws the tab above the attributes panel that follows it, so its focus ring is never covered", () => {
    hoisted.eligibility = { eligible: true, hasRun: false };
    renderEntry();
    const tab = screen.getByRole("link", { name: "Set up this set" }).closest("div.rounded-t-lg");
    expect(tab?.className).toContain("relative");
    expect(tab?.className).toContain("z-10");
  });

  it("offers Continue set up while a run has a job left to build", () => {
    hoisted.eligibility = { eligible: false, hasRun: true };
    hoisted.jobs = [{ status: "built" }, { status: "queued" }];
    renderEntry();
    expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
    expect(hoisted.jobsArg).toBe(SET);
  });

  it("hides Continue set up once every job of the run is built", () => {
    hoisted.eligibility = { eligible: false, hasRun: true };
    hoisted.jobs = [{ status: "built" }, { status: "built" }];
    renderEntry();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("hides Continue set up once every job is built or skipped (NEO-681)", () => {
    hoisted.eligibility = { eligible: false, hasRun: true };
    hoisted.jobs = [{ status: "built" }, { status: "skipped" }];
    renderEntry();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows nothing while the run's jobs are loading, or when there is neither", () => {
    hoisted.eligibility = { eligible: false, hasRun: true };
    renderEntry();
    expect(screen.queryByRole("link")).toBeNull();

    hoisted.eligibility = { eligible: false, hasRun: false };
    renderEntry();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps Continue set up for a run with no jobs yet", () => {
    hoisted.eligibility = { eligible: false, hasRun: true };
    hoisted.jobs = [];
    renderEntry();
    expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
  });
});
