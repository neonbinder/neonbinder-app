/**
 * NEO-71–74 regression coverage — CardFeaturesEditor write-once feature
 * snapshots.
 *
 * This session deleted the `getAncestorChain` query, the `inheritedByKey`
 * computation, and the "Revert to inherited" button from this component.
 * `cardFeatures` (the `cardChecklist` row's own `features` map) is now
 * already the complete resolved snapshot — computed once via copy-down at
 * card-creation time — so the editor reads `cardFeatures[key]` directly with
 * no fallback. This file locks in:
 *
 *   1. A card's own `features[key]` renders directly.
 *   2. Blank means blank — no inherited fallback is substituted when a key
 *      is absent from `cardFeatures`.
 *   3. There is no "revert to inherited" affordance anywhere in the
 *      rendered output.
 *   4. Editing a text/select feature calls `setCardFeature({
 *      cardChecklistId, key, value })`.
 *   5. (NEO-693) A card's traits are chips, so no trait row renders here:
 *      no Rookie Card checkbox, no Relic, Short Print, Reprint,
 *      Case Hit or Prospect row, and nothing writes `updateCard`.
 *   6. `applicableSports` filtering still works from the `ancestorSport` prop.
 *   7. There is no "missing"/required warning treatment anywhere — none of
 *      these fields are actually required (the old amber border/⚠ icon
 *      were removed this session).
 *
 * --- Mocking strategy (mirrors SetAttributesPanel.test.tsx) ---
 * convex/react's useMutation is module-mocked, routed by the (string-mocked)
 * mutation reference so setCardFeature and updateCard resolve to distinct
 * spies. This component does not call useQuery.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Module mocks — declared before the component import
// ---------------------------------------------------------------------------

vi.mock("../../convex/_generated/api", () => ({
  api: {
    selectorOptions: {
      setCardFeature: "setCardFeature",
      updateCard: "updateCard",
    },
  },
}));

const mockSetCardFeature = vi.fn();
const mockUpdateCard = vi.fn();

vi.mock("convex/react", () => ({
  useMutation: (mutation: string) => {
    if (mutation === "setCardFeature") return mockSetCardFeature;
    if (mutation === "updateCard") return mockUpdateCard;
    return vi.fn();
  },
}));

// ---------------------------------------------------------------------------
// Component under test — imported after mocks
// ---------------------------------------------------------------------------

import CardFeaturesEditor from "./CardFeaturesEditor";

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

const CARD_CHECKLIST_ID = "card-checklist-id-1" as unknown as Parameters<
  typeof CardFeaturesEditor
>[0]["cardChecklistId"];

function renderEditor(
  props: Partial<Parameters<typeof CardFeaturesEditor>[0]> = {},
) {
  const utils = render(
    <CardFeaturesEditor
      cardChecklistId={CARD_CHECKLIST_ID}
      cardFeatures={{}}
      ancestorSport="Baseball"
      {...props}
    />,
  );
  // The editor is collapsed by default — expand it so the rows are visible.
  fireEvent.click(utils.getByLabelText("Show features editor"));
  return utils;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("CardFeaturesEditor — write-once feature snapshot reads (NEO-71-74)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetCardFeature.mockResolvedValue(undefined);
    mockUpdateCard.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the card's own features[key] directly", () => {
    renderEditor({
      cardFeatures: { signedBy: "Mike Trout" },
    });

    expect(
      (screen.getByLabelText("Value for Signed By") as HTMLInputElement).value,
    ).toBe("Mike Trout");
  });

  it("renders blank when a key is absent from cardFeatures — no inherited fallback, no missing warning", () => {
    renderEditor({ cardFeatures: {} });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;
    expect(signedByInput.value).toBe("");
    // None of these fields are required — a blank value must never show
    // the (now-removed) missing-feature warning affordance.
    expect(screen.queryByLabelText("Missing required feature")).toBeNull();
    expect(screen.queryByText("⚠")).toBeNull();
  });

  it("renders blank when cardFeatures is undefined entirely", () => {
    renderEditor({ cardFeatures: undefined });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;
    expect(signedByInput.value).toBe("");
  });

  it("never renders a 'revert to inherited' affordance", () => {
    renderEditor({ cardFeatures: { signedBy: "Mike Trout" } });

    expect(screen.queryByText(/revert/i)).toBeNull();
    expect(screen.queryByLabelText(/revert/i)).toBeNull();
    expect(screen.queryByText(/inherited/i)).toBeNull();
  });

  it("calls setCardFeature({ cardChecklistId, key, value }) when a text feature is edited", async () => {
    renderEditor({ cardFeatures: { signedBy: "" } });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;

    await act(async () => {
      signedByInput.focus();
      fireEvent.focus(signedByInput);
      signedByInput.value = "Mike Trout";
      fireEvent.input(signedByInput, { target: { value: "Mike Trout" } });
      signedByInput.blur();
      fireEvent.blur(signedByInput);
    });

    await waitFor(() => {
      expect(mockSetCardFeature).toHaveBeenCalledWith({
        cardChecklistId: CARD_CHECKLIST_ID,
        key: "signedBy",
        value: "Mike Trout",
      });
    });
  });

  it("NEO-693: offers no trait row — traits are the card's chips, not features", () => {
    renderEditor({
      cardFeatures: { isRookie: "true", isRelic: "true", shortPrint: "SP" },
    });

    for (const label of [
      "Rookie Card",
      "Relic",
      "Short Print",
      "Reprint",
      "Case Hit",
      "Prospect",
    ]) {
      expect(screen.queryByLabelText(`Feature ${label}`)).toBeNull();
      expect(screen.queryByLabelText(`Value for ${label}`)).toBeNull();
    }
    expect(screen.queryByRole("checkbox")).toBeNull();
    // Editing a feature never reaches the card's own columns.
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("NEO-569: never offers the retired free-text League, whatever the sport or a stray legacy value", () => {
    // The card's league is `cardChecklist.leagueId`, edited in the drawer's
    // own League row (CardLeagueRow), not here.
    for (const ancestorSport of ["Baseball", "Pokemon", undefined]) {
      const { unmount } = renderEditor({
        cardFeatures: { league: "MLB" },
        ancestorSport,
      });
      expect(screen.queryByLabelText("Feature League")).toBeNull();
      expect(screen.queryByLabelText("Value for League")).toBeNull();
      // The rest of the list is still there.
      expect(screen.getByLabelText("Feature Era")).toBeTruthy();
      unmount();
    }
  });
});

/**
 * NEO-217 — a per-card feature can be UN-set.
 *
 * `FeatureValueControl`'s text branch is `useReactiveField`, whose empty
 * commit is a no-op that writes the previous value back into the input unless
 * the caller supplies `onEmptyCommit`. This row supplied none, so an operator
 * who deleted a wrong "Signed By" and tabbed out watched it reappear — the
 * value was correctable but not removable.
 *
 * Both hosts of this shared control now pass `() => onSave("")`, and the
 * server removes the key rather than storing an empty string, so the card and
 * set levels behave identically and "feature gone" has one spelling.
 */
