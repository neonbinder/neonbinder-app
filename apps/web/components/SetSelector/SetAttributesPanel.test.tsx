/**
 * NEO-71–74 regression coverage — SetAttributesPanel write-once feature
 * snapshots.
 *
 * This redesign made every `selectorOptions` row's `features` map a
 * COMPLETE, self-contained snapshot computed once at row-creation time (see
 * `convex/features/deriveCardFeatures.ts`). There is deliberately no
 * client-side ancestor-walk/inheritance computation left in the panel — it
 * reads `row.features[key]` directly. This file locks in:
 *
 *   1. Feature values render directly from `row.features[key]` — no
 *      "Inherited from X" text anywhere (that UI was deleted this session).
 *   2. `manufacturer`/`cardType`/`parallelName` are gone from
 *      EXPECTED_FEATURES entirely (confirmed-redundant — see
 *      expectedFeatures.ts) and never render at ANY level, not just hidden
 *      at some. The `applicableAtLevels` field that used to gate them was
 *      removed from the `ExpectedFeature` type along with the corresponding
 *      filter logic — there is no such field/logic left to test.
 *   3. League is never a generic feature row (NEO-569): it is the row's own
 *      list of NB leagues, `SetLeagueRow`, mounted under Team at set-side levels.
 *   4. Editing a feature calls `setSelectorOptionFeature(selectorOptionId,
 *      key, value)` and shows a "Saved {label}" toast — no "propagated to N
 *      cards" language (that no longer exists; propagation was removed).
 *   5. There is no "missing"/required warning treatment anywhere — none of
 *      these fields are actually required, so a blank row renders exactly
 *      like a filled-in one (the old amber border/⚠ icon/"N missing" badge
 *      were removed this session).
 *   6. Toggle-like features (`inputType === "checkbox" || "toggleOptions"`)
 *      are partitioned out of the 2-column grid and rendered together in one
 *      shared `role="group" aria-label="Set attribute toggles"` row — Vintage
 *      (now an editable checkbox, no longer read-only "derived" text),
 *      Reprint, Case Hit (new), Autographed (now toggle pills, not a
 *      `<select>`), and Short Print (same) all live there; plain text/select
 *      fields like Season stay in the grid below.
 *   7. `block`/`upc` are gone from EXPECTED_FEATURES entirely too (case/
 *      box-level facts, not set- or card-level ones) — covered in
 *      expectedFeatures.test.ts, not re-tested here.
 *   8. `signedBy` is now `hiddenAtLevels: ["set"]` — card-level only, since a
 *      whole set signed by one person is vanishingly rare.
 *
 * releaseDate/totalCardCount/block used to live in a separate `setMetadata`
 * object editable only at the setName level (a since-removed `setSetMetadata`
 * mutation). They're now plain features like everything else — this file no
 * longer mocks that mutation at all.
 *
 * --- Mocking strategy (mirrors EntityColumn.field-class.test.tsx /
 * drill-forms-onDone.test.tsx) ---
 * convex/react's useQuery/useMutation are module-mocked. useQuery is routed
 * by the (string-mocked) query reference so getSelectorOptionById and
 * getAncestorChain can return independently-controlled fixtures per test.
 * useMutation is routed the same way so setSelectorOptionFeature resolves to
 * a spy.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Module mocks — declared before the component import
// ---------------------------------------------------------------------------

vi.mock("../../convex/_generated/api", () => ({
  api: {
    selectorOptions: {
      getSelectorOptionById: "getSelectorOptionById",
      getAncestorChain: "getAncestorChain",
      setSelectorOptionFeature: "setSelectorOptionFeature",
      getSelectorOptionHoldings: "getSelectorOptionHoldings",
      deleteSelectorOption: "deleteSelectorOption",
      renameSelectorOption: "renameSelectorOption",
      // NEO-291
      setSelectorOptionCardNumberPrefix: "setSelectorOptionCardNumberPrefix",
      // NEO-335
      setSelectorOptionListingShortName: "setSelectorOptionListingShortName",
      // NEO-816
      setSelectorOptionDisplayName: "setSelectorOptionDisplayName",
      // NEO-619 — the insert's switch, and the parallels beneath it
      setSelectorOptionParallelsNameThemselves:
        "setSelectorOptionParallelsNameThemselves",
      getSelectorOptions: "getSelectorOptions",
      // NEO-277
      setSelectorOptionTeams: "setSelectorOptionTeams",
      getSelectorOptionTeamCascadePreview:
        "getSelectorOptionTeamCascadePreview",
    },
    teams: {
      getManyByIds: "teams.getManyByIds",
    },
    // NEO-237 — the Brand row's save and the via-All-Brands toggle's write,
    // bound at render on every level.
    brandView: {
      setSelectorOptionSetNamePrefix: "brandView.setSelectorOptionSetNamePrefix",
      setManufacturerSlViaAllBrands: "brandView.setManufacturerSlViaAllBrands",
      // NEO-294 — the move control, bound at render on every set row.
      getBrandsForYearOfSet: "brandView.getBrandsForYearOfSet",
      moveSetToBrand: "brandView.moveSetToBrand",
    },
    // NEO-305 — "Make parallel of…" and "Promote to set", each asking the
    // server whether it applies to the row, at render.
    setParallelConversion: {
      getSetToParallelEligibility: "spc.getSetToParallelEligibility",
      getSetToParallelTargets: "spc.getSetToParallelTargets",
      getSetToParallelTargetDetail: "spc.getSetToParallelTargetDetail",
      convertSetToParallel: "spc.convertSetToParallel",
      getParallelPromotionEligibility: "spc.getParallelPromotionEligibility",
      getParallelPromotionPreview: "spc.getParallelPromotionPreview",
      promoteParallelToSet: "spc.promoteParallelToSet",
    },
    // NEO-426 — the sport row's "No teams in this sport" toggle, bound at
    // render on every level.
    sportTeamless: {
      setTeamlessSport: "sportTeamless.setTeamlessSport",
    },
    // NEO-345 — the Autograph format row's save, bound at render on every level.
    autographFormat: {
      setAutographFormat: "autographFormat.setAutographFormat",
    },
    // NEO-711 — the checklist's two title settings, bound at render on every level.
    titleDrops: {
      setTitleDrop: "titleDrops.setTitleDrop",
    },
    // NEO-496 — the set's checklist panel, mounted at the set level.
    publishedChecklists: {
      getForSet: "publishedChecklists.getForSet",
      start: "publishedChecklists.start",
      addSections: "publishedChecklists.addSections",
      finish: "publishedChecklists.finish",
      remove: "publishedChecklists.remove",
    },
    // NEO-306 — "Make insert of…", asking the server at render.
    setInsertConversion: {
      getMakeInsertEligibility: "sic.getMakeInsertEligibility",
      getMakeInsertTargets: "sic.getMakeInsertTargets",
      getMakeInsertTargetDetail: "sic.getMakeInsertTargetDetail",
      getMakeInsertInsertDetail: "sic.getMakeInsertInsertDetail",
      getMakeInsertNamedPreview: "sic.getMakeInsertNamedPreview",
      convertToInsert: "sic.convertToInsert",
    },
  },
}));

const mockSetSelectorOptionFeature = vi.fn();
const mockDeleteSelectorOption = vi.fn();
/** NEO-569 — the rename pencil's write. */
const mockRenameSelectorOption = vi.fn();
/** NEO-291 */
const mockSetSelectorOptionCardNumberPrefix = vi.fn();
/** NEO-335 */
const mockSetSelectorOptionListingShortName = vi.fn();
/** NEO-816 */
const mockSetSelectorOptionDisplayName = vi.fn();
/** NEO-619 */
const mockSetParallelsNameThemselves = vi.fn();
/** NEO-619 — the parallels `getSelectorOptions` answers, and the args it was asked with. */
let currentParallelRows: unknown = [];
const parallelRowsArgs: unknown[] = [];
/** NEO-237 */
const mockSetSelectorOptionSetNamePrefix = vi.fn();
const mockSetManufacturerSlViaAllBrands = vi.fn();
/** NEO-426 */
const mockSetTeamlessSport = vi.fn();
/** NEO-294 */
const mockMoveSetToBrand = vi.fn();
/** NEO-277 */
const mockSetSelectorOptionTeams = vi.fn();
/** NEO-345 */
const mockSetAutographFormat = vi.fn();
/** NEO-711 */
const mockSetTitleDrop = vi.fn();
/**
 * NEO-277 — the Team row's two one-shot reads go through `useConvex().query`,
 * not `useQuery`; routed by the same string refs.
 */
const mockConvexQuery = vi.fn();

let currentRow: unknown;
let currentChain: unknown;
/**
 * `getSelectorOptionHoldings` — NEO-400: read ONCE, on the trash's click,
 * through `useConvex().query`, never subscribed. A function answers a test
 * that wants the check to fail; undefined answers one that never clicks.
 */
let currentHoldings: unknown;
/**
 * NEO-277: `teams.getManyByIds` — the Team
 * row's own read of its stored team (for "Keep {team}" and the clear confirm).
 */
let currentTeamRows: unknown;
/** NEO-277: the team the mocked picker's trigger adds on click. */
let pickNext = "team-bulls";
/** NEO-294: the year's brands the move control offers. */
let currentYearBrands: unknown;
/** NEO-306: `getMakeInsertEligibility` — "yes" unless a test says no. */
let currentInsertEligibility: unknown = { eligible: true };
/** NEO-306: `getParallelPromotionEligibility` — "yes" unless a test says no. */
let currentPromotionEligibility: unknown = {
  eligible: true,
  links: [{ slot: "s0", label: "Bowman Blue" }],
};

vi.mock("convex/react", () => ({
  useQuery: (query: string, args?: unknown) => {
    if (query === "getSelectorOptions") {
      parallelRowsArgs.push(args);
      return args === "skip" ? undefined : currentParallelRows;
    }
    if (query === "getSelectorOptionById") return currentRow;
    if (query === "getAncestorChain") return currentChain;
    if (query === "teams.getManyByIds") return currentTeamRows;
    if (query === "brandView.getBrandsForYearOfSet") return currentYearBrands;
    // NEO-305 — both answers "yes"; the panel decides by LEVEL which one
    // mounts, and the controls' own tests cover the server's answer.
    if (query === "spc.getSetToParallelEligibility") return { eligible: true };
    if (query === "spc.getParallelPromotionEligibility")
      return currentPromotionEligibility;
    if (query === "sic.getMakeInsertEligibility") return currentInsertEligibility;
    return undefined;
  },
  useMutation: (mutation: string) => {
    if (mutation === "setSelectorOptionFeature")
      return mockSetSelectorOptionFeature;
    if (mutation === "deleteSelectorOption") return mockDeleteSelectorOption;
    if (mutation === "renameSelectorOption") return mockRenameSelectorOption;
    if (mutation === "setSelectorOptionCardNumberPrefix")
      return mockSetSelectorOptionCardNumberPrefix;
    if (mutation === "setSelectorOptionListingShortName")
      return mockSetSelectorOptionListingShortName;
    if (mutation === "setSelectorOptionDisplayName")
      return mockSetSelectorOptionDisplayName;
    if (mutation === "setSelectorOptionParallelsNameThemselves")
      return mockSetParallelsNameThemselves;
    if (mutation === "setSelectorOptionTeams") return mockSetSelectorOptionTeams;
    if (mutation === "brandView.setSelectorOptionSetNamePrefix")
      return mockSetSelectorOptionSetNamePrefix;
    if (mutation === "brandView.setManufacturerSlViaAllBrands")
      return mockSetManufacturerSlViaAllBrands;
    if (mutation === "brandView.moveSetToBrand") return mockMoveSetToBrand;
    if (mutation === "sportTeamless.setTeamlessSport") return mockSetTeamlessSport;
    if (mutation === "autographFormat.setAutographFormat") return mockSetAutographFormat;
    if (mutation === "titleDrops.setTitleDrop") return mockSetTitleDrop;
    return vi.fn();
  },
  useConvex: () => ({
    query: (ref: string, args: unknown) =>
      ref === "getSelectorOptionHoldings"
        ? typeof currentHoldings === "function"
          ? currentHoldings()
          : Promise.resolve(currentHoldings)
        : mockConvexQuery(ref, args),
  }),
  // Inert here: nothing this file exercises calls an action.
  useAction: () => vi.fn(),
}));

/**
 * NEO-277 — a stand-in for the real picker (same shape the card drawer's
 * tests use): the panel's contract with it is `value` in, the full next array
 * out. Two buttons stand in for a pick and a chip removal; `disabled` is
 * forwarded so the busy window can be asserted.
 */
vi.mock("./TeamPicker", () => ({
  // The real defaults, so the no-substring pin below measures against what
  // every other caller actually renders.
  DEFAULT_TEAM_PICKER_LABELS: {
    root: "Team picker",
    trigger: "Add team",
    search: "Search teams",
    results: "Team typeahead results",
  },
  default: ({
    value,
    onChange,
    sportId,
    disabled,
    labels,
    ariaDescribedBy,
    contextOptionId,
    noTeam,
  }: {
    contextOptionId?: string;
    /** NEO-556 — the No Team toggle, mirrored as a pressed/unpressed button. */
    noTeam?: {
      value: boolean;
      onChange: (next: boolean) => void;
      label?: string;
      describedBy?: string;
    };
    value: string[];
    onChange: (next: string[]) => void;
    sportId?: string;
    disabled?: boolean;
    labels: { root: string; trigger: string; search: string; results: string };
    ariaDescribedBy?: string;
  }) => (
    <div
      aria-label={labels.root}
      data-sport-id={sportId ?? ""}
      data-context-option-id={contextOptionId ?? ""}
    >
      <span data-testid="team-picker-value">{value.join(",")}</span>
      {/* Mirrors the real trigger: visible text is `+ {labels.trigger}` and the
          hint id lands on it. A pick adds whichever team `pickNext` names. */}
      <button
        type="button"
        aria-label={labels.trigger}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onClick={() => onChange([...value, pickNext])}
      >
        + {labels.trigger}
      </button>
      {value.map((id) => (
        <button
          key={id}
          type="button"
          aria-label={`Remove team ${id}`}
          disabled={disabled}
          onClick={() => onChange(value.filter((v) => v !== id))}
        >
          ×
        </button>
      ))}
      {noTeam && (
        <button
          type="button"
          aria-label={noTeam.label}
          aria-pressed={noTeam.value}
          aria-describedby={noTeam.describedBy ?? ariaDescribedBy}
          disabled={disabled}
          onClick={() => noTeam.onChange(!noTeam.value)}
        >
          No Team
        </button>
      )}
    </div>
  ),
}));

/**
 * NEO-556 — "Mark N teamless cards No Team" owns its own Convex calls and has
 * its own test file (NoTeamCardsControl.test.tsx). Here it reports what the
 * panel handed it — and, like the real control on a row whose Team is not No
 * Team (and with no run on screen), draws nothing otherwise, so the NEO-528
 * "directly under Team" pin still measures the real layout.
 */
vi.mock("./NoTeamCardsControl", () => ({
  default: ({
    selectorOptionId,
    isNoTeam,
    expanded,
    onConfirmOpen,
    onDismissed,
  }: {
    selectorOptionId: string;
    isNoTeam: boolean;
    expanded: boolean;
    onConfirmOpen?: () => void;
    onDismissed: () => void;
  }) =>
    !isNoTeam ? null : (
    <div
      aria-label="No Team cards control (stub)"
      data-selector-option-id={selectorOptionId}
      data-is-no-team={String(isNoTeam)}
      data-expanded={String(expanded)}
    >
      <button type="button" onClick={onDismissed}>
        Stub No Team dismiss
      </button>
      <button type="button" onClick={() => onConfirmOpen?.()}>
        Stub No Team mark offer
      </button>
    </div>
    ),
}));

/**
 * NEO-528 — the "Player on every card" control owns its own Convex calls and
 * has its own test file (EveryCardPlayerControl.test.tsx). Here it is a
 * stand-in that reports what the panel handed it.
 */
vi.mock("./EveryCardPlayerControl", () => ({
  default: ({
    variantId,
    level,
    rowName,
    sportId,
    expanded,
    onDismissedCollapsed,
    ...rest
  }: {
    variantId: string;
    level: string;
    rowName: string;
    sportId?: string;
    expanded: boolean;
    onDismissedCollapsed?: () => void;
  }) => (
    <div
      aria-label="Player on every card control (stub)"
      data-variant-id={variantId}
      data-level={level}
      data-row-name={rowName}
      data-sport-id={sportId ?? ""}
      data-expanded={String(expanded)}
      data-other-props={Object.keys(rest).sort().join(",")}
    >
      <button type="button" onClick={() => onDismissedCollapsed?.()}>
        Stub dismiss collapsed
      </button>
    </div>
  ),
}));

/**
 * NEO-569 — the League row owns its own Convex calls and has its own test file
 * (SetLeagueRow.test.tsx). Here it is a stand-in that reports what the panel
 * handed it, and lets a test drive the three callbacks.
 */
vi.mock("./SetLeagueRow", () => ({
  default: ({
    selectorOptionId,
    levelLabel,
    isSet,
    ancestors,
    onSaving,
    onSaved,
    onFailed,
  }: {
    selectorOptionId: string;
    levelLabel: string;
    isSet: boolean;
    ancestors: Array<{ _id: string; value: string }>;
    onSaving: (label: string) => void;
    onSaved: (message: string) => void;
    onFailed: (message: string) => void;
  }) => (
    <div
      aria-label="Set league row (stub)"
      data-option-id={selectorOptionId}
      data-level-label={levelLabel}
      data-is-set={String(isSet)}
      data-ancestors={ancestors.map((a) => a.value).join(">")}
    >
      <button type="button" onClick={() => onSaving("League")}>
        Stub saving league
      </button>
      <button type="button" onClick={() => onSaved("Saved League")}>
        Stub saved league
      </button>
      <button type="button" onClick={() => onFailed("No such league")}>
        Stub failed league
      </button>
    </div>
  ),
}));

// ---------------------------------------------------------------------------
// Component under test — imported after mocks
// ---------------------------------------------------------------------------

import SetAttributesPanel, {
  CLOSED_SETS_CAP,
  noTeamAppliedToast,
  parallelSampleTitleFor,
  NO_TEAM_CLEARED_TOAST,
  NO_TEAM_SAVED_TOAST,
  SET_TEAM_PICKER_LABELS,
  setNoTeamConfirmCopy,
  teamCascadeConfirmCopy,
  teamClearConfirmCopy,
  teamHintCopy,
  teamSavedToast,
} from "./SetAttributesPanel";
import { DEFAULT_TEAM_PICKER_LABELS } from "./TeamPicker";
import { NO_TEAM_LABELS } from "./team-picker-labels";
import { SET_ROW_ACTION_TONE_CLASSES } from "./SetRowActionButton";

/** The set row's picker trigger — see SET_TEAM_PICKER_LABELS. */
const PICK = SET_TEAM_PICKER_LABELS.trigger;

// NEO-496 — a set the operator closes stays closed for the tab session, held in
// `sessionStorage`; happy-dom keeps it across this file's tests, so each test
// starts with none remembered.
// Spies are restored here too, so one left behind by a test cannot reach the
// next (vitest 5's restoreAllMocks restores `spyOn` spies only, not `vi.fn`).
afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SELECTOR_OPTION_ID = "selector-option-id-1" as unknown as Parameters<
  typeof SetAttributesPanel
>[0]["selectorOptionId"];

function makeRow(overrides: Partial<{
  level: string;
  value: string;
  features: Record<string, string>;
  metadata: Record<string, unknown>;
  platformData: Record<string, Record<string, string>>;
  /** NEO-277 */
  teamIds: string[];
  /** NEO-277 — present while a cascade is (believed to be) still running. */
  teamCascadeStartedAt: number;
  /** NEO-556 — the row's Team is No Team. */
  noTeamDefault: { setAt: number; setByUserId: string };
  /** NEO-426 — a sport row flagged "No teams in this sport". */
  teamlessSport: { setAt: number; setByUserId: string };
}> = {}) {
  return {
    _id: SELECTOR_OPTION_ID,
    level: "setName",
    value: "2024 Topps Chrome",
    features: {},
    ...overrides,
  };
}

function makeChain(sport = "Baseball") {
  return [
    { _id: "sport-id", value: sport, level: "sport" },
    { _id: "year-id", value: "2024", level: "year" },
    { _id: "mfr-id", value: "Topps", level: "manufacturer" },
    { _id: "set-id", value: "2024 Topps Chrome", level: "setName" },
  ];
}

function renderPanel(
  onDeleted?: (level: string) => void,
  onMoved?: (brandId: string) => void,
) {
  return render(
    <SetAttributesPanel
      selectorOptionId={SELECTOR_OPTION_ID}
      defaultCollapsed={false}
      onDeleted={onDeleted as never}
      onMoved={onMoved as never}
    />,
  );
}

/**
 * NEO-412 — the panel's failure `alert` is always mounted (empty when idle),
 * so a test after another control's alert reads the alerts that say something.
 */
