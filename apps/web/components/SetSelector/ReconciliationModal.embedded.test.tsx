/**
 * NEO-681 — Reconcile shown inline in a wizard step: no popup chrome, no focus
 * grab, no Escape, and the host's own footer in place of Cancel / Save.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import ReconciliationModal, { type PlatformItem } from "./ReconciliationModal";
import type { RenderDialogFooter } from "../modules/DialogFrame";
import { keyboardDrag, stubLayout } from "../../lib/testing/keyboard-drag";

const BSC_S1: PlatformItem = {
  value: "Dugout Collection Artist's Proofs Series 1",
  platformValue: "dcap-series-1",
};
const SL_COMBINED: PlatformItem = {
  value: "Dugout Collection Artists Proofs",
  platformValue: "884412",
};

const hostFooter: RenderDialogFooter = (a) => (
  <div>
    <button type="button" onClick={a.cancel}>
      Wizard back
    </button>
    <button
      type="button"
      onClick={a.confirm}
      disabled={!a.canConfirm}
      aria-busy={a.busy || undefined}
    >
      {`Wizard next: ${a.confirmLabel}`}
    </button>
  </div>
);

function renderEmbedded(renderFooter?: RenderDialogFooter) {
  const onClose = vi.fn();
  const onConfirm = vi.fn().mockResolvedValue(undefined);
  render(
    <Theme>
      <ReconciliationModal
        isOpen
        onClose={onClose}
        onConfirm={onConfirm}
        level="insert"
        initialData={{
          autoMatched: [],
          unmatchedBsc: [BSC_S1],
          unmatchedSl: [SL_COMBINED],
          slCandidates: [],
        }}
        presentation="embedded"
        renderFooter={renderFooter}
      />
    </Theme>,
  );
  return { onClose, onConfirm };
}

// NEO-716: from md up Ready starts folded; open it before reaching for what is inside.
const openReady = () => {
  const toggle = screen.getByRole("button", { name: /^Ready \(/ });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
};

const promotePair = () => {
  fireEvent.click(screen.getByText(BSC_S1.value));
  fireEvent.click(screen.getByText(SL_COMBINED.value));
};

describe("ReconciliationModal — embedded in a wizard step", () => {
  test("renders inline as a named group, heading kept, nothing popup-shaped", () => {
    renderEmbedded();

    expect(screen.queryByRole("dialog")).toBeNull();
    const group = screen.getByRole("group", { name: /Reconcile/ });
    expect(group.className).not.toContain("fixed");
    expect(screen.getByRole("heading", { name: /Reconcile/ })).toBeTruthy();
    // Without a host footer the dialog's own buttons are still there.
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("takes the heading's focus only when focus was dropped to the body; Escape and a click outside do nothing", () => {
    const { onClose } = renderEmbedded();
    // Nothing had focus (the "Syncing" card it replaces took it away): the heading does.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Reconcile/ }));

    const group = screen.getByRole("group", { name: /Reconcile/ });
    fireEvent.keyDown(group, { key: "Escape" });
    fireEvent.click(group);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ReconciliationModal — Ready's initial fold (NEO-724)", () => {
  const SAVED_ROW = {
    existingId: "row1" as never,
    value: "Dugout Collection",
    platformData: { bsc: ["dcap-series-1"], sportlots: [] },
  };

  function renderSaved(readyInitiallyOpen?: boolean) {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn().mockResolvedValue(undefined)}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [], slCandidates: [] }}
          existingRows={[SAVED_ROW]}
          presentation="embedded"
          readyInitiallyOpen={readyInitiallyOpen}
        />
      </Theme>,
    );
  }

  test("folds Ready by default (NEO-716)", () => {
    renderSaved();
    const toggle = screen.getByRole("button", { name: /^Ready \(/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  test("readyInitiallyOpen opens Ready on the saved sets, listing them", () => {
    renderSaved(true);
    const toggle = screen.getByRole("button", { name: /^Ready \(/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Remove set Dugout Collection")).toBeTruthy();
  });
});

describe("ReconciliationModal — an empty Pending folds to its header (NEO-724)", () => {
  const SAVED_ROW = {
    existingId: "row1" as never,
    value: "Dugout Collection",
    platformData: { bsc: ["dcap-series-1"], sportlots: [] },
  };

  function renderPending(unmatchedBsc: PlatformItem[], presentation: "embedded" | "modal" = "embedded") {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn().mockResolvedValue(undefined)}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc, unmatchedSl: [], slCandidates: [] }}
          existingRows={[SAVED_ROW]}
          presentation={presentation}
        />
      </Theme>,
    );
  }

  test("nothing pending: the header stays, its columns are folded, and the header opens them", () => {
    renderPending([BSC_S1]);
    const toggle = screen.getByRole("button", { name: "Pending (0)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(body?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(body?.hasAttribute("hidden")).toBe(false);
  });

  test("something pending: Pending is a plain heading, open as before", () => {
    renderPending([BSC_S1, { value: "Other Insert", platformValue: "other-1" }]);
    expect(screen.queryByRole("button", { name: /^Pending \(/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Pending (1)" })).toBeTruthy();
  });

  test("the popup keeps its Pending as it was", () => {
    renderPending([BSC_S1], "modal");
    expect(screen.queryByRole("button", { name: /^Pending \(/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Pending (0)" })).toBeTruthy();
  });

  test("both folded: Ready sits at its natural height, it does not stretch over the box", () => {
    renderPending([BSC_S1]);
    const readyToggle = screen.getByRole("button", { name: /^Ready \(/ });
    expect(readyToggle.getAttribute("aria-expanded")).toBe("false");
    const ready = readyToggle.closest("h3")!.parentElement!;
    expect(ready.className).toContain("lg:flex-none");
    expect(ready.className).not.toContain("lg:flex-1");
  });

  test("Pending folded, Ready open: Ready takes the room", () => {
    renderPending([BSC_S1]);
    fireEvent.click(screen.getByRole("button", { name: /^Ready \(/ }));
    const ready = screen.getByRole("button", { name: /^Ready \(/ }).closest("h3")!.parentElement!;
    expect(ready.className).toContain("lg:flex-1");
    expect(ready.className).not.toContain("lg:flex-none");
  });

  test("Pending open: Ready is capped at half, folded or not", () => {
    renderPending([BSC_S1]);
    fireEvent.click(screen.getByRole("button", { name: "Pending (0)" }));
    const readyToggle = screen.getByRole("button", { name: /^Ready \(/ });
    const ready = readyToggle.closest("h3")!.parentElement!;
    expect(ready.className).toContain("lg:max-h-[50%]");
    fireEvent.click(readyToggle);
    expect(ready.className).toContain("lg:max-h-[50%]");
  });
});

describe("ReconciliationModal — removing a set in the wizard keeps focus (NEO-1108 a11y)", () => {
  const press = async (name: string) => {
    const button = screen.getByRole("button", { name: `Remove set ${name}` });
    button.focus();
    fireEvent.click(button);
    await act(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });
  };

  test("next set's button, then the Ready toggle once none is left, with the removal spoken", async () => {
    renderEmbedded(hostFooter);
    openReady();
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${BSC_S1.value}` }));
    fireEvent.click(screen.getByRole("button", { name: `Make its own set: ${SL_COMBINED.value}` }));

    await press(BSC_S1.value);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: `Remove set ${SL_COMBINED.value}` }));
    expect(screen.getByText(`Removed ${BSC_S1.value}. It is back in Pending.`)).toBeTruthy();

    await press(SL_COMBINED.value);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Ready \(0\)/ }));
  });
});

describe("ReconciliationModal — Pending's fold keeps focus and re-folds (NEO-724 a11y)", () => {
  const flushFrame = () =>
    act(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });
  const removeSet = () => fireEvent.click(screen.getByRole("button", { name: /^Remove set/ }));

  test("a pairing that commits after refocusColumn's frame still lands focus on the header toggle", async () => {
    // The frame fires before the commit: refocusColumn does nothing, so the effect on the fold must.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    try {
      renderEmbedded(hostFooter);
      const handle = screen.getByText(BSC_S1.value).closest(".cursor-grab") as HTMLElement;
      handle.focus();
      promotePair();
      await act(async () => {});
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pending (0)" }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a Pending that starts folded does not take focus on mount, nor when the operator folds it", () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn().mockResolvedValue(undefined)}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [], unmatchedSl: [], slCandidates: [] }}
          presentation="embedded"
        />
      </Theme>,
    );
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Reconcile/ }));
    const toggle = screen.getByRole("button", { name: "Pending (0)" });
    fireEvent.click(toggle);
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  test("an item returning after the operator opened Pending (0) folds the next empty state again", async () => {
    renderEmbedded(hostFooter);
    promotePair();
    await flushFrame();
    fireEvent.click(screen.getByRole("button", { name: "Pending (0)" }));
    expect(screen.getByRole("button", { name: "Pending (0)" }).getAttribute("aria-expanded")).toBe("true");

    openReady();
    removeSet();
    expect(screen.getByRole("heading", { name: /^Pending \(2\)/ })).toBeTruthy();

    promotePair();
    await flushFrame();
    const toggle = screen.getByRole("button", { name: "Pending (0)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls") ?? "")?.hasAttribute("hidden")).toBe(true);
  });

  test("an item appearing while the toggle has focus moves focus to the Pending heading, not the body", async () => {
    renderEmbedded(hostFooter);
    promotePair();
    await flushFrame();
    openReady();
    const toggle = screen.getByRole("button", { name: "Pending (0)" });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    removeSet();
    await flushFrame();
    const heading = screen.getByRole("heading", { name: /^Pending \(2\)/ });
    expect(document.activeElement).toBe(heading);
  });

  test("the popup never folds Pending: no toggle appears when the last pair is made", async () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn().mockResolvedValue(undefined)}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
        />
      </Theme>,
    );
    promotePair();
    await flushFrame();
    expect(screen.queryByRole("button", { name: /^Pending \(/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Pending (0)" })).toBeTruthy();
  });
});

describe("ReconciliationModal — heading and layout", () => {
  test("embedded: the step's own heading size and inset, with no popup padding or empty footer rule", () => {
    renderEmbedded(hostFooter);
    const heading = screen.getByRole("heading", { name: /Reconcile/ });
    expect(heading.className).toContain("text-lg");
    expect(heading.className).not.toContain("text-xl");
    const group = screen.getByRole("group", { name: /Reconcile/ });
    expect(group.innerHTML).not.toContain("px-6");
    expect(group.innerHTML).not.toContain("border-t border-rule-strong");
  });

  test("as a popup it keeps its own inset, size and footer rule", () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
        />
      </Theme>,
    );
    expect(screen.getByRole("heading", { name: /Reconcile/ }).className).toContain("text-xl");
    const dialog = screen.getByRole("dialog", { name: /Reconcile/ });
    expect(dialog.innerHTML).toContain("px-6");
    expect(dialog.innerHTML).toContain("border-t border-rule-strong");
  });

  test("embedded, Ready stacks over the Pending columns, sized to its sets, each list scrolling on its own from lg up", () => {
    renderEmbedded(hostFooter);
    const ready = screen.getByRole("heading", { name: /^Ready/ }).parentElement!;
    // NEO-716: the heading and its line sit in a row with the picks bar, inside the section.
    const pending = screen.getByRole("heading", { name: /^Pending/ }).parentElement!.parentElement!.parentElement!;
    // NEO-716: stacked, Ready on top, Pending below.
    expect(ready.parentElement).toBe(pending.parentElement);
    expect(ready.nextElementSibling).toBe(pending);
    const body = ready.parentElement!;
    expect(body.className).toContain("lg:flex-col");
    expect(body.className).not.toContain("lg:grid-cols-");
    expect(body.className).toContain("lg:overflow-hidden");
    // Ready is as tall as its content, capped at half the body; Pending takes all the rest.
    expect(ready.className).toContain("lg:flex-none");
    expect(ready.className).toContain("lg:max-h-[50%]");
    expect(ready.className).toContain("lg:min-h-0");
    expect(ready.className).not.toContain("lg:flex-[2_1_0%]");
    expect(pending.className).toContain("lg:min-h-0");
    expect(pending.className).toContain("lg:flex-1");
    expect(pending.className).not.toContain("lg:flex-[3_1_0%]");
    // The chain lets Ready's list shrink and scroll once the cap is hit.
    const readyBody = ready.querySelector("[id]") as HTMLElement;
    expect(readyBody.className).toContain("lg:min-h-0");
    expect(readyBody.className).toContain("lg:flex-1");
    // Neither section scrolls as a whole: Ready's list does, and each source column's list.
    expect(ready.className).not.toContain("lg:overflow-y-auto");
    expect(pending.className).toContain("lg:overflow-hidden");
    expect(pending.className).not.toContain("lg:overflow-y-auto");
    // Below lg nothing is a pane: the body scrolls once (md) or the page does (below md).
    expect(body.className).not.toContain("md:flex-col");
    expect(body.className).toContain("md:overflow-y-auto");
  });

  test("embedded, the title stands alone: the counts are in the Ready and Pending headings, not repeated under it", () => {
    renderEmbedded(hostFooter);
    const title = screen.getByRole("heading", { name: "Reconcile Variants", level: 2 });
    expect(title.nextElementSibling).toBeNull();
    expect(screen.queryByText(/\d+ ready/)).toBeNull();
    expect(screen.queryByRole("button", { name: /pending, go to Pending/ })).toBeNull();
    expect(screen.getByRole("heading", { name: "Ready (0)" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Pending \(\d+\)$/ })).toBeTruthy();
  });

  test("as a popup the ready / pending line stays under the title, with its jump link", () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
        />
      </Theme>,
    );
    const title = screen.getByRole("heading", { name: "Reconcile Variants", level: 2 });
    expect(title.nextElementSibling!.textContent).toMatch(/0 ready, 2 pending/);
    expect(screen.getByRole("button", { name: "2 pending, go to Pending" })).toBeTruthy();
  });

  test("in the wizard, at every width, the Ready header is a disclosure that folds the section away without moving focus", () => {
    const stub = (matches: boolean) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    try {
      stub(false);
      const narrow = render(
        <Theme>
          <ReconciliationModal
            isOpen
            onClose={vi.fn()}
            onConfirm={vi.fn()}
            level="insert"
            initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
            presentation="embedded"
          />
        </Theme>,
      );
      // Narrow too: the toggle is there, and Ready starts folded.
      const narrowToggle = screen.getByRole("button", { name: /^Ready \(/ });
      expect(narrowToggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.getElementById(narrowToggle.getAttribute("aria-controls")!)!.hasAttribute("hidden")).toBe(true);
      narrow.unmount();

      stub(true);
      renderEmbedded(hostFooter);
      promotePair();
      const heading = screen.getByRole("heading", { name: /^Ready/ });
      const toggle = within(heading).getByRole("button", { name: "Ready (1)" });
      // NEO-716: Ready starts folded; only the header line shows, with its count.
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      const body = document.getElementById(toggle.getAttribute("aria-controls")!)!;
      expect(body.hasAttribute("hidden")).toBe(true);
      expect(screen.queryByRole("textbox", { name: "Filter NeonBinder sets" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Ready cards" })).toBeNull();

      toggle.focus();
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(body.hasAttribute("hidden")).toBe(false);
      expect(within(body).getByRole("textbox", { name: "Filter NeonBinder sets" })).toBeTruthy();
      expect(within(body).getByRole("region", { name: "Ready cards" })).toBeTruthy();
      // Focus stays on the toggle.
      expect(document.activeElement).toBe(toggle);

      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(body.hasAttribute("hidden")).toBe(true);
      expect(screen.getByRole("heading", { name: "Ready (1)" })).toBeTruthy();
      expect(document.activeElement).toBe(toggle);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a pending row wraps its name; the button can drop under it, never squeezing the name", () => {
    renderEmbedded(hostFooter);
    const button = screen.getByRole("button", { name: `Make its own set: ${BSC_S1.value}` });
    const row = button.parentElement!.parentElement!;
    const handle = screen.getByText(BSC_S1.value).closest(".cursor-grab") as HTMLElement;
    expect(row.className).toContain("flex-wrap");
    expect(handle.className).toContain("flex-[1_1_9rem]");
    expect(screen.getByText(BSC_S1.value).className).toContain("break-words");
    expect(handle.className).not.toContain("truncate");
  });

  test("the panes are named, focusable regions only from lg up, where they scroll", () => {
    const stub = (matches: boolean) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    try {
      // Below lg the page (or the body) scrolls: the panes are plain blocks, not regions or tab stops.
      stub(false);
      const narrow = render(
        <Theme>
          <ReconciliationModal
            isOpen
            onClose={vi.fn()}
            onConfirm={vi.fn()}
            level="insert"
            initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
            presentation="embedded"
          />
        </Theme>,
      );
      expect(screen.queryByRole("region", { name: "Ready cards" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Pending cards" })).toBeNull();
      expect(screen.queryByRole("region", { name: "BSC items" })).toBeNull();
      expect(screen.queryByRole("region", { name: "SportLots items" })).toBeNull();
      expect(screen.getByRole("heading", { name: /^Ready/ }).parentElement!.hasAttribute("tabindex")).toBe(false);
      narrow.unmount();

      stub(true);
      render(
        <Theme>
          <ReconciliationModal
            isOpen
            onClose={vi.fn()}
            onConfirm={vi.fn()}
            level="insert"
            initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
            presentation="embedded"
          />
        </Theme>,
      );
      // Ready scrolls as one pane (it starts folded: open it); Pending does not, its source columns each scroll their own list.
      openReady();
      for (const name of ["Ready cards", "BSC items", "SportLots items"]) {
        expect(screen.getByRole("region", { name }).getAttribute("tabindex")).toBe("0");
      }
      expect(screen.queryByRole("region", { name: "Pending cards" })).toBeNull();
      // Ready's heading, explainer and filter stay outside its scrolling list.
      const readyList = screen.getByRole("region", { name: "Ready cards" });
      expect(readyList.className).toContain("overflow-y-auto");
      expect(readyList.contains(screen.getByRole("heading", { name: /^Ready/ }))).toBe(false);
      const bscList = screen.getByRole("region", { name: "BSC items" });
      expect(bscList.className).toContain("overflow-y-auto");
      // The column's header stays outside the scrolling list.
      expect(bscList.contains(screen.getByRole("heading", { name: /^BSC \(/ }))).toBe(false);
      expect(bscList.contains(screen.getByRole("textbox", { name: "Filter BSC items" }))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("as a popup it keeps the one stacked, scrolling body", () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
        />
      </Theme>,
    );
    const body = screen.getByRole("heading", { name: /^Ready/ }).parentElement!.parentElement!;
    expect(body.className).toContain("overflow-y-auto");
    expect(body.className).not.toContain("md:grid-cols-");
    expect(screen.getByRole("heading", { name: /^Ready/ }).parentElement!.className).not.toContain("md:overflow-y-auto");
  });

  test("leaves a hidden source's Pending column off the page, and keeps the others", () => {
    const renderWith = (hiddenSources?: readonly ("sportlots" | "bsc" | "checklist")[]) =>
      render(
        <Theme>
          <ReconciliationModal
            isOpen
            onClose={vi.fn()}
            onConfirm={vi.fn()}
            level="insert"
            initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [], slCandidates: [] }}
            presentation="embedded"
            hiddenSources={hiddenSources}
          />
        </Theme>,
      );
    const open = renderWith();
    expect(screen.getByRole("textbox", { name: /SportLots/i })).toBeTruthy();
    open.unmount();
    renderWith(["sportlots"]);
    expect(screen.queryByRole("textbox", { name: /SportLots/i })).toBeNull();
    expect(screen.getByText(BSC_S1.value)).toBeTruthy();
  });

  test("a chip's remove button is 24px on a pointer and 44px on a phone, and keeps its name", () => {
    renderEmbedded(hostFooter);
    promotePair();
    openReady();
    const remove = screen.getAllByRole("button", { name: /^Remove / }).find((b) => b.textContent === "✕")!;
    expect(remove.className).toContain("min-h-6");
    expect(remove.className).toContain("min-w-6");
    expect(remove.className).toContain("max-sm:min-h-11");
    expect(remove.className).toContain("max-sm:min-w-11");
    expect(remove.getAttribute("aria-label")).toMatch(/^Remove /);
  });
});

describe("ReconciliationModal — selecting moves focus only when its element is gone (NEO-716)", () => {
  const BSC_S2: PlatformItem = { value: "Dugout Collection Series 2", platformValue: "dcap-series-2" };
  const flushFrame = () =>
    act(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });

  test("choosing an item leaves focus where the operator put it; a row that leaves with its set hands focus to its column", async () => {
    const scroll = vi.fn();
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    const realScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{
            autoMatched: [],
            unmatchedBsc: [BSC_S1, BSC_S2],
            unmatchedSl: [SL_COMBINED],
            slCandidates: [],
          }}
          presentation="embedded"
        />
      </Theme>,
    );
    focusSpy.mockClear();

    // Choose the BSC row, then the SportLots row: a pair lands in Ready.
    const bscHandle = screen.getByText(BSC_S1.value).closest(".cursor-grab") as HTMLElement;
    bscHandle.focus();
    focusSpy.mockClear();
    fireEvent.click(bscHandle);
    expect(document.activeElement).toBe(bscHandle);
    fireEvent.click(screen.getByText(SL_COMBINED.value));
    await flushFrame();
    expect(screen.getByRole("heading", { name: /^Ready \(1\)/ })).toBeTruthy();
    // The focused row left with its pair: focus holds its column's place (the row that slid into it),
    // scrolling nothing (the one focus call is `preventScroll`).
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: `Make its own set: ${BSC_S2.value}` }),
    );
    focusSpy.mockClear();

    // Choose the other BSC row (nothing has focus), then add it to the Ready set (Ready starts folded: open it first).
    (document.activeElement as HTMLElement).blur();
    openReady();
    fireEvent.click(screen.getByText(BSC_S2.value));
    const add = screen
      .getAllByRole("button")
      .find((b) => b.getAttribute("aria-label")?.startsWith(`Add ${BSC_S2.value} to `))!;
    fireEvent.click(add);
    await flushFrame();
    expect(screen.getByRole("heading", { name: /^Pending \(0\)/ })).toBeTruthy();
    // Nothing had focus, so nothing is moved.
    expect(focusSpy).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
    focusSpy.mockRestore();
    Element.prototype.scrollIntoView = realScroll;
  });

  test("a set made while focus is on something that stays (a search box) moves nothing", async () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1, BSC_S2], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
          presentation="embedded"
        />
      </Theme>,
    );
    const filter = screen.getByRole("textbox", { name: "Filter BSC items" });
    filter.focus();
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    promotePair();
    await flushFrame();
    expect(screen.getByRole("heading", { name: /^Ready \(1\)/ })).toBeTruthy();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(filter);
    focusSpy.mockRestore();
  });

  test("the last pending row leaving hands focus to Pending's header (the folded columns' search box is not there)", async () => {
    renderEmbedded(hostFooter);
    const handle = screen.getByText(BSC_S1.value).closest(".cursor-grab") as HTMLElement;
    handle.focus();
    promotePair();
    await flushFrame();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pending (0)" }));
  });
});

describe("ReconciliationModal — the wizard's panes, picks bar and Ready toggle (NEO-716 audit)", () => {
  const BSC_S2: PlatformItem = { value: "Dugout Collection Series 2", platformValue: "dcap-series-2" };
  const SECTION = { sectionKey: "dcap cl", name: "Dugout CL", rowCount: 8, kind: "other" as const };
  /** Only the named media queries match. */
  const stubQueries = (...matching: string[]) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: matching.includes(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  const renderThree = () =>
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1, BSC_S2], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
          checklist={{ sections: [SECTION], matches: [], scope: "all", rowLinks: [] }}
          presentation="embedded"
        />
      </Theme>,
    );
  const pickTwo = () => {
    fireEvent.click(screen.getByText(BSC_S1.value));
    fireEvent.click(screen.getByText(SL_COMBINED.value));
  };

  test("the panes scroll on their own from lg (64rem), not from md (48rem): the three columns need the width", () => {
    try {
      stubQueries("(min-width: 48rem)");
      const md = renderThree();
      expect(screen.queryByRole("region", { name: "BSC items" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Ready cards" })).toBeNull();
      md.unmount();

      stubQueries("(min-width: 48rem)", "(min-width: 64rem)");
      renderThree();
      openReady();
      expect(screen.getByRole("region", { name: "BSC items" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "Checklist sections" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("the three columns are one row from lg, and the grid no longer forces equal rows", () => {
    try {
      stubQueries("(min-width: 64rem)");
      renderThree();
      const grid = screen.getByRole("region", { name: "BSC items" }).parentElement!.parentElement!;
      expect(grid.className).toContain("lg:grid-cols-3");
      expect(grid.className).not.toContain("auto-rows");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("the Pending line names Ready's toggle in the wizard, and the popup keeps its own wording", () => {
    renderEmbedded(hostFooter);
    expect(
      screen.getByText(
        "Pick one from each column to make a set, or open Ready and drag one onto a set there. Anything left here is not saved.",
      ),
    ).toBeTruthy();
  });

  test("the popup's Ready is always open, so its Pending line still says drag onto a set above", () => {
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
        />
      </Theme>,
    );
    expect(screen.getByText(/or drag one onto a set above to add it there\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
  });

  test("below lg the picks bar sticks to the bottom of the screen at the end of Pending, on the panel's background", () => {
    try {
      stubQueries();
      renderThree();
      pickTwo();
      const group = screen.getByRole("group", { name: "Picked items" });
      const stuck = group.parentElement!;
      expect(stuck.className).toContain("sticky");
      expect(stuck.className).toContain("bg-raised-deep");
      expect(stuck.className).toContain("bottom-[var(--wizard-footer-h,4.5rem)]");
      // At the end of the Pending pane, after the columns; the heading row keeps no box for it.
      const pending = screen.getByRole("heading", { name: /^Pending/ }).parentElement!.parentElement!.parentElement!;
      expect(pending.lastElementChild).toBe(stuck);
      expect(pending.firstElementChild!.querySelector('[role="group"]')).toBeNull();
      // Keep and Clear sit together on a line that does not wrap, and a phone gets 44px targets.
      const keep = within(group).getByRole("button", { name: "Keep picks as one set" });
      expect(keep.parentElement!.className).toContain("shrink-0");
      expect(keep.className).toContain("max-md:min-h-[44px]");
      // The body's own scroller is off below md, or the bar would stick to it instead of the screen.
      expect(pending.parentElement!.className).toContain("overflow-visible");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("from lg the picks bar keeps its reserved box in the heading row and does not stick", () => {
    try {
      stubQueries("(min-width: 48rem)", "(min-width: 64rem)");
      renderThree();
      pickTwo();
      const group = screen.getByRole("group", { name: "Picked items" });
      expect(group.parentElement!.className).toContain("min-h-14");
      expect(group.closest(".sticky")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("the Ready toggle describes itself while picks are held and Ready is folded, and not otherwise", () => {
    renderThree();
    const toggle = screen.getByRole("button", { name: /^Ready \(/ });
    const description = () => {
      const id = toggle.getAttribute("aria-describedby");
      return id ? document.getElementById(id)?.textContent : null;
    };
    expect(description()).toBeNull();
    fireEvent.click(screen.getByText(BSC_S1.value));
    expect(description()).toBe("Open to add your picks to a set.");
    // The description never joins the toggle's name.
    expect(toggle.textContent).toBe("Ready (0)");
    fireEvent.click(toggle);
    expect(description()).toBeNull();
    fireEvent.click(toggle);
    expect(description()).toBe("Open to add your picks to a set.");
    fireEvent.click(screen.getByText(BSC_S1.value));
    expect(description()).toBeNull();
  });

  test("a set made while Ready is folded flashes its count for a second, and not when it is open", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      renderEmbedded(hostFooter);
      const count = () => document.querySelector("[data-ready-count]")!;
      expect(count().className).not.toContain("font-semibold");
      promotePair();
      expect(count().className).toContain("font-semibold");
      expect(count().className).toContain("text-neon-green-text");
      // Colour and weight only: a fade that reduced motion switches off, no focus move.
      expect(count().className).toContain("motion-safe:transition-colors");
      expect(document.activeElement).not.toBe(count().closest("button"));
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(count().className).not.toContain("font-semibold");
      expect(screen.getByRole("button", { name: "Ready (1)" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  test("Ready open: a set made does not flash", () => {
    renderEmbedded(hostFooter);
    openReady();
    promotePair();
    expect(document.querySelector("[data-ready-count]")!.className).not.toContain("font-semibold");
  });
});

describe("ReconciliationModal — renderFooter", () => {
  test("replaces Cancel and Save with the host's buttons", () => {
    renderEmbedded(hostFooter);

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText(/^Save \d+ sets?$/)).toBeNull();
    const next = screen.getByRole("button", {
      name: "Wizard next: Save 0 sets",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
  });

  test("a promoted set turns confirm on, and confirm() saves exactly as Save does", async () => {
    const { onConfirm } = renderEmbedded(hostFooter);
    promotePair();

    const next = screen.getByRole("button", {
      name: "Wizard next: Save 1 set",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(next);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0][0].items).toHaveLength(1);
  });

  test("cancel() is the dialog's own guarded close", () => {
    const { onClose } = renderEmbedded(hostFooter);

    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);

    promotePair();
    fireEvent.click(screen.getByRole("button", { name: "Wizard back" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole("dialog", { name: /Discard/ });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: /Discard/ })).toBeNull();
  });
});

describe("ReconciliationModal — the sticky picks bar and keyboard focus (NEO-716 audit, SC 2.4.11)", () => {
  const BSC_S2: PlatformItem = { value: "Dugout Collection Series 2", platformValue: "dcap-series-2" };
  const root = document.documentElement;
  const stubQueries = (...matching: string[]) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: matching.includes(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  /** The picks bar is the only sticky box with z-[5] and a top rule. */
  const barHeight = (px: number) =>
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const bar = typeof this.className === "string" && this.className.includes("border-t border-rule-strong bg-raised-deep py-2");
      return { height: bar ? px : 0 } as DOMRect;
    });
  const renderThree = () =>
    render(
      <Theme>
        <ReconciliationModal
          isOpen
          onClose={vi.fn()}
          onConfirm={vi.fn()}
          level="insert"
          initialData={{ autoMatched: [], unmatchedBsc: [BSC_S1, BSC_S2], unmatchedSl: [SL_COMBINED], slCandidates: [] }}
          checklist={{
            sections: [{ sectionKey: "dcap cl", name: "Dugout CL", rowCount: 8, kind: "other" as const }],
            matches: [],
            scope: "all",
            rowLinks: [],
          }}
          presentation="embedded"
        />
      </Theme>,
    );
  const pickTwo = () => {
    fireEvent.click(screen.getByText(BSC_S1.value));
    fireEvent.click(screen.getByText(SL_COMBINED.value));
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    root.style.removeProperty("--nb-picks-bar-h");
  });

  test("below md the bar publishes its height for the page's scroll padding while it shows, and takes it down with the picks", () => {
    stubQueries();
    barHeight(88.2);
    renderThree();
    expect(root.style.getPropertyValue("--nb-picks-bar-h")).toBe("");
    pickTwo();
    expect(root.style.getPropertyValue("--nb-picks-bar-h")).toBe("89px");
    fireEvent.click(screen.getByRole("button", { name: "Clear picks" }));
    expect(root.style.getPropertyValue("--nb-picks-bar-h")).toBe("");
  });

  test("from md to lg the body scroller carries the bar's height as its own scroll padding, and the page's variable stays down", () => {
    stubQueries("(min-width: 48rem)");
    barHeight(60);
    renderThree();
    pickTwo();
    const scroller = screen
      .getByRole("heading", { name: /^Pending/ })
      .closest(".overflow-y-auto, [class*='md:overflow-y-auto']") as HTMLElement;
    expect(scroller.style.scrollPaddingBottom).toBe("68px");
    expect(root.style.getPropertyValue("--nb-picks-bar-h")).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Clear picks" }));
    expect(scroller.style.scrollPaddingBottom).toBe("");
  });
});

describe("ReconciliationModal — a drop holds focus's place only when the drag took focus away (NEO-716 audit)", () => {
  const flushFrame = () =>
    act(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });
  const rows = () => {
    const handle = screen.getByText(BSC_S1.value).closest(".cursor-grab") as HTMLElement;
    return {
      handle,
      bscRow: handle.parentElement!,
      slRow: screen.getByText(SL_COMBINED.value).closest("[data-pick-keep]") as HTMLElement,
    };
  };
  const slLayout = (bscRow: Element, slRow: Element) =>
    new Map([
      [bscRow, { top: 100, left: 0, width: 300, height: 36 }],
      [slRow, { top: 100, left: 400, width: 300, height: 36 }],
    ]);

  test("a mouse drag that began with focus on the body (Safari, Firefox) moves no focus", async () => {
    renderEmbedded();
    const { handle, bscRow, slRow } = rows();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    const restore = stubLayout(slLayout(bscRow, slRow));
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    try {
      const tick = () =>
        act(async () => {
          await new Promise((r) => setTimeout(r, 0));
        });
      act(() => {
        fireEvent.mouseDown(handle, { button: 0, clientX: 10, clientY: 110 });
      });
      act(() => {
        fireEvent.mouseMove(document, { clientX: 30, clientY: 110 });
      });
      await tick();
      act(() => {
        fireEvent.mouseMove(document, { clientX: 450, clientY: 110 });
      });
      await tick();
      act(() => {
        fireEvent.mouseUp(document, { clientX: 450, clientY: 110 });
      });
      await tick();
      await flushFrame();
      // The pair landed in Ready, so the dragged row is gone...
      expect(screen.getByRole("heading", { name: /^Ready \(1\)/ })).toBeTruthy();
      // ...and nothing was focused to hold its place.
      expect(focusSpy).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    } finally {
      restore();
      focusSpy.mockRestore();
    }
  });

  test("a keyboard drag hands focus to its column when the dragged row leaves with its set", async () => {
    renderEmbedded();
    const { handle, bscRow, slRow } = rows();
    handle.focus();
    const restore = stubLayout(slLayout(bscRow, slRow));
    try {
      await keyboardDrag(handle, Array(16).fill("ArrowRight"));
      await flushFrame();
      expect(screen.getByRole("heading", { name: /^Ready \(1\)/ })).toBeTruthy();
      // Nothing is left pending, so Pending is folded to its header and the header takes the place.
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pending (0)" }));
    } finally {
      restore();
    }
  });
});
