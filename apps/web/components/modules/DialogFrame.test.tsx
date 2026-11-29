/**
 * NEO-681 — the shared dialog frame: a modal that is exactly what each
 * Set Builder dialog rendered before, and an embedded mode a wizard step can
 * show inline with nothing wired up.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { createRef, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import DialogFrame, {
  DEFAULT_TABBABLE_SELECTOR,
  DialogFooterSlot,
  trapTab,
} from "./DialogFrame";

function Wrapped({ children }: { children: ReactNode }) {
  return <Theme>{children}</Theme>;
}

describe("DialogFrame — modal (the default)", () => {
  it("portals to the body with the dialog trio on the scrim, and its own Theme", () => {
    const { container } = render(
      <Wrapped>
        <DialogFrame
          labelledBy="t"
          describedBy="d"
          scrimClassName="scrim-cls"
          panelClassName="panel-cls"
        >
          <h2 id="t">Title</h2>
          <p id="d">Lead</p>
        </DialogFrame>
      </Wrapped>,
    );

    const dialog = screen.getByRole("dialog", { name: "Title" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-describedby")).toBe("d");
    expect(dialog.className).toBe("scrim-cls");
    // Portalled: not inside the render container, but under the body.
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
    // The panel is the scrim's only child and carries its own class.
    expect(dialog.firstElementChild?.className).toBe("panel-cls");
    // The nested Theme re-applies the Radix scope at the portal root.
    expect(dialog.closest(".radix-themes")).not.toBeNull();
  });

  it("can put the dialog role on the panel instead, named by a label", () => {
    render(
      <Wrapped>
        <DialogFrame dialogOn="panel" label="Add cards" scrimClassName="s" panelClassName="p">
          body
        </DialogFrame>
      </Wrapped>,
    );
    const dialog = screen.getByRole("dialog", { name: "Add cards" });
    expect(dialog.className).toBe("p");
    expect(dialog.parentElement?.getAttribute("role")).toBeNull();
  });

  it("wires the caller's refs and handlers, and renders `afterPanel` inside the scrim and `beside` outside it", () => {
    const scrimRef = createRef<HTMLDivElement>();
    const panelRef = createRef<HTMLDivElement>();
    const onKeyDown = vi.fn();
    const onScrimClick = vi.fn();
    const onPanelClick = vi.fn((e: { stopPropagation(): void }) => e.stopPropagation());
    render(
      <Wrapped>
        <DialogFrame
          labelledBy="t"
          scrimClassName="s"
          panelClassName="p"
          scrimRef={scrimRef}
          panelRef={panelRef}
          scrimProps={{ tabIndex: -1, onKeyDown, onClick: onScrimClick }}
          panelProps={{ onClick: onPanelClick }}
          afterPanel={<p>inside the scrim</p>}
          beside={<p>beside the scrim</p>}
        >
          <h2 id="t">Title</h2>
          <button type="button">Inner</button>
        </DialogFrame>
      </Wrapped>,
    );

    const dialog = screen.getByRole("dialog", { name: "Title" });
    expect(scrimRef.current).toBe(dialog);
    expect(panelRef.current).toBe(dialog.firstElementChild);
    expect(dialog.getAttribute("tabindex")).toBe("-1");
    expect(dialog.contains(screen.getByText("inside the scrim"))).toBe(true);
    expect(dialog.contains(screen.getByText("beside the scrim"))).toBe(false);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    fireEvent.click(dialog);
    expect(onScrimClick).toHaveBeenCalledTimes(1);
    // A click inside the panel stops at the panel.
    fireEvent.click(screen.getByRole("button", { name: "Inner" }));
    expect(onPanelClick).toHaveBeenCalledTimes(1);
    expect(onScrimClick).toHaveBeenCalledTimes(1);
  });
});

describe("DialogFrame — embedded", () => {
  it("renders inline: no portal, no dialog role, no aria-modal, a named group with its heading", () => {
    const { container } = render(
      <Wrapped>
        <DialogFrame
          presentation="embedded"
          labelledBy="t"
          describedBy="d"
          scrimClassName="scrim-cls"
          panelClassName="panel-cls"
        >
          <h2 id="t">Title</h2>
          <p id="d">Lead</p>
        </DialogFrame>
      </Wrapped>,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    const group = screen.getByRole("group", { name: "Title" });
    expect(container.contains(group)).toBe(true);
    expect(group.getAttribute("aria-modal")).toBeNull();
    expect(group.getAttribute("aria-describedby")).toBe("d");
    // None of the popup chrome.
    expect(group.className).not.toContain("scrim-cls");
    expect(group.className).not.toContain("fixed");
    expect(container.querySelector(".fixed")).toBeNull();
    expect(screen.getByRole("heading", { name: "Title" })).toBeTruthy();
  });

  it("wires no handlers and no tabIndex, but keeps refs and plain attributes", () => {
    const scrimRef = createRef<HTMLDivElement>();
    const panelRef = createRef<HTMLDivElement>();
    const onKeyDown = vi.fn();
    const onClick = vi.fn();
    render(
      <Wrapped>
        <DialogFrame
          presentation="embedded"
          labelledBy="t"
          scrimClassName="s"
          panelClassName="p"
          scrimRef={scrimRef}
          panelRef={panelRef}
          scrimProps={{ tabIndex: -1, onKeyDown, onClick, "aria-busy": true }}
          panelProps={{ onClick, tabIndex: -1, "aria-busy": true }}
        >
          <h2 id="t">Title</h2>
          <button type="button">Inner</button>
        </DialogFrame>
      </Wrapped>,
    );

    const group = screen.getByRole("group", { name: "Title" });
    expect(scrimRef.current).toBe(group);
    expect(panelRef.current).toBe(group.firstElementChild);
    expect(group.getAttribute("tabindex")).toBeNull();
    expect(group.getAttribute("aria-busy")).toBe("true");
    // The panel keeps its non-handler attributes (a wizard may need them).
    expect(group.firstElementChild?.getAttribute("tabindex")).toBe("-1");

    fireEvent.keyDown(group, { key: "Escape" });
    fireEvent.keyDown(group, { key: "Tab" });
    fireEvent.click(group);
    fireEvent.click(screen.getByRole("button", { name: "Inner" }));
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("still renders `afterPanel` and `beside`, and does not lock page scroll", () => {
    render(
      <Wrapped>
        <DialogFrame
          presentation="embedded"
          labelledBy="t"
          scrimClassName="s"
          panelClassName="p"
          afterPanel={<p>after</p>}
          beside={<p>beside</p>}
        >
          <h2 id="t">Title</h2>
        </DialogFrame>
      </Wrapped>,
    );
    expect(screen.getByText("after")).toBeTruthy();
    expect(screen.getByText("beside")).toBeTruthy();
    expect(document.body.style.overflow).toBe("");
  });

  it("takes the host's own classes for the wrapper and panel", () => {
    render(
      <Wrapped>
        <DialogFrame
          presentation="embedded"
          labelledBy="t"
          scrimClassName="s"
          panelClassName="p"
          embeddedClassName="wrap-cls"
          embeddedPanelClassName="inner-cls"
        >
          <h2 id="t">Title</h2>
        </DialogFrame>
      </Wrapped>,
    );
    const group = screen.getByRole("group", { name: "Title" });
    expect(group.className).toBe("wrap-cls");
    expect(group.firstElementChild?.className).toBe("inner-cls");
  });
});

describe("trapTab", () => {
  function setup(options?: Parameters<typeof trapTab>[2], inner?: ReactNode) {
    render(
      <div
        data-testid="root"
        tabIndex={-1}
        onKeyDown={(e) => trapTab(e, e.currentTarget, options)}
      >
        {inner ?? (
          <>
            <button type="button">First</button>
            <button type="button">Middle</button>
            <button type="button">Last</button>
          </>
        )}
      </div>,
    );
    return screen.getByTestId("root");
  }

  it("wraps Tab from the last control to the first, and Shift+Tab the other way", () => {
    const root = setup();
    const [first, , last] = Array.from(root.querySelectorAll("button"));
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
  });

  it("leaves Tab in the middle to the browser, and ignores other keys", () => {
    const root = setup();
    const middle = root.querySelectorAll("button")[1];
    middle.focus();
    expect(fireEvent.keyDown(middle, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(middle);
    const last = root.querySelectorAll("button")[2];
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Enter" })).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("treats a parked element as the first for Shift+Tab", () => {
    const root = setup({ isParked: (active) => active === root });
    root.focus();
    expect(fireEvent.keyDown(root, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(root.querySelectorAll("button")[2]);
  });

  it("without isParked, Shift+Tab from the root is the browser's", () => {
    const root = setup();
    root.focus();
    expect(fireEvent.keyDown(root, { key: "Tab", shiftKey: true })).toBe(true);
  });

  it("drops candidates the filter refuses", () => {
    const root = setup({ filter: (el) => el.dataset.skip === undefined }, (
      <>
        <button type="button">First</button>
        <button type="button" data-testid="skipped-last" data-skip="">
          Skipped
        </button>
      </>
    ));
    const first = root.querySelector("button") as HTMLElement;
    first.focus();
    // `First` is the only candidate left, so it is both first and last.
    expect(fireEvent.keyDown(first, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it("with nothing tabbable: holds Tab on the root only when asked", () => {
    const empty = <p>nothing to tab to</p>;
    const root = setup({ holdWhenEmpty: true }, empty);
    expect(fireEvent.keyDown(root, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(root);
  });

  it("with nothing tabbable and no hold, Tab is left alone", () => {
    const root = setup({}, <p>nothing to tab to</p>);
    expect(fireEvent.keyDown(root, { key: "Tab" })).toBe(true);
  });

  it("honours its own selector", () => {
    const root = setup({ selector: "[data-stop]" }, (
      <>
        <a data-stop href="#a">
          A
        </a>
        <button type="button">Not a stop</button>
        <a data-stop href="#b">
          B
        </a>
      </>
    ));
    const [a, b] = Array.from(root.querySelectorAll<HTMLElement>("[data-stop]"));
    b.focus();
    fireEvent.keyDown(b, { key: "Tab" });
    expect(document.activeElement).toBe(a);
    expect(DEFAULT_TABBABLE_SELECTOR).toContain("button:not([disabled])");
  });
});

describe("DialogFooterSlot", () => {
  it("hands the host the dialog's actions", () => {
    const confirm = vi.fn();
    const cancel = vi.fn();
    render(
      <DialogFooterSlot
        render={(a) => (
          <>
            <button type="button" onClick={a.cancel}>
              Back
            </button>
            <button type="button" onClick={a.confirm} disabled={!a.canConfirm || a.busy}>
              {a.confirmLabel}
            </button>
          </>
        )}
        actions={{ confirm, cancel, canConfirm: true, confirmLabel: "Next", busy: false }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