function alertTexts(): string[] {
  return screen
    .getAllByRole("alert")
    .map((a) => a.textContent ?? "")
    .filter((t) => t.length > 0);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("SetAttributesPanel — write-once feature snapshot reads (NEO-71-74)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionFeature.mockResolvedValue(undefined);
    mockDeleteSelectorOption.mockResolvedValue({ deleted: true });
    currentHoldings = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a row's own features[key] directly, with no 'Inherited' text anywhere", () => {
    currentRow = makeRow({
      level: "setName",
      features: { era: "Modern (1980-Now)", manufacturer: "Topps" },
    });
    currentChain = makeChain("Baseball");

    renderPanel();

    const eraSelect = screen.getByLabelText("Value for Era") as HTMLSelectElement;
    expect(eraSelect.value).toBe("Modern (1980-Now)");

    // The deleted inheritance-hint UI must never appear.
    expect(screen.queryByText(/Inherited/i)).toBeNull();
  });

  it("does NOT render Card Type or Variation rows at sport/year/manufacturer/setName levels", () => {
    for (const level of ["sport", "year", "manufacturer", "setName"]) {
      currentRow = makeRow({ level, value: `node-${level}`, features: {} });
      currentChain = makeChain("Baseball");

      const { unmount } = renderPanel();

      expect(screen.queryByLabelText("Set feature Card Type")).toBeNull();
      expect(screen.queryByLabelText("Set feature Variation")).toBeNull();

      unmount();
    }
  });

  it("does NOT render Card Type or Variation rows at variantType/insert/parallel levels either — both were removed entirely, not just hidden at other levels", () => {
    // Old behavior gated these two rows to variantType/insert/parallel via
    // `applicableAtLevels`. Both the field and the gating logic are gone now
    // (manufacturer/cardType/parallelName were removed from EXPECTED_FEATURES
    // entirely — see expectedFeatures.ts), so these rows must be absent here
    // too, even though a stray `cardType`/`parallelName` key is still present
    // in the row's `features` map (e.g. from data written before the
    // removal) — nothing reads those keys anymore.
    for (const level of ["variantType", "insert", "parallel"]) {
      currentRow = makeRow({
        level,
        value: `node-${level}`,
        features: { cardType: "Base", parallelName: "Gold" },
      });
      currentChain = makeChain("Baseball");

      const { unmount } = renderPanel();

      expect(screen.queryByLabelText("Set feature Card Type")).toBeNull();
      expect(screen.queryByLabelText("Set feature Variation")).toBeNull();
      expect(screen.queryByLabelText("Value for Card Type")).toBeNull();
      expect(screen.queryByLabelText("Value for Variation")).toBeNull();

      unmount();
    }
  });

  it("does not render Signed By at the set level — card-level only, a whole set signed by one person is vanishingly rare", () => {
    currentRow = makeRow({
      level: "setName",
      features: { signedBy: "Mike Trout" },
    });
    currentChain = makeChain("Baseball");

    renderPanel();

    expect(screen.queryByLabelText("Set feature Signed By")).toBeNull();
    expect(screen.queryByLabelText("Value for Signed By")).toBeNull();
  });

  it("NEO-569: never renders the retired free-text League feature row, whatever the sport or a stray legacy value", () => {
    for (const sport of ["Baseball", "Pokemon"]) {
      currentRow = makeRow({ level: "setName", features: { league: "MLB" } });
      currentChain = makeChain(sport);

      const { unmount } = renderPanel();

      expect(screen.queryByLabelText("Set feature League")).toBeNull();
      expect(screen.queryByLabelText("Value for League")).toBeNull();
      // Era has no applicableSports restriction — still shows for both.
      expect(screen.getByLabelText("Set feature Era")).toBeTruthy();

      unmount();
    }
  });

  it("calls setSelectorOptionFeature(selectorOptionId, key, value) and shows a 'Saved {label}' toast on edit, without any propagation language", async () => {
    currentRow = makeRow({
      level: "setName",
      features: { season: "" },
    });
    currentChain = makeChain("Baseball");

    renderPanel();

    // signedBy is card-level only (hiddenAtLevels: ["set"]) — a whole set
    // being signed by one person is vanishingly rare — so this generic
    // "edit a text feature at the set level" test uses "season" instead,
    // which is still a plain text feature applicable at every set level.
    const seasonInput = screen.getByLabelText(
      "Value for Season",
    ) as HTMLInputElement;

    await act(async () => {
      // Real focus() + synthetic focus (sets both document.activeElement and
      // the hook's internal focusedRef — see useReactiveField.test.tsx).
      seasonInput.focus();
      fireEvent.focus(seasonInput);
      seasonInput.value = "2020-21";
      fireEvent.input(seasonInput, { target: { value: "2020-21" } });
      seasonInput.blur();
      fireEvent.blur(seasonInput);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        key: "season",
        value: "2020-21",
      });
    });

    await waitFor(() => {
      expect(screen.getByText("Saved Season")).toBeTruthy();
    });

    // The old propagation-count toast copy must never appear.
    expect(screen.queryByText(/propagated/i)).toBeNull();
    expect(screen.queryByText(/updated \d+ cards/i)).toBeNull();
  });

  it("never shows a missing-count badge or amber warning, even with every field blank", () => {
    // None of these fields are required — a totally blank row (nothing set
    // at all) must render with no "N missing" badge and no amber/⚠
    // treatment on any row, collapsed or expanded.
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    const { unmount } = render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={true}
      />,
    );
    expect(screen.queryByText(/\d+ missing/i)).toBeNull();
    unmount();

    render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={false}
      />,
    );
    expect(screen.queryByText(/\d+ missing/i)).toBeNull();
    expect(screen.queryByLabelText("Missing required feature")).toBeNull();
    expect(screen.queryByText("⚠")).toBeNull();
  });

  // ---------------------------------------------------------------------
  // Toggle-pill row grouping (NEO-71-74 redesign): checkbox + toggleOptions
  // features render together in one shared row, above the 2-column grid of
  // remaining text/select fields.
  // ---------------------------------------------------------------------

  it("groups every checkbox/toggleOptions feature into the 'Set attribute toggles' row, excluding plain text/select fields", () => {
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();

    const toggleGroup = screen.getByRole("group", {
      name: "Set attribute toggles",
    });

    // Vintage/Reprint/Case Hit (checkboxes) + Autographed/Short Print pills
    // (toggleOptions) all live inside the shared toggle row.
    for (const label of [
      "Value for Vintage",
      "Value for Reprint",
      "Value for Case Hit",
      "Value for Autographed: On card",
      "Value for Autographed: Sticker",
      "Value for Short Print: SP",
      "Value for Short Print: SSP",
    ]) {
      expect(within(toggleGroup).getByLabelText(label)).toBeTruthy();
    }

    // A plain text field (no inputType override) must NOT be in the toggle
    // row — it stays in the 2-column grid below.
    expect(within(toggleGroup).queryByLabelText("Value for Season")).toBeNull();
    expect(screen.getByLabelText("Value for Season")).toBeTruthy();
  });

  it("Vintage renders as an interactive toggle pill (not static read-only text) and saves via setSelectorOptionFeature", async () => {
    currentRow = makeRow({ level: "setName", features: { vintage: "false" } });
    currentChain = makeChain("Baseball");

    renderPanel();

    const vintageToggle = screen.getByLabelText("Value for Vintage");
    // The old "derived" inputType rendered a bare read-only <span>; the new
    // checkbox inputType renders an actual <button> pill.
    expect(vintageToggle.tagName).toBe("BUTTON");
    expect(vintageToggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(vintageToggle);

    await waitFor(() => {
      expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        key: "vintage",
        value: "true",
      });
    });
  });

  it("Case Hit is a new checkbox toggle that saves via setSelectorOptionFeature", async () => {
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();

    const caseHitToggle = screen.getByLabelText("Value for Case Hit");
    expect(caseHitToggle.tagName).toBe("BUTTON");
    expect(caseHitToggle.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(caseHitToggle);

    await waitFor(() => {
      expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        key: "isCaseHit",
        value: "true",
      });
    });
  });
});

/**
 * NEO-219 part 3 — the one sanctioned delete.
 *
 * "Sets are fixed, never deleted" still holds; the single exception agreed
 * 2026-09-03 is a row with NOTHING below it. These tests pin the two halves
 * that make that exception safe to offer at all:
 *
 *   • the affordance never lies — it is inert, and says in words what is below
 *     the row, rather than greying out and leaving the operator to guess;
 *   • the client gate is only an affordance. The server re-checks, and when it
 *     refuses (the row stopped being empty while the dialog was open) the
 *     refusal is rendered INSIDE the dialog, where the question was asked,
 *     instead of the dialog closing as if it had worked.
 *
 * The trash is hidden — not disabled — for a protected row, which is exactly
 * the call the rename pencil already makes for a non-custom variantType: a
 * control that can only ever refuse is worse than no control.
 */
describe("SetAttributesPanel — delete affordance (NEO-219)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteSelectorOption.mockResolvedValue({ deleted: true });
    currentChain = makeChain("Baseball");
    currentHoldings = undefined;
  });

  it("checks on click, then is inert and names what is below the row", async () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    // Exactly the server's shape: `kind: "rows"` names the children's level
    // when they share one. The noun is the operator's only clue about what is
    // in the way, so it comes from the server rather than being guessed here.
    currentHoldings = {
      holds: [
        {
          kind: "rows",
          count: 3,
          level: "setName",
          examples: ["Chrome", "Update", "Heritage"],
        },
        { kind: "cards", count: 220, examples: ["#1 Trout"] },
      ],
      protected: false,
    };

    renderPanel();

    // NEO-400: nothing is read until the click. Before it the trash is a
    // plain, enabled control with no reason attached.
    const trash = screen.getByLabelText("Delete Topps");
    expect(trash.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByText(/below it/)).toBeNull();

    // The click runs the check; a row with something below it never opens
    // the dialog — it answers the question instead, as the described-by
    // target so a screen reader hears it too.
    fireEvent.click(trash);
    const reason = await screen.findByText(
      "Holds 3 sets and 220 cards — delete what is below it first",
    );
    expect(trash.getAttribute("aria-disabled")).toBe("true");
    expect(trash.getAttribute("aria-describedby")).toBe(reason.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockDeleteSelectorOption).not.toHaveBeenCalled();
  });

  it("says the neutral 'rows' when the children are mixed levels and the server names none", async () => {
    // A variantType holding both inserts and parallels: the server OMITS
    // `level` because no single noun is right. Inventing one from the parent's
    // level would name the wrong thing in exactly that case, so the sentence
    // stays neutral instead.
    currentRow = makeRow({
      level: "variantType",
      value: "Inserts",
    });
    currentHoldings = {
      holds: [{ kind: "rows", count: 3, examples: ["Gold", "Refractor"] }],
      protected: false,
    };

    renderPanel();
    fireEvent.click(screen.getByLabelText("Delete Inserts"));

    expect(
      await screen.findByText("Holds 3 rows — delete what is below it first"),
    ).toBeTruthy();
  });

  it("names an in-flight checklist review with its own remedy, not 'delete what is below it'", async () => {
    // A review is work in progress ON the row, not a thing below it, so the
    // instruction has to differ: telling an operator to delete their way out
    // of a review they are halfway through is the wrong answer.
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    currentHoldings = {
      holds: [{ kind: "review", count: 1, examples: ["#12 Trout"] }],
      protected: false,
    };

    const { unmount } = renderPanel();
    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));

    expect(
      await screen.findByText(
        "A checklist review is in progress here — finish or cancel it first",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Delete 2024 Topps Chrome").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.queryByText(/delete what is below it first/)).toBeNull();
    unmount();

    // Both remedies can be true at once, so both are stated — and the review
    // clause pluralises like every other count in this sentence.
    currentHoldings = {
      holds: [
        { kind: "rows", count: 2, level: "variantType", examples: ["Base"] },
        { kind: "review", count: 3, examples: [] },
      ],
      protected: false,
    };
    renderPanel();
    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
    expect(
      await screen.findByText(
        "Holds 2 variant types — delete what is below it first; 3 checklist reviews are in progress here — finish or cancel them first",
      ),
    ).toBeTruthy();
  });

  it("says it is checking while the one-shot read is in flight, and never opens the dialog early", async () => {
    currentRow = makeRow({ level: "setName" });
    let answer: (h: unknown) => void = () => {};
    currentHoldings = () =>
      new Promise((resolve) => {
        answer = resolve;
      });

    renderPanel();
    const trash = screen.getByLabelText("Delete 2024 Topps Chrome");
    fireEvent.click(trash);

    expect(await screen.findByText("Checking what is below it…")).toBeTruthy();
    expect(
      screen.getByText("Checking what is below it…").getAttribute("aria-live"),
    ).toBe("polite");
    expect(trash.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    // A second click while checking is a no-op: one read per question.
    fireEvent.click(trash);

    answer({ holds: [], protected: false });
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.queryByText("Checking what is below it…")).toBeNull();
  });

  it("a failed check is said, not mistaken for a refusal, and the next click tries again", async () => {
    currentRow = makeRow({ level: "setName" });
    let calls = 0;
    currentHoldings = async () => {
      calls += 1;
      // A plain Error is a transport or server failure whose message is not
      // for a person ("[CONVEX Q(...)] [Request ID: ...] Server Error"), so the
      // fallback is shown; only a ConvexError's own text would be.
      if (calls === 1) throw new Error("[CONVEX Q(x)] [Request ID: 1] Server Error");
      return { holds: [], protected: false };
    };

    renderPanel();
    const trash = screen.getByLabelText("Delete 2024 Topps Chrome");
    fireEvent.click(trash);
    await waitFor(() =>
      expect(alertTexts()).toEqual(["Couldn't check what is below it — try again."]),
    );
    expect(screen.queryByText(/Request ID/)).toBeNull();
    // A failed check is not a refusal: the control stays live, not dimmed.
    expect(trash.getAttribute("aria-disabled")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(trash);
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("re-checks on every click, so a row emptied meanwhile becomes deletable without leaving it", async () => {
    currentRow = makeRow({ level: "setName" });
    currentHoldings = {
      holds: [{ kind: "cards", count: 4, examples: [] }],
      protected: false,
    };

    renderPanel();
    const trash = screen.getByLabelText("Delete 2024 Topps Chrome");
    fireEvent.click(trash);
    expect(
      await screen.findByText("Holds 4 cards — delete what is below it first"),
    ).toBeTruthy();

    currentHoldings = { holds: [], protected: false };
    fireEvent.click(trash);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(trash.getAttribute("aria-disabled")).toBeNull();
  });

  it("does not subscribe to the holdings — nothing is read until the trash is clicked (NEO-400)", () => {
    // The live subscription re-read every row and card below the selection
    // on every write to the set and stalled every save in the tab behind it.
    currentRow = makeRow({ level: "setName" });
    let reads = 0;
    currentHoldings = async () => {
      reads += 1;
      return { holds: [], protected: false };
    };
    renderPanel();
    expect(screen.getByLabelText("Delete 2024 Topps Chrome")).toBeTruthy();
    expect(reads).toBe(0);
  });

  it("offers BOTH controls on an empty variantType — the custom gate is gone (NEO-239)", () => {
    // This half of the old assertion said a variantType that was not `isCustom`
    // hid both the pencil and the trash, via `canRenameSelectorRow`. NEO-239
    // deleted that predicate with the custom concept: a row either carries
    // marketplace ids or it does not, and both behave the same. Nothing became
    // deletable that the server would have refused — the gate moved from a
    // client-side flag to the row's real state, which is what `holdings`
    // answers, plus the server's own emptiness and protection checks.
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentHoldings = { holds: [], protected: false };
    renderPanel();
    expect(screen.getByLabelText("Delete Base")).toBeTruthy();
    expect(screen.getByLabelText("Rename Base")).toBeTruthy();
  });

  it("confirms, deletes, and hands the level back to its owner", async () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    currentHoldings = { holds: [], protected: false };
    const onDeleted = vi.fn();

    renderPanel(onDeleted);

    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText('Delete Set "2024 Topps Chrome"?'),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("Nothing is below it. This cannot be undone."),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, delete" }));

    await waitFor(() => {
      expect(mockDeleteSelectorOption).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
      });
    });
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("setName"));
  });

  it("renders the server's holds message inside the dialog when the row stopped being empty", async () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    currentHoldings = { holds: [], protected: false };
    mockDeleteSelectorOption.mockRejectedValue({
      data: {
        code: "SELECTOR_ROW_NOT_EMPTY",
        holds: [{ kind: "cards", count: 4, examples: ["#1", "#2"] }],
      },
    });
    const onDeleted = vi.fn();

    renderPanel(onDeleted);

    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, delete" }));

    await waitFor(() => {
      expect(alertTexts()).toEqual([
        "Holds 4 cards — delete what is below it first",
      ]);
    });
    // The dialog stays open — the answer belongs where the question was asked.
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("warns that a marketplace-linked row may come back, and only then", async () => {
    // No ids attached: nothing will re-create it, so no sentence.
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    currentHoldings = { holds: [], protected: false };
    const { unmount } = renderPanel();
    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
    expect((await screen.findByRole("dialog")).textContent).not.toContain(
      "the next sync may add it back",
    );
    unmount();

    // A BSC slug is attached: the next Sync Sets will re-insert this row, and
    // an operator who is not told that reads the reappearance as a bug.
    currentRow = makeRow({
      level: "setName",
      value: "2024 Topps Chrome",
      platformData: { bsc: { b0: "2024-topps-chrome" } },
    });
    renderPanel();
    fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "It is linked to BSC; the next sync may add it back.",
    );
  });
});

/**
 * NEO-217 — a set attribute can be UN-set.
 *
 * `handleSaveFeature` used to `return` on an empty value, and
 * `SelectValueControl`'s blank option was `disabled`. Between them, anything
 * ever written at this level was permanent: a League typed against the wrong
 * row, or a Season that turned out to belong to the parallel rather than the
 * set, could be corrected to a different wrong value but never to nothing.
 * Blank is a complete answer for every field in this panel — the panel's own
 * header comment says so — which made this a hole rather than a safeguard.
 *
 * The wire spelling is `value: ""`, and the server removes the key rather than
 * storing an empty string, so "attribute gone" has exactly one representation.
 */
describe("SetAttributesPanel — clearing an attribute (NEO-217)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionFeature.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("emptying a text row saves \"\" and says Cleared, not Saved", async () => {
    currentRow = makeRow({ level: "setName", features: { season: "2020-21" } });
    currentChain = makeChain("Baseball");

    renderPanel();

    const seasonInput = screen.getByLabelText(
      "Value for Season",
    ) as HTMLInputElement;

    await act(async () => {
      // Real focus() + synthetic focus (sets both document.activeElement and
      // the hook's internal focusedRef — see useReactiveField.test.tsx).
      seasonInput.focus();
      fireEvent.focus(seasonInput);
      fireEvent.change(seasonInput, { target: { value: "" } });
      seasonInput.blur();
      fireEvent.blur(seasonInput);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        key: "season",
        value: "",
      });
    });

    // A distinct string on purpose: "Saved Season" would claim a value was
    // stored. "Saved {label}" itself is unchanged — Maestro asserts it.
    await waitFor(() => {
      expect(screen.getByText("Cleared Season")).toBeTruthy();
    });
    expect(screen.queryByText("Saved Season")).toBeNull();
  });

  it("does not write when clearing a row that was already blank", async () => {
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();

    const seasonInput = screen.getByLabelText(
      "Value for Season",
    ) as HTMLInputElement;

    await act(async () => {
      seasonInput.focus();
      fireEvent.focus(seasonInput);
      seasonInput.blur();
      fireEvent.blur(seasonInput);
    });

    expect(mockSetSelectorOptionFeature).not.toHaveBeenCalled();
  });

  it("a select (Era) offers an ENABLED blank option that clears the value", async () => {
    // NEO-569: this used League, the first select here, until League became
    // its own row; Era is the same control.
    currentRow = makeRow({ level: "setName", features: { era: "Modern (1980-Now)" } });
    currentChain = makeChain("Baseball");

    renderPanel();

    const eraSelect = screen.getByLabelText(
      "Value for Era",
    ) as HTMLSelectElement;
    const blank = Array.from(eraSelect.options).find((o) => o.value === "")!;
    // It was `disabled`, i.e. a placeholder — which is why a select could be
    // set but never un-set.
    expect(blank.disabled).toBe(false);
    // a11y (audit fix, NEO-216/217): the option's visible text IS its
    // accessible name (a11y-1 in FeatureValueControl.tsx) — "No value" says
    // what picking it does; a bare "—" announced as "hyphen" or nothing.
    expect(blank.textContent).toBe("No value");

    await act(async () => {
      fireEvent.change(eraSelect, { target: { value: "" } });
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        key: "era",
        value: "",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Cleared Era")).toBeTruthy();
    });
  });

  it("re-picking the blank option on an already-blank select writes nothing", async () => {
    // The `next === selected` guard stays: a select that fires a mutation for
    // a no-op pick would write on every stray change event.
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();

    const eraSelect = screen.getByLabelText(
      "Value for Era",
    ) as HTMLSelectElement;
    expect(eraSelect.value).toBe("");

    await act(async () => {
      fireEvent.change(eraSelect, { target: { value: "" } });
    });

    expect(mockSetSelectorOptionFeature).not.toHaveBeenCalled();
  });
});

/**
 * A failure toast must never carry a raw `.message`.
 *
 * Production redacts a plain `throw new Error("…")` in a Convex function to
 * "Server Error", and even a message that survives reaches the client wrapped
 * in "[CONVEX M(selectorOptions:setSelectorOptionFeature)] [Request ID: …]".
 * So the old `Failed: ${e.message}` toast showed an operator either nothing
 * useful or an internal request id. Only a ConvexError's `data` is text the
 * backend deliberately chose for a person — which is the rule
 * `lib/errors/user-facing-message` exists to hold in one place.
 */
describe("SetAttributesPanel — failure toasts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function editSeason(value: string) {
    const seasonInput = screen.getByLabelText(
      "Value for Season",
    ) as HTMLInputElement;
    await act(async () => {
      seasonInput.focus();
      fireEvent.focus(seasonInput);
      fireEvent.change(seasonInput, { target: { value } });
      seasonInput.blur();
      fireEvent.blur(seasonInput);
    });
  }

  it("does not put a plain Error's text in the toast", async () => {
    mockSetSelectorOptionFeature.mockRejectedValue(
      new Error("[CONVEX M(selectorOptions:setSelectorOptionFeature)] boom"),
    );
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();
    await editSeason("2020-21");

    await waitFor(() => {
      expect(screen.getByText("Failed: Could not save Season")).toBeTruthy();
    });
    expect(screen.queryByText(/boom/)).toBeNull();
    expect(screen.queryByText(/CONVEX M\(/)).toBeNull();
  });

  it("shows a ConvexError's data verbatim — that text was chosen for a person", async () => {
    mockSetSelectorOptionFeature.mockRejectedValue(
      new ConvexError("Season must look like 2020-21."),
    );
    currentRow = makeRow({ level: "setName", features: {} });
    currentChain = makeChain("Baseball");

    renderPanel();
    await editSeason("nonsense");

    await waitFor(() => {
      expect(
        screen.getByText("Failed: Season must look like 2020-21."),
      ).toBeTruthy();
    });
  });
});

/**
 * NEO-239 / NEO-334 — the base variant type.
 *
 * A variant type's TITLE is its kind (Jason, 2026-10-10): the type titled
 * "Base" (or "Bases") IS the set's Base. There is no "Mark as base set"
 * control and no mutation behind one; a type becomes the Base by being
 * renamed "Base" with the pencil, and the server refuses that while rows sit
 * beneath it. What the panel keeps for the Base is a static tag beside the
 * title and the delete confirm's sentence.
 */
describe("SetAttributesPanel — the base variant type (NEO-239, NEO-334)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteSelectorOption.mockResolvedValue({ deleted: true });
    currentHoldings = { holds: [], protected: false };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const baseRow = (value = "Base") =>
    makeRow({ level: "variantType", value });

  it.each(["Base", "Bases", "BASE"])(
    "shows a static 'Base set' tag on a variant type titled %j, and no role action at all",
    (title) => {
      currentRow = baseRow(title);
      currentChain = makeChain("Baseball");

      renderPanel();

      const tag = screen.getByText("Base set");
      expect(tag).toBeTruthy();
      // A fact about the row, not a control.
      expect(tag.closest("button")).toBeNull();
      expect(tag.getAttribute("title")).toBe(
        "Titled Base, so this type holds the set's base checklist.",
      );
      // The explanation is in the DOM, not only the hover-only title, and the
      // tag stays out of the tab order.
      expect(tag.textContent).toBe(
        "Base set, titled Base, so this type holds the set's base checklist",
      );
      expect(tag.querySelector(".sr-only")?.textContent).toBe(
        ", titled Base, so this type holds the set's base checklist",
      );
      expect(tag.hasAttribute("tabindex")).toBe(false);
      expect(screen.queryByLabelText(/as the base set/)).toBeNull();
      expect(screen.queryByText("Mark as base set")).toBeNull();
      expect(screen.queryByText(/Clear base set/)).toBeNull();
      // Exactly ONE delete on the row: the ordinary one.
      expect(screen.getAllByLabelText(`Delete ${title}`)).toHaveLength(1);
    },
  );

  it.each(["Insert", "Base Set", "Promo", "Gold"])(
    "shows no 'Base set' tag and offers no way to mark %j as the base",
    (title) => {
      currentRow = makeRow({ level: "variantType", value: title });
      currentChain = makeChain("Baseball");

      renderPanel();

      expect(screen.queryByText("Base set")).toBeNull();
      expect(screen.queryByLabelText(`Mark ${title} as the base set`)).toBeNull();
      expect(screen.queryByText("Mark as base set")).toBeNull();
      // The way to make it the Base is the pencil.
      expect(screen.getByLabelText(`Rename ${title}`)).toBeTruthy();
    },
  );

  it("does not show the tag at any other level, even for a row titled Base", () => {
    for (const level of ["sport", "year", "manufacturer", "setName", "insert", "parallel"]) {
      currentRow = makeRow({ level, value: "Base" });
      currentChain = makeChain("Baseball");
      const { unmount } = renderPanel();
      expect(screen.queryByText("Base set"), level).toBeNull();
      unmount();
    }
  });

  it("the tag follows a rename: retitling the Base takes it away, titling a type Base gives it", () => {
    currentRow = makeRow({ level: "variantType", value: "Promo" });
    currentChain = makeChain("Baseball");
    const { rerender } = renderPanel();
    expect(screen.queryByText("Base set")).toBeNull();

    currentRow = baseRow();
    rerender(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={false}
      />,
    );
    expect(screen.getByText("Base set")).toBeTruthy();

    currentRow = makeRow({ level: "variantType", value: "Promo" });
    rerender(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={false}
      />,
    );
    expect(screen.queryByText("Base set")).toBeNull();
  });

  it("hides the tag while the panel is COLLAPSED (NEO-569) and brings it back on Edit attributes", () => {
    currentRow = baseRow();
    currentChain = makeChain("Baseball");

    render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed
      />,
    );

    // A Base variant type is not the set level, so `defaultCollapsed` holds.
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    expect(screen.queryByText("Base set")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
    expect(screen.getByText("Base set")).toBeTruthy();
  });

  it("deleting an EMPTY base confirms what it means for the set, Cancel first", async () => {
    currentRow = baseRow();
    currentChain = makeChain("Baseball");
    const onDeleted = vi.fn();

    renderPanel(onDeleted);

    fireEvent.click(screen.getByLabelText("Delete Base"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText('Delete base set "Base"?')).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Nothing is below it. This cannot be undone. The set will have no base set until you rename a type to Base.",
      ),
    ).toBeTruthy();
    // The ConfirmDialog house contract: the reflexive Enter is the safe one.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("button", { name: "Cancel" }),
      ),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, delete" }));

    await waitFor(() => {
      expect(mockDeleteSelectorOption).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
      });
    });
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("variantType"));
  });

  it("a linked base says the next sync may bring it back", async () => {
    currentRow = makeRow({
      level: "variantType",
      value: "Base",
      platformData: { sportlots: { s0: "884412" } },
    });
    currentChain = makeChain("Baseball");

    renderPanel();
    fireEvent.click(screen.getByLabelText("Delete Base"));

    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Nothing is below it. This cannot be undone. The set will have no base set until you rename a type to Base. It is linked to SportLots; the next sync may add it back.",
      ),
    ).toBeTruthy();
  });

  it("a base holding cards is REFUSED, with the house reason, and no dialog opens", async () => {
    currentRow = baseRow();
    currentChain = makeChain("Baseball");
    currentHoldings = {
      holds: [{ kind: "cards", count: 120, examples: ["#1 Judge"] }],
      protected: false,
    };

    renderPanel();

    const trash = screen.getByLabelText("Delete Base");
    fireEvent.click(trash);

    expect(
      await screen.findByText("Holds 120 cards — delete what is below it first"),
    ).toBeTruthy();
    expect(trash.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockDeleteSelectorOption).not.toHaveBeenCalled();
  });

  it("an ordinary variant type keeps the ordinary delete confirm, with no base sentence", async () => {
    currentRow = makeRow({ level: "variantType", value: "Inserts" });
    currentChain = makeChain("Baseball");

    renderPanel();
    fireEvent.click(screen.getByLabelText("Delete Inserts"));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText('Delete Variant Type "Inserts"?')).toBeTruthy();
    expect(
      within(dialog).getByText("Nothing is below it. This cannot be undone."),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/rename a type to Base/)).toBeNull();
  });
});

