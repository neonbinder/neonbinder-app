/**
 * NEO-739 — Tidy Up All on the Set Builder's set screen. The probes and the walk are the Build
 * step's own (`useBuildTidyAll`), so the dialog and the cards' attention are stubbed at
 * `BuildDialogs` the way BuildStep.test.tsx does; what is pinned here is the wiring: the URL the
 * start writes, the host outliving the button, where focus returns, and a pasted `row`.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createRef, useLayoutEffect } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SetTidyUpAll from "./SetTidyUpAll";
import { useBuildTidyAll } from "./useBuildTidyAll";
import { EMPTY_SITTING, loadSitting, resetSitting, saveSitting } from "@/components/SetSelector/tidy/walk-order";
import type { SetUpJobView } from "./setUpApi";

const hoisted = vi.hoisted(() => ({
  attention: {} as Record<string, { total: number; attention: number; blocking: boolean }>,
  walkInstances: 0,
}));

vi.mock("@/components/SetUp/BuildDialogs", async () => {
  const { useEffect, useRef, useState } = await import("react");
  return {
    LeafAttentionProbe: ({ leafId, onChange }: { leafId: string; onChange: (id: string, facts: unknown) => void }) => {
      const facts = hoisted.attention[leafId];
      useEffect(() => {
        onChange(leafId, facts);
      }, [leafId, facts, onChange]);
      return null;
    },
    TidyRunCountProbe: () => null,
    TidyWalkHost: ({
      leafId,
      onClose,
      run,
      restoreFocusRef,
    }: {
      leafId: string;
      onClose: () => void;
      run?: unknown;
      restoreFocusRef?: { current: HTMLElement | null };
    }) => {
      const [instance] = useState(() => ++hoisted.walkInstances);
      const saveRef = useRef<HTMLButtonElement | null>(null);
      useEffect(() => {
        saveRef.current?.focus();
        return () => {
          requestAnimationFrame(() => {
            // eslint-disable-next-line react-hooks/exhaustive-deps -- read at close time on purpose, as TidyUpWalk does
            const target = restoreFocusRef?.current;
            if (target && document.contains(target)) target.focus?.();
          });
        };
      }, [restoreFocusRef]);
      return (
        <div role="dialog" aria-label={`Tidy up walk for ${leafId}`} data-instance={instance}>
          <button ref={saveRef} type="button" onClick={onClose}>
            Save for later
          </button>
          <output aria-label="run">{run ? "run" : "none"}</output>
        </div>
      );
    },
  };
});

const job = (leafId: string, status: string = "built"): SetUpJobView =>
  ({ leafId, name: leafId, status, kind: "insert", level: "insert" }) as unknown as SetUpJobView;

const PINK = { total: 10, attention: 3, blocking: false };
const CLEAN = { total: 10, attention: 0, blocking: false };
const BASE_URL = "/catalog/set-builder?sport=s1&set=set1";

function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output aria-label="where">{location.pathname + location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Browser back
      </button>
    </>
  );
}

function renderIt(
  jobs: SetUpJobView[],
  { url = BASE_URL, fallback }: { url?: string; fallback?: { current: HTMLElement | null } } = {},
) {
  const tree = (j: SetUpJobView[]) => (
    <MemoryRouter initialEntries={[url]}>
      <SetTidyUpAll jobs={j} restoreFocusFallbackRef={fallback} />
      <Where />
    </MemoryRouter>
  );
  const utils = render(tree(jobs));
  return { ...utils, again: () => utils.rerender(tree(jobs)) };
}

const where = () => screen.getByLabelText("where").textContent ?? "";
const button = () => screen.queryByRole("button", { name: "Tidy Up All" });
const tick = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

beforeEach(() => {
  hoisted.attention = { i1: PINK, i2: PINK };
  hoisted.walkInstances = 0;
});

describe("SetTidyUpAll", () => {
  it("shows the button while a built row has a pink card", async () => {
    hoisted.attention = { i1: CLEAN, i2: PINK };
    renderIt([job("i1"), job("i2")]);
    await waitFor(() => expect(button()).not.toBeNull());
  });

  it("shows no button when no built row has a pink card", async () => {
    hoisted.attention = { i1: CLEAN, i2: CLEAN };
    renderIt([job("i1"), job("i2")]);
    await tick();
    expect(button()).toBeNull();
  });

  it("opens the first tidy row's walk with one history entry carrying row and tidyAll=1", async () => {
    hoisted.attention = { i1: CLEAN, i2: PINK };
    renderIt([job("i1"), job("i2")]);
    await waitFor(() => expect(button()).not.toBeNull());
    fireEvent.click(button()!);
    const params = new URLSearchParams(where().split("?")[1]);
    expect(params.get("row")).toBe("i2");
    expect(params.get("tidyAll")).toBe("1");
    expect(params.get("tidy")).toBe("first");
    expect(params.get("set")).toBe("set1");
    expect(screen.getByRole("dialog", { name: "Tidy up walk for i2" })).toBeTruthy();
    // One entry: a single Back is back on the page it opened from.
    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    expect(where()).toBe(BASE_URL);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts every row's sitting anew, a row with nothing to tidy yet too", async () => {
    hoisted.attention = { i1: PINK, i2: CLEAN };
    for (const id of ["i1", "i2"]) resetSitting(id);
    const skipped = { passed: ["c1"], trail: ["c1"], reviewing: [] };
    saveSitting("i1", skipped);
    saveSitting("i2", skipped);
    renderIt([job("i1"), job("i2")]);
    await waitFor(() => expect(button()).not.toBeNull());
    fireEvent.click(button()!);
    expect(loadSitting("i1")).toEqual(EMPTY_SITTING);
    expect(loadSitting("i2")).toEqual(EMPTY_SITTING);
  });

  it("keeps the same walk mounted when the last pink card clears mid-walk", async () => {
    const { again } = renderIt([job("i1")]);
    await waitFor(() => expect(button()).not.toBeNull());
    fireEvent.click(button()!);
    const dialog = screen.getByRole("dialog");
    const instance = dialog.getAttribute("data-instance");
    hoisted.attention = { i1: { ...CLEAN } };
    again();
    await waitFor(() => expect(button()).toBeNull());
    expect(screen.getByRole("dialog").getAttribute("data-instance")).toBe(instance);
    expect(where()).toContain("tidyAll=1");
  });

  it("returns focus to the Tidy Up All button when the dialog closes", async () => {
    renderIt([job("i1")]);
    await waitFor(() => expect(button()).not.toBeNull());
    button()!.focus();
    fireEvent.click(button()!);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Save for later" }));
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(document.activeElement).toBe(button()));
  });

  it("returns focus to the fallback row when the button is gone by the time it closes", async () => {
    const fallbackEl = document.createElement("div");
    fallbackEl.tabIndex = -1;
    document.body.appendChild(fallbackEl);
    const fallback = createRef<HTMLElement>() as { current: HTMLElement | null };
    fallback.current = fallbackEl;
    const { again } = renderIt([job("i1")], { fallback });
    await waitFor(() => expect(button()).not.toBeNull());
    fireEvent.click(button()!);
    hoisted.attention = { i1: { ...CLEAN } };
    again();
    await waitFor(() => expect(button()).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Save for later" }));
    await waitFor(() => expect(document.activeElement).toBe(fallbackEl));
    fallbackEl.remove();
  });

  it("restores the run from the URL on a refresh, over a row that is still tidy", async () => {
    renderIt([job("i1"), job("i2")], { url: `${BASE_URL}&row=i2&tidy=first&tidyAll=1` });
    expect(screen.getByRole("dialog", { name: "Tidy up walk for i2" })).toBeTruthy();
    expect(screen.getByLabelText("run").textContent).toBe("run");
    await waitFor(() => expect(button()).not.toBeNull());
  });

  it.each([
    ["an id that is not in this set's run", "row=nope"],
    ["a skipped leaf of the run", "row=sk"],
  ])("opens nothing for a pasted row that is %s", async (_label, row) => {
    renderIt([job("i1"), job("sk", "skipped")], { url: `${BASE_URL}&${row}&tidy=first&tidyAll=1` });
    await tick();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens nothing for a pasted row that is a parked leaf of the run", async () => {
    renderIt([job("i1"), job("pk", "parked")], { url: `${BASE_URL}&row=pk&tidy=first&tidyAll=1` });
    await tick();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens nothing for a pasted tidy with no row", async () => {
    renderIt([job("i1")], { url: `${BASE_URL}&tidy=first&tidyAll=1` });
    await tick();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("when the last tidy card clears", () => {
    // <output> has an implicit status role, so the harness's "where" and "run" outputs are statuses
    // too; the component's own is the one <p>.
    const status = () => {
      const own = screen.getAllByRole("status").filter((el) => el.tagName === "P");
      expect(own).toHaveLength(1);
      return own[0];
    };
    function fallbackEl() {
      const el = document.createElement("div");
      el.tabIndex = -1;
      document.body.appendChild(el);
      return { el, ref: { current: el } as { current: HTMLElement | null } };
    }
    const clearAll = async (again: () => void) => {
      hoisted.attention = { i1: { ...CLEAN } };
      again();
      await waitFor(() => expect(button()).toBeNull());
    };

    it("parks focus on the fallback when the button held focus and focus fell to the page", async () => {
      const { el, ref } = fallbackEl();
      const { again } = renderIt([job("i1")], { fallback: ref });
      await waitFor(() => expect(button()).not.toBeNull());
      button()!.focus();
      await clearAll(again);
      await waitFor(() => expect(document.activeElement).toBe(el));
      el.remove();
    });

    it("does not move focus when the button never held focus", async () => {
      const { el, ref } = fallbackEl();
      const { again } = renderIt([job("i1")], { fallback: ref });
      await waitFor(() => expect(button()).not.toBeNull());
      await clearAll(again);
      await tick();
      expect(document.activeElement).toBe(document.body);
      el.remove();
    });

    it("leaves focus alone when the button held focus but another control took it as the button went", async () => {
      const { el, ref } = fallbackEl();
      const parked = vi.spyOn(el, "focus");
      // The run's only row is skipped in the same render a control grabs focus: the button leaves
      // after its ref cleanup saw it focused, and the control has focus before the park runs.
      function Grabber({ on }: { on: boolean }) {
        useLayoutEffect(() => {
          if (on) document.getElementById("grab")?.focus();
        }, [on]);
        return <input id="grab" aria-label="Elsewhere" />;
      }
      const tree = (on: boolean) => (
        <MemoryRouter initialEntries={[BASE_URL]}>
          <SetTidyUpAll jobs={[job("i1", on ? "skipped" : "built")]} restoreFocusFallbackRef={ref} />
          <Grabber on={on} />
        </MemoryRouter>
      );
      const view = render(tree(false));
      await waitFor(() => expect(button()).not.toBeNull());
      button()!.focus();
      view.rerender(tree(true));
      await waitFor(() => expect(button()).toBeNull());
      await tick();
      expect(parked).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByLabelText("Elsewhere"));
      el.remove();
    });

    it("leaves focus in the dialog when the button held focus and a walk is open", async () => {
      const { el, ref } = fallbackEl();
      const { again } = renderIt([job("i1")], { fallback: ref });
      await waitFor(() => expect(button()).not.toBeNull());
      button()!.focus();
      fireEvent.click(button()!);
      const save = screen.getByRole("button", { name: "Save for later" });
      await clearAll(again);
      await tick();
      expect(document.activeElement).toBe(save);
      el.remove();
    });

    it("announces that everything is tidy after the button goes", async () => {
      const { again } = renderIt([job("i1")]);
      await waitFor(() => expect(button()).not.toBeNull());
      expect(status().textContent).toBe("");
      await clearAll(again);
      expect(status().textContent).toBe("Everything's tidy.");
    });

    it("says nothing on first load when nothing is tidy", async () => {
      hoisted.attention = { i1: CLEAN, i2: CLEAN };
      renderIt([job("i1"), job("i2")]);
      await tick();
      expect(button()).toBeNull();
      expect(status().textContent).toBe("");
    });

    it("keeps the status mounted and empty while the button is shown", async () => {
      renderIt([job("i1")]);
      await waitFor(() => expect(button()).not.toBeNull());
      expect(status().textContent).toBe("");
      expect(status().className).toContain("sr-only");
    });
  });
});

describe("useBuildTidyAll's rows (NEO-1147)", () => {
  it("redraws a row when only the names waiting for a lookup changed", () => {
    const jobs = [job("i1")];
    const { result } = renderHook(() => useBuildTidyAll(jobs), { wrapper: MemoryRouter });
    const text = () => result.current.derived[0].text;
    act(() => result.current.reportAttention("i1", { ...CLEAN, namesAwaitingLookup: 2 }));
    expect(text()).toBe("Built 10 cards · 2 names waiting on a team lookup");
    act(() => result.current.reportAttention("i1", { ...CLEAN, namesAwaitingLookup: 1 }));
    expect(text()).toBe("Built 10 cards · 1 name waiting on a team lookup");
    act(() => result.current.reportAttention("i1", CLEAN));
    expect(text()).toBe("Built 10 cards");
  });
});
