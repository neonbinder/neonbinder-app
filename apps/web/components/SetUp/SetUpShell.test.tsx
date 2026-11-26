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

function renderShell(step: React.ReactNode, topBar: React.ReactNode = null) {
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
        embedded={new Set()}
        topBar={topBar}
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

  it("parks on main until a late heading mounts, then moves to it", async () => {
    renderShell(<LateStep after={30} />);
    expect(document.activeElement).toBe(screen.getByRole("main"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Late heading" })));
    expect(screen.getByRole("main").hasAttribute("tabindex")).toBe(false);
  });

  it("lets go once focus is on a control inside main", async () => {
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
  it("has one h1, the wizard's title, and the steps are h2s", () => {
    renderShell(<h2>Now</h2>);
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(["Set up Chrome"]);
    expect(screen.getByRole("heading", { name: "Now" }).tagName).toBe("H2");
  });

  it("puts the top bar in a named navigation, apart from the step list", () => {
    renderShell(<h2>Now</h2>, <a href="/admin/set-builder">Back to the Set Builder</a>);
    const bar = screen.getByRole("navigation", { name: "Set up" });
    expect(bar.querySelector("a")?.textContent).toBe("Back to the Set Builder");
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