/**
 * NEO-710 — the "Print run" feature row (`features.defaultPrintRun`, the
 * default for new cards) shows only where cards hang, like the Card prefix.
 * Release Date and Total Cards stay in the panel at every level.
 */
describe("SetAttributesPanel — Print run row (NEO-710)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const printRun = () => screen.queryByLabelText("Set feature Print run");

  it.each(["insert", "parallel"])("renders at level %s", (level) => {
    currentRow = makeRow({ level, value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(printRun()).toBeTruthy();
    expect(screen.getByLabelText("Value for Print run")).toBeTruthy();
  });

  it("renders at the Base variant type", () => {
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(printRun()).toBeTruthy();
  });

  it("is absent at a variant type that is not the Base", () => {
    for (const value of ["Insert", "Gold"]) {
      currentRow = makeRow({ level: "variantType", value });
      currentChain = makeChain("Baseball");
      const { unmount } = renderPanel();
      expect(printRun(), value).toBeNull();
      unmount();
    }
  });

  it.each(["sport", "year", "manufacturer", "setName"])("is absent at level %s", (level) => {
    currentRow = makeRow({ level, value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(printRun()).toBeNull();
  });

  it("keeps Release Date and Total Cards at a set", () => {
    currentRow = makeRow({ level: "setName", value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getByLabelText("Set feature Release Date")).toBeTruthy();
    expect(screen.getByLabelText("Set feature Total Cards")).toBeTruthy();
  });
});

/**
 * NEO-291 — the Card prefix row, now that the Metadata box is gone.
 *
 * `showsCardPrefix` gates it to the levels cards actually hang from: an
 * insert, a parallel, or the base variant type (cards hang directly off
 * Base; any other variant type's cards hang from ITS inserts). Every other
 * level is a container, and a prefix there would apply to every checklist
 * beneath it, which no set does.
 */
describe("SetAttributesPanel — Card prefix row (NEO-291)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionCardNumberPrefix.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const prefixField = () =>
    screen.getByLabelText("Value for Card prefix") as HTMLInputElement;

  it.each(["insert", "parallel"])(
    "renders at level %s",
    (level) => {
      currentRow = makeRow({ level, value: "Refractor" });
      currentChain = makeChain("Baseball");
      renderPanel();
      expect(screen.getByLabelText("Set feature Card prefix")).toBeTruthy();
    },
  );

  it("renders at variantType when the row is the base set (titled Base)", () => {
    currentRow = makeRow({
      level: "variantType",
      value: "Base",
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getByLabelText("Set feature Card prefix")).toBeTruthy();
  });

  it("is absent at a variantType row that is NOT the base set", () => {
    currentRow = makeRow({
      level: "variantType",
      value: "Insert",
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Set feature Card prefix")).toBeNull();
  });

  it("is absent at a variantType under another title: the title decides", () => {
    currentRow = makeRow({
      level: "variantType",
      value: "Gold",
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Set feature Card prefix")).toBeNull();
  });

  it.each(["sport", "year", "manufacturer", "setName"])(
    "is absent at level %s",
    (level) => {
      currentRow = makeRow({ level, value: "Topps" });
      currentChain = makeChain("Baseball");
      renderPanel();
      expect(screen.queryByLabelText("Set feature Card prefix")).toBeNull();
    },
  );

  it("is the first cell of the attributes grid", () => {
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    const { container } = renderPanel();
    const grid = container.querySelector(".grid.grid-cols-1");
    expect(grid).toBeTruthy();
    expect(
      grid!.firstElementChild?.getAttribute("aria-label"),
    ).toBe("Set feature Card prefix");
  });

  it("saving a new value shows \"Saved Card prefix\"", async () => {
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();

    const input = prefixField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "DK-" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionCardNumberPrefix).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        cardNumberPrefix: "DK-",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Saved Card prefix")).toBeTruthy();
    });
  });

  it("clearing the value shows \"Cleared Card prefix\"", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Refractor",
      metadata: { cardNumberPrefix: "DK-" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();

    const input = prefixField();
    expect(input.value).toBe("DK-");
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionCardNumberPrefix).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        cardNumberPrefix: "",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Cleared Card prefix")).toBeTruthy();
    });
  });

  it("an unchanged value is a silent no-op — no mutation, no toast", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Refractor",
      metadata: { cardNumberPrefix: "DK-" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();

    const input = prefixField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      input.blur();
      fireEvent.blur(input);
    });

    expect(mockSetSelectorOptionCardNumberPrefix).not.toHaveBeenCalled();
    expect(screen.queryByText("Saved Card prefix")).toBeNull();
    expect(screen.queryByText("Cleared Card prefix")).toBeNull();
  });

  it("shows the ConvexError's data verbatim on failure, via userFacingMessage", async () => {
    mockSetSelectorOptionCardNumberPrefix.mockRejectedValueOnce(
      new ConvexError("A card prefix is at most 32 characters."),
    );
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();

    const input = prefixField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "WAY-TOO-LONG" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(
        screen.getByText("Failed: A card prefix is at most 32 characters."),
      ).toBeTruthy();
    });
  });
});

/**
 * NEO-816 — "Display Name": on an insert or a parallel only, saved through its
 * own mutation, blank until typed by hand (no placeholder, never pre-filled).
 */
describe("SetAttributesPanel — Display Name row (NEO-816)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionDisplayName.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const field = () => screen.getByLabelText("Value for Display Name") as HTMLInputElement;

  it.each(["insert", "parallel"])("renders at level %s, empty and with no placeholder", (level) => {
    currentRow = makeRow({ level, value: "Anime Kanji" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getByLabelText("Set feature Display Name")).toBeTruthy();
    expect(field().value).toBe("");
    expect(field().getAttribute("placeholder") ?? "").toBe("");
  });

  it.each(["sport", "year", "manufacturer", "setName"])("is absent at level %s", (level) => {
    currentRow = makeRow({ level, value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Set feature Display Name")).toBeNull();
  });

  it("is absent on the base and the other variant-type rows", () => {
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentChain = makeChain("Baseball");
    const { unmount } = renderPanel();
    expect(screen.queryByLabelText("Set feature Display Name")).toBeNull();
    unmount();
    currentRow = makeRow({ level: "variantType", value: "Insert" });
    renderPanel();
    expect(screen.queryByLabelText("Set feature Display Name")).toBeNull();
  });

  it("saves through its own mutation with the server's arg names", async () => {
    currentRow = makeRow({ level: "parallel", value: "Anime Kanji" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "Kanji" } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(mockSetSelectorOptionDisplayName).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        displayName: "Kanji",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Saved Display Name")).toBeTruthy();
    });
    expect(mockSetSelectorOptionListingShortName).not.toHaveBeenCalled();
  });

  it("shows a stored Display Name, and clearing sends \"\" and says Cleared", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Anime",
      metadata: { displayName: "Anime Art" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    expect(input.value).toBe("Anime Art");
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "" } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(mockSetSelectorOptionDisplayName).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        displayName: "",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Cleared Display Name")).toBeTruthy();
    });
  });

  it("does not write when the value is unchanged", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Anime",
      metadata: { displayName: "Anime Art" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: " Anime Art " } });
      input.blur();
      fireEvent.blur(input);
    });
    expect(mockSetSelectorOptionDisplayName).not.toHaveBeenCalled();
  });

  it("a refusal shows the server's sentence", async () => {
    mockSetSelectorOptionDisplayName.mockRejectedValueOnce(
      new ConvexError("Display Name is at most 80 characters."),
    );
    currentRow = makeRow({ level: "insert", value: "Anime" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "x".repeat(81) } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(screen.getByText("Failed: Display Name is at most 80 characters.")).toBeTruthy();
    });
  });
});

/**
 * NEO-335 / NEO-535 — "Set name in titles": at the set and at the levels
 * cards hang from, saved through its own mutation; an empty row shows, as its
 * placeholder, the description its cards get.
 */
describe("SetAttributesPanel — Set name in titles row (NEO-335)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionListingShortName.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const field = () =>
    screen.getByLabelText("Value for Set name in titles") as HTMLInputElement;

  it.each(["setName", "insert", "parallel"])("renders at level %s", (level) => {
    currentRow = makeRow({ level, value: "Hologram" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getByLabelText("Set feature Set name in titles")).toBeTruthy();
  });

  it("renders at the base variant type, not at another variant type", () => {
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentChain = makeChain("Baseball");
    const { unmount } = renderPanel();
    expect(screen.getByLabelText("Set feature Set name in titles")).toBeTruthy();
    unmount();
    currentRow = makeRow({ level: "variantType", value: "Insert" });
    renderPanel();
    expect(screen.queryByLabelText("Set feature Set name in titles")).toBeNull();
  });

  it.each(["sport", "year", "manufacturer"])("is absent at level %s", (level) => {
    currentRow = makeRow({ level, value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Set feature Set name in titles")).toBeNull();
  });

  it("is described by its hint", () => {
    currentRow = makeRow({ level: "setName", value: "Collector's Choice" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const id = field().getAttribute("aria-describedby");
    expect(document.getElementById(id ?? "")?.textContent).toBe(
      "How titles name this set: year, brand, set, insert, parallel. Only steps in when a title runs long or drops a first name. New cards only.",
    );
  });

  it("saves through its own mutation with the server's arg names", async () => {
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "Upper Deck Hologram" } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(mockSetSelectorOptionListingShortName).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        listingShortName: "Upper Deck Hologram",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Saved Set name in titles")).toBeTruthy();
    });
  });

  it("clearing sends \"\" and says Cleared", async () => {
    currentRow = makeRow({
      level: "setName",
      value: "Collector's Choice",
      metadata: { listingShortName: "UD CC" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    expect(input.value).toBe("UD CC");
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "" } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(mockSetSelectorOptionListingShortName).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        listingShortName: "",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Cleared Set name in titles")).toBeTruthy();
    });
  });

  it("a refusal shows the server's sentence", async () => {
    mockSetSelectorOptionListingShortName.mockRejectedValueOnce(
      new ConvexError("A short name is at most 60 characters."),
    );
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const input = field();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "x".repeat(61) } });
      input.blur();
      fireEvent.blur(input);
    });
    await waitFor(() => {
      expect(screen.getByText("Failed: A short name is at most 60 characters.")).toBeTruthy();
    });
  });

  it("an empty insert row shows the set's short name it inherits, with its own name, as the placeholder", () => {
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = [
      ...makeChain("Baseball").map((c) =>
        c.level === "setName" ? { ...c, metadata: { listingShortName: "UD Collector's" } } : c,
      ),
      { _id: SELECTOR_OPTION_ID, value: "Hologram", level: "insert" },
    ];
    renderPanel();
    // NEO-609: a level the box does not cover is the card's own whether or not
    // a variant type names its kind, so its name is added here too.
    expect(field().placeholder).toBe("UD Collector's Hologram");
  });

  it("NEO-535: an inherited value sitting above an insert gets the insert's name added", () => {
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = [
      ...makeChain("Baseball").map((c) =>
        c.level === "setName" ? { ...c, metadata: { listingShortName: "UD Collector's" } } : c,
      ),
      { _id: "vt-id", value: "Insert", level: "variantType" },
      { _id: SELECTOR_OPTION_ID, value: "Hologram", level: "insert" },
    ];
    renderPanel();
    expect(field().placeholder).toBe("UD Collector's Hologram");
  });

  it("NEO-535: with nothing stored up the chain, the placeholder is the builder's own description", () => {
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = [
      { _id: "sport-id", value: "Baseball", level: "sport" },
      { _id: "year-id", value: "1995", level: "year" },
      { _id: "mfr-id", value: "Upper Deck", level: "manufacturer" },
      { _id: "set-id", value: "Collector's Choice", level: "setName" },
      { _id: "vt-id", value: "Insert", level: "variantType" },
      { _id: SELECTOR_OPTION_ID, value: "Hologram", level: "insert" },
    ];
    renderPanel();
    expect(field().placeholder).toBe("1995 Upper Deck Collector's Choice Hologram");
  });

  it("NEO-535: a parallel row's placeholder names the parallel, whatever its snapshot inherited", () => {
    // The whole description (Jason): year, maker, set, insert AND parallel.
    // The snapshot's inherited name is never the parallel's (the build names
    // each copy by the row itself), so it must not hide the row's own name.
    for (const inherited of ["Base", "Anime"]) {
      currentRow = makeRow({
        level: "parallel",
        value: "Anime Red Refractors",
        features: { parallelName: inherited },
      });
      currentChain = [
        { _id: "sport-id", value: "Baseball", level: "sport" },
        { _id: "year-id", value: "2026", level: "year" },
        { _id: "mfr-id", value: "Bowman", level: "manufacturer" },
        { _id: "set-id", value: "Bowman", level: "setName" },
        { _id: "vt-id", value: "Inserts", level: "variantType" },
        { _id: "insert-id", value: "Anime", level: "insert" },
        { _id: SELECTOR_OPTION_ID, value: "Anime Red Refractors", level: "parallel" },
      ];
      const { unmount } = renderPanel();
      expect(field().placeholder).toBe("2026 Bowman Anime Red Refractors");
      unmount();
    }
  });

  it("NEO-535: a row's own value is never its placeholder", () => {
    currentRow = makeRow({
      level: "setName",
      value: "Collector's Choice",
      metadata: { listingShortName: "UD CC" },
    });
    currentChain = [
      { _id: "sport-id", value: "Baseball", level: "sport" },
      { _id: "year-id", value: "1995", level: "year" },
      { _id: "mfr-id", value: "Upper Deck", level: "manufacturer" },
      {
        _id: SELECTOR_OPTION_ID,
        value: "Collector's Choice",
        level: "setName",
        metadata: { listingShortName: "UD CC" },
      },
    ];
    renderPanel();
    expect(field().value).toBe("UD CC");
    expect(field().placeholder).toBe("1995 Upper Deck Collector's Choice");
  });
});

// ---------------------------------------------------------------------------
// NEO-345 — Autograph format row
// ---------------------------------------------------------------------------

