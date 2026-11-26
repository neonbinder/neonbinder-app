/**
 * NEO-681 — the shell hands focus to the step's heading, even when a hosted
 * dialog mounts that heading a moment late, and never lets it fall to the body.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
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

describe("setUpDocumentTitle", () => {
  it("names the step", () => {
    expect(setUpDocumentTitle("attributes")).toBe("Set up a set · Attributes");
    expect(setUpDocumentTitle("fetch")).toBe("Set up a set · Fetch from marketplaces");
    expect(setUpDocumentTitle(null)).toBe("Set up a set · Checklist");
    expect(setUpDocumentTitle("nonsense", "Set up a set · demo")).toBe("Set up a set · demo · Checklist");
  });
});

