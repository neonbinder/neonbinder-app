/**
 * NEO-681 — the Set Builder's door to the wizard: Set up this set on a brand-new
 * set, Continue set up while a run has jobs to finish, and nothing once every job
 * of the run is built (or while the jobs are still loading).
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import SetUpEntry from "./SetUpEntry";

const hoisted = vi.hoisted(() => ({
  eligibility: undefined as undefined | { eligible: boolean; hasRun: boolean; linking?: boolean },
  jobs: undefined as undefined | Array<{ status: string; leafId?: string }>,
  attention: {} as Record<string, { total: number; attention: number; blocking: boolean }>,
  jobsArg: undefined as unknown,
}));

vi.mock("./setUpApi", () => ({
  useSetUpEligibility: () => hoisted.eligibility,
  useSetUpJobStatuses: (setId: unknown) => {
    hoisted.jobsArg = setId;
    return setId === undefined ? undefined : hoisted.jobs;
  },
}));

// NEO-739: a finished run hands over to Tidy Up All, which reads each built row's cards through a
// probe per built leaf; stubbed here as BuildStep.test.tsx does (SetTidyUpAll.test.tsx pins the walk).
vi.mock("@/components/SetUp/BuildDialogs", async () => {
  const { useEffect } = await import("react");
  return {
    LeafAttentionProbe: ({ leafId, onChange }: { leafId: string; onChange: (id: string, facts: unknown) => void }) => {
      const facts = hoisted.attention[leafId];
      useEffect(() => {
        onChange(leafId, facts);
      }, [leafId, facts, onChange]);
      return null;
    },
    TidyWalkHost: () => null,
  };
});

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
  hoisted.attention = {};
});

describe("SetUpEntry", () => {
  it("offers Set up this set on a brand-new set, and reads no jobs", () => {
    hoisted.eligibility = { eligible: true, hasRun: false };
    renderEntry();
    const link = screen.getByRole("link", { name: "Set up this set" });
    expect(link.getAttribute("href")).toBe("/catalog/set-builder/set-up?set=set1");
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

  describe("a set with cards to link (NEO-779)", () => {
    it("offers Set up this set, opening on Fetch (the Checklist step is skipped), when no run has started", () => {
      hoisted.eligibility = { eligible: true, hasRun: false, linking: true };
      renderEntry();
      expect(screen.getByRole("link", { name: "Set up this set" }).getAttribute("href")).toBe(
        "/catalog/set-builder/set-up?set=set1&step=fetch",
      );
      expect(hoisted.jobsArg).toBeUndefined();
    });

    it("keeps the plain address for a brand-new set", () => {
      hoisted.eligibility = { eligible: true, hasRun: false, linking: false };
      renderEntry();
      expect(screen.getByRole("link", { name: "Set up this set" }).getAttribute("href")).toBe(
        "/catalog/set-builder/set-up?set=set1",
      );
    });

    it("brings the door back on a finished run whose set still has cards to link", () => {
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.jobs = [{ status: "built" }, { status: "skipped" }];
      renderEntry();
      expect(screen.getByRole("link", { name: "Link remaining cards" }).getAttribute("href")).toBe(
        "/catalog/set-builder/set-up?set=set1&step=fetch",
      );
      expect(screen.queryByRole("link", { name: "Continue set up" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Set up this set" })).toBeNull();
    });

    it("carries Tidy Up All and the door together on a finished run that also needs tidying", async () => {
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.jobs = [{ status: "built", leafId: "i1" }];
      hoisted.attention = { i1: { total: 10, attention: 2, blocking: false } };
      renderEntry();
      await waitFor(() => expect(screen.queryByRole("button", { name: "Tidy Up All" })).not.toBeNull());
      expect(screen.getByRole("link", { name: "Link remaining cards" })).toBeTruthy();
    });

    it("keeps Continue set up while a job is open, even on an eligible set", () => {
      hoisted.eligibility = { eligible: true, hasRun: true, linking: true };
      hoisted.jobs = [{ status: "built" }, { status: "queued" }];
      renderEntry();
      expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Set up this set" })).toBeNull();
    });
  });

  describe("Tidy Up All (NEO-739)", () => {
    const PINK = { total: 10, attention: 2, blocking: false };
    const BLUE_ONLY = { total: 10, attention: 0, blocking: false };
    const tidyButton = () => screen.queryByRole("button", { name: "Tidy Up All" });

    beforeEach(() => {
      hoisted.eligibility = { eligible: false, hasRun: true };
    });

    it("shows Tidy Up All, never Continue set up, once every job is built and a row is tidy", async () => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "skipped", leafId: "i2" },
      ];
      hoisted.attention = { i1: PINK };
      renderEntry();
      await waitFor(() => expect(tidyButton()).not.toBeNull());
      expect(screen.queryByRole("link", { name: "Continue set up" })).toBeNull();
    });

    it("shows nothing when every built row is clean or only has blue checks", async () => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "built", leafId: "i2" },
      ];
      hoisted.attention = { i1: BLUE_ONLY, i2: BLUE_ONLY };
      renderEntry();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(tidyButton()).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
    });

    it("does not count a skipped row", async () => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "skipped", leafId: "i2" },
      ];
      hoisted.attention = { i1: BLUE_ONLY, i2: PINK };
      renderEntry();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(tidyButton()).toBeNull();
    });

    it("shows nothing for a set with no run, even if a stale row reports pink", async () => {
      hoisted.eligibility = { eligible: false, hasRun: false };
      hoisted.jobs = [{ status: "built", leafId: "i1" }];
      hoisted.attention = { i1: PINK };
      renderEntry();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(tidyButton()).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
    });

    it("keeps Continue set up, and no Tidy Up All, while a job is still to build", async () => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "queued", leafId: "p1" },
      ];
      hoisted.attention = { i1: PINK };
      renderEntry();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
      expect(tidyButton()).toBeNull();
    });

    it.each(["parked", "failed", "building"])("keeps Continue set up while a job is %s", async (status) => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status, leafId: "p1" },
      ];
      hoisted.attention = { i1: PINK };
      renderEntry();
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
      expect(tidyButton()).toBeNull();
    });

    it("swaps Continue set up for Tidy Up All when the last job finishes", async () => {
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "building", leafId: "p1" },
      ];
      hoisted.attention = { i1: PINK };
      const { rerender } = renderEntry();
      expect(screen.getByRole("link", { name: "Continue set up" })).toBeTruthy();
      hoisted.jobs = [
        { status: "built", leafId: "i1" },
        { status: "built", leafId: "p1" },
      ];
      rerender(
        <MemoryRouter>
          <SetUpEntry setId={SET} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(tidyButton()).not.toBeNull());
      expect(screen.queryByRole("link", { name: "Continue set up" })).toBeNull();
    });
  });
});