describe("SetAttributesPanel — Autograph format row (NEO-345)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetAutographFormat.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const field = () =>
    screen.getByLabelText("Value for Autograph format") as HTMLSelectElement;

  it.each(["insert", "parallel"])("renders at level %s", (level) => {
    currentRow = makeRow({ level, value: "Hologram" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(field()).toBeTruthy();
  });

  it("renders at the base variant type, not at another variant type", () => {
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentChain = makeChain("Baseball");
    const { unmount } = renderPanel();
    expect(field()).toBeTruthy();
    unmount();
    currentRow = makeRow({ level: "variantType", value: "Insert" });
    renderPanel();
    expect(screen.queryByLabelText("Value for Autograph format")).toBeNull();
  });

  it.each(["sport", "year", "manufacturer", "setName"])("is absent at level %s", (level) => {
    currentRow = makeRow({ level, value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Value for Autograph format")).toBeNull();
  });

  it("offers exactly the two formats and a way to clear", () => {
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const options = [...field().options].map((o) => o.value);
    expect(options).toEqual(["", "On Card", "Sticker/Label"]);
  });

  it("says the same words as the wizard's tiles, while storing the stored values", () => {
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const labels = [...field().options].map((o) => o.textContent);
    expect(labels).toEqual(["No value", "On card", "Sticker"]);
  });

  it("is described by its hint", () => {
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const id = field().getAttribute("aria-describedby");
    expect(document.getElementById(id ?? "")?.textContent).toMatch(/autograph/i);
  });

  it("shows the leaf's stored format", () => {
    currentRow = makeRow({
      level: "insert",
      value: "Autographs",
      features: { autographFormat: "Sticker/Label" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(field().value).toBe("Sticker/Label");
  });

  it("saves through setAutographFormat, never the generic feature write", async () => {
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.change(field(), { target: { value: "On Card" } });
    });
    await waitFor(() => {
      expect(mockSetAutographFormat).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        value: "On Card",
      });
    });
    expect(mockSetSelectorOptionFeature).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText("Saved Autograph format")).toBeTruthy();
    });
  });

  it("clearing sends \"\" and says Cleared", async () => {
    currentRow = makeRow({
      level: "parallel",
      value: "Gold",
      features: { autographFormat: "On Card" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.change(field(), { target: { value: "" } });
    });
    await waitFor(() => {
      expect(mockSetAutographFormat).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        value: "",
      });
    });
    await waitFor(() => {
      expect(screen.getByText("Cleared Autograph format")).toBeTruthy();
    });
  });

  it("a refusal shows the server's sentence", async () => {
    mockSetAutographFormat.mockRejectedValueOnce(new ConvexError("Not a leaf with cards."));
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.change(field(), { target: { value: "Sticker/Label" } });
    });
    await waitFor(() => {
      expect(screen.getByText("Failed: Not a leaf with cards.")).toBeTruthy();
    });
  });

  it("is never also rendered by the generic features grid", () => {
    currentRow = makeRow({ level: "insert", value: "Autographs" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getAllByLabelText("Value for Autograph format")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// NEO-412 — "Saved" only once the write has landed
// ---------------------------------------------------------------------------

/**
 * The four rows that used to toast "Saved" BEFORE awaiting their mutation
 * (feature, Card prefix, Set name in titles, Autograph format) now say
 * "Saving {label}…" while it is in flight. CI caught the old order: a spec
 * waited for "Saved Set name in titles", pressed Regenerate, and the title
 * query read the row 40 ms before the write landed.
 */
describe("SetAttributesPanel — Saving until the write lands (NEO-412)", () => {
  /** A mutation held open until the test settles it. */
  function deferred() {
    let resolve!: (value: null) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<null>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  const shortNameField = () =>
    screen.getByLabelText("Value for Set name in titles") as HTMLInputElement;

  /** Type into the short-name field and blur, which commits it. */
  async function commitShortName(value: string) {
    const input = shortNameField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value } });
      input.blur();
      fireEvent.blur(input);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    currentRow = makeRow({ level: "insert", value: "Hologram" });
    currentChain = makeChain("Baseball");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("short name: says Saving, never Saved, while the write is in flight; Saved once it lands", async () => {
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    renderPanel();
    await commitShortName("UD Hologram");

    expect(mockSetSelectorOptionListingShortName).toHaveBeenCalledTimes(1);
    const toast = screen.getByRole("status");
    expect(toast.textContent).toBe("Saving Set name in titles…");
    expect(screen.queryByText("Saved Set name in titles")).toBeNull();

    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();
    expect(screen.queryByText("Saving Set name in titles…")).toBeNull();
  });

  it("short name: a clear says Saving, then Cleared once it lands", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Hologram",
      metadata: { listingShortName: "UD Holo" },
    });
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    renderPanel();
    await commitShortName("");

    expect(screen.getByText("Saving Set name in titles…")).toBeTruthy();
    expect(screen.queryByText("Cleared Set name in titles")).toBeNull();
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Cleared Set name in titles")).toBeTruthy();
  });

  it("short name: a refusal replaces Saving with Failed, and Saved is never shown", async () => {
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    renderPanel();
    await commitShortName("x".repeat(61));
    expect(screen.getByText("Saving Set name in titles…")).toBeTruthy();

    await act(async () => {
      write.reject(new ConvexError("A short name is at most 60 characters."));
    });
    expect(
      screen.getByText("Failed: A short name is at most 60 characters."),
    ).toBeTruthy();
    expect(screen.queryByText("Saved Set name in titles")).toBeNull();
    expect(screen.queryByText("Saving Set name in titles…")).toBeNull();
  });

  it("short name: an unchanged value raises no Saving toast and writes nothing", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Hologram",
      metadata: { listingShortName: "UD Holo" },
    });
    renderPanel();
    await commitShortName("UD Holo");
    expect(mockSetSelectorOptionListingShortName).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("an earlier toast's timer never clears a later Saving or Saved early", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // First save lands at once: "Saved", due to clear at 6 s.
    mockSetSelectorOptionListingShortName.mockResolvedValueOnce(null);
    renderPanel();
    await commitShortName("First");
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();

    // 4 s later a second save starts and is held open.
    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    await commitShortName("Second");
    expect(screen.getByText("Saving Set name in titles…")).toBeTruthy();

    // Past the first toast's 6 s, and long after: Saving is still up, since
    // that timer was cancelled and a pending save sets none of its own.
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("Saving Set name in titles…")).toBeTruthy();

    // The write lands: the new "Saved" gets its full 6 s.
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(5900);
    });
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a Failed toast is not wiped by the timer of the toast before it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockSetSelectorOptionListingShortName.mockResolvedValueOnce(null);
    renderPanel();
    await commitShortName("First");
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();

    mockSetSelectorOptionListingShortName.mockRejectedValueOnce(
      new ConvexError("A short name is at most 60 characters."),
    );
    await commitShortName("x".repeat(61));
    expect(
      screen.getByText("Failed: A short name is at most 60 characters."),
    ).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(
      screen.getByText("Failed: A short name is at most 60 characters."),
    ).toBeTruthy();
  });

  it("Autograph format: says Saving while the write is in flight, Saved once it lands", async () => {
    const write = deferred();
    mockSetAutographFormat.mockReturnValueOnce(write.promise);
    renderPanel();
    await act(async () => {
      fireEvent.change(
        screen.getByLabelText("Value for Autograph format"),
        { target: { value: "On Card" } },
      );
    });

    expect(mockSetAutographFormat).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Saving Autograph format…")).toBeTruthy();
    expect(screen.queryByText("Saved Autograph format")).toBeNull();
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Saved Autograph format")).toBeTruthy();
  });

  it("Card prefix: says Saving while the write is in flight, Failed on a refusal", async () => {
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    const write = deferred();
    mockSetSelectorOptionCardNumberPrefix.mockReturnValueOnce(write.promise);
    renderPanel();
    const input = screen.getByLabelText("Value for Card prefix") as HTMLInputElement;
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "DK-" } });
      input.blur();
      fireEvent.blur(input);
    });

    expect(screen.getByText("Saving Card prefix…")).toBeTruthy();
    expect(screen.queryByText("Saved Card prefix")).toBeNull();
    await act(async () => {
      write.reject(new ConvexError("A card prefix is at most 32 characters."));
    });
    expect(
      screen.getByText("Failed: A card prefix is at most 32 characters."),
    ).toBeTruthy();
    expect(screen.queryByText("Saved Card prefix")).toBeNull();
  });

  it("a feature row: says Saving while the write is in flight, Saved once it lands", async () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    const write = deferred();
    mockSetSelectorOptionFeature.mockReturnValueOnce(write.promise);
    renderPanel();
    const input = screen.getByLabelText("Value for Season") as HTMLInputElement;
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "2024-25" } });
      input.blur();
      fireEvent.blur(input);
    });

    expect(screen.getByText("Saving Season…")).toBeTruthy();
    expect(screen.queryByText("Saved Season")).toBeNull();
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Saved Season")).toBeTruthy();
  });

  /** Commit a value to the Season text row (a generic feature row). */
  async function commitSeason(value: string) {
    const input = screen.getByLabelText("Value for Season") as HTMLInputElement;
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value } });
      input.blur();
      fireEvent.blur(input);
    });
  }

  it("a feature row: a clear says Saving, then Cleared once it lands", async () => {
    currentRow = makeRow({ level: "setName", features: { season: "2020-21" } });
    const write = deferred();
    mockSetSelectorOptionFeature.mockReturnValueOnce(write.promise);
    renderPanel();
    await commitSeason("");

    expect(mockSetSelectorOptionFeature).toHaveBeenCalledWith({
      selectorOptionId: SELECTOR_OPTION_ID,
      key: "season",
      value: "",
    });
    expect(screen.getByText("Saving Season…")).toBeTruthy();
    expect(screen.queryByText("Cleared Season")).toBeNull();
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Cleared Season")).toBeTruthy();
  });

  it("a feature row: a refusal replaces Saving with Failed, and Saved is never shown", async () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    const write = deferred();
    mockSetSelectorOptionFeature.mockReturnValueOnce(write.promise);
    renderPanel();
    await commitSeason("2024");
    expect(screen.getByText("Saving Season…")).toBeTruthy();

    await act(async () => {
      write.reject(new ConvexError("Season must look like 2020-21."));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Failed: Season must look like 2020-21.",
    );
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.queryByText("Saved Season")).toBeNull();
  });

  it("Autograph format: a clear says Saving, then Cleared once it lands", async () => {
    currentRow = makeRow({
      level: "parallel",
      value: "Gold",
      features: { autographFormat: "On Card" },
    });
    const write = deferred();
    mockSetAutographFormat.mockReturnValueOnce(write.promise);
    renderPanel();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Value for Autograph format"), {
        target: { value: "" },
      });
    });

    expect(mockSetAutographFormat).toHaveBeenCalledWith({
      selectorOptionId: SELECTOR_OPTION_ID,
      value: "",
    });
    expect(screen.getByText("Saving Autograph format…")).toBeTruthy();
    expect(screen.queryByText("Cleared Autograph format")).toBeNull();
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByText("Cleared Autograph format")).toBeTruthy();
  });

  it("Autograph format: a refusal replaces Saving with Failed, and Saved is never shown", async () => {
    const write = deferred();
    mockSetAutographFormat.mockReturnValueOnce(write.promise);
    renderPanel();
    await act(async () => {
      fireEvent.change(screen.getByLabelText("Value for Autograph format"), {
        target: { value: "Sticker/Label" },
      });
    });
    expect(screen.getByText("Saving Autograph format…")).toBeTruthy();

    await act(async () => {
      write.reject(new ConvexError("Not a leaf with cards."));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Failed: Not a leaf with cards.",
    );
    expect(screen.queryByText("Saved Autograph format")).toBeNull();
    expect(screen.queryByText("Saving Autograph format…")).toBeNull();
  });

  it("both live regions are mounted and empty before anything is saved", () => {
    renderPanel();
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("Update Cards adds a polite span, not a second status landmark; the toast stays the one role=status", () => {
    currentRow = makeRow({ level: "insert", value: "Gold Foil", features: {} });
    currentChain = makeChain("Baseball");
    renderPanel();
    const button = screen.getByRole("button", { name: "Update Cards" });
    const span = button.parentElement?.parentElement?.querySelector<HTMLElement>('span[aria-live="polite"]');
    expect(span?.getAttribute("aria-atomic")).toBe("true");
    expect(span?.getAttribute("role")).toBeNull();
    expect(span?.textContent).toBe("");
    // getByRole throws on more than one match.
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
    expect(span).not.toBe(screen.getByRole("status"));
  });

  it("Saving and Saved change the text of the status region that was already there", async () => {
    renderPanel();
    const status = screen.getByRole("status");
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    await commitShortName("UD Hologram");
    // The same node, not a new one inserted with its text.
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Saving Set name in titles…");
    await act(async () => {
      write.resolve(null);
    });
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Saved Set name in titles");
    expect(screen.getByRole("alert").textContent).toBe("");
  });

  it("a failure is the alert, never the status; the next status clears it, and vice versa", async () => {
    renderPanel();
    mockSetSelectorOptionListingShortName.mockRejectedValueOnce(
      new ConvexError("A short name is at most 60 characters."),
    );
    await commitShortName("x".repeat(61));
    expect(screen.getByRole("alert").textContent).toBe(
      "Failed: A short name is at most 60 characters.",
    );
    expect(screen.getByRole("status").textContent).toBe("");

    // A new save: its Saving clears the failure.
    const write = deferred();
    mockSetSelectorOptionListingShortName.mockReturnValueOnce(write.promise);
    await commitShortName("UD Holo");
    expect(screen.getByRole("status").textContent).toBe(
      "Saving Set name in titles…",
    );
    expect(screen.getByRole("alert").textContent).toBe("");

    // It fails too: the failure clears the Saving.
    await act(async () => {
      write.reject(new ConvexError("A short name cannot hold control characters."));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Failed: A short name cannot hold control characters.",
    );
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("unmounting with a toast's dismissal pending cancels the timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockSetSelectorOptionListingShortName.mockResolvedValueOnce(null);
    const { unmount } = renderPanel();
    await commitShortName("UD Holo");
    expect(screen.getByText("Saved Set name in titles")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(1);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
    // Nothing left to fire, and nothing throws if time moves on.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
  });
});

// ---------------------------------------------------------------------------
// NEO-237 — Brand row (BrandPrefixRow) and the via-All-Brands toggle
// ---------------------------------------------------------------------------

describe("SetAttributesPanel — Brand row (NEO-237)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionSetNamePrefix.mockResolvedValue({ rehomed: 0 });
    mockSetManufacturerSlViaAllBrands.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const brandField = () =>
    screen.getByLabelText("Value for Brand") as HTMLInputElement;

  /** sport → year, both carrying a SportLots id — the toggle's happy path. */
  function makeSlResolvableChain() {
    return [
      { _id: "sport-id", value: "Baseball", level: "sport", platformData: { sportlots: { s0: "BB" } } },
      { _id: "year-id", value: "2024", level: "year", platformData: { sportlots: { s0: "2024" } } },
      { _id: "mfr-id", value: "Topps", level: "manufacturer" },
    ];
  }

  it("renders on a manufacturer row", () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.getByLabelText("Set feature Brand")).toBeTruthy();
    expect(screen.getByLabelText("Set feature SportLots link")).toBeTruthy();
  });

  it("is hidden on the flagged Unknown row — it has no Brand of its own", () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Unknown",
      metadata: { isBrandUnknown: true },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(screen.queryByLabelText("Set feature Brand")).toBeNull();
    expect(screen.queryByLabelText("Set feature SportLots link")).toBeNull();
  });

  it.each(["sport", "year", "setName", "variantType", "insert", "parallel"])(
    "is absent at level %s",
    (level) => {
      currentRow = makeRow({ level, value: "Whatever" });
      currentChain = makeChain("Baseball");
      renderPanel();
      expect(screen.queryByLabelText("Set feature Brand")).toBeNull();
    },
  );

  it("is the first cell of the attributes grid on a manufacturer row", () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    currentChain = makeChain("Baseball");
    const { container } = renderPanel();
    const grid = container.querySelector(".grid.grid-cols-1");
    expect(grid!.firstElementChild?.getAttribute("aria-label")).toBe(
      "Set feature Brand",
    );
  });

  it("saving a new value calls setSelectorOptionSetNamePrefix and shows the rehomed count", async () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    currentChain = makeChain("Baseball");
    mockSetSelectorOptionSetNamePrefix.mockResolvedValue({ rehomed: 3 });
    renderPanel();

    const input = brandField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "Topps" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionSetNamePrefix).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        setNamePrefix: "Topps",
      });
    });
    await waitFor(() => {
      expect(
        screen.getByText("Saved Brand · 3 sets moved out of Unknown"),
      ).toBeTruthy();
    });
  });

  it("saving a value that moves nothing shows the plain 'Saved Brand' toast", async () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    currentChain = makeChain("Baseball");
    mockSetSelectorOptionSetNamePrefix.mockResolvedValue({ rehomed: 0 });
    renderPanel();

    const input = brandField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "TCG" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(screen.getByText("Saved Brand")).toBeTruthy();
    });
  });

  it("clearing the value reads 'Cleared — this brand claims no sets by name now', not 'Cleared Brand'", async () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Topps",
      metadata: { setNamePrefix: "Topps" },
    });
    currentChain = makeChain("Baseball");
    renderPanel();

    const input = brandField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(mockSetSelectorOptionSetNamePrefix).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        setNamePrefix: "",
      });
    });
    await waitFor(() => {
      expect(
        screen.getByText("Cleared — this brand claims no sets by name now"),
      ).toBeTruthy();
    });
  });

  it("a PREFIX_TAKEN refusal names the brand that already holds it", async () => {
    currentRow = makeRow({ level: "manufacturer", value: "Choice Cards" });
    currentChain = makeChain("Baseball");
    mockSetSelectorOptionSetNamePrefix.mockRejectedValue(
      new ConvexError({ code: "PREFIX_TAKEN", existingId: "mfr-2", value: "Bowman" }),
    );
    renderPanel();

    const input = brandField();
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: "Choice" } });
      input.blur();
      fireEvent.blur(input);
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          "Failed: 'Choice' is already Bowman's Brand — two brands can't claim the same sets. Change it there first.",
        ),
      ).toBeTruthy();
    });
  });

  it("the SportLots toggle is disabled with a reason when the year has no SportLots link to go through", () => {
    currentRow = makeRow({ level: "manufacturer", value: "Topps" });
    currentChain = makeChain("Baseball"); // no sportlots ids anywhere in the chain
    renderPanel();

    const toggle = screen.getByRole("button", {
      name: /match its sets by name/i,
    });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByText("This year has no SportLots link to go through"),
    ).toBeTruthy();
  });

  it("the SportLots toggle is disabled when the row already holds a real SportLots brand of its own", () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Topps",
      platformData: { sportlots: { s0: "17" } },
    });
    currentChain = makeSlResolvableChain();
    renderPanel();

    const toggle = screen.getByRole("button", {
      name: /match its sets by name/i,
    });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByText("Linked to a SportLots brand of its own"),
    ).toBeTruthy();
  });

  it("toggling on, when reachable, calls setManufacturerSlViaAllBrands({ enabled: true })", async () => {
    currentRow = makeRow({ level: "manufacturer", value: "Bandai" });
    currentChain = makeSlResolvableChain();
    renderPanel();

    const toggle = screen.getByRole("button", {
      name: /match its sets by name/i,
    });
    expect(toggle.getAttribute("aria-disabled")).toBeNull();

    await act(async () => {
      fireEvent.click(toggle);
    });

    await waitFor(() => {
      expect(mockSetManufacturerSlViaAllBrands).toHaveBeenCalledWith({
        id: SELECTOR_OPTION_ID,
        enabled: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByText("Linked — SportLots sets match this brand by name now"),
      ).toBeTruthy();
    });
  });

  it("shows the toggle already ON when the row's SportLots slot is the all-brands sentinel", () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Bandai",
      platformData: { sportlots: { s0: "All Brands" } },
    });
    currentChain = makeSlResolvableChain();
    renderPanel();

    const toggle = screen.getByRole("button", {
      name: /match its sets by name/i,
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.getAttribute("aria-disabled")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// NEO-277 — Team as a set-level attribute
// ---------------------------------------------------------------------------

/**
 * NEO-619 — "Parallels name themselves": one switch on an insert-role row (an
 * insert under an Insert type) that has parallels beneath it, or has the
 * switch already on. The SportLots link toggle shares its cell
 * (`PressedToggleCell`) and must render exactly as before.
 */
describe("SetAttributesPanel — Parallels name themselves (NEO-619)", () => {
  const CELL = "Set feature Parallel titles";
  const PARALLELS = [{ _id: "par-1", level: "parallel", value: "Zorbo Special Gold" }];

  /** The chain of an insert under an Insert type, under a set. */
  const insertChain = (typeTitle = "Inserts") => [
    ...makeChain("Baseball"),
    { _id: "type-id", value: typeTitle, level: "variantType" },
  ];
  const SKIP = "Parallel titles skip \u201cZorbo Special Purple\u201d";
  const toggle = () => screen.getByRole("button", { name: SKIP });

  beforeEach(() => {
    vi.clearAllMocks();
    parallelRowsArgs.length = 0;
    currentParallelRows = PARALLELS;
    mockSetParallelsNameThemselves.mockResolvedValue(null);
  });

  afterEach(() => {
    currentParallelRows = [];
    vi.restoreAllMocks();
  });

  it("is shown on an insert under an Insert type that has a parallel, off", () => {
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    expect(screen.getByLabelText(CELL)).toBeTruthy();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  it("asks for the parallels beneath the insert, and only then", () => {
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    expect(parallelRowsArgs).toContainEqual({
      level: "parallel",
      parentId: SELECTOR_OPTION_ID,
    });
  });

  it("is pressed when the switch is on", () => {
    currentRow = makeRow({
      level: "insert",
      value: "Zorbo Special Purple",
      metadata: { parallelsNameThemselves: true },
    });
    currentChain = insertChain();
    renderPanel();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("is shown when the switch is on and no parallel is left, so it can be turned off", () => {
    currentParallelRows = [];
    currentRow = makeRow({
      level: "insert",
      value: "Zorbo Special Purple",
      metadata: { parallelsNameThemselves: true },
    });
    currentChain = insertChain();
    renderPanel();
    expect(screen.getByLabelText(CELL)).toBeTruthy();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("is hidden on an insert with no parallels and the switch off", () => {
    currentParallelRows = [];
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    expect(screen.queryByLabelText(CELL)).toBeNull();
  });

  it("is hidden while the parallels are still loading and the switch is off", () => {
    currentParallelRows = undefined;
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    expect(screen.queryByLabelText(CELL)).toBeNull();
  });

  it.each(["Parallels", "Parallel", "Promo"])(
    "is hidden on an insert-level row under a %s type, even with the flag stored",
    (typeTitle) => {
      currentRow = makeRow({
        level: "insert",
        value: "Zorbo Special Purple",
        metadata: { parallelsNameThemselves: true },
      });
      currentChain = insertChain(typeTitle);
      renderPanel();
      expect(screen.queryByLabelText(CELL)).toBeNull();
    },
  );

  it.each(["setName", "variantType", "parallel", "manufacturer", "year", "sport"])(
    "is hidden on a %s row",
    (level) => {
      currentRow = makeRow({
        level,
        value: level === "variantType" ? "Inserts" : "Zorbo Special Purple",
        metadata: { parallelsNameThemselves: true },
      });
      currentChain = insertChain();
      renderPanel();
      expect(screen.queryByLabelText(CELL)).toBeNull();
    },
  );

  it("does not ask for parallels on a row that can never show the switch", () => {
    currentRow = makeRow({ level: "setName" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(parallelRowsArgs.length).toBeGreaterThan(0);
    expect(parallelRowsArgs.every((a) => a === "skip")).toBe(true);
  });

  it("pressing it calls the mutation with the row's id and on:true", async () => {
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(mockSetParallelsNameThemselves).toHaveBeenCalledTimes(1);
    expect(mockSetParallelsNameThemselves).toHaveBeenCalledWith({
      id: SELECTOR_OPTION_ID,
      on: true,
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          "Parallel titles skip \u201cZorbo Special Purple\u201d \u00b7 Regenerate each card to retitle it",
        ),
      ).toBeTruthy(),
    );
  });

  it("pressing it while on calls the mutation with on:false and says so", async () => {
    currentRow = makeRow({
      level: "insert",
      value: "Zorbo Special Purple",
      metadata: { parallelsNameThemselves: true },
    });
    currentChain = insertChain();
    renderPanel();
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(mockSetParallelsNameThemselves).toHaveBeenCalledWith({
      id: SELECTOR_OPTION_ID,
      on: false,
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          "Parallel titles carry \u201cZorbo Special Purple\u201d again \u00b7 Regenerate each card to retitle it",
        ),
      ).toBeTruthy(),
    );
  });

  it("a plain failure toasts a generic line, never the error's text", async () => {
    mockSetParallelsNameThemselves.mockRejectedValue(
      new Error("[CONVEX M(selectorOptions:x)] boom"),
    );
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    await act(async () => {
      fireEvent.click(toggle());
    });
    await waitFor(() =>
      expect(
        screen.getByText("Failed: Could not change how parallels are titled"),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/boom/)).toBeNull();
  });

  it("a ConvexError's text is shown verbatim", async () => {
    mockSetParallelsNameThemselves.mockRejectedValue(
      new ConvexError("That row is gone. Refresh and try again."),
    );
    currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
    currentChain = insertChain();
    renderPanel();
    await act(async () => {
      fireEvent.click(toggle());
    });
    await waitFor(() =>
      expect(
        screen.getByText("Failed: That row is gone. Refresh and try again."),
      ).toBeTruthy(),
    );
  });

  describe("the cell stays mounted once shown (a11y 2.4.3)", () => {
    const rowOn = () =>
      makeRow({
        level: "insert",
        value: "Zorbo Special Purple",
        metadata: { parallelsNameThemselves: true },
      });
    const rowOff = () => makeRow({ level: "insert", value: "Zorbo Special Purple" });
    const fresh = () => (
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={false}
      />
    );

    it("switching off with no parallel left keeps the cell, and focus stays on the button", async () => {
      currentParallelRows = [];
      currentRow = rowOn();
      currentChain = insertChain();
      const view = renderPanel();
      toggle().focus();
      expect(document.activeElement).toBe(toggle());
      await act(async () => {
        fireEvent.click(toggle());
      });
      // The server's write lands: the flag is gone, and no parallel is left.
      currentRow = rowOff();
      view.rerender(fresh());
      expect(screen.getByLabelText(CELL)).toBeTruthy();
      expect(toggle().getAttribute("aria-pressed")).toBe("false");
      expect(document.activeElement).toBe(toggle());
    });

    it("the last parallel going keeps the cell shown, off", () => {
      currentRow = rowOff();
      currentChain = insertChain();
      const view = renderPanel();
      expect(screen.getByLabelText(CELL)).toBeTruthy();
      toggle().focus();
      currentParallelRows = [];
      view.rerender(fresh());
      expect(screen.getByLabelText(CELL)).toBeTruthy();
      expect(document.activeElement).toBe(toggle());
    });

    it("a row that never showed it stays without it", () => {
      currentParallelRows = [];
      currentRow = rowOff();
      currentChain = insertChain();
      const view = renderPanel();
      view.rerender(fresh());
      expect(screen.queryByLabelText(CELL)).toBeNull();
    });

    it("is unlatched when the selected row changes", () => {
      currentRow = rowOff();
      currentChain = insertChain();
      const view = renderPanel();
      expect(screen.getByLabelText(CELL)).toBeTruthy();
      // Another insert, with no parallel and the switch off.
      currentParallelRows = [];
      currentRow = { ...rowOff(), _id: "another-insert-id" };
      view.rerender(
        <SetAttributesPanel
          selectorOptionId={"another-insert-id" as never}
          defaultCollapsed={false}
        />,
      );
      expect(screen.queryByLabelText(CELL)).toBeNull();
    });
  });

  describe("the sample title under the switch", () => {
    const SAMPLE = /cards read:/;
    // The set row is named as the hobby names it: the title says the year and
    // maker once, ahead of it.
    const chromeChain = () =>
      insertChain().map((c) =>
        c.level === "setName" ? { ...c, value: "Chrome" } : c,
      );
    const insertOn = (extra: Record<string, unknown> = {}) =>
      makeRow({
        level: "insert",
        value: "Zorbo Special Purple",
        metadata: { parallelsNameThemselves: true, ...extra },
      });

    it("is hidden while the switch is off", () => {
      currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
      currentChain = chromeChain();
      renderPanel();
      expect(screen.queryByText(SAMPLE)).toBeNull();
    });

    it("reads the title a card on the first parallel gets, the insert's name left out", () => {
      currentParallelRows = [{ _id: "par-1", level: "parallel", value: "Gold" }];
      currentRow = insertOn();
      currentChain = chromeChain();
      renderPanel();
      const note = screen.getByText(SAMPLE);
      expect(note.textContent).toBe(
        "Gold cards read: 2024 Topps Chrome Gold Parallel <Player> Baseball",
      );
      expect(note.textContent).not.toContain("Zorbo");
      // Read with the button it describes.
      expect(toggle().getAttribute("aria-describedby")).toBe(note.id);
    });

    it("uses the first parallel beneath", () => {
      currentParallelRows = [
        { _id: "par-1", level: "parallel", value: "Gold" },
        { _id: "par-2", level: "parallel", value: "Aqua" },
      ];
      currentRow = insertOn();
      currentChain = chromeChain();
      renderPanel();
      expect(screen.getByText(/^Gold cards read:/)).toBeTruthy();
      expect(screen.queryByText(/Aqua cards read:/)).toBeNull();
    });

    it("is hidden with the switch on and no parallel to read", () => {
      currentParallelRows = [];
      currentRow = insertOn();
      currentChain = chromeChain();
      renderPanel();
      expect(screen.queryByText(SAMPLE)).toBeNull();
    });
  });

  describe("the SportLots link toggle, now on the shared cell, renders as before", () => {
    it("keeps its cell label, sentence, marker class and eyebrow; the new cell has no marker class", () => {
      currentRow = makeRow({ level: "manufacturer", value: "Topps" });
      currentChain = makeChain("Baseball");
      renderPanel();
      const cell = screen.getByLabelText("Set feature SportLots link");
      expect(within(cell).getByText("SportLots")).toBeTruthy();
      const button = within(cell).getByRole("button", {
        name: "SportLots has no brand for this — match its sets by name",
      });
      expect(button.className).toMatch(/mb-field-\w+-btn-sl-via-all-brands/);
      expect(button.getAttribute("aria-pressed")).toBe("false");
    });

    it("the parallels switch's button carries no field marker class", () => {
      currentRow = makeRow({ level: "insert", value: "Zorbo Special Purple" });
      currentChain = insertChain();
      renderPanel();
      expect(toggle().className).not.toContain("mb-field-");
      expect(within(screen.getByLabelText(CELL)).getByText("Titles")).toBeTruthy();
    });
  });
});

/**
 * NEO-711 — the checklist's "Drop Team when necessary" / "Drop Number when
 * necessary" settings (`metadata.dropTeamWhenNecessary` /
 * `dropNumberWhenNecessary`). Shown where cards hang, like Print run (NEO-710);
 * pressed from the stored setting; each press writes the row through
 * `titleDrops.setTitleDrop` and says Saved / Cleared once the server has it.
 */
describe("SetAttributesPanel — Drop Team / Drop Number when necessary (NEO-711)", () => {
  const TEAM = "Drop Team when necessary";
  const NUMBER = "Drop Number when necessary";
  const cell = (text: string) => screen.queryByLabelText(`Set feature ${text}`);
  const button = (text: string) => screen.getByRole("button", { name: text });

  beforeEach(() => {
    vi.clearAllMocks();
    mockSetTitleDrop.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["insert", "parallel"])("both cells render at level %s, off when nothing is stored", (level) => {
    currentRow = makeRow({ level, value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    for (const text of [TEAM, NUMBER]) {
      expect(cell(text), text).toBeTruthy();
      expect(button(text).getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("both cells render at the Base variant type", () => {
    currentRow = makeRow({ level: "variantType", value: "Base" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(cell(TEAM)).toBeTruthy();
    expect(cell(NUMBER)).toBeTruthy();
  });

  it("is absent at a variant type that is not the Base, even with the settings stored", () => {
    for (const value of ["Insert", "Gold"]) {
      currentRow = makeRow({
        level: "variantType",
        value,
        metadata: { dropTeamWhenNecessary: true, dropNumberWhenNecessary: true },
      });
      currentChain = makeChain("Baseball");
      const { unmount } = renderPanel();
      expect(cell(TEAM), value).toBeNull();
      expect(cell(NUMBER), value).toBeNull();
      unmount();
    }
  });

  it.each(["sport", "year", "manufacturer", "setName"])("is absent at level %s", (level) => {
    currentRow = makeRow({ level, value: "Topps" });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(cell(TEAM)).toBeNull();
    expect(cell(NUMBER)).toBeNull();
  });

  it("each is pressed from the row's own stored setting", () => {
    currentRow = makeRow({
      level: "insert",
      value: "Refractor",
      metadata: { dropNumberWhenNecessary: true },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    expect(button(TEAM).getAttribute("aria-pressed")).toBe("false");
    expect(button(NUMBER).getAttribute("aria-pressed")).toBe("true");
  });

  it("each cell is the eyebrow over one button, with no helper text", () => {
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    for (const text of [TEAM, NUMBER]) {
      const box = cell(text)!;
      expect(box.textContent).toBe(`Titles${text}`);
      expect(within(box).getAllByRole("button")).toHaveLength(1);
      expect(button(text).getAttribute("aria-describedby")).toBeNull();
      expect(button(text).className).not.toContain("mb-field-");
    }
  });

  it("pressing Team off → on writes the row and says Saved", async () => {
    currentRow = makeRow({ level: "parallel", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.click(button(TEAM));
    });
    expect(mockSetTitleDrop).toHaveBeenCalledTimes(1);
    expect(mockSetTitleDrop).toHaveBeenCalledWith({
      id: SELECTOR_OPTION_ID,
      which: "team",
      on: true,
    });
    await waitFor(() => expect(screen.getByText(`Saved ${TEAM}`)).toBeTruthy());
  });

  it("pressing Number on → off writes the row and says Cleared", async () => {
    currentRow = makeRow({
      level: "variantType",
      value: "Base",
      metadata: { dropNumberWhenNecessary: true },
    });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.click(button(NUMBER));
    });
    expect(mockSetTitleDrop).toHaveBeenCalledWith({
      id: SELECTOR_OPTION_ID,
      which: "number",
      on: false,
    });
    await waitFor(() => expect(screen.getByText(`Cleared ${NUMBER}`)).toBeTruthy());
  });

  it("Enter on the focused button toggles it", async () => {
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    button(NUMBER).focus();
    await act(async () => {
      fireEvent.keyDown(button(NUMBER), { key: "Enter" });
    });
    expect(mockSetTitleDrop).toHaveBeenCalledWith({
      id: SELECTOR_OPTION_ID,
      which: "number",
      on: true,
    });
  });

  it("a plain failure says which setting failed, never the error's text", async () => {
    mockSetTitleDrop.mockRejectedValue(new Error("[CONVEX M(titleDrops:setTitleDrop)] boom"));
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.click(button(TEAM));
    });
    await waitFor(() =>
      expect(alertTexts()).toEqual([`Failed: Could not save ${TEAM}`]),
    );
    expect(screen.queryByText(/boom/)).toBeNull();
    expect(screen.queryByText(`Saved ${TEAM}`)).toBeNull();
  });

  it("a ConvexError's text is shown verbatim", async () => {
    mockSetTitleDrop.mockRejectedValue(
      new ConvexError("Only a checklist with its own cards can drop a team or number."),
    );
    currentRow = makeRow({ level: "insert", value: "Refractor" });
    currentChain = makeChain("Baseball");
    renderPanel();
    await act(async () => {
      fireEvent.click(button(NUMBER));
    });
    await waitFor(() =>
      expect(alertTexts()).toEqual([
        "Failed: Only a checklist with its own cards can drop a team or number.",
      ]),
    );
  });
});

describe("parallelSampleTitleFor — node-only keys (NEO-710)", () => {
  const chain = () => [
    ...makeChain("Baseball"),
    { _id: "type-id", value: "Inserts", level: "variantType" },
  ];
  const insert = makeRow({
    level: "insert",
    value: "Zorbo Special Purple",
    metadata: { parallelsNameThemselves: true },
  });
  const gold = { _id: "par-1", level: "parallel", value: "Gold" };

  it("leaves the insert's default Print run out of the sample, as a real parallel copy does", () => {
    const without = parallelSampleTitleFor(insert, chain(), {}, gold);
    const withRun = parallelSampleTitleFor(insert, chain(), { defaultPrintRun: "99" }, gold);
    expect(withRun).toBe(without);
    expect(withRun).not.toContain("/99");
  });

  it("says the split season when the parallel's leagues run one (NEO-1099)", () => {
    const features = { season: "2026" };
    expect(parallelSampleTitleFor(insert, chain(), features, gold)).not.toContain("2026-27");
    expect(parallelSampleTitleFor(insert, chain(), features, gold, true)).toMatch(/^2026-27 /);
  });

  it("keeps the parallel's own default Print run", () => {
    const title = parallelSampleTitleFor(
      insert,
      chain(),
      { defaultPrintRun: "99" },
      { ...gold, features: { defaultPrintRun: "25" } },
    );
    expect(title).toContain("/25");
    expect(title).not.toContain("/99");
  });
});

describe("SetAttributesPanel — Team row (NEO-277)", () => {
  const BULLS = {
    _id: "team-bulls",
    name: "Bulls",
    location: "Durham",
    colors: { primary: "#4A9EFF", secondary: "#f5a623" },
  };
  const MUDCATS = {
    _id: "team-mudcats",
    name: "Mudcats",
    location: "Carolina",
    colors: { primary: "#c8102e", secondary: "#ffffff" },
  };
  const KNIGHTS = {
    _id: "team-knights",
    name: "Knights",
    location: "Charlotte",
    // A team's colours as the catalogue stores them (a near-black primary and a
    // pale secondary). Nothing here reads them since NEO-569 took the collapsed
    // bar's livery away; this fixture is the second chip of a multi-team row.
    colors: { primary: "#0b1a33", secondary: "#e8e8e8" },
  };
  const NOTHING_FOLLOWS = {
    nodesFollowing: 0,
    cardsFollowing: 0,
    cardsStaying: 0,
    cardsOverridden: 0,
    cardsTeamless: 0,
    cardsPendingName: 0,
    cardsCarryingCurrent: 0,
    truncated: false,
  };

  /**
   * Route the two one-shot reads by their (string-mocked) refs. `previews`
   * may answer the non-empty pick and the `[]` clear differently — that is
   * the whole point of `cardsCarryingCurrent`.
   */
  function armConvexQuery(
    preview: typeof NOTHING_FOLLOWS,
    rows: unknown[] = [BULLS],
    clearPreview: typeof NOTHING_FOLLOWS = preview,
  ) {
    mockConvexQuery.mockImplementation(
      async (ref: string, args: { teamIds?: string[] }) => {
        if (ref === "getSelectorOptionTeamCascadePreview") {
          return args.teamIds && args.teamIds.length === 0
            ? clearPreview
            : preview;
        }
        if (ref === "teams.getManyByIds") return rows;
        throw new Error(`unexpected convex.query(${ref})`);
      },
    );
  }

  /** The Team row's group, for scoping queries to it. */
  const teamGroup = () => screen.getByRole("group", { name: "Team" });

  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionTeams.mockResolvedValue(null);
    mockSetSelectorOptionFeature.mockResolvedValue(undefined);
    currentHoldings = { holds: [], protected: false };
    currentTeamRows = undefined;
    currentChain = makeChain("Baseball");
    pickNext = "team-bulls";
    armConvexQuery(NOTHING_FOLLOWS);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("NEO-331: orders the picker's candidates by THIS set — contextOptionId is the panel's own row", () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();

    expect(
      within(teamGroup())
        .getByLabelText(SET_TEAM_PICKER_LABELS.root)
        .getAttribute("data-context-option-id"),
    ).toBe(SELECTOR_OPTION_ID);
  });

  it("renders the row at setName, labelled Team, ahead of every feature row, with the picker scoped to the sport ROW id", () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();

    const group = teamGroup();
    expect(group).toBeTruthy();
    // NEO-569 ("too much text"): no visible hint. The group is described by
    // the one thing the screen doesn't show: the save reaches every card.
    const described = document.getElementById(group.getAttribute("aria-describedby")!);
    expect(described?.textContent).toBe("Every card in this set gets this team.");
    expect(described?.className).toContain("sr-only");
    expect(within(group).queryByText(/Team issues, police sets/)).toBeNull();

    // Scoped by the sport row's id from the ancestor chain — never its name.
    expect(
      within(group).getByLabelText(SET_TEAM_PICKER_LABELS.root).getAttribute("data-sport-id"),
    ).toBe("sport-id");

    // First in the attributes area: it precedes the toggles row and the grid.
    const toggles = screen.getByRole("group", { name: "Set attribute toggles" });
    expect(
      group.compareDocumentPosition(toggles) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ["variantType", "variant"],
    ["insert", "insert"],
    ["parallel", "parallel"],
  ])(
    "renders the row at %s too, described (not shown) as reaching that level's cards",
    (level, noun) => {
      currentRow = makeRow({ level, value: `node-${level}`, teamIds: [] });
      renderPanel();
      const described = document.getElementById(teamGroup().getAttribute("aria-describedby")!);
      expect(described?.textContent).toBe(`Every card in this ${noun} gets this team.`);
      expect(described?.className).toContain("sr-only");
    },
  );

  it.each(["sport", "year", "manufacturer"])(
    "does NOT render the row at %s",
    (level) => {
      currentRow = makeRow({ level, value: `node-${level}`, teamIds: [] });
      renderPanel();
      expect(screen.queryByRole("group", { name: "Team" })).toBeNull();
      expect(screen.queryByLabelText(SET_TEAM_PICKER_LABELS.root)).toBeNull();
    },
  );

  it("names its picker distinctly from every other TeamPicker on the page — no shared substring in either direction", () => {
    // This panel can be expanded while the quick-add form or the card drawer
    // has a default-labelled picker open beneath it, and neither hides the
    // other. Maestro's `id:` selector is a regex find over the aria-label, so
    // a label that merely CONTAINED the default ("Add team to set") would make
    // a flow's `id: "Add team"` match both — the check is both ways and is
    // pinned here because the failure is silent in both.
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();

    for (const key of ["root", "trigger", "search", "results"] as const) {
      const distinct = SET_TEAM_PICKER_LABELS[key];
      const base = DEFAULT_TEAM_PICKER_LABELS[key];
      expect(distinct).not.toBe(base);
      expect(distinct.includes(base)).toBe(false);
      expect(base.includes(distinct)).toBe(false);
    }
    // And they are what this row actually renders — not the defaults.
    expect(screen.getByLabelText(SET_TEAM_PICKER_LABELS.root)).toBeTruthy();
    expect(screen.getByLabelText(SET_TEAM_PICKER_LABELS.trigger)).toBeTruthy();
    expect(screen.queryByLabelText(DEFAULT_TEAM_PICKER_LABELS.root)).toBeNull();
    expect(
      screen.queryByLabelText(DEFAULT_TEAM_PICKER_LABELS.trigger),
    ).toBeNull();
  });

  it("the trigger's visible text is contained in its accessible name (SC 2.5.3), and the description reaches it", () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();

    const trigger = screen.getByLabelText(PICK);
    const name = trigger.getAttribute("aria-label") ?? "";
    const visible = (trigger.textContent ?? "").replace(/^\+\s*/, "").trim();
    expect(visible).toBe("Add set team");
    expect(name).toBe("Add set team");
    expect(name.includes(visible)).toBe(true);

    // The description reaches the trigger as well as the group: a
    // screen-reader user hears that the pick reaches every card.
    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Every card in this set gets this team.",
    );
    expect(teamGroup().getAttribute("aria-describedby")).toBe(describedBy);
  });

  it("saves straight away, with no dialog, when no card beneath would follow", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armConvexQuery(NOTHING_FOLLOWS);
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));

    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: ["team-bulls"],
      });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Saved Team")).toBeTruthy();
    // The preview was asked with the value about to be saved.
    expect(mockConvexQuery).toHaveBeenCalledWith(
      "getSelectorOptionTeamCascadePreview",
      { selectorOptionId: SELECTOR_OPTION_ID, teamIds: ["team-bulls"] },
    );
  });

  it("saves straight away when only empty rows (no cards) would follow — the confirm counts cards", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armConvexQuery({ ...NOTHING_FOLLOWS, nodesFollowing: 3 });
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));

    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Saved Team")).toBeTruthy();
  });

  it("asks first when cards would follow, names the team and the card count only, and saves on confirm", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armConvexQuery({
      ...NOTHING_FOLLOWS,
      nodesFollowing: 3,
      cardsFollowing: 28,
      cardsStaying: 2,
      cardsOverridden: 2,
    });
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Apply Durham Bulls to this set?"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "28 cards under this set will get Durham Bulls. 2 cards carry a different team — these will not change.",
      ),
    ).toBeTruthy();
    // No "3 variants" anywhere: rows are not a thing a collector counts.
    expect(dialog.textContent).not.toContain("variant");
    // Nothing written while the question is open.
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    // The picker already shows the pick, so the operator sees what the
    // question is about.
    expect(screen.getByTestId("team-picker-value").textContent).toBe(
      "team-bulls",
    );
    // Applying adds an answer: green yes, pink Cancel (NEO-556).
    expect(
      within(dialog).getByRole("button", { name: "Yes, apply" }).style.getPropertyValue("--nb-fill"),
    ).toBe("var(--neon-green)");
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }).style.getPropertyValue("--nb-fill"),
    ).toBe("var(--neon-pink)");

    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, apply" }));

    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: ["team-bulls"],
      });
    });
    expect(
      await screen.findByText("Saved Team · applying to 28 cards"),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("reverts the picker and writes nothing on cancel, then parks focus on the picker trigger", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armConvexQuery({ ...NOTHING_FOLLOWS, cardsFollowing: 5 });
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("5 cards under this set will get Durham Bulls."),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    expect(screen.getByTestId("team-picker-value").textContent).toBe("");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText(PICK));
    });
  });

  // --- the change-team gesture ------------------------------------------

  describe("removing the last chip", () => {
    beforeEach(() => {
      currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"] });
      currentTeamRows = [BULLS];
    });

    it("does NOT save: the picker empties, the stored value stands, and two actions appear", async () => {
      renderPanel();

      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));

      expect(screen.getByTestId("team-picker-value").textContent).toBe("");
      const group = teamGroup();
      expect(
        within(group).getByRole("button", { name: "Clear team" }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("button", { name: "Keep Durham Bulls" }),
      ).toBeTruthy();
      // No write, no preview, no dialog — nothing has been decided yet.
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      expect(mockConvexQuery).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      // The × that was pressed is gone; focus is on the trigger, not <body>.
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByLabelText(PICK));
      });
    });

    it("'Keep' reverts the picker to the stored value, writes nothing, and parks focus on the trigger", async () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));

      fireEvent.click(screen.getByRole("button", { name: "Keep Durham Bulls" }));

      expect(screen.getByTestId("team-picker-value").textContent).toBe(
        "team-bulls",
      );
      expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      expect(mockConvexQuery).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByLabelText(PICK));
      });
    });

    it("re-adding the stored team from the empty state is a Keep, not a save", () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));

      fireEvent.click(screen.getByLabelText(PICK)); // adds team-bulls back

      expect(screen.getByTestId("team-picker-value").textContent).toBe(
        "team-bulls",
      );
      expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      expect(mockConvexQuery).not.toHaveBeenCalled();
    });

    it("'Clear team' with cards carrying the team asks first, then sends [] on confirm", async () => {
      armConvexQuery(NOTHING_FOLLOWS, [BULLS], {
        ...NOTHING_FOLLOWS,
        cardsCarryingCurrent: 28,
      });
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));

      fireEvent.click(screen.getByRole("button", { name: "Clear team" }));

      const dialog = await screen.findByRole("dialog");
      expect(mockConvexQuery).toHaveBeenCalledWith(
        "getSelectorOptionTeamCascadePreview",
        { selectorOptionId: SELECTOR_OPTION_ID, teamIds: [] },
      );
      expect(
        within(dialog).getByText("Take Durham Bulls off this set?"),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(
          "28 cards keep Durham Bulls. Picked the wrong team? Pick the right one instead and they'll follow.",
        ),
      ).toBeTruthy();
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      // A clear takes away: it keeps the pink yes beside a cyan Cancel.
      expect(
        within(dialog).getByRole("button", { name: "Yes, clear" }).style.getPropertyValue("--nb-fill"),
      ).toBe("var(--neon-pink)");
      expect(
        within(dialog).getByRole("button", { name: "Cancel" }).style.getPropertyValue("--nb-fill"),
      ).toBe("var(--neon-blue)");

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Yes, clear" }),
      );

      await waitFor(() => {
        expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
          selectorOptionId: SELECTOR_OPTION_ID,
          teamIds: [],
        });
      });
      expect(
        await screen.findByText("Cleared Team · cards unchanged"),
      ).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByLabelText(PICK));
      });
    });

    it("cancelling the take-off dialog leaves the row pending-empty, nothing written", async () => {
      armConvexQuery(NOTHING_FOLLOWS, [BULLS], {
        ...NOTHING_FOLLOWS,
        cardsCarryingCurrent: 1,
      });
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));
      fireEvent.click(screen.getByRole("button", { name: "Clear team" }));
      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).getByText(/^1 card keeps Durham Bulls\./),
      ).toBeTruthy();

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      expect(screen.getByTestId("team-picker-value").textContent).toBe("");
      expect(screen.getByRole("button", { name: "Clear team" })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Keep Durham Bulls" }),
      ).toBeTruthy();
    });

    it("'Clear team' with no card carrying the team clears directly, no dialog, focus on the trigger", async () => {
      armConvexQuery(NOTHING_FOLLOWS, [BULLS], NOTHING_FOLLOWS);
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));

      fireEvent.click(screen.getByRole("button", { name: "Clear team" }));

      await waitFor(() => {
        expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
          selectorOptionId: SELECTOR_OPTION_ID,
          teamIds: [],
        });
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        await screen.findByText("Cleared Team · cards unchanged"),
      ).toBeTruthy();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByLabelText(PICK));
      });
    });

    it("adding a different team from the empty state previews against the STORED team and confirms with the cards that follow", async () => {
      pickNext = "team-mudcats";
      armConvexQuery(
        { ...NOTHING_FOLLOWS, cardsFollowing: 28 },
        [MUDCATS],
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Remove team team-bulls"));
      expect(screen.getByRole("button", { name: "Clear team" })).toBeTruthy();

      fireEvent.click(screen.getByLabelText(PICK)); // adds team-mudcats

      // The two actions withdraw the moment a replacement is picked.
      expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
      const dialog = await screen.findByRole("dialog");
      // The preview was asked for the replacement while the row still stores
      // Bulls, so the server's `previous` is Bulls and its cards follow.
      expect(mockConvexQuery).toHaveBeenCalledWith(
        "getSelectorOptionTeamCascadePreview",
        { selectorOptionId: SELECTOR_OPTION_ID, teamIds: ["team-mudcats"] },
      );
      expect(
        within(dialog).getByText("Apply Carolina Mudcats to this set?"),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(
          "28 cards under this set will get Carolina Mudcats.",
        ),
      ).toBeTruthy();
      // Exactly one write, and it never passed through [].
      expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Yes, apply" }),
      );
      await waitFor(() => {
        expect(mockSetSelectorOptionTeams).toHaveBeenCalledTimes(1);
      });
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: ["team-mudcats"],
      });
      expect(
        await screen.findByText("Saved Team · applying to 28 cards"),
      ).toBeTruthy();
    });
  });

  it("removing ONE chip of a multi-team row is the ordinary non-empty path — no pending actions", async () => {
    currentRow = makeRow({
      level: "setName",
      teamIds: ["team-bulls", "team-knights"],
    });
    currentTeamRows = [BULLS, KNIGHTS];
    armConvexQuery({ ...NOTHING_FOLLOWS, cardsFollowing: 4 }, [BULLS]);
    renderPanel();

    fireEvent.click(screen.getByLabelText("Remove team team-knights"));

    expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Apply Durham Bulls to this set?"),
    ).toBeTruthy();
    expect(mockConvexQuery).toHaveBeenCalledWith(
      "getSelectorOptionTeamCascadePreview",
      { selectorOptionId: SELECTOR_OPTION_ID, teamIds: ["team-bulls"] },
    );
  });

  // --- cascade in flight --------------------------------------------------

  describe("while a cascade is in flight", () => {
    it("disables the picker, hides the pending actions, and says so beside the control", () => {
      currentRow = makeRow({
        level: "setName",
        teamIds: ["team-bulls"],
        teamCascadeStartedAt: Date.now() - 5_000,
      });
      currentTeamRows = [BULLS];
      renderPanel();

      const group = teamGroup();
      expect(
        within(group).getByRole("status").textContent,
      ).toBe("Applying to cards…");
      expect(
        (screen.getByLabelText(PICK) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (screen.getByLabelText("Remove team team-bulls") as HTMLButtonElement)
          .disabled,
      ).toBe(true);
      expect(screen.queryByRole("button", { name: "Clear team" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Keep Durham Bulls" }),
      ).toBeNull();
    });

    it("treats a timestamp older than ten minutes as NOT in flight", () => {
      currentRow = makeRow({
        level: "setName",
        teamIds: ["team-bulls"],
        teamCascadeStartedAt: Date.now() - 11 * 60 * 1000,
      });
      currentTeamRows = [BULLS];
      renderPanel();

      expect(within(teamGroup()).queryByRole("status")).toBeNull();
      expect(
        (screen.getByLabelText(PICK) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    it("toasts 'Team applied to cards' when the row leaves the in-flight state while mounted", async () => {
      currentRow = makeRow({
        level: "setName",
        teamIds: ["team-bulls"],
        teamCascadeStartedAt: Date.now() - 5_000,
      });
      currentTeamRows = [BULLS];
      const { rerender } = renderPanel();
      expect(screen.queryByText("Team applied to cards")).toBeNull();

      // The cascade's last chunk clears the field; the subscription delivers
      // the row again without it.
      currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"] });
      rerender(
        <SetAttributesPanel
          selectorOptionId={SELECTOR_OPTION_ID}
          defaultCollapsed={false}
        />,
      );

      expect(await screen.findByText("Team applied to cards")).toBeTruthy();
      expect(within(teamGroup()).queryByRole("status")).toBeNull();
      expect(
        (screen.getByLabelText(PICK) as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    it("does not toast when it mounts already NOT in flight", () => {
      currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"] });
      currentTeamRows = [BULLS];
      renderPanel();
      expect(screen.queryByText("Team applied to cards")).toBeNull();
    });

    it("shows the server's 'still applying' refusal verbatim when a save races the cascade", async () => {
      currentRow = makeRow({ level: "setName", teamIds: [] });
      mockSetSelectorOptionTeams.mockRejectedValue(
        new ConvexError(
          "Still applying the last team change. Try again in a moment.",
        ),
      );
      renderPanel();

      fireEvent.click(screen.getByLabelText(PICK));

      const toast = await screen.findByRole("alert");
      await waitFor(() =>
        expect(toast.textContent).toBe(
          "Failed: Still applying the last team change. Try again in a moment.",
        ),
      );
    });
  });

  it("routes the PREVIEW's own refusal through the failure toast, verbatim, on both the pick and the clear", async () => {
    // The preview throws when the row is gone rather than answering zeros —
    // zeros would read as "nothing follows" and save straight away.
    currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"] });
    currentTeamRows = [BULLS];
    mockConvexQuery.mockImplementation(async (ref: string) => {
      if (ref === "getSelectorOptionTeamCascadePreview") {
        throw new ConvexError("That row is gone. Refresh and try again.");
      }
      return [MUDCATS];
    });
    pickNext = "team-mudcats";
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));
    // NEO-412 — a failure is the panel's `alert`, not its `status`.
    let toast = await screen.findByRole("alert");
    await waitFor(() =>
      expect(toast.textContent).toBe(
        "Failed: That row is gone. Refresh and try again.",
      ),
    );
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The picker is back on the stored value.
    await waitFor(() =>
      expect(screen.getByTestId("team-picker-value").textContent).toBe(
        "team-bulls",
      ),
    );

    fireEvent.click(screen.getByLabelText("Remove team team-bulls"));
    fireEvent.click(screen.getByRole("button", { name: "Clear team" }));
    toast = await screen.findByRole("alert");
    await waitFor(() =>
      expect(toast.textContent).toBe(
        "Failed: That row is gone. Refresh and try again.",
      ),
    );
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not put a plain Error's text in the toast when the save fails", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    mockSetSelectorOptionTeams.mockRejectedValue(
      new Error("[CONVEX M(selectorOptions:setSelectorOptionTeams)] [Request ID: abc] Server Error"),
    );
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));

    const toast = await screen.findByRole("alert");
    await waitFor(() =>
      expect(toast.textContent).toBe("Failed: Could not save Team"),
    );
    expect(toast.textContent).not.toContain("Request ID");
    // The picker is back on the row's value, not stuck on the failed pick.
    await waitFor(() =>
      expect(screen.getByTestId("team-picker-value").textContent).toBe(""),
    );
  });

  it("shows a ConvexError's data verbatim when the save fails", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    mockSetSelectorOptionTeams.mockRejectedValue(
      new ConvexError("That team belongs to another sport."),
    );
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));

    const toast = await screen.findByRole("alert");
    await waitFor(() =>
      expect(toast.textContent).toBe(
        "Failed: That team belongs to another sport.",
      ),
    );
  });

  it("draws no team on a collapsed panel, and the open panel's picker says it (NEO-569)", () => {
    // An insert: the set level opens itself (NEO-496), so the shut panel is
    // read below it. The livery chip (NEO-277) is gone from the collapsed bar.
    currentRow = makeRow({ level: "insert", teamIds: ["team-bulls"] });
    currentTeamRows = [BULLS];

    const { unmount } = render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed
      />,
    );
    expect(screen.queryByText("Bulls")).toBeNull();
    expect(screen.queryByText("Team:")).toBeNull();
    expect(screen.queryByRole("group", { name: "Team" })).toBeNull();

    unmount();

    renderPanel();
    expect(screen.queryByText("Bulls")).toBeNull();
    expect(screen.getByTestId("team-picker-value").textContent).toBe(
      "team-bulls",
    );
  });
});

