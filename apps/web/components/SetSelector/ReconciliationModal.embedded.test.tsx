/**
 * NEO-681 — Reconcile shown inline in a wizard step: no popup chrome, no focus
 * grab, no Escape, and the host's own footer in place of Cancel / Save.
 */

import { describe, expect, test, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import ReconciliationModal, { type PlatformItem } from "./ReconciliationModal";
import type { RenderDialogFooter } from "../modules/DialogFrame";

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

  test("embedded, Ready stacks over the Pending columns, sized to its sets, each list scrolling on its own from md up", () => {
    renderEmbedded(hostFooter);
    const ready = screen.getByRole("heading", { name: /^Ready/ }).parentElement!;
    // NEO-716: the heading and its line sit in a row with the picks bar, inside the section.
    const pending = screen.getByRole("heading", { name: /^Pending/ }).parentElement!.parentElement!.parentElement!;
    // NEO-716: stacked, Ready on top, Pending below.
    expect(ready.parentElement).toBe(pending.parentElement);
    expect(ready.nextElementSibling).toBe(pending);
    const body = ready.parentElement!;
    expect(body.className).toContain("md:flex-col");
    expect(body.className).not.toContain("md:grid-cols-");
    expect(body.className).toContain("md:overflow-hidden");
    // Ready is as tall as its content, capped at half the body; Pending takes all the rest.
    expect(ready.className).toContain("md:flex-none");
    expect(ready.className).toContain("md:max-h-[50%]");
    expect(ready.className).toContain("md:min-h-0");
    expect(ready.className).not.toContain("md:flex-[2_1_0%]");
    expect(pending.className).toContain("md:min-h-0");
    expect(pending.className).toContain("md:flex-1");
    expect(pending.className).not.toContain("md:flex-[3_1_0%]");
    // The chain lets Ready's list shrink and scroll once the cap is hit.
    const readyBody = ready.querySelector("[id]") as HTMLElement;
    expect(readyBody.className).toContain("md:min-h-0");
    expect(readyBody.className).toContain("md:flex-1");
    // Neither section scrolls as a whole: Ready's list does, and each source column's list.
    expect(ready.className).not.toContain("md:overflow-y-auto");
    expect(pending.className).toContain("md:overflow-hidden");
    expect(pending.className).not.toContain("md:overflow-y-auto");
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

  test("from md up the Ready header is a disclosure that folds the section away without moving focus", () => {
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
      // Below md Ready is as it was: a plain heading, no toggle.
      expect(screen.queryByRole("button", { name: /^Ready \(/ })).toBeNull();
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

  test("the panes are named, focusable regions only from md up, where they scroll", () => {
    const stub = (matches: boolean) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    try {
      // Below md the page scrolls: the panes are plain blocks, not regions or tab stops.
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

describe("ReconciliationModal — selecting never moves focus (NEO-716)", () => {
  const BSC_S2: PlatformItem = { value: "Dugout Collection Series 2", platformValue: "dcap-series-2" };
  const flushFrame = () =>
    act(async () => {
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    });

  test("choosing an item leaves focus where the operator put it; pairing and attaching never grab it", async () => {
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
    // The row that had focus left with its pair; nothing took focus in its place.
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);

    // Choose the other BSC row, then add it to the Ready set (Ready starts folded: open it first).
    openReady();
    fireEvent.click(screen.getByText(BSC_S2.value));
    const add = screen
      .getAllByRole("button")
      .find((b) => b.getAttribute("aria-label")?.startsWith(`Add ${BSC_S2.value} to `))!;
    fireEvent.click(add);
    await flushFrame();
    expect(screen.getByRole("heading", { name: /^Pending \(0\)/ })).toBeTruthy();
    expect(focusSpy).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
    focusSpy.mockRestore();
    Element.prototype.scrollIntoView = realScroll;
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