describe("CardFeaturesEditor — clearing a per-card feature (NEO-217)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetCardFeature.mockResolvedValue(undefined);
    mockUpdateCard.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('emptying a text feature calls setCardFeature with ""', async () => {
    renderEditor({ cardFeatures: { signedBy: "Mike Trout" } });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;

    await act(async () => {
      signedByInput.focus();
      fireEvent.focus(signedByInput);
      fireEvent.change(signedByInput, { target: { value: "" } });
      signedByInput.blur();
      fireEvent.blur(signedByInput);
    });

    await waitFor(() => {
      expect(mockSetCardFeature).toHaveBeenCalledWith({
        cardChecklistId: CARD_CHECKLIST_ID,
        key: "signedBy",
        value: "",
      });
    });
  });

  it("leaves the field empty rather than restoring the old value", async () => {
    // The visible symptom of the old behaviour: delete, tab out, and the
    // value is back — with no error and nothing to suggest why.
    renderEditor({ cardFeatures: { signedBy: "Mike Trout" } });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;

    await act(async () => {
      signedByInput.focus();
      fireEvent.focus(signedByInput);
      fireEvent.change(signedByInput, { target: { value: "" } });
      signedByInput.blur();
      fireEvent.blur(signedByInput);
    });

    expect(signedByInput.value).toBe("");
  });

  it("writes nothing when a field that was already blank is committed empty", async () => {
    renderEditor({ cardFeatures: {} });

    const signedByInput = screen.getByLabelText(
      "Value for Signed By",
    ) as HTMLInputElement;

    await act(async () => {
      signedByInput.focus();
      fireEvent.focus(signedByInput);
      signedByInput.blur();
      fireEvent.blur(signedByInput);
    });

    expect(mockSetCardFeature).not.toHaveBeenCalled();
  });
});