describe("teamCascadeConfirmCopy / teamClearConfirmCopy / teamSavedToast (NEO-277)", () => {
  const NONE = {
    nodesFollowing: 0,
    cardsFollowing: 0,
    cardsStaying: 0,
    cardsOverridden: 0,
    cardsTeamless: 0,
    cardsPendingName: 0,
    cardsCarryingCurrent: 0,
    truncated: false,
  };

  it("counts cards only, pluralises, and drops the staying sentence when nothing stays", () => {
    expect(
      teamCascadeConfirmCopy({
        teamNames: "Durham Bulls",
        levelLabel: "Insert",
        preview: { ...NONE, nodesFollowing: 1, cardsFollowing: 1 },
      }),
    ).toEqual({
      title: "Apply Durham Bulls to this insert?",
      description: "1 card under this insert will get Durham Bulls.",
    });
  });

  it("says 'More than' when the preview stopped counting", () => {
    const copy = teamCascadeConfirmCopy({
      teamNames: "Durham Bulls and Charlotte Knights",
      levelLabel: "Set",
      preview: { ...NONE, nodesFollowing: 12, cardsFollowing: 500, truncated: true },
    });
    expect(copy.description).toBe(
      "More than 500 cards under this set will get Durham Bulls and Charlotte Knights.",
    );
    expect(
      teamSavedToast({ ...NONE, nodesFollowing: 12, cardsFollowing: 500, truncated: true }),
    ).toBe("Saved Team · applying to more than 500 cards");
  });

  describe("the staying sentence, split by reason", () => {
    const body = (parts: Partial<typeof NONE>) =>
      teamCascadeConfirmCopy({
        teamNames: "Durham Bulls",
        levelLabel: "Set",
        preview: {
          ...NONE,
          cardsFollowing: 10,
          ...parts,
          cardsStaying:
            (parts.cardsOverridden ?? 0) +
            (parts.cardsTeamless ?? 0) +
            (parts.cardsPendingName ?? 0),
        },
      }).description;

    it("all three reasons, plural", () => {
      expect(
        body({ cardsOverridden: 2, cardsTeamless: 3, cardsPendingName: 4 }),
      ).toBe(
        "10 cards under this set will get Durham Bulls. 2 cards carry a different team, 3 are marked as having no team, 4 have a team name waiting for review — these will not change.",
      );
    });

    it("the example from the brief — mixed singular and plural", () => {
      expect(
        body({ cardsOverridden: 2, cardsTeamless: 1, cardsPendingName: 3 }),
      ).toBe(
        "10 cards under this set will get Durham Bulls. 2 cards carry a different team, 1 is marked as having no team, 3 have a team name waiting for review — these will not change.",
      );
    });

    it("a different team alone, singular and plural", () => {
      expect(body({ cardsOverridden: 1 })).toBe(
        "10 cards under this set will get Durham Bulls. 1 card carries a different team — these will not change.",
      );
      expect(body({ cardsOverridden: 5 })).toBe(
        "10 cards under this set will get Durham Bulls. 5 cards carry a different team — these will not change.",
      );
    });

    it("no team alone, singular and plural — leads with the noun", () => {
      expect(body({ cardsTeamless: 1 })).toBe(
        "10 cards under this set will get Durham Bulls. 1 card is marked as having no team — these will not change.",
      );
      expect(body({ cardsTeamless: 2 })).toBe(
        "10 cards under this set will get Durham Bulls. 2 cards are marked as having no team — these will not change.",
      );
    });

    it("a name in review alone, singular and plural — leads with the noun", () => {
      expect(body({ cardsPendingName: 1 })).toBe(
        "10 cards under this set will get Durham Bulls. 1 card has a team name waiting for review — these will not change.",
      );
      expect(body({ cardsPendingName: 6 })).toBe(
        "10 cards under this set will get Durham Bulls. 6 cards have a team name waiting for review — these will not change.",
      );
    });

    it("two of three, in the fixed order: different team, no team, name in review", () => {
      expect(body({ cardsTeamless: 1, cardsPendingName: 1 })).toBe(
        "10 cards under this set will get Durham Bulls. 1 card is marked as having no team, 1 has a team name waiting for review — these will not change.",
      );
      expect(body({ cardsOverridden: 1, cardsPendingName: 2 })).toBe(
        "10 cards under this set will get Durham Bulls. 1 card carries a different team, 2 have a team name waiting for review — these will not change.",
      );
      expect(body({ cardsOverridden: 3, cardsTeamless: 1 })).toBe(
        "10 cards under this set will get Durham Bulls. 3 cards carry a different team, 1 is marked as having no team — these will not change.",
      );
    });

    it("says nothing about staying when every reason is zero", () => {
      expect(body({})).toBe("10 cards under this set will get Durham Bulls.");
    });
  });

  it("the clear confirm names the team, the level and the cards that keep it", () => {
    expect(
      teamClearConfirmCopy({
        teamNames: "Durham Bulls",
        levelLabel: "Set",
        cardsCarryingCurrent: 28,
      }),
    ).toEqual({
      title: "Take Durham Bulls off this set?",
      description:
        "28 cards keep Durham Bulls. Picked the wrong team? Pick the right one instead and they'll follow.",
    });
    expect(
      teamClearConfirmCopy({
        teamNames: "Durham Bulls",
        levelLabel: "Parallel",
        cardsCarryingCurrent: 1,
      }),
    ).toEqual({
      title: "Take Durham Bulls off this parallel?",
      description:
        "1 card keeps Durham Bulls. Picked the wrong team? Pick the right one instead and they'll follow.",
    });
  });

  it("the toast is plain 'Saved Team' when no card followed — rows alone do not count", () => {
    expect(teamSavedToast(null)).toBe("Saved Team");
    expect(teamSavedToast({ ...NONE, cardsStaying: 3, cardsOverridden: 3 })).toBe(
      "Saved Team",
    );
    expect(teamSavedToast({ ...NONE, nodesFollowing: 4 })).toBe("Saved Team");
    expect(teamSavedToast({ ...NONE, cardsFollowing: 1 })).toBe(
      "Saved Team · applying to 1 card",
    );
  });
});

