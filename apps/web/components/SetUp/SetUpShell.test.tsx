/**
 * NEO-681 — the shell hands focus to the step's heading, even when a hosted
 * dialog mounts that heading a moment late, and never lets it fall to the body.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import SetUpShell from "./SetUpShell";
import { setUpDocumentTitle } from "./steps";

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

describe("Set Up shell structure", () => {
  it("is page content: the title is an h2 under the Admin h1, and the shell adds no main of its own", () => {
    renderShell(<h2>Now</h2>);
    expect(screen.queryAllByRole("heading", { level: 1 })).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Set up Chrome", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("main")).toBeNull();
    // The step list is its one navigation.
    expect(screen.getAllByRole("navigation").map((n) => n.getAttribute("aria-label"))).toEqual(["Set up steps"]);
  });

  it("is the page's h1 when it is a page of its own (the demo)", () => {
    renderShell(<h2>Now</h2>, null, 1);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Set up Chrome"]);
  });

  it("puts the link line above the card, apart from the step list", () => {
    renderShell(<h2>Now</h2>, <a href="/admin/set-builder">Back to the Set Builder</a>);
    expect(screen.getByRole("link", { name: "Back to the Set Builder" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Set up steps" })).toBeTruthy();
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