/**
 * NEO-773 a11y — show and hide are ONE mounted button: `aria-expanded` and
 * `aria-controls` on it, focus stays on it across a toggle, and its hit area is
 * padded to WCAG 2.5.8's 24px without moving it (`p-2 -m-2`, the house pattern).
 */
describe("CardFeaturesEditor — the features toggle is one button (NEO-773)", () => {
  function renderCollapsed() {
    return render(
      <CardFeaturesEditor
        cardChecklistId={CARD_CHECKLIST_ID}
        cardFeatures={{}}
        ancestorSport="Baseball"
      />,
    );
  }

  it("reports aria-expanded false while collapsed and true once open, under the same two names", () => {
    renderCollapsed();
    const toggle = screen.getByRole("button", { name: "Show features editor" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toBe("Show features ▾");

    fireEvent.click(toggle);

    const hide = screen.getByRole("button", { name: "Hide features editor" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(hide.textContent).toBe("Hide ▴");
    expect(
      screen.queryByRole("button", { name: "Show features editor" }),
    ).toBeNull();
  });

  it("keeps the same button element mounted across show and hide", () => {
    renderCollapsed();
    const toggle = screen.getByRole("button", { name: "Show features editor" });
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Hide features editor" })).toBe(
      toggle,
    );
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Show features editor" })).toBe(
      toggle,
    );
    expect(screen.queryByLabelText("Card features editor")).toBeNull();
  });

  it("aria-controls names the panel's id, collapsed and open", () => {
    renderCollapsed();
    const toggle = screen.getByRole("button", { name: "Show features editor" });
    const controls = toggle.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    // Collapsed: the panel is not rendered yet, so the id points at nothing.
    expect(document.getElementById(controls!)).toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-controls")).toBe(controls);
    const panel = screen.getByLabelText("Card features editor");
    expect(panel.id).toBe(controls);
    expect(document.getElementById(controls!)).toBe(panel);
  });

  it("the open panel is a named group, so its label is announced", () => {
    renderCollapsed();
    fireEvent.click(screen.getByRole("button", { name: "Show features editor" }));
    const panel = screen.getByRole("group", { name: "Card features editor" });
    expect(panel).toBe(screen.getByLabelText("Card features editor"));
  });

  it("two editors on one page get distinct panel ids", () => {
    render(
      <>
        <CardFeaturesEditor
          cardChecklistId={CARD_CHECKLIST_ID}
          cardFeatures={{}}
        />
        <CardFeaturesEditor
          cardChecklistId={CARD_CHECKLIST_ID}
          cardFeatures={{}}
        />
      </>,
    );
    const [a, b] = screen.getAllByRole("button", {
      name: "Show features editor",
    });
    expect(a.getAttribute("aria-controls")).not.toBe(
      b.getAttribute("aria-controls"),
    );
  });

  it("focus stays on the button after a keyboard toggle, both ways", () => {
    renderCollapsed();
    const toggle = screen.getByRole("button", { name: "Show features editor" });

    // happy-dom does not turn Enter / Space on a button into a click, as a
    // browser does (Enter on keydown, Space on keyup), so the click is sent
    // by hand between the real key events.
    toggle.focus();
    expect(document.activeElement).toBe(toggle);

    fireEvent.keyDown(toggle, { key: "Enter" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);

    fireEvent.keyDown(toggle, { key: " " });
    fireEvent.keyUp(toggle, { key: " " });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
  });

  it("pads the hit area to 24px without moving the button (p-2 -m-2)", () => {
    renderCollapsed();
    const toggle = screen.getByRole("button", { name: "Show features editor" });
    expect(toggle.className).toContain("p-2");
    expect(toggle.className).toContain("-m-2");
  });
});