/**
 * NEO-279 — the set actions render exactly once across a selection move (the
 * duplicate-key incident, CI run 34930152576). The set-wide Fill teams control
 * that first exposed it was retired in NEO-335; the shape still has to stay
 * clean for the actions that remain.
 */
describe("SetAttributesPanel — set actions across a selection move (NEO-279)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
  });

  it("renders exactly ONE of each set action after the selection moves to another set row", () => {
    // CI run 34930152576: two siblings with one key is undefined for React
    // ("children may be duplicated and/or omitted"); after a drill the header
    // once carried three copies of a control, with its dialog's state landing
    // on the wrong one. The panel does not remount when the selection moves,
    // so this is the shape that has to stay clean.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    currentRow = makeRow({ level: "setName" });
    const { rerender } = renderPanel();
    for (const name of ["Move to another brand", "Make parallel of…", "Make insert of…"]) {
      expect(screen.getAllByRole("button", { name })).toHaveLength(1);
    }

    currentRow = makeRow({ level: "setName", value: "Another set" });
    rerender(
      <SetAttributesPanel
        selectorOptionId={"selopt_another_set_row" as never}
        defaultCollapsed={false}
      />,
    );
    for (const name of ["Move to another brand", "Make parallel of…", "Make insert of…"]) {
      expect(screen.getAllByRole("button", { name })).toHaveLength(1);
    }
    expect(
      consoleError.mock.calls.some((args) =>
        args.some((a) => typeof a === "string" && a.includes("same key")),
      ),
    ).toBe(false);
    consoleError.mockRestore();
  });
});

/**
 * NEO-306 — the set actions are their own row under the breadcrumb, out of the
 * title line: a `role="group"` named "Set actions", rendered at the levels that
 * can carry one and hidden while empty. The title line keeps identity only —
 * the name, its pencil, the base tag and the delete.
 */
describe("SetAttributesPanel — the Set actions row (NEO-306)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
    currentPromotionEligibility = {
      eligible: true,
      links: [{ slot: "s0", label: "Bowman Blue" }],
    };
    currentInsertEligibility = { eligible: true };
  });

  function actionsGroup() {
    return screen.getByRole("group", { name: "Set actions" });
  }

  it("on a set row: Move to another brand, Make parallel of…, Make insert of…, in that order, and nothing else", () => {
    currentRow = makeRow({ level: "setName", value: "Bowman Blue" });
    renderPanel();
    const names = within(actionsGroup())
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual(["Move to another brand", "Make parallel of…", "Make insert of…"]);
  });

  it("sits under the breadcrumb, and the title line keeps only the row's identity", () => {
    currentRow = makeRow({ level: "setName", value: "Bowman Blue" });
    renderPanel();
    const group = actionsGroup();
    const heading = screen.getByRole("heading", { name: /Bowman Blue|Set/ });
    const titleLine = heading.parentElement!;
    // Nothing the operator DOES to the row is in the title line any more…
    expect(within(titleLine).queryByRole("button", { name: "Move to another brand" })).toBeNull();
    expect(within(titleLine).queryByRole("button", { name: "Make parallel of…" })).toBeNull();
    // …which keeps the pencil and the delete beside the name.
    expect(within(titleLine).getByRole("button", { name: "Rename Bowman Blue" })).toBeTruthy();
    expect(within(titleLine).getByLabelText("Delete Bowman Blue")).toBeTruthy();
    // And the row follows the header (breadcrumb included) in document order.
    expect(
      titleLine.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(titleLine.contains(group)).toBe(false);
  });

  it("wraps as a flex row and hides itself while empty", () => {
    currentRow = makeRow({ level: "setName" });
    renderPanel();
    const group = actionsGroup();
    for (const cls of ["flex", "flex-wrap", "gap-2", "empty:hidden"]) {
      expect(group.classList.contains(cls)).toBe(true);
    }
  });

  it("every action is a quiet chip named by its text", () => {
    currentRow = makeRow({ level: "setName" });
    renderPanel();
    for (const button of within(actionsGroup()).getAllByRole("button")) {
      expect(button.getAttribute("aria-label")).toBeNull();
      for (const cls of SET_ROW_ACTION_TONE_CLASSES.quiet.split(" ")) {
        expect(button.classList.contains(cls)).toBe(true);
      }
    }
  });

  it("on an eligible insert row: Make insert of…, then Promote to set", () => {
    currentRow = makeRow({ level: "insert", value: "Blue" });
    renderPanel();
    const names = within(actionsGroup())
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual(["Make insert of…", "Promote to set"]);
  });

  it("on an eligible parallel row: Promote to set only — a parallel is never a Make insert source", () => {
    currentRow = makeRow({ level: "parallel", value: "Blue" });
    renderPanel();
    const names = within(actionsGroup())
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual(["Promote to set"]);
  });

  it("Make insert of… follows the server: absent on a set row it does not apply to", () => {
    currentInsertEligibility = { eligible: false };
    currentRow = makeRow({ level: "setName", value: "Bowman Blue" });
    renderPanel();
    expect(screen.queryByRole("button", { name: "Make insert of…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Make parallel of…" })).toBeTruthy();
  });

  it("on an insert row the server says no to, the row is present but EMPTY, so `:empty` hides it", () => {
    // Each control renders nothing when it does not apply; with no whitespace
    // text nodes the group matches `:empty`, and `empty:hidden` takes it out
    // of the layout and the accessibility tree.
    currentPromotionEligibility = { eligible: false };
    currentInsertEligibility = { eligible: false };
    currentRow = makeRow({ level: "insert", value: "Blue" });
    renderPanel();
    const group = screen.getByRole("group", { name: "Set actions", hidden: true });
    expect(group.childNodes).toHaveLength(0);
    expect(group.classList.contains("empty:hidden")).toBe(true);
  });

  it.each(["sport", "year", "manufacturer", "variantType"])(
    "is not rendered at %s — no set action applies there",
    (level) => {
      currentRow = makeRow({ level, value: "Whatever" });
      renderPanel();
      expect(screen.queryByRole("group", { name: "Set actions" })).toBeNull();
    },
  );

  it("Edit attributes and Hide attributes keep their text, and wear the one focus ring", () => {
    currentRow = makeRow({ level: "insert" });
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={true} />,
    );
    const edit = screen.getByRole("button", { name: "Edit attributes" });
    expect(edit.textContent).toBe("Edit attributes ▾");
    for (const cls of ["py-1", "focus-outline"]) {
      expect(edit.classList.contains(cls)).toBe(true);
    }
    fireEvent.click(edit);
    const hide = screen.getByRole("button", { name: "Hide attributes" });
    expect(hide.textContent).toBe("Hide attributes ▴");
    expect(hide.classList.contains("focus-outline")).toBe(true);
  });

  it("embedded (the Set Up wizard's drawer): open, with no Edit or Hide attributes of its own", () => {
    currentRow = makeRow({ level: "insert" });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={true} embedded />);
    expect(screen.queryByRole("button", { name: "Hide attributes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit attributes" })).toBeNull();
    // Open despite defaultCollapsed: its rows are on screen.
    expect(screen.getByRole("region", { name: "Set attributes panel" }).textContent).toContain("Set attributes");
  });

  it("embedded: the panel itself can take focus (the fallback with no toggle to return to); the Set Builder's does not", () => {
    currentRow = makeRow({ level: "insert" });
    const { unmount } = render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} embedded />);
    const panel = screen.getByRole("region", { name: "Set attributes panel" });
    expect(panel.getAttribute("tabindex")).toBe("-1");
    panel.focus();
    expect(document.activeElement).toBe(panel);
    unmount();

    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} />);
    expect(screen.getByRole("region", { name: "Set attributes panel" }).hasAttribute("tabindex")).toBe(false);
  });

  it("Enter on Edit attributes / Hide attributes toggles the panel, once (maestro's synthetic Enter)", () => {
    currentRow = makeRow({ level: "insert" });
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={true} />,
    );
    const edit = screen.getByRole("button", { name: "Edit attributes" });
    // `false` = default prevented: a real keypress's native click never runs
    // as well, so Enter toggles once rather than open-then-shut.
    expect(fireEvent.keyDown(edit, { key: "Enter" })).toBe(false);
    const hide = screen.getByRole("button", { name: "Hide attributes" });
    expect(screen.queryByRole("button", { name: "Edit attributes" })).toBeNull();

    expect(fireEvent.keyDown(hide, { key: "Enter" })).toBe(false);
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide attributes" })).toBeNull();
  });

  it("Space on the attributes toggle is left to the browser's own click", () => {
    currentRow = makeRow({ level: "insert" });
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={true} />,
    );
    const edit = screen.getByRole("button", { name: "Edit attributes" });
    expect(fireEvent.keyDown(edit, { key: " " })).toBe(true);
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBe(edit);
  });

  it("the pencil and the delete stay small, low-key and ≥24px, with the one ring", () => {
    currentRow = makeRow({ level: "setName", value: "Bowman Blue" });
    renderPanel();
    for (const el of [
      screen.getByRole("button", { name: "Rename Bowman Blue" }),
      screen.getByLabelText("Delete Bowman Blue"),
    ]) {
      for (const cls of [
        "min-w-6",
        "min-h-6",
        "text-ink-3",
        "focus-outline",
      ]) {
        expect(el.classList.contains(cls)).toBe(true);
      }
      // No chip: no border, no fill.
      expect(el.classList.contains("border")).toBe(false);
    }
  });
});

/**
 * NEO-294 — the move control's PLACEMENT in the panel: which rows carry it,
 * that it does not collide with the delete beside it, and that a completed
 * move reaches the panel's one live region. Its own behaviour — the list, the
 * confirm, the refusals, the focus park — is covered in
 * `MoveSetToBrandControl.test.tsx`.
 */
describe("SetAttributesPanel — move to another brand (NEO-294)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
    currentYearBrands = [
      { _id: "unknown-id", value: "Unknown", isCurrent: false },
      { _id: "bowman-id", value: "Bowman", isCurrent: false },
      { _id: "mfr-id", value: "Topps", isCurrent: true },
    ];
    mockMoveSetToBrand.mockResolvedValue({ movedTo: "Bowman" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sits in the Set actions row, apart from the delete, under a name of its own", () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    renderPanel();

    const move = screen.getByRole("button", { name: "Move to another brand" });
    const trash = screen.getByLabelText("Delete 2024 Topps Chrome");
    // NEO-306: the action row, not the title line the delete stays in — and
    // no operator, or flow, can confuse the two by name.
    expect(move.parentElement).toBe(
      screen.getByRole("group", { name: "Set actions" }),
    );
    expect(move.parentElement).not.toBe(trash.parentElement);
    expect(move.getAttribute("aria-label")).toBeNull();
  });

  it.each(["sport", "year", "manufacturer", "variantType", "insert", "parallel"])(
    "is absent at level %s — only a set has a brand above it",
    (level) => {
      currentRow = makeRow({ level, value: "Whatever" });
      renderPanel();
      expect(
        screen.queryByRole("button", { name: "Move to another brand" }),
      ).toBeNull();
    },
  );

  it("a completed move reports through the panel's own status region", async () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Move to another brand" }));
    fireEvent.click(screen.getByLabelText("Move to Bowman"));
    fireEvent.click(screen.getByRole("button", { name: "Yes, move it" }));

    await waitFor(() =>
      expect(mockMoveSetToBrand).toHaveBeenCalledWith({
        setId: SELECTOR_OPTION_ID,
        brandId: "bowman-id",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Moved to Bowman"),
    );
  });

  it("never offers the brand the set is already under", () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Move to another brand" }));
    expect(screen.queryByLabelText("Move to Topps")).toBeNull();
    expect(screen.getByLabelText("Move to Unknown")).toBeTruthy();
  });
});

/**
 * NEO-294 — Jason, 2026-09-22: "Unknown should not be renamable."
 *
 * The server refuses it at both doors (`renameSelectorOption` and the shared
 * `planValueRename`); what this pins is that the panel never offers the
 * operator an action it knows will be refused, and that the answer to "why
 * not" is where the question gets asked rather than only in a tooltip.
 */
describe("SetAttributesPanel — the Unknown row does not rename (NEO-294)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
  });

  it("replaces the rename pencil with an unpressable one on the flagged row", () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Unknown",
      metadata: { isBrandUnknown: true },
    });
    renderPanel();

    const pencil = screen.getByRole("button", { name: "Rename Unknown" });
    // aria-disabled, never native `disabled`: "why is this greyed out" is a
    // question a keyboard user is entitled to be able to ask.
    expect(pencil.getAttribute("aria-disabled")).toBe("true");
    expect(pencil.hasAttribute("disabled")).toBe(false);
    // No rename field can be opened from it.
    fireEvent.click(pencil);
    expect(screen.queryByLabelText("Edit name for Unknown")).toBeNull();
  });

  it("names the reason in the DOM at all times, and reveals it on click", () => {
    currentRow = makeRow({
      level: "manufacturer",
      value: "Unknown",
      metadata: { isBrandUnknown: true },
    });
    renderPanel();

    const pencil = screen.getByRole("button", { name: "Rename Unknown" });
    const reason = document.getElementById(
      pencil.getAttribute("aria-describedby")!,
    )!;
    // In the DOM before the reveal, so a screen reader hears it without one.
    expect(reason.textContent).toBe(
      "Unknown is where sets with no known brand wait — it can't be renamed.",
    );
    expect(reason.className).toContain("sr-only");

    fireEvent.click(pencil);
    expect(reason.className).not.toContain("sr-only");
  });

  it("catches a flagged row still wearing the legacy 'All Brands' name", () => {
    // Found by the NB role flag, never by the name — the same rule the server
    // guard follows and the reason the un-renamed legacy row is frozen too.
    currentRow = makeRow({
      level: "manufacturer",
      value: "All Brands",
      metadata: { isBrandUnknown: true },
    });
    renderPanel();
    expect(
      screen.getByRole("button", { name: "Rename All Brands" }).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("leaves every other row's pencil exactly as it was", () => {
    // Including a manufacturer whose flag is an explicit `false` — NEO-237's
    // "an operator saying this IS a real brand", which the server honours too.
    for (const metadata of [undefined, { isBrandUnknown: false }]) {
      currentRow = makeRow({
        level: "manufacturer",
        value: "Topps",
        ...(metadata ? { metadata } : {}),
      });
      const { unmount } = renderPanel();
      const pencil = screen.getByRole("button", { name: "Rename Topps" });
      expect(pencil.getAttribute("aria-disabled")).toBeNull();
      fireEvent.click(pencil);
      expect(screen.getByLabelText("Edit name for Topps")).toBeTruthy();
      unmount();
    }
  });
});

/**
 * NEO-294 — the panel hands a completed move up to whoever owns the columns.
 * What the owner does with it is `SetSelector`'s business; that it is told at
 * all is the panel's.
 */
describe("SetAttributesPanel — reporting a completed move (NEO-294)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
    currentYearBrands = [
      { _id: "unknown-id", value: "Unknown", isCurrent: false },
      { _id: "bowman-id", value: "Bowman", isCurrent: false },
      { _id: "mfr-id", value: "Topps", isCurrent: true },
    ];
    mockMoveSetToBrand.mockResolvedValue({ movedTo: "Bowman" });
  });

  it("forwards the destination brand to onMoved", async () => {
    const onMoved = vi.fn();
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    renderPanel(undefined, onMoved);

    fireEvent.click(screen.getByRole("button", { name: "Move to another brand" }));
    fireEvent.click(screen.getByLabelText("Move to Bowman"));
    fireEvent.click(screen.getByRole("button", { name: "Yes, move it" }));

    await waitFor(() => expect(onMoved).toHaveBeenCalledWith("bowman-id"));
  });
});

/**
 * NEO-305 — "Make parallel of…" and "Promote to set": which rows carry them.
 * Each also asks the server whether it applies (mocked "yes" above); that
 * half, the dialogs and the refusals are covered in `MakeParallelControl`'s
 * and `PromoteToSetControl`'s own tests.
 */
