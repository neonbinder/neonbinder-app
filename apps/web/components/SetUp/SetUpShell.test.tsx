/**
 * NEO-681 — the shell hands focus to the step's heading, even when a hosted
 * dialog mounts that heading a moment late, and never lets it fall to the body.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { StepFooter } from "./footer-host";
import SetUpShell, { NEXT_BUSY_AFTER_MS, useSetUpSteps } from "./SetUpShell";
import { setUpDocumentTitle, type StepKey } from "./steps";

function LateStep({ after, withButton }: { after: number; withButton?: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setShown(true), after);
    return () => window.clearTimeout(id);
  }, [after]);
  return (
    <div>
      {withButton && <button type="button">Early control</button>}
      {shown && <h2>Late heading</h2>}
    </div>
  );
}

function renderShell(step: React.ReactNode, topBar: React.ReactNode = null, headingLevel?: 1 | 2) {
  return render(
    <MemoryRouter>
      <SetUpShell
        title="Set up Chrome"
        current="inserts"
        index={3}
        go={{ next: () => {}, back: () => {}, to: () => {} }}
        searchFor={(key) => `?step=${key}`}
        done={new Set()}
        skipped={{}}
        topBar={topBar}
        headingLevel={headingLevel}
      >
        {step}
      </SetUpShell>
    </MemoryRouter>,
  );
}

describe("Set Up shell focus", () => {
  it("takes a heading that is already there", () => {
    renderShell(<h2>Now</h2>);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Now" }));
  });

  it("parks on the step's body until a late heading mounts, then moves to it", async () => {
    const { container } = renderShell(<LateStep after={30} />);
    const body = container.querySelector<HTMLElement>("[tabindex='-1']");
    expect(body).not.toBeNull();
    expect(document.activeElement).toBe(body);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Late heading" })));
    expect(body?.hasAttribute("tabindex")).toBe(false);
  });

  it("lets go once focus is on a control inside the body", async () => {
    renderShell(<LateStep after={30} withButton />);
    const button = screen.getByRole("button", { name: "Early control" });
    act(() => button.focus());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(screen.getByRole("heading", { name: "Late heading" })).toBeTruthy();
    expect(document.activeElement).toBe(button);
  });
});

describe("Set Up shell card height (NEO-724)", () => {
  it("makes the card at least as tall as the room below its top edge once mounted", () => {
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ top: 132, bottom: 132, left: 0, right: 0, width: 0, height: 0, x: 0, y: 132, toJSON: () => ({}) });
    try {
      const { container } = renderShell(<h2>Now</h2>);
      const card = container.querySelector<HTMLElement>(".overflow-clip");
      expect(card).not.toBeNull();
      expect(card?.style.minHeight).toBe("calc(100dvh - 132px)");
    } finally {
      rect.mockRestore();
    }
  });
});

describe("Set Up shell Back (NEO-779)", () => {
  function renderFooter(current: StepKey, skipped: Record<string, string>) {
    return render(
      <MemoryRouter>
        <SetUpShell
          title="Set up Chrome"
          current={current}
          index={1}
          go={{ next: () => {}, back: () => {}, to: () => {} }}
          searchFor={(key) => `?step=${key}`}
          done={new Set()}
          skipped={skipped}
        >
          <StepFooter nextLabel="Next" onNext={() => {}} />
        </SetUpShell>
      </MemoryRouter>,
    );
  }

  it("has no Back on Fetch when a linking run skips Checklist", () => {
    renderFooter("fetch", { checklist: "Not needed" });
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("keeps Back on Fetch when Checklist is a step", () => {
    renderFooter("fetch", {});
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });
});

describe("Set Up shell structure", () => {
  it("is page content: the title is an h2 under the Admin h1, and the shell adds no main of its own", () => {
    renderShell(<h2>Now</h2>);
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Set up Chrome", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("main")).toBeNull();
    // The step list is its one navigation.
    expect(screen.getAllByRole("navigation").map((n) => n.getAttribute("aria-label"))).toEqual(["Set up steps"]);
  });

  it("makes the card a region named by the title, for the real wizard (h2) and the demo (h1) alike (NEO-724)", () => {
    const { container, unmount } = renderShell(<h2>Now</h2>);
    const region = screen.getByRole("region", { name: "Set up Chrome" });
    expect(region).toBe(container.querySelector(".overflow-clip"));
    expect(region.getAttribute("aria-labelledby")).toBe(screen.getByRole("heading", { name: "Set up Chrome" }).id);
    expect(region.contains(screen.getByRole("navigation", { name: "Set up steps" }))).toBe(true);
    unmount();
    renderShell(<h2>Now</h2>, null, 1);
    expect(screen.getByRole("region", { name: "Set up Chrome" }).contains(screen.getByRole("heading", { level: 1 }))).toBe(true);
    expect(screen.getAllByRole("region")).toHaveLength(1);
  });

  it("is the page's h1 when it is a page of its own (the demo)", () => {
    renderShell(<h2>Now</h2>, null, 1);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Set up Chrome"]);
  });

  it("puts the link line above the card, apart from the step list", () => {
    renderShell(<h2>Now</h2>, <a href="/catalog/set-builder">Back to the Set Builder</a>);
    expect(screen.getByRole("link", { name: "Back to the Set Builder" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Set up steps" })).toBeTruthy();
  });

  it("names a rail step with no stray space: the label shows aria-hidden, one sr-only line says label, state (NEO-779)", () => {
    render(
      <MemoryRouter>
        <SetUpShell
          title="Set up Chrome"
          current="fetch"
          index={1}
          go={{ next: () => {}, back: () => {}, to: () => {} }}
          searchFor={(key) => `?step=${key}`}
          done={new Set<StepKey>(["fetch"])}
          skipped={{ checklist: "Uses this set's cards" }}
        >
          <h2>Now</h2>
        </SetUpShell>
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Set up steps" });
    expect(screen.getByRole("link", { name: /^Checklist, skipped/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fetch from marketplaces, done" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Map Base, not done" })).toBeTruthy();
    const label = Array.from(nav.querySelectorAll("[aria-hidden='true']")).find((el) => el.textContent === "Checklist");
    expect(label).toBeTruthy();
    expect(label?.nextElementSibling?.className).toContain("sr-only");
    expect(label?.nextElementSibling?.textContent).toBe("Checklist, skipped");
  });

  it("lets the phone step list grow to its content instead of clipping it", () => {
    renderShell(<h2>Now</h2>);
    expect(screen.getByRole("navigation", { name: "Set up steps" }).className).not.toMatch(/max-h-/);
  });
});

describe("Set Up shell: what sticks to the bottom of the screen (NEO-716)", () => {
  const root = document.documentElement;
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("publishes the footer's measured height as --wizard-footer-h, follows it as it grows, and takes it down with the shell", () => {
    let height = 72;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const tall = typeof this.className === "string" && this.className.includes("sticky bottom-0 z-10");
      return { height: tall ? height : 0 } as DOMRect;
    });
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { unmount } = renderShell(<h2>Now</h2>);
    expect(root.style.getPropertyValue("--wizard-footer-h")).toBe("72px");
    // A note that wraps on a phone makes the footer taller.
    height = 131.4;
    act(() => observers.forEach((cb) => cb()));
    expect(root.style.getPropertyValue("--wizard-footer-h")).toBe("132px");
    unmount();
    expect(root.style.getPropertyValue("--wizard-footer-h")).toBe("");
  });

  it("leaves the same gap under the card as above it, and floats the footer that far off the screen's bottom, page colour beneath (NEO-724)", () => {
    const { container } = renderShell(<h2>Now</h2>, <a href="/catalog/set-builder">Back to the Set Builder</a>);
    const wrapper = screen.getByRole("link", { name: "Back to the Set Builder" }).closest(".space-y-3");
    // `space-y-3` is the gap above the card (0.75rem); the bottom padding is the same step.
    expect(wrapper?.className).toContain("pb-3");
    // The footer's slot: its own padding is the gap under the footer, painted in the page colour and
    // taken out of the layout, so the card still ends flush with the footer at rest.
    const slot = container.querySelector(".sticky");
    expect(slot?.className).toContain("pb-3");
    expect(slot?.className).toContain("-mb-3");
    expect(slot?.className).toContain("bg-surface");
  });

  it("keeps a focused control clear of the footer AND of the picks bar while it shows, and restores the page's own padding", () => {
    root.style.scrollPaddingBottom = "3px";
    const { unmount } = renderShell(<h2>Now</h2>);
    const padding = root.style.scrollPaddingBottom;
    expect(padding).toContain("var(--wizard-footer-h");
    expect(padding).toContain("var(--nb-picks-bar-h, 0px)");
    unmount();
    expect(root.style.scrollPaddingBottom).toBe("3px");
    root.style.scrollPaddingBottom = "";
  });
});

describe("setUpDocumentTitle", () => {
  it("names the step", () => {
    expect(setUpDocumentTitle("attributes")).toBe("Set up a set · Attributes");
    expect(setUpDocumentTitle("fetch")).toBe("Set up a set · Fetch from marketplaces");
    expect(setUpDocumentTitle(null)).toBe("Set up a set · Checklist");
    expect(setUpDocumentTitle("nonsense", "Set up a set · demo")).toBe("Set up a set · demo · Checklist");
  });
});


describe("Set Up shell: what Next did, said once (NEO-724)", () => {
  function Wizard({ done }: { done: ReadonlySet<StepKey> }) {
    const steps = useSetUpSteps({ skipped: {}, done });
    const navigate = useNavigate();
    return (
      <SetUpShell
        title="Set up Chrome"
        current={steps.current}
        index={steps.index}
        go={steps.go}
        searchFor={steps.searchFor}
        done={done}
        skipped={{}}
      >
        <h2>{steps.current}</h2>
        <button type="button" onClick={() => steps.go.next()}>
          Go next
        </button>
        <button type="button" onClick={() => steps.go.next({ linkedBase: true })}>
          Go next, base linked
        </button>
        <button type="button" onClick={() => navigate(-1)}>
          Browser back
        </button>
        <button type="button" onClick={() => navigate(1)}>
          Browser forward
        </button>
      </SetUpShell>
    );
  }
  // The chrome's own "Step n of 8" is a status too; this one is the visually hidden one.
  const hidden = () => screen.getAllByRole("status").filter((el) => el.className.includes("sr-only"));
  const status = () => hidden()[0];
  const renderWizard = (step: StepKey, done: StepKey[]) =>
    render(
      <MemoryRouter initialEntries={[`/?step=${step}`]}>
        <Wizard done={new Set(done)} />
      </MemoryRouter>,
    );

  it("is one polite, visually hidden status that is there, empty, before anything happens", () => {
    renderWizard("checklist", ["fetch"]);
    expect(hidden()).toHaveLength(1);
    expect(status().textContent).toBe("");
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(status().className).toContain("sr-only");
  });

  it("says which checked steps Next passed over, and stays through the step change", () => {
    renderWizard("checklist", ["fetch"]);
    fireEvent.click(screen.getByRole("button", { name: "Go next" }));
    expect(screen.getByRole("heading", { name: "base" })).toBeTruthy();
    expect(status().textContent).toBe("Skipped Fetch from marketplaces, already done.");
  });

  it("says nothing for an ordinary Next, and clears what it said before", () => {
    renderWizard("checklist", ["fetch"]);
    fireEvent.click(screen.getByRole("button", { name: "Go next" }));
    expect(status().textContent).not.toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Go next" }));
    expect(status().textContent).toBe("");
  });

  it("says Map Base saved itself, and does not repeat it on a browser Back or Forward", () => {
    renderWizard("base", []);
    fireEvent.click(screen.getByRole("button", { name: "Go next, base linked" }));
    expect(status().textContent).toBe("Base set linked. Moved on to Reconcile inserts.");
    fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
    expect(status().textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Browser forward" }));
    expect(status().textContent).toBe("");
  });
});

describe("Set Up shell: Next while a slow read is under way (NEO-724, WCAG 4.1.3)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function Wizard({ refreshDone }: { refreshDone?: () => Promise<ReadonlySet<StepKey>> }) {
    const steps = useSetUpSteps({ skipped: {}, done: new Set<StepKey>(), refreshDone });
    return (
      <SetUpShell
        title="Set up Chrome"
        current={steps.current}
        index={steps.index}
        go={steps.go}
        searchFor={steps.searchFor}
        done={new Set()}
        skipped={{}}
        nextBusy={steps.nextBusy}
      >
        <h2>{steps.current}</h2>
        <StepFooter nextLabel="Next" onNext={steps.go.next} />
      </SetUpShell>
    );
  }
  const next = () => screen.getByRole("button", { name: "Next" });

  it("marks Next aria-busy and aria-disabled only after the delay, keeps its name, and ignores presses", async () => {
    vi.useFakeTimers();
    let release: (marks: ReadonlySet<StepKey>) => void = () => {};
    const refreshDone = vi.fn(() => new Promise<ReadonlySet<StepKey>>((resolve) => (release = resolve)));
    render(
      <MemoryRouter initialEntries={["/?step=fetch"]}>
        <Wizard refreshDone={refreshDone} />
      </MemoryRouter>,
    );
    expect(next().getAttribute("aria-busy")).toBeNull();
    expect(next().getAttribute("aria-disabled")).toBeNull();

    act(() => next().focus());
    fireEvent.click(next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS - 1);
    });
    expect(next().getAttribute("aria-busy")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(next().getAttribute("aria-busy")).toBe("true");
    expect(next().getAttribute("aria-disabled")).toBe("true");
    // Not native `disabled`: focus stays where it was, and the name is unchanged.
    expect(next().hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(next());
    fireEvent.click(next());
    fireEvent.keyDown(window, { key: "Enter" });
    expect(refreshDone).toHaveBeenCalledTimes(1);

    await act(async () => release(new Set()));
    expect(screen.getByRole("heading", { name: "base" })).toBeTruthy();
    expect(next().getAttribute("aria-busy")).toBeNull();
    expect(next().getAttribute("aria-disabled")).toBeNull();
  });

  it("never marks Next busy when there is no refreshDone (the demo)", () => {
    vi.useFakeTimers();
    render(
      <MemoryRouter initialEntries={["/?step=fetch"]}>
        <Wizard />
      </MemoryRouter>,
    );
    fireEvent.click(next());
    act(() => {
      vi.advanceTimersByTime(NEXT_BUSY_AFTER_MS * 3);
    });
    expect(next().getAttribute("aria-busy")).toBeNull();
    expect(next().getAttribute("aria-disabled")).toBeNull();
  });
});