describe("SetAttributesPanel — set ⇄ parallel row actions (NEO-305)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
  });

  it("offers Make parallel of… on a set row, beside the other set-row actions", () => {
    currentRow = makeRow({ level: "setName", value: "Bowman Blue" });
    renderPanel();
    const make = screen.getByRole("button", { name: "Make parallel of…" });
    const move = screen.getByRole("button", { name: "Move to another brand" });
    expect(make.parentElement).toBe(move.parentElement);
    expect(screen.queryByRole("button", { name: "Promote to set" })).toBeNull();
  });

  it.each(["insert", "parallel"])(
    "offers Promote to set on a %s-level row (NEO-306: parallels of inserts too), and nothing to make a parallel of",
    (level) => {
      currentRow = makeRow({ level, value: "Blue" });
      renderPanel();
      expect(screen.getByRole("button", { name: "Promote to set" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Make parallel of…" })).toBeNull();
    },
  );

  it.each(["sport", "year", "manufacturer", "variantType"])(
    "offers none of them at level %s",
    (level) => {
      currentRow = makeRow({ level, value: "Whatever" });
      renderPanel();
      expect(screen.queryByRole("button", { name: "Make parallel of…" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Make insert of…" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Promote to set" })).toBeNull();
    },
  );
});

/**
 * NEO-496 (Jason, 2026-11-12) — the set level opens the panel by default,
 * the official checklist first. Every other level keeps the caller's default
 * (collapsed in the set builder, NEO-38), and an operator's close on a set
 * holds for the tab session.
 */
describe("SetAttributesPanel — opens itself at the set level, checklist first (NEO-496)", () => {
  const OTHER_SET_ID = "selector-option-id-2" as unknown as typeof SELECTOR_OPTION_ID;
  const collapsedPanel = (id = SELECTOR_OPTION_ID) => (
    <SetAttributesPanel selectorOptionId={id} defaultCollapsed />
  );

  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens on a set even when the caller asks for collapsed, with the official checklist first", () => {
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    render(collapsedPanel());

    expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit attributes" })).toBeNull();
    const checklist = screen.getByRole("region", { name: "Official checklist" });
    // Above every attribute: before the "Set attributes" label and the first
    // attribute field in document order.
    for (const later of [
      screen.getByText("Set attributes"),
      screen.getByLabelText("Value for Release Date"),
    ]) {
      expect(
        checklist.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    // Under the panel's own heading, so the outline reads h3 then h4.
    const heading = screen.getByRole("heading", { name: /Attributes for 2024 Topps Chrome/ });
    expect(
      heading.compareDocumentPosition(checklist) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each(["sport", "year", "manufacturer", "variantType", "insert", "parallel"])(
    "keeps the caller's collapsed default at %s, with no checklist",
    (level) => {
      currentRow = makeRow({ level, value: "Whatever" });
      render(collapsedPanel());
      expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Hide attributes" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Official checklist" })).toBeNull();
    },
  );

  it("opens once a still-loading row turns out to be a set", () => {
    currentRow = undefined;
    const { rerender } = render(collapsedPanel());
    expect(screen.queryByRole("region", { name: "Set attributes panel" })).toBeNull();

    currentRow = makeRow({ level: "setName" });
    rerender(collapsedPanel());
    expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Official checklist" })).toBeTruthy();
  });

  it("an operator's close on a set holds for the session; other sets still open, and Edit attributes forgets it", () => {
    currentRow = makeRow({ level: "setName" });
    const first = render(collapsedPanel());
    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    first.unmount();

    // Back to the same set (a fresh mount): still closed.
    const again = render(collapsedPanel());
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    again.unmount();

    // A different set opens as usual.
    const other = render(collapsedPanel(OTHER_SET_ID));
    expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
    other.unmount();

    // Opening it again by hand clears the memory: the next visit opens.
    const reopen = render(collapsedPanel());
    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
    reopen.unmount();
    render(collapsedPanel());
    expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
  });

  it("the close holds when the selection moves away and back without a remount", () => {
    currentRow = makeRow({ level: "setName" });
    const { rerender } = render(collapsedPanel());
    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));

    currentRow = makeRow({ level: "variantType", value: "Base" });
    rerender(collapsedPanel(OTHER_SET_ID));
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();

    currentRow = makeRow({ level: "setName" });
    rerender(collapsedPanel());
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
  });

  it("a close below the set level is not remembered, and never closes the set", () => {
    currentRow = makeRow({ level: "insert", value: "Blue" });
    const { unmount } = render(collapsedPanel(OTHER_SET_ID));
    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));
    unmount();
    expect(window.sessionStorage.length).toBe(0);

    currentRow = makeRow({ level: "setName" });
    render(collapsedPanel());
    expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
  });

  it("with storage blocked, a set still opens by default and the toggle still works", () => {
    // Restored in finally: a Storage spy left behind breaks whichever test runs next
    // (seen under --sequence.shuffle).
    const blocked = () => {
      throw new Error("blocked");
    };
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    try {
      currentRow = makeRow({ level: "setName" });
      render(collapsedPanel());
      fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));
      expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
      expect(screen.getByRole("button", { name: "Hide attributes" })).toBeTruthy();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});

/**
 * NEO-496 (Jason, 2026-11-12) — the row's marketplace sources ("Multi-source
 * sets") live inside the panel's open body: hidden while it is collapsed,
 * which it is by default below the set level, and above the attributes when
 * it is open.
 */
describe("SetAttributesPanel — the sources sit inside the open panel (NEO-496)", () => {
  const SOURCES = (
    <section aria-label="Stand-in sources">
      <h4>Multi-source sets</h4>
    </section>
  );

  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
  });

  it("is hidden while the panel is collapsed, and shown once it is opened", () => {
    currentRow = makeRow({ level: "insert", value: "Anime" });
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed sources={SOURCES} />,
    );
    expect(screen.queryByRole("heading", { name: "Multi-source sets" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
    expect(screen.getByRole("heading", { name: "Multi-source sets" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));
    expect(screen.queryByRole("heading", { name: "Multi-source sets" })).toBeNull();
  });

  it("sits above the attributes, inside the panel's region", () => {
    currentRow = makeRow({ level: "parallel", value: "Anime Kanji" });
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={false} sources={SOURCES} />,
    );
    const region = screen.getByRole("region", { name: "Set attributes panel" });
    const sources = within(region).getByRole("region", { name: "Stand-in sources" });
    expect(
      sources.compareDocumentPosition(within(region).getByText("Set attributes")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("draws nothing extra when the owner has no sources to show", () => {
    currentRow = makeRow({ level: "insert", value: "Anime" });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={false} />);
    expect(screen.queryByRole("heading", { name: "Multi-source sets" })).toBeNull();
    expect(screen.getByText("Set attributes")).toBeTruthy();
  });
});

/**
 * NEO-496 (a11y audit) — one toggle for both states, so focus stays on it,
 * with `aria-expanded` and `aria-controls` naming the open body; and the
 * remembered closes are capped.
 */
describe("SetAttributesPanel — the attributes toggle keeps focus (NEO-496 a11y)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
  });

  it("stays the focused element across open and close, saying its state", () => {
    currentRow = makeRow({ level: "insert", value: "Anime" });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />);
    const toggle = screen.getByRole("button", { name: "Edit attributes" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // NEO-569: nothing is mounted for it to control while shut.
    expect(toggle.hasAttribute("aria-controls")).toBe(false);
    toggle.focus();

    fireEvent.click(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("button", { name: "Hide attributes" })).toBe(toggle);
    expect(toggle.textContent).toBe("Hide attributes ▴");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(body).not.toBeNull();
    expect(within(body as HTMLElement).getByText("Set attributes")).toBeTruthy();

    // Enter (the driver's synthetic key) closes it again, on the same element.
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("button", { name: "Edit attributes" })).toBe(toggle);
    expect(toggle.textContent).toBe("Edit attributes ▾");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.hasAttribute("aria-controls")).toBe(false);
  });

  it("keeps at most CLOSED_SETS_CAP closed sets, dropping the oldest", () => {
    const key = "nb.setAttributesClosedSets";
    const old = Array.from({ length: CLOSED_SETS_CAP }, (_, i) => `set-${i}`);
    window.sessionStorage.setItem(key, JSON.stringify(old));
    currentRow = makeRow({ level: "setName" });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />);
    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));

    const stored = JSON.parse(window.sessionStorage.getItem(key) ?? "[]") as string[];
    expect(stored).toHaveLength(CLOSED_SETS_CAP);
    expect(stored[stored.length - 1]).toBe(String(SELECTOR_OPTION_ID));
    expect(stored.includes("set-0")).toBe(false);
    expect(stored[0]).toBe("set-1");
  });
});

describe("SetAttributesPanel — Player on every card (NEO-528)", () => {
  const STUB = "Player on every card control (stub)";

  it.each([
    ["sport", "Baseball"],
    ["year", "2024"],
    ["manufacturer", "Topps"],
    ["setName", "2024 Topps Chrome"],
    ["variantType", "Base"],
    // A non-Base variant type holds inserts, not cards: still a row a value can live on.
    ["variantType", "Inserts"],
    ["insert", "Diamond Kings"],
    ["parallel", "Gold Refractor"],
  ])("shows the section at every level: %s %s", (level, value) => {
    currentRow = makeRow({ level, value });
    renderPanel();
    const stub = screen.getByLabelText(STUB);
    expect(stub.getAttribute("data-variant-id")).toBe(SELECTOR_OPTION_ID);
    expect(stub.getAttribute("data-level")).toBe(level);
    expect(stub.getAttribute("data-row-name")).toBe(value);
    expect(stub.getAttribute("data-sport-id")).toBe("sport-id");
    expect(stub.getAttribute("data-expanded")).toBe("true");
  });

  it("sits directly under League and Team, ahead of every other attribute", () => {
    currentRow = makeRow({ level: "insert", value: "Diamond Kings" });
    renderPanel();
    const stub = screen.getByLabelText(STUB);
    const team = screen.getByRole("group", { name: "Team" });
    // Team, then the section, with nothing between them.
    expect(team.compareDocumentPosition(stub) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // League and Team, side by side (NEO-569), close the toggle's body (the
    // `aria-controls` target, NEO-496), and the section follows that body: it
    // stays outside so a running ledger survives a collapse.
    const league = screen.getByLabelText("Set league row (stub)");
    const pair = team.parentElement!.parentElement!;
    expect(league.parentElement!.parentElement).toBe(pair);
    expect(pair.parentElement?.lastElementChild).toBe(pair);
    expect(pair.parentElement?.nextElementSibling).toBe(stub);
    // Every other attribute comes after it.
    const prefix = screen.getByLabelText("Value for Card prefix");
    expect(stub.compareDocumentPosition(prefix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps its notes to itself: the panel hands it no toast (its status line sits beside its actions)", () => {
    currentRow = makeRow({ level: "sport", value: "Baseball" });
    renderPanel();
    const stub = screen.getByLabelText(STUB);
    expect(stub.getAttribute("data-other-props")).toBe("");
  });

  it("stays mounted while the panel is collapsed, told so (a running ledger must not vanish)", () => {
    currentRow = makeRow({ level: "insert", value: "Diamond Kings" });
    render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={true}
      />,
    );
    expect(
      screen.getByLabelText(STUB).getAttribute("data-expanded"),
    ).toBe("false");
  });

  it("a ledger dismissed with the panel shut hands focus to Edit attributes", () => {
    currentRow = makeRow({ level: "insert", value: "Diamond Kings" });
    render(
      <SetAttributesPanel
        selectorOptionId={SELECTOR_OPTION_ID}
        defaultCollapsed={true}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Edit attributes" });
    const focus = vi.spyOn(toggle, "focus");
    fireEvent.click(screen.getByRole("button", { name: "Stub dismiss collapsed" }));
    expect(document.activeElement).toBe(toggle);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});

/**
 * NEO-569 — the set's League row: where the panel mounts it and what it hands
 * it. The row's own behaviour (chips, the add field, inheriting) is
 * SetLeagueRow.test.tsx's.
 */
describe("SetAttributesPanel — the League row (NEO-569)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const STUB = "Set league row (stub)";

  it("mounts beside Team at the set and every set-side level below it, with the panel's word for the level", () => {
    const cases: Array<[string, string]> = [
      ["setName", "Set"],
      ["variantType", "Variant"],
      ["insert", "Insert"],
      ["parallel", "Parallel"],
    ];
    for (const [level, label] of cases) {
      currentRow = makeRow({ level, value: `node-${level}` });
      currentChain = makeChain("Baseball");
      const { unmount } = renderPanel();

      const stub = screen.getByLabelText(STUB);
      expect(stub.getAttribute("data-option-id")).toBe(SELECTOR_OPTION_ID);
      expect(stub.getAttribute("data-level-label")).toBe(label);
      expect(stub.getAttribute("data-is-set")).toBe(String(level === "setName"));
      // The chain, so an inherited list can name the row it comes from.
      expect(stub.getAttribute("data-ancestors")).toBe(
        "Baseball>2024>Topps>2024 Topps Chrome",
      );
      // League first, Team beside it: the pair's first and second cells.
      const team = screen.getByRole("group", { name: "Team" });
      expect(
        stub.compareDocumentPosition(team) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(stub.parentElement!.nextElementSibling).toBe(team.parentElement);
      unmount();
    }
  });

  it("lays League and Team side by side on the panel's own width, wrapping League above Team when narrow", () => {
    currentRow = makeRow({ level: "setName" });
    currentChain = makeChain("Baseball");
    renderPanel();
    const leagueCell = screen.getByLabelText(STUB).parentElement!;
    const teamCell = screen.getByRole("group", { name: "Team" }).parentElement!;
    const pair = leagueCell.parentElement!;
    expect(teamCell.parentElement).toBe(pair);
    // flex-wrap with a basis, never a viewport breakpoint: the panel is
    // narrow inside the set builder's split view on any screen.
    expect(pair.className).toContain("flex-wrap");
    expect(pair.className).not.toMatch(/\b(sm|md|lg|xl):/);
    for (const cell of [leagueCell, teamCell]) {
      expect(cell.className).toContain("basis-64");
      expect(cell.className).toContain("flex-1");
      expect(cell.className).toContain("min-w-0");
    }
    expect(pair.firstElementChild).toBe(leagueCell);
    expect(pair.lastElementChild).toBe(teamCell);
  });

  it("is not on sport, year or manufacturer rows", () => {
    for (const level of ["sport", "year", "manufacturer"]) {
      currentRow = makeRow({ level, value: `node-${level}` });
      currentChain = makeChain("Baseball");
      const { unmount } = renderPanel();
      expect(screen.queryByLabelText(STUB)).toBeNull();
      unmount();
    }
  });

  it("speaks through the panel's toasts: Saving, Saved League, and a failure in the alert", async () => {
    currentRow = makeRow({ level: "setName" });
    currentChain = makeChain("Baseball");
    renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Stub saving league" }));
    expect(screen.getByRole("status").textContent).toBe("Saving League…");

    fireEvent.click(screen.getByRole("button", { name: "Stub saved league" }));
    expect(screen.getByRole("status").textContent).toBe("Saved League");

    fireEvent.click(screen.getByRole("button", { name: "Stub failed league" }));
    expect(alertTexts()).toContain("Failed: No such league");
  });

  it("is not drawn while the panel is collapsed", () => {
    currentRow = makeRow({ level: "insert", value: "Stars" });
    currentChain = makeChain("Baseball");
    render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />,
    );
    expect(screen.queryByLabelText(STUB)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// NEO-556 — No Team, the Team row's third answer
// ---------------------------------------------------------------------------

describe("SetAttributesPanel — No Team (NEO-556)", () => {
  const NOTHING_FOLLOWS = {
    nodesFollowing: 0,
    cardsFollowing: 0,
    cardsStaying: 0,
    cardsOverridden: 0,
    cardsTeamless: 0,
    cardsPendingName: 0,
    cardsCarryingCurrent: 0,
    truncated: false,
  };
  const BULLS = { _id: "team-bulls", name: "Bulls", location: "Durham" };
  const NO_TEAM = { setAt: 1, setByUserId: "admin-1" };
  const toggle = () => screen.getByRole("button", { name: NO_TEAM_LABELS.everyCard });

  function armPreview(preview: typeof NOTHING_FOLLOWS) {
    mockConvexQuery.mockImplementation(async (ref: string) => {
      if (ref === "getSelectorOptionTeamCascadePreview") return preview;
      if (ref === "teams.getManyByIds") return [BULLS];
      throw new Error(`unexpected convex.query(${ref})`);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSelectorOptionTeams.mockResolvedValue(null);
    currentHoldings = { holds: [], protected: false };
    currentTeamRows = undefined;
    currentChain = makeChain("Baseball");
    pickNext = "team-bulls";
    armPreview(NOTHING_FOLLOWS);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers No Team on the Team row, named for new cards here, unpressed on an unset row", () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
  });

  // The group and the picker trigger say what a picked team reaches; the
  // toggle has its own description, in both states.
  const teamGroup = () => screen.getByRole("group", { name: "Team" });
  const describedText = (el: HTMLElement) =>
    document.getElementById(el.getAttribute("aria-describedby")!)?.textContent;

  it("describes the toggle as No Team when it is off, and leaves the group and trigger on the team sentence", () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();
    expect(describedText(toggle())).toBe(
      "New cards with nothing naming a team get No Team.",
    );
    expect(describedText(teamGroup())).toBe("Every card in this set gets this team.");
    expect(describedText(screen.getByLabelText(PICK))).toBe(
      "Every card in this set gets this team.",
    );
    expect(toggle().getAttribute("aria-describedby")).not.toBe(
      teamGroup().getAttribute("aria-describedby"),
    );
  });

  it("describes the toggle with the on-state sentence when No Team is on", () => {
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    renderPanel();
    const on = "No Team: new cards with nothing naming a team get it. Pick a team to replace it.";
    expect(describedText(toggle())).toBe(on);
    expect(describedText(teamGroup())).toBe(on);
  });

  it("saves No Team straight away when nothing beneath follows and no card carries a team being replaced", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    renderPanel();

    fireEvent.click(toggle());

    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: [],
        noTeam: true,
      });
    });
    expect(mockConvexQuery).toHaveBeenCalledWith("getSelectorOptionTeamCascadePreview", {
      selectorOptionId: SELECTOR_OPTION_ID,
      teamIds: [],
      noTeam: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(NO_TEAM_SAVED_TOAST)).toBeTruthy();
  });

  it("asks first when checklists beneath follow, and saves on Yes", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armPreview({ ...NOTHING_FOLLOWS, nodesFollowing: 3 });
    renderPanel();

    fireEvent.click(toggle());

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Set this set to No Team?")).toBeTruthy();
    expect(within(dialog).getByText(/3 checklists under this set switch to No Team too\./)).toBeTruthy();
    // Pending while the question is open: the toggle already reads pressed.
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    // Setting an answer, not taking one away: the green yes beside a pink
    // Cancel, as the Mark confirm that follows it shows.
    const fill = (el: HTMLElement) => el.style.getPropertyValue("--nb-fill");
    expect(fill(within(dialog).getByRole("button", { name: "Yes, set No Team" }))).toBe("var(--neon-green)");
    expect(fill(within(dialog).getByRole("button", { name: "Cancel" }))).toBe("var(--neon-pink)");

    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, set No Team" }));
    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: [],
        noTeam: true,
      });
    });
  });

  it("Cancel on the question saves nothing and the toggle reads the row again", async () => {
    currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"] });
    currentTeamRows = [BULLS];
    armPreview({ ...NOTHING_FOLLOWS, cardsCarryingCurrent: 28 });
    renderPanel();

    fireEvent.click(toggle());
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/28 cards keep Durham Bulls\./)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockSetSelectorOptionTeams).not.toHaveBeenCalled();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("team-picker-value").textContent).toBe("team-bulls");
  });

  it("a stored No Team shows pressed; pressing it clears the row (no No Team, no teams)", async () => {
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    renderPanel();

    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle());

    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: [],
      });
    });
    const args = mockSetSelectorOptionTeams.mock.calls[0][0] as { noTeam?: boolean };
    expect(args.noTeam).toBeUndefined();
    expect(await screen.findByText(NO_TEAM_CLEARED_TOAST)).toBeTruthy();
  });

  it("picking a team over a stored No Team previews that team and shows No Team off while it is asked", async () => {
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    let release: (v: typeof NOTHING_FOLLOWS) => void = () => {};
    mockConvexQuery.mockImplementation((ref: string) => {
      if (ref === "getSelectorOptionTeamCascadePreview") {
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      if (ref === "teams.getManyByIds") return Promise.resolve([BULLS]);
      throw new Error(`unexpected convex.query(${ref})`);
    });
    renderPanel();

    fireEvent.click(screen.getByLabelText(PICK));
    await waitFor(() => expect(toggle().getAttribute("aria-pressed")).toBe("false"));
    expect(mockConvexQuery).toHaveBeenCalledWith("getSelectorOptionTeamCascadePreview", {
      selectorOptionId: SELECTOR_OPTION_ID,
      teamIds: ["team-bulls"],
    });

    await act(async () => release(NOTHING_FOLLOWS));
    await waitFor(() => {
      expect(mockSetSelectorOptionTeams).toHaveBeenCalledWith({
        selectorOptionId: SELECTOR_OPTION_ID,
        teamIds: ["team-bulls"],
      });
    });
  });

  it("a collapsed panel does not summarise No Team (NEO-569); the open Team row says it", () => {
    // An insert, so `defaultCollapsed` holds (the set level opens itself).
    currentRow = makeRow({ level: "insert", noTeamDefault: NO_TEAM });
    const { unmount } = render(
      <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />,
    );
    expect(screen.queryByText("No Team")).toBeNull();
    expect(screen.queryByText("Team:")).toBeNull();
    unmount();

    renderPanel();
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
  });

  it("a row carrying a team (even with a stray No Team) reads as its team, never No Team", () => {
    currentRow = makeRow({ level: "setName", teamIds: ["team-bulls"], noTeamDefault: NO_TEAM });
    currentTeamRows = [BULLS];
    renderPanel();
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    // The stub draws only for a No Team row.
    expect(screen.queryByLabelText("No Team cards control (stub)")).toBeNull();
  });

  it("hands the run control the row and its No Team state, at the Team levels only", () => {
    currentRow = makeRow({ level: "insert", value: "Diamond Kings", noTeamDefault: NO_TEAM });
    renderPanel();
    const stub = screen.getByLabelText("No Team cards control (stub)");
    expect(stub.getAttribute("data-selector-option-id")).toBe(SELECTOR_OPTION_ID);
    expect(stub.getAttribute("data-is-no-team")).toBe("true");
    expect(stub.getAttribute("data-expanded")).toBe("true");
  });

  it.each(["sport", "year", "manufacturer"])("has no run control at %s", (level) => {
    currentRow = makeRow({ level, value: `node-${level}`, noTeamDefault: NO_TEAM });
    renderPanel();
    expect(screen.queryByLabelText("No Team cards control (stub)")).toBeNull();
  });

  it("a dismissed run hands focus to the No Team toggle while expanded", () => {
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Stub No Team dismiss" }));
    expect(document.activeElement).toBe(toggle());
  });

  it("a dismissed run never reaches into another panel's Team row", () => {
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    // Another panel's toggle, earlier in the document, with the same name.
    const stray = document.createElement("button");
    stray.setAttribute("aria-label", NO_TEAM_LABELS.everyCard);
    document.body.prepend(stray);
    try {
      renderPanel();
      fireEvent.click(screen.getByRole("button", { name: "Stub No Team dismiss" }));
      expect(document.activeElement).not.toBe(stray);
      expect(document.activeElement?.closest('[role="group"][aria-labelledby]')).toBeTruthy();
    } finally {
      stray.remove();
    }
  });

  it("a dismissed run lands on Hide attributes when the toggle is disabled (a cascade in flight)", () => {
    currentRow = makeRow({
      level: "setName",
      noTeamDefault: NO_TEAM,
      teamCascadeStartedAt: Date.now() - 5_000,
    });
    renderPanel();
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Stub No Team dismiss" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide attributes" }));
  });

  it("after a straight No Team save, focus rests on the toggle once the row is free again", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    mockSetSelectorOptionTeams.mockImplementation(async () => {
      currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
      return null;
    });
    renderPanel();
    toggle().focus();
    fireEvent.click(toggle());
    await waitFor(() => expect(mockSetSelectorOptionTeams).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    expect((toggle() as HTMLButtonElement).disabled).toBe(false);
  });

  it("after a confirmed No Team save that leaves the row in flight, focus rests on the Team row, never <body>", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    armPreview({ ...NOTHING_FOLLOWS, nodesFollowing: 3 });
    // The save schedules the node pass: the row comes back in flight, so the
    // toggle is disabled when focus is parked.
    mockSetSelectorOptionTeams.mockImplementation(async () => {
      currentRow = makeRow({
        level: "setName",
        noTeamDefault: NO_TEAM,
        teamCascadeStartedAt: Date.now(),
      });
      return null;
    });
    const { rerender } = renderPanel();
    fireEvent.click(toggle());
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Yes, set No Team" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const group = screen.getByRole("group", { name: "Team" });
    await waitFor(() => expect(document.activeElement).toBe(group));
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
    expect(within(group).getByRole("status").textContent).toBe("Applying to cards…");

    // The cascade's last chunk clears the field: the toggle is free again and
    // focus goes back to it from the row.
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    rerender(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={false} />);
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    expect((toggle() as HTMLButtonElement).disabled).toBe(false);
  });

  it("a focused toggle that the save disables hands focus to its row, and gets it back after", async () => {
    currentRow = makeRow({ level: "setName", teamIds: [] });
    let release: () => void = () => {};
    mockSetSelectorOptionTeams.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          release = () => {
            currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
            resolve(null);
          };
        }),
    );
    renderPanel();
    toggle().focus();
    fireEvent.click(toggle());
    await waitFor(() => expect(mockSetSelectorOptionTeams).toHaveBeenCalled());
    // Busy: the toggle is disabled, and focus is on the row, not <body>.
    expect((toggle() as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Team" }));
    await act(async () => release());
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
  });

  it("when a No Team save's cascade finishes, the line speaks of checklists, never 'Team applied to cards'", async () => {
    currentRow = makeRow({
      level: "setName",
      noTeamDefault: NO_TEAM,
      teamCascadeStartedAt: Date.now() - 5_000,
    });
    const { rerender } = renderPanel();
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    rerender(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={false} />);
    expect(await screen.findByText("No Team applied to the checklists under this set")).toBeTruthy();
    expect(noTeamAppliedToast("Insert")).toBe("No Team applied to the checklists under this insert");
  });

  it("the finish toast comes down when the Mark confirm opens, rather than sitting over it", async () => {
    currentRow = makeRow({
      level: "setName",
      noTeamDefault: NO_TEAM,
      teamCascadeStartedAt: Date.now() - 5_000,
    });
    const { rerender } = renderPanel();
    currentRow = makeRow({ level: "setName", noTeamDefault: NO_TEAM });
    rerender(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed={false} />);
    const finish = "No Team applied to the checklists under this set";
    expect(await screen.findByText(finish)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stub No Team mark offer" }));
    await waitFor(() => expect(screen.queryByText(finish)).toBeNull());
    expect(screen.queryByText("Team applied to cards")).toBeNull();
  });
});

describe("teamHintCopy with No Team on (NEO-556)", () => {
  it("says what No Team does and how to replace it, at every level", () => {
    const on = "No Team: new cards with nothing naming a team get it. Pick a team to replace it.";
    expect(teamHintCopy("setName", true)).toBe(on);
    expect(teamHintCopy("insert", true)).toBe(on);
    // NEO-569: off, it is the one sentence the screen does not show.
    expect(teamHintCopy("insert")).toBe("Every card in this insert gets this team.");
  });
});

describe("setNoTeamConfirmCopy (NEO-556)", () => {
  it("says what new cards get, what follows, what stays, and the next step", () => {
    expect(
      setNoTeamConfirmCopy({
        levelLabel: "Set",
        preview: { nodesFollowing: 1, cardsCarryingCurrent: 1 },
        currentTeamNames: "Durham Bulls",
      }),
    ).toEqual({
      title: "Set this set to No Team?",
      description:
        "New cards with nothing naming a team get No Team. 1 checklist under this set switches to No Team too. 1 card keeps Durham Bulls. Cards already here stay as they are; you can mark the teamless ones next.",
    });
  });

  it("drops the parts with nothing in them", () => {
    expect(
      setNoTeamConfirmCopy({
        levelLabel: "Insert",
        preview: { nodesFollowing: 0, cardsCarryingCurrent: 0 },
        currentTeamNames: null,
      }).description,
    ).toBe(
      "New cards with nothing naming a team get No Team. Cards already here stay as they are; you can mark the teamless ones next.",
    );
  });
});

/**
 * NEO-569 (Jason, 2026-11-17) — the shut panel is one compact line: its title
 * and the "Edit attributes" toggle, nothing else. The pencil, the Base tag,
 * the delete, the breadcrumb, the team livery, the No Team summary and the
 * Set actions all come back with the open panel, in the places they sat.
 */
describe("SetAttributesPanel — the collapsed panel shows only its title and toggle (NEO-569)", () => {
  const NO_TEAM = { setAt: 1, setByUserId: "admin-1" };
  const BULLS = {
    _id: "team-bulls",
    name: "Bulls",
    location: "Durham",
    colors: { primary: "#4A9EFF", secondary: "#f5a623" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
    currentInsertEligibility = { eligible: true };
    currentPromotionEligibility = {
      eligible: true,
      links: [{ slot: "s0", label: "Bowman Blue" }],
    };
    currentTeamRows = [BULLS];
  });

  /** A set opens itself (NEO-496); close it the way an operator does. */
  function renderShutSet() {
    currentRow = makeRow({
      level: "setName",
      value: "Bowman Blue",
      teamIds: ["team-bulls"],
    });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />);
    fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));
  }

  const BREADCRUMB = "Baseball › 2024 › Topps › 2024 Topps Chrome";

  it("a shut set draws the title and the toggle, and nothing else of the header", () => {
    renderShutSet();
    const region = screen.getByRole("region", { name: "Set attributes panel" });

    expect(
      within(region).getByRole("heading", { name: "Attributes for Bowman Blue (Set)" }),
    ).toBeTruthy();
    // Exactly one button in the header: the toggle. (The panel's other
    // buttons are the bulk controls' stubs, kept mounted for a running ledger.)
    const header = within(region)
      .getByRole("heading", { name: "Attributes for Bowman Blue (Set)" })
      .closest("div.justify-between") as HTMLElement;
    expect(within(header).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit attributes",
    ]);

    expect(within(region).queryByRole("button", { name: "Rename Bowman Blue" })).toBeNull();
    expect(within(region).queryByLabelText("Delete Bowman Blue")).toBeNull();
    expect(within(region).queryByTitle(BREADCRUMB)).toBeNull();
    expect(within(region).queryByText(BREADCRUMB)).toBeNull();
    expect(within(region).queryByText("Bulls")).toBeNull();
    expect(within(region).queryByText("Team:")).toBeNull();
    expect(within(region).queryByRole("group", { name: "Set actions" })).toBeNull();
    expect(within(region).queryByRole("group", { name: "Team" })).toBeNull();
  });

  it("it is the compact box: less padding than the open panel, the toggle on the title's line", () => {
    renderShutSet();
    const region = screen.getByRole("region", { name: "Set attributes panel" });
    expect(region.classList.contains("py-2")).toBe(true);
    expect(region.classList.contains("p-4")).toBe(false);
    const toggle = screen.getByRole("button", { name: "Edit attributes" });
    expect(toggle.parentElement?.classList.contains("items-center")).toBe(true);

    fireEvent.click(toggle);
    expect(region.classList.contains("p-4")).toBe(true);
    expect(region.classList.contains("py-2")).toBe(false);
    expect(
      screen.getByRole("button", { name: "Hide attributes" }).parentElement?.classList.contains(
        "items-start",
      ),
    ).toBe(true);
  });

  it("Edit attributes brings the pencil, delete, breadcrumb and Set actions back", () => {
    renderShutSet();
    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));

    const region = screen.getByRole("region", { name: "Set attributes panel" });
    const heading = within(region).getByRole("heading", {
      name: "Attributes for Bowman Blue (Set)",
    });
    const titleLine = heading.parentElement!;
    expect(within(titleLine).getByRole("button", { name: "Rename Bowman Blue" })).toBeTruthy();
    expect(within(titleLine).getByLabelText("Delete Bowman Blue")).toBeTruthy();
    expect(within(region).getByTitle(BREADCRUMB).textContent).toBe(BREADCRUMB);
    expect(
      within(within(region).getByRole("group", { name: "Set actions" }))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Move to another brand", "Make parallel of…", "Make insert of…"]);
    // The Team row is the one place the team is said.
    expect(within(region).getByRole("group", { name: "Team" })).toBeTruthy();
  });

  it("the toggle keeps focus when it closes the panel", () => {
    renderShutSet();
    const toggle = screen.getByRole("button", { name: "Edit attributes" });
    toggle.focus();
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.hasAttribute("aria-controls")).toBe(false);
  });

  it("a shut No Team row has no summary on the bar; the Team row has it when open", () => {
    currentRow = makeRow({ level: "insert", value: "Anime", noTeamDefault: NO_TEAM });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />);
    expect(screen.queryByText("No Team")).toBeNull();
    expect(screen.queryByText("Team:")).toBeNull();
  });

  it("a shut parallel's Promote to set is hidden, and returns on Edit attributes", () => {
    currentRow = makeRow({ level: "parallel", value: "Bowman Blue" });
    render(<SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />);
    expect(screen.queryByRole("group", { name: "Set actions" })).toBeNull();
    expect(screen.queryByLabelText("Delete Bowman Blue")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit attributes" }));
    expect(screen.getByLabelText("Delete Bowman Blue")).toBeTruthy();
    expect(screen.getByRole("group", { name: "Set actions" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// NEO-569 — the panel stays open while a rename or a delete is in flight, and
// the shut toggle says the set's team
// ---------------------------------------------------------------------------

describe("SetAttributesPanel — held open by a rename or a delete (NEO-569)", () => {
  const BULLS = { _id: "team-bulls", name: "Bulls", location: "Durham" };
  const KNIGHTS = { _id: "team-knights", name: "Knights", location: "Charlotte" };

  const hide = () => screen.getByRole("button", { name: "Hide attributes" });

  beforeEach(() => {
    vi.clearAllMocks();
    mockRenameSelectorOption.mockResolvedValue({ success: true });
    mockDeleteSelectorOption.mockResolvedValue({ deleted: true });
    currentRow = makeRow({ level: "setName", value: "2024 Topps Chrome" });
    currentChain = makeChain("Baseball");
    currentHoldings = { holds: [], protected: false };
    currentTeamRows = undefined;
  });

  // NEO-667 (Jason, 2026-11-25): the rename field opens where the title is,
  // holding the current name, instead of beside the title.
  describe("rename in place (NEO-667)", () => {
    const TITLE = { name: "Attributes for 2024 Topps Chrome (Set)" };

    it("swaps the title for a text area holding the name, and the title returns when it closes", () => {
      renderPanel();
      expect(screen.getByRole("heading", TITLE)).toBeTruthy();

      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));

      const field = screen.getByLabelText("Edit name for 2024 Topps Chrome") as HTMLTextAreaElement;
      expect(field.tagName).toBe("TEXTAREA");
      expect(field.value).toBe("2024 Topps Chrome");
      expect(document.activeElement).toBe(field);
      // The heading stays mounted for a screen reader, but is visually hidden.
      expect(screen.getByRole("heading", TITLE).className).toContain("sr-only");

      fireEvent.keyDown(field, { key: "Escape" });
      expect(screen.getByRole("heading", TITLE).className).not.toContain("sr-only");

      expect(screen.getByRole("heading", TITLE)).toBeTruthy();
      expect(screen.queryByLabelText("Edit name for 2024 Topps Chrome")).toBeNull();
      expect(mockRenameSelectorOption).not.toHaveBeenCalled();
    });

    it("Enter saves the edited name", async () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const field = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(field, { target: { value: "2024 Topps Chrome Update" } });
      fireEvent.keyDown(field, { key: "Enter" });

      await waitFor(() =>
        expect(mockRenameSelectorOption).toHaveBeenCalledWith(
          expect.objectContaining({ value: "2024 Topps Chrome Update" }),
        ),
      );
    });

    it("a refused rename keeps the field in the title's place with its reason, and no title", async () => {
      mockRenameSelectorOption.mockRejectedValueOnce(
        new Error('Another set here is already called "Update"'),
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const field = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(field, { target: { value: "Update" } });
      fireEvent.keyDown(field, { key: "Enter" });

      await screen.findByText(/already called/);
      expect(screen.getByLabelText("Edit name for 2024 Topps Chrome")).toBe(field);
      expect(screen.getByRole("heading", TITLE).className).toContain("sr-only");
    });
  });

  describe("rename", () => {
    it("pressing Hide attributes while the name field is open does not shut the panel or lose the field", () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(input, { target: { value: "2024 Topps Chrome Update" } });

      fireEvent.click(hide());

      expect(hide().getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByLabelText("Edit name for 2024 Topps Chrome")).toBe(input);
      expect((input as HTMLTextAreaElement).value).toBe("2024 Topps Chrome Update");
      // Held-open is not disabled: the toggle stays a live, focusable button.
      expect(hide().getAttribute("aria-disabled")).toBeNull();
    });

    it("keeps a refused rename's reason, and the typed name, when the toggle is pressed", async () => {
      mockRenameSelectorOption.mockRejectedValueOnce(
        new Error('Another set here is already called "Update"'),
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(input, { target: { value: "Update" } });
      // What pressing the toggle does first: the field blurs and commits.
      fireEvent.blur(input);
      const reason = await screen.findByText(/already called/);

      fireEvent.click(hide());

      expect(hide().getAttribute("aria-expanded")).toBe("true");
      expect(reason.isConnected).toBe(true);
      // The refused press is not silent: focus goes to the field, whose
      // aria-describedby reads the reason, instead of staying on the toggle.
      const field = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      expect(document.activeElement).toBe(field);
      expect(field.getAttribute("aria-describedby")).toBe(reason.id);
      expect(alertTexts()).toContain('Another set here is already called "Update"');
      expect((screen.getByLabelText("Edit name for 2024 Topps Chrome") as HTMLTextAreaElement).value).toBe("Update");
    });

    it("holds through the save's round trip, then lets the panel shut once it lands", async () => {
      let finish: (v: unknown) => void = () => {};
      mockRenameSelectorOption.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(input, { target: { value: "Update" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(hide());
      expect(hide().getAttribute("aria-expanded")).toBe("true");

      await act(async () => finish({ success: true }));
      // Saved: the pencil is back and nothing holds the panel any more.
      const pencil = await screen.findByLabelText("Rename 2024 Topps Chrome");
      expect(document.activeElement).toBe(pencil);
      fireEvent.click(hide());
      expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    });

    it("a press while the save is in flight sends focus to the name field", async () => {
      let finish: (v: unknown) => void = () => {};
      mockRenameSelectorOption.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.change(input, { target: { value: "Update" } });
      fireEvent.keyDown(input, { key: "Enter" });
      act(() => hide().focus());
      expect(document.activeElement).toBe(hide());

      fireEvent.click(hide());

      expect(document.activeElement).toBe(input);
      await act(async () => finish({ success: true }));
    });

    it("pressing Hide with the field open and unchanged shuts the panel and parks focus on the toggle, not <body>", () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      expect(document.activeElement).toBe(input);

      // What a real press does: the toggle takes focus, the field blurs and
      // (nothing typed) cancels, the pencil comes back and takes focus; then
      // the click shuts the panel and the pencil unmounts under it.
      act(() => hide().focus());
      expect(screen.queryByLabelText("Edit name for 2024 Topps Chrome")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Hide attributes" }));

      const edit = screen.getByRole("button", { name: "Edit attributes" });
      expect(screen.queryByLabelText("Rename 2024 Topps Chrome")).toBeNull();
      expect(document.activeElement).toBe(edit);
    });

    it("an Escape ends the hold: the panel shuts on the next press", () => {
      renderPanel();
      fireEvent.click(screen.getByLabelText("Rename 2024 Topps Chrome"));
      const input = screen.getByLabelText("Edit name for 2024 Topps Chrome");
      fireEvent.keyDown(input, { key: "Escape" });

      fireEvent.click(hide());

      expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    });
  });

  describe("delete", () => {
    const toggle = () => screen.getByRole("button", { name: /^(Hide|Edit) attributes$/ });

    it("makes the toggle inert, and ignores a press, while the confirm is open; Cancel releases both", async () => {
      renderPanel();
      expect(toggle().hasAttribute("inert")).toBe(false);

      fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
      await screen.findByRole("dialog");
      await waitFor(() => expect(toggle().hasAttribute("inert")).toBe(true));

      // A press that reaches the handler anyway (a virtual cursor) is a no-op.
      fireEvent.click(toggle());
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(toggle().getAttribute("aria-expanded")).toBe("true");

      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(toggle().hasAttribute("inert")).toBe(false);
      fireEvent.click(toggle());
      expect(screen.getByRole("button", { name: "Edit attributes" })).toBeTruthy();
    });

    it("keeps 'Deleting…' on screen while the delete is in flight", async () => {
      let finish: (v: unknown) => void = () => {};
      mockDeleteSelectorOption.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      renderPanel();
      fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Yes, delete" }));
      await within(screen.getByRole("dialog")).findByText("Deleting…");

      fireEvent.click(toggle());

      expect(toggle().getAttribute("aria-expanded")).toBe("true");
      expect(within(screen.getByRole("dialog")).getByText("Deleting…")).toBeTruthy();
      await act(async () => finish({ deleted: true }));
    });

    it("keeps a refused delete's error on screen when the toggle is pressed", async () => {
      mockDeleteSelectorOption.mockRejectedValueOnce({
        data: {
          code: "SELECTOR_ROW_NOT_EMPTY",
          holds: [{ kind: "cards", count: 4, examples: ["#1"] }],
        },
      });
      renderPanel();
      fireEvent.click(screen.getByLabelText("Delete 2024 Topps Chrome"));
      fireEvent.click(await screen.findByRole("button", { name: "Yes, delete" }));
      await waitFor(() =>
        expect(alertTexts()).toContain("Holds 4 cards — delete what is below it first"),
      );

      fireEvent.click(toggle());

      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
    });
  });

  describe("the shut toggle says the set's team (not drawn)", () => {
    const shut = () =>
      render(
        <SetAttributesPanel selectorOptionId={SELECTOR_OPTION_ID} defaultCollapsed />,
      );
    const edit = () => screen.getByRole("button", { name: "Edit attributes" });
    const described = () => {
      const id = edit().getAttribute("aria-describedby");
      return id ? document.getElementById(id) : null;
    };

    it("describes the toggle with the team's full name, in an sr-only node, not on screen", () => {
      currentRow = makeRow({ level: "insert", teamIds: ["team-bulls"] });
      currentTeamRows = [BULLS];
      shut();

      const note = described();
      expect(note?.textContent).toBe("Team: Durham Bulls");
      expect(note?.className).toContain("sr-only");
      // The closed bar shows the title and the toggle only.
      expect(screen.queryByText("Team: Durham Bulls")?.className).toContain("sr-only");
    });

    it("names every team of a multi-team set", () => {
      currentRow = makeRow({ level: "insert", teamIds: ["team-bulls", "team-knights"] });
      currentTeamRows = [BULLS, KNIGHTS];
      shut();

      expect(described()?.textContent).toBe("Team: Durham Bulls and Charlotte Knights");
    });

    it("says No Team for a No Team set", () => {
      currentRow = makeRow({
        level: "insert",
        noTeamDefault: { setAt: 1, setByUserId: "u" },
      });
      shut();

      expect(described()?.textContent).toBe("Team: No Team");
    });

    it("gives the toggle no description while only some of the set's teams have resolved", () => {
      currentRow = makeRow({ level: "insert", teamIds: ["team-bulls", "team-knights"] });
      currentTeamRows = [BULLS];
      shut();

      expect(edit().hasAttribute("aria-describedby")).toBe(false);
    });

    it("gives the toggle no description when the set has no team default", () => {
      currentRow = makeRow({ level: "insert" });
      shut();

      expect(edit().hasAttribute("aria-describedby")).toBe(false);
    });

    it("gives the toggle no description once the panel is open", () => {
      currentRow = makeRow({ level: "insert", teamIds: ["team-bulls"] });
      currentTeamRows = [BULLS];
      shut();
      fireEvent.click(edit());

      expect(
        screen.getByRole("button", { name: "Hide attributes" }).hasAttribute("aria-describedby"),
      ).toBe(false);
    });
  });
});

// NEO-426 — the sport row's "No teams in this sport" pressed toggle.
describe("SetAttributesPanel — No teams in this sport (NEO-426)", () => {
  const FLAG = { setAt: 1, setByUserId: "user-1" };
  const NAME = "No teams in this sport";

  beforeEach(() => {
    mockSetTeamlessSport.mockReset();
    mockSetTeamlessSport.mockResolvedValue(null);
  });

  it("is a pressed button inside a 'Set feature No teams in this sport' cell, off until the sport is flagged", () => {
    currentRow = makeRow({ level: "sport", value: "Pokemon" });
    currentChain = [];
    renderPanel();
    expect(screen.getByLabelText("Set feature No teams in this sport")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: NAME });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    // Not a switch, and the cell never reads like the team default's.
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByLabelText("Set feature Team")).toBeNull();
  });

  it("reads pressed when the sport row carries the flag", () => {
    currentRow = makeRow({ level: "sport", value: "Pokemon", teamlessSport: FLAG });
    currentChain = [];
    renderPanel();
    expect(screen.getByRole("button", { name: NAME }).getAttribute("aria-pressed")).toBe("true");
  });

  it.each(["year", "manufacturer", "setName", "variantType", "insert", "parallel"])(
    "is not on a %s row",
    (level) => {
      currentRow = makeRow({ level, value: "x", teamlessSport: FLAG });
      currentChain = makeChain("Baseball");
      renderPanel();
      expect(screen.queryByRole("button", { name: NAME })).toBeNull();
      expect(screen.queryByLabelText("Set feature No teams in this sport")).toBeNull();
    },
  );

  it("pressing it on calls setTeamlessSport({ sportId, teamless: true }) and says so once the server answers", async () => {
    currentRow = makeRow({ level: "sport", value: "Pokemon" });
    currentChain = [];
    renderPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: NAME }));
    });
    await waitFor(() => {
      expect(mockSetTeamlessSport).toHaveBeenCalledWith({
        sportId: SELECTOR_OPTION_ID,
        teamless: true,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByText("Marked — new cards of Pokemon people save with No Team"),
      ).toBeTruthy();
    });
    // A confirmation: it speaks politely, in the status region, not the alert.
    const toast = screen.getByText("Marked — new cards of Pokemon people save with No Team");
    expect(toast.closest('[role="status"]')).not.toBeNull();
    expect(toast.closest('[role="alert"]')).toBeNull();
  });

  it("falls back to 'this sport's people' while the row's name has not loaded", async () => {
    currentRow = makeRow({ level: "sport", value: "" });
    currentChain = [];
    renderPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: NAME }));
    });
    await waitFor(() => {
      expect(
        screen.getByText("Marked — new cards of this sport's people save with No Team"),
      ).toBeTruthy();
    });
  });

  it("pressing it off calls setTeamlessSport({ teamless: false })", async () => {
    currentRow = makeRow({ level: "sport", value: "Pokemon", teamlessSport: FLAG });
    currentChain = [];
    renderPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: NAME }));
    });
    await waitFor(() => {
      expect(mockSetTeamlessSport).toHaveBeenCalledWith({
        sportId: SELECTOR_OPTION_ID,
        teamless: false,
      });
    });
    await waitFor(() => {
      expect(
        screen.getByText("Cleared — new cards of Pokemon people ask for a team again"),
      ).toBeTruthy();
    });
  });

  it("Enter presses it from the keyboard", async () => {
    currentRow = makeRow({ level: "sport", value: "Pokemon" });
    currentChain = [];
    renderPanel();
    const toggle = screen.getByRole("button", { name: NAME });
    toggle.focus();
    await act(async () => {
      fireEvent.keyDown(toggle, { key: "Enter" });
    });
    await waitFor(() => {
      expect(mockSetTeamlessSport).toHaveBeenCalledTimes(1);
    });
  });

  it("a refused write shows the failure toast and leaves the toggle where it was", async () => {
    mockSetTeamlessSport.mockRejectedValue(new Error("nope"));
    currentRow = makeRow({ level: "sport", value: "Pokemon" });
    currentChain = [];
    renderPanel();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: NAME }));
    });
    await waitFor(() => {
      expect(screen.getByText("Failed: Could not save No teams in this sport")).toBeTruthy();
    });
    // A failure is news to act on: the alert region, never the polite status.
    const failure = screen.getByText("Failed: Could not save No teams in this sport");
    expect(failure.closest('[role="alert"]')).not.toBeNull();
    expect(failure.closest('[role="status"]')).toBeNull();
    expect(screen.getByRole("button", { name: NAME }).getAttribute("aria-pressed")).toBe("false");
  });
});
