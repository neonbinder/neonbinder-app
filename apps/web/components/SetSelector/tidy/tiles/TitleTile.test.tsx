/**
 * NEO-645 callout 7 — "Listing title": pink and open over 80, blue when cut,
 * Regenerate, the inline set-name panel with its live preview, the variation
 * trim, and the purple notes.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: {
    selectorOptions: { updateCard: "updateCard", previewListingTitle: "previewListingTitle" },
    tidyCards: { applySetNameToTitles: "applySetNameToTitles", applyVariation: "applyVariation" },
    titleDrops: { setTitleDrop: "setTitleDrop" },
  },
}));
const mockUpdateCard = vi.fn();
const mockApplySetName = vi.fn();
const mockApplyVariation = vi.fn();
const mockSetTitleDrop = vi.fn();
let previewResult: unknown;
vi.mock("convex/react", () => ({
  useMutation: (ref: string) =>
    ref === "updateCard" ? mockUpdateCard : ref === "applySetNameToTitles" ? mockApplySetName : ref === "applyVariation" ? mockApplyVariation : ref === "setTitleDrop" ? mockSetTitleDrop : vi.fn(),
  useQuery: (ref: string) => (ref === "previewListingTitle" ? previewResult : undefined),
}));

// NEO-712: one test needs a put-back that changes nothing (the real generator
// always adds the piece it lists), so the hook's `putBack` can be made to hand
// the text back as it came. Everything else is the real hook.
let putBackChangesNothing = false;
vi.mock("../../useTitlePreview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../useTitlePreview")>();
  return {
    ...actual,
    useTitlePreview: (...args: Parameters<typeof actual.useTitlePreview>) => {
      const preview = actual.useTitlePreview(...args);
      return putBackChangesNothing ? { ...preview, putBack: (text: string) => text } : preview;
    },
  };
});

import { AnsweredProvider } from "../answered";
import { BeforeSaveProvider, createBeforeSaveRegistry } from "../before-save";
import { InlineStackProvider, useCloseTopInlinePart, useInlineStackOpen } from "../inline-stack";
import { focusWithoutOpening } from "../../../primitives/Autocomplete";
import type { ListingTitleCutReason, TitleDrops } from "../../card-attention";
import TitleTile from "./TitleTile";
import { WRAP_LABEL_CLASS } from "../TidyTile";
import { assessListingTitle } from "../../../../convex/features/generateListing";
import type { TidyAttention, TidyRow, TidyTileProps } from "../tile-types";

const LONG = "2024 Topps Chrome Update Aaron Judge #USC118 Refractor Rookie Card RC New York Yankees Baseball Auto";
// What the generator itself writes for `inputs` below, so no "Left out" note shows.
const SHORT = "2024 Topps Chrome Update Aaron Judge #USC118 RC Rookie";

const inputs = {
  cardNumber: "USC118",
  playerNames: ["Aaron Judge"],
  year: "2024",
  setName: "Topps Chrome Update",
  isRookie: true,
};

const none: TidyAttention = { level: "none", items: [] };
const attn = (...items: Array<Record<string, unknown>>): TidyAttention =>
  ({ level: "fix", items }) as unknown as TidyAttention;

const cardOf = (id: string, extra: Record<string, unknown> = {}) =>
  ({ _id: id, cardNumber: "USC118", cardName: "Aaron Judge", listingTitle: SHORT, attributes: [], ...extra }) as unknown as TidyRow;

function renderTile(
  row: TidyRow,
  attention: TidyAttention = none,
  leafCards: TidyRow[] = [row],
  onAnswered: () => void = () => {},
  context: TidyTileProps["context"] = undefined,
) {
  const props: TidyTileProps = {
    row,
    context,
    attention,
    leafId: "leaf-1" as never,
    sportId: undefined,
    leafCards,
    setName: "Topps Chrome Update",
  };
  return render(
    <AnsweredProvider value={onAnswered}>
      <TitleTile {...props} />
    </AnsweredProvider>,
  );
}

beforeEach(() => {
  putBackChangesNothing = false;
  vi.clearAllMocks();
  mockUpdateCard.mockResolvedValue(null);
  mockApplySetName.mockResolvedValue({ openCardRetitled: true, scheduled: true });
  mockApplyVariation.mockResolvedValue({ applied: 1, skipped: 0 });
  mockSetTitleDrop.mockResolvedValue(null);
  previewResult = { title: SHORT, coreFits: true, dropped: [], inputs };
});

/** The pills of the "Left out to fit" list, in order. */
const leftOutPills = () =>
  within(screen.getByRole("list", { name: "Left out to fit" }))
    .getAllByRole("listitem")
    .map((li) => li.firstChild?.textContent);

const titleField = () => screen.getByLabelText("Card title for #USC118") as HTMLTextAreaElement;

describe("TitleTile Left out to fit: a name still waiting is not left out", () => {
  const stored = "2024 Topps Chrome Update #USC118";
  const waitingInputs = { ...inputs, playerNames: ["Dave Stewart"], isRookie: false };

  it("lists the name a card prints that is not answered yet as nothing left out to fit", () => {
    previewResult = { title: stored, coreFits: true, dropped: [], inputs: waitingInputs };
    renderTile(cardOf("c1", { listingTitle: stored, pendingPlayerNames: ["Dave Stewart"] }));
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    expect(screen.queryByText(/Left out to fit/)).toBeNull();
  });

  it("still lists a name that was answered and did not fit", () => {
    previewResult = { title: stored, coreFits: true, dropped: [], inputs: waitingInputs };
    renderTile(cardOf("c1", { listingTitle: stored }));
    expect(leftOutPills()).toEqual(["Dave Stewart"]);
  });

  it("lists only the answered name when another is waiting", () => {
    previewResult = {
      title: stored,
      coreFits: true,
      dropped: [],
      inputs: { ...waitingInputs, playerNames: ["Dave Stewart", "Rickey Henderson"] },
    };
    renderTile(cardOf("c1", { listingTitle: stored, pendingPlayerNames: ["Dave Stewart"] }));
    expect(leftOutPills()).toEqual(["Rickey Henderson"]);
  });
});

describe("TitleTile levels", () => {
  it("is plain when the title fits, showing it as text with Edit title", () => {
    renderTile(cardOf("c1"));
    expect(screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level")).toBe("plain");
    expect(screen.getByText(SHORT)).toBeTruthy();
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit title" })).toBeTruthy();
  });

  it("is pink and opens ready to edit when over 80", () => {
    renderTile(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    expect(screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level")).toBe("fix");
    expect(titleField().value).toBe(LONG);
    expect(screen.getByText("Over the limit, so it opens ready to edit.")).toBeTruthy();
    expect(titleField().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("button", { name: "Save title" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("is blue when the generated title was cut", () => {
    renderTile(cardOf("c1"), { level: "check", items: [{ level: "check", kind: "titleCut", key: "cut:1" }] } as unknown as TidyAttention);
    expect(screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level")).toBe("check");
  });
});

describe("TitleTile: a title that fits because the set name was shortened (Jason, 2026-11-23)", () => {
  const NOTE = "Set name shortened to fit.";
  const boxed = (over: Record<string, unknown> = {}) => ({
    title: SHORT,
    fits: true,
    tidyUp: false,
    shortNameUsed: true,
    coreFits: false,
    dropped: [],
    inputs: { ...inputs, setShortName: "2024 TC Update" },
    ...over,
  });

  it("says so in a purple note, and the tile stays plain (no blue check)", () => {
    previewResult = boxed();
    renderTile(cardOf("c1"));
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level")).toBe("plain");
  });

  it("a code the cut left out does not stop the note, and its pill still shows (Jason, 2026-11-29: List them)", () => {
    previewResult = boxed({
      inputs: { ...inputs, setShortName: "2024 TC Update", otherAttributes: ["UER"] },
    });
    renderTile(cardOf("c1"));
    expect(screen.getByText(NOTE)).toBeTruthy();
    const list = screen.getByRole("list", { name: "Left out to fit" });
    expect(within(list).getByText("UER")).toBeTruthy();
  });

  it("says nothing when the title was not built from the set name box", () => {
    previewResult = boxed({ shortNameUsed: undefined, coreFits: true });
    renderTile(cardOf("c1"));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says nothing while the box version still leaves something out (the blue check keeps its place)", () => {
    previewResult = boxed({ tidyUp: true });
    renderTile(
      cardOf("c1"),
      { level: "check", items: [{ level: "check", kind: "titleCut", key: "cut:1" }] } as unknown as TidyAttention,
    );
    expect(screen.queryByText(NOTE)).toBeNull();
    // NEO-665: nothing to name, so nothing shows (no generic "rewrite it" line).
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
  });

  it("says nothing when a Tidy Up cut is out, or the stored title is not the generated one", () => {
    previewResult = boxed({ tidyUp: true });
    const { unmount } = renderTile(cardOf("c1"));
    expect(screen.queryByText(NOTE)).toBeNull();
    unmount();
    previewResult = boxed();
    renderTile(cardOf("c1", { listingTitle: "My own title for the card" }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe("TitleTile editing", () => {
  it("Enter saves a title that fits and closes the editor", async () => {
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge RC" } });
    await act(async () => {
      fireEvent.keyDown(titleField(), { key: "Enter" });
    });
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: "Judge RC" });
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
  });

  it("is named by its visible words: Edit title, not 'Edit card title'", () => {
    renderTile(cardOf("c1"));
    const edit = screen.getByRole("button", { name: "Edit title" });
    expect(edit.textContent).toBe("Edit title");
    expect(edit.getAttribute("aria-label")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit card title" })).toBeNull();
  });

  it("a save from the editor is an answer: the walk moves focus on, not back to Edit title", async () => {
    const onAnswered = vi.fn();
    renderTile(cardOf("c1"), none, undefined, onAnswered);
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge RC" } });
    titleField().focus();
    await act(async () => {
      fireEvent.keyDown(titleField(), { key: "Enter" });
    });
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
  });

  it("a Regenerate that saves leaves focus on Regenerate and does not tell the walk", async () => {
    const onAnswered = vi.fn();
    previewResult = { title: "Judge RC rebuilt", coreFits: true, dropped: [], inputs };
    renderTile(cardOf("c1"), none, undefined, onAnswered);
    const regen = screen.getByRole("button", { name: "Regenerate card title" });
    regen.focus();
    await act(async () => {
      fireEvent.click(regen);
    });
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(regen);
  });

  it("refuses to save over 80 and says so", async () => {
    renderTile(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    });
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("typing it under the limit says 'Fits now. Enter saves it.'", () => {
    renderTile(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(screen.getByText("Fits now. Enter saves it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save title" }).getAttribute("aria-disabled")).toBeNull();
  });

  it("shows a refused save inline and keeps the text", async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error("x"));
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge RC" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    });
    expect(screen.getAllByRole("alert").some((a) => a.textContent === "Didn't save, try again.")).toBe(true);
    expect(titleField().value).toBe("Judge RC");
  });

  it("Regenerate saves the rebuilt title and rebuilds the description", async () => {
    previewResult = { title: "Judge RC rebuilt", coreFits: true, dropped: [], inputs };
    renderTile(cardOf("c1"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate card title" }));
    });
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: "Judge RC rebuilt" });
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", regenerateDescription: true });
  });

  it("Regenerate over typed text asks once more first", () => {
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "My own wording" } });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate card title" }));
    expect(screen.getByText("Regenerate again to replace the title you have typed.")).toBeTruthy();
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("the Regenerate confirmation is a live region mounted from the start, empty until asked", () => {
    renderTile(cardOf("c1"));
    const statuses = screen.getAllByRole("status");
    const confirm = statuses.find((el) => el.className.includes("text-neon-blue-text"));
    expect(confirm?.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "My own wording" } });
    fireEvent.click(screen.getByRole("button", { name: "Regenerate card title" }));
    // The same element, now with words in it.
    expect(confirm?.textContent).toBe("Regenerate again to replace the title you have typed.");
    expect(confirm?.isConnected).toBe(true);
  });
});

describe("TitleTile set name for every card: what the field opens on", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));

  it("opens on the set's stored short name when it has one", () => {
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: { ...inputs, setShortName: "2024 TC Update" } };
    renderTile(cardOf("c1"));
    open();
    expect((screen.getByLabelText("Set name in titles") as HTMLTextAreaElement).value).toBe("2024 TC Update");
  });

  it("opens on the description with the insert in it, never the set row's name alone", () => {
    previewResult = {
      title: SHORT,
      coreFits: true,
      dropped: [],
      inputs: { ...inputs, setName: "Score", year: "1996", insertName: "Dugout Collection Artists Proofs" },
    };
    renderTile(cardOf("c1"));
    open();
    expect((screen.getByLabelText("Set name in titles") as HTMLTextAreaElement).value).toBe(
      "1996 Score Dugout Collection Artists Proofs",
    );
  });

  it("opens on the plain year for a split season (NEO-1099)", () => {
    previewResult = {
      title: SHORT,
      coreFits: true,
      dropped: [],
      inputs: { ...inputs, year: "2026", splitSeason: true },
    };
    renderTile(cardOf("c1"));
    open();
    expect((screen.getByLabelText("Set name in titles") as HTMLTextAreaElement).value).toBe(
      "2026 Topps Chrome Update",
    );
  });

  it("opens on the whole description, never cut at 80 (NEO-839)", () => {
    const setName = "Score ".repeat(30).trim();
    previewResult = {
      title: SHORT,
      coreFits: true,
      dropped: [],
      inputs: { ...inputs, setName, year: "1996" },
    };
    renderTile(cardOf("c1"));
    open();
    const whole = `1996 ${setName}`;
    expect(whole.length).toBeGreaterThan(80);
    expect((screen.getByLabelText("Set name in titles") as HTMLTextAreaElement).value).toBe(whole);
  });
});

describe("TitleTile set name for every card", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));

  it("opens inline with the name titles use now (the builder's description), the old one, and a live preview", () => {
    const leaf = [cardOf("c1"), cardOf("c2"), cardOf("c3")];
    renderTile(leaf[0], none, leaf);
    open();
    const box = screen.getByLabelText("Set name in titles") as HTMLTextAreaElement;
    // The year and set the titles open with, not the set row's bare name.
    expect(box.value).toBe("2024 Topps Chrome Update");
    expect(screen.getByText("Was “Topps Chrome Update”")).toBeTruthy();
    expect(screen.getByText("The title above shows this card with the new set name as you type.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "TC Update" } });
    // The title above is the generator's answer for this card with the typed name.
    expect(screen.getByText(SHORT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Shorten the set name for every card" }).getAttribute("aria-expanded")).toBe("true");
  });

  describe("over 80, the title box is the live preview", () => {
    const longInputs = {
      ...inputs,
      setName: "Topps Chrome Update Series Extended Edition Collection",
    };
    const overRow = () => cardOf("c1", { listingTitle: LONG });
    const overAttn = () => attn({ level: "fix", kind: "titleOverLimit" });
    const typeSetName = (v: string) =>
      fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: v } });

    it("the box follows the typed set name instead of staying on the old title", () => {
      previewResult = { title: LONG, coreFits: false, dropped: [], inputs: longInputs };
      renderTile(overRow(), overAttn());
      expect(titleField().value).toBe(LONG);
      open();
      typeSetName("TC Update");
      const next = assessListingTitle({ ...longInputs, setShortName: "TC Update" }).title;
      expect(next).not.toBe(LONG);
      expect(next).toContain("TC Update");
      expect(titleField().value).toBe(next);
      // Short enough now: the over-limit line is gone and Save title is open.
      expect(screen.queryByText("Over the limit, so it opens ready to edit.")).toBeNull();
      expect(screen.getByRole("button", { name: "Save title" }).getAttribute("aria-disabled")).toBeNull();
      typeSetName("TC");
      expect(titleField().value).toBe(assessListingTitle({ ...longInputs, setShortName: "TC" }).title);
    });

    it("a title the operator typed is theirs: the preview stops replacing it", () => {
      previewResult = { title: LONG, coreFits: false, dropped: [], inputs: longInputs };
      renderTile(overRow(), overAttn());
      open();
      fireEvent.change(titleField(), { target: { value: "My own title" } });
      typeSetName("TC Update");
      expect(titleField().value).toBe("My own title");
    });

    it("closing the set name puts the box back on the title it had", () => {
      previewResult = { title: LONG, coreFits: false, dropped: [], inputs: longInputs };
      renderTile(overRow(), overAttn());
      open();
      typeSetName("TC Update");
      fireEvent.click(screen.getByRole("button", { name: "Cancel set name change" }));
      expect(titleField().value).toBe(LONG);
    });

    it("Save title saves what the box shows", async () => {
      previewResult = { title: LONG, coreFits: false, dropped: [], inputs: longInputs };
      renderTile(overRow(), overAttn());
      open();
      typeSetName("TC Update");
      const next = assessListingTitle({ ...longInputs, setShortName: "TC Update" }).title;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save title" }));
      });
      expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: next });
    });
  });

  it("Save and apply to all N cards writes the name for this card's leaf", async () => {
    const leaf = [cardOf("c1"), cardOf("c2"), cardOf("c3")];
    renderTile(leaf[0], none, leaf);
    open();
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "TC Update" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and apply to all 3 cards" }));
    });
    expect(mockApplySetName).toHaveBeenCalledWith({
      leafId: "leaf-1",
      cardId: "c1",
      listingShortName: "TC Update",
      regenerateListing: true,
    });
    expect(screen.getByText("Set name saved. The other cards' titles are updating.")).toBeTruthy();
    expect(screen.queryByLabelText("Set name in titles")).toBeNull();
  });

  it("an applied set name is an answer: the walk moves focus on, not back to Shorten", async () => {
    const onAnswered = vi.fn();
    const leaf = [cardOf("c1"), cardOf("c2")];
    renderTile(leaf[0], none, leaf, onAnswered);
    open();
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "TC Update" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and apply to all 2 cards" }));
    });
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it("Cancel hands focus back to the button that opened the panel (not an answer)", async () => {
    const onAnswered = vi.fn();
    renderTile(cardOf("c1"), none, undefined, onAnswered);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel set name change" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Shorten the set name for every card" })),
    );
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("offers no apply while the box is empty, and Cancel closes it", () => {
    renderTile(cardOf("c1"));
    open();
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "  " } });
    expect(screen.queryByRole("button", { name: /Save and apply/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel set name change" }));
    expect(screen.queryByLabelText("Set name in titles")).toBeNull();
  });

  it("Esc in the field closes it without saving", () => {
    renderTile(cardOf("c1"));
    open();
    fireEvent.keyDown(screen.getByLabelText("Set name in titles"), { key: "Escape" });
    expect(screen.queryByLabelText("Set name in titles")).toBeNull();
    expect(mockApplySetName).not.toHaveBeenCalled();
  });
});

describe("TitleTile variation", () => {
  const OVER = "A variation that runs well past the eBay item-specific limit of sixty-five characters";
  const attention = { level: "check", items: [{ level: "check", kind: "variationOverLimit", key: "var:1" }] } as unknown as TidyAttention;

  it("shows the trim editor only when the variation is over", () => {
    renderTile(cardOf("c1", { cardVariation: "Short" }));
    expect(screen.queryByLabelText("Trim the variation")).toBeNull();
    renderTile(cardOf("c2", { cardVariation: OVER }), attention);
    expect(screen.getByLabelText("Trim the variation")).toBeTruthy();
  });

  it("saves the trim, then offers the cards with the same variation", async () => {
    const mine = cardOf("c1", { cardVariation: OVER });
    const twin = cardOf("c2", { cardVariation: OVER });
    const other = cardOf("c3", { cardVariation: "Different" });
    renderTile(mine, attention, [mine, twin, other]);
    fireEvent.change(screen.getByLabelText("Trim the variation"), { target: { value: "Sunglasses" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save variation" })));
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", cardVariation: "Sunglasses", regenerateListing: true });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Apply to the 1 card with the same variation" })),
    );
    expect(mockApplyVariation).toHaveBeenCalledWith({ cardIds: ["c2"], from: OVER, to: "Sunglasses" });
    expect(screen.getByText("Applied to 1 card.")).toBeTruthy();
  });

  it("says 'Variation saved.' in a status line that was on the page empty", async () => {
    const mine = cardOf("c1", { cardVariation: OVER });
    renderTile(mine, attention);
    const trim = screen.getByLabelText("Trim the variation");
    const note = trim.parentElement?.querySelector('p[role="status"].text-neon-green-text');
    expect(note).toBeTruthy();
    expect(note?.textContent).toBe("");
    fireEvent.change(trim, { target: { value: "Sunglasses" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save variation" })));
    expect(note?.textContent).toBe("Variation saved.");
  });

  it("says how many variations the server changed and left alone", async () => {
    mockApplyVariation.mockResolvedValueOnce({ applied: 1, skipped: 1 });
    const mine = cardOf("c1", { cardVariation: OVER });
    renderTile(mine, attention, [mine, cardOf("c2", { cardVariation: OVER }), cardOf("c3", { cardVariation: OVER })]);
    fireEvent.change(screen.getByLabelText("Trim the variation"), { target: { value: "Sunglasses" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save variation" })));
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Apply to the 2 cards with the same variation" })),
    );
    expect(screen.getByText("Applied to 1 card. 1 left as it was.")).toBeTruthy();
  });
});

describe("TitleTile variation: offered for a variation over the cap only", () => {
  // 63 characters: under the 65 cap, so the aspect rule never raises it.
  const LONG_FITS = "Image Variation; Jersey half on, wearing headphones and bandana";
  const over = attn({ level: "fix", kind: "titleOverLimit" });
  const cut = { level: "check", items: [{ level: "check", kind: "titleCut", key: "cut:1" }] } as unknown as TidyAttention;

  it("is not offered for a long variation on an over-80 title, or on a cut one", () => {
    expect(LONG_FITS.length).toBeLessThanOrEqual(65);
    renderTile(cardOf("c1", { listingTitle: LONG, cardVariation: LONG_FITS }), over);
    expect(screen.queryByLabelText("Trim the variation")).toBeNull();
    expect(screen.getByRole("button", { name: "Shorten the set name for every card" })).toBeTruthy();
    cleanup();
    renderTile(cardOf("c2", { cardVariation: LONG_FITS }), cut);
    expect(screen.queryByLabelText("Trim the variation")).toBeNull();
  });

  it("is not offered for a short variation, or when the title is fine", () => {
    renderTile(cardOf("c1", { listingTitle: LONG, cardVariation: "Image Variation" }), over);
    expect(screen.queryByLabelText("Trim the variation")).toBeNull();
    cleanup();
    renderTile(cardOf("c2", { cardVariation: LONG_FITS }));
    expect(screen.queryByLabelText("Trim the variation")).toBeNull();
  });

  it("is offered beside the over-80 title once the variation itself is over the cap", () => {
    const variationOver = { level: "check", kind: "variationOverLimit", length: 90, key: "var:1" };
    renderTile(cardOf("c1", { listingTitle: LONG, cardVariation: "x".repeat(90) }), attn({ level: "fix", kind: "titleOverLimit" }, variationOver));
    expect(screen.getByLabelText("Trim the variation")).toBeTruthy();
  });
});

describe("TitleTile purple notes", () => {
  it("says the numbers didn't match, from the stored source numbers", () => {
    renderTile(cardOf("c1", { sourceNumbers: { bsc: "USC118", sportlots: "118" } }));
    expect(screen.getByRole("note").textContent).toBe("Numbers didn't match: BSC USC118, SportLots 118");
  });

  it("says nothing when every source agrees", () => {
    renderTile(cardOf("c1", { sourceNumbers: { bsc: "USC118", checklist: "USC118" } }));
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("TitleTile words and wrapping (NEO-645 audit)", () => {
  const cut = { level: "check", items: [{ level: "check", kind: "titleCut", key: "cut:1" }] } as unknown as TidyAttention;

  it("says nothing when the title was cut and nothing can be named (NEO-665)", () => {
    renderTile(cardOf("c1"), cut);
    expect(screen.queryByText(/Rewrite it/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("'Left out to fit' is one purple pill per thing, whether or not the title was cut (NEO-665)", () => {
    previewResult = {
      title: SHORT,
      coreFits: true,
      dropped: [],
      inputs: { ...inputs, teamNames: ["Seattle Mariners"], cardVariation: "Image Variation" },
    };
    const { unmount } = renderTile(cardOf("c1"), cut);
    const cutList = screen.getByRole("list", { name: "Left out to fit" });
    expect(leftOutPills()).toEqual(["Seattle Mariners", "Image Variation"]);
    for (const pill of within(cutList).getAllByRole("listitem")) {
      expect(pill.className).toContain("text-neon-purple-text");
      expect(pill.className).toContain("wrap-anywhere");
    }
    unmount();

    renderTile(cardOf("c2"));
    expect(leftOutPills()).toEqual(["Seattle Mariners", "Image Variation"]);
  });

  it("the long 'Shorten the set name for every card' button wraps inside itself", () => {
    renderTile(cardOf("c1"));
    const shorten = screen.getByRole("button", { name: "Shorten the set name for every card" });
    for (const token of WRAP_LABEL_CLASS.split(" ")) expect(shorten.className).toContain(token);
  });

  it("Regenerate's name has no dash", () => {
    renderTile(cardOf("c1"));
    expect(screen.getByRole("button", { name: "Regenerate card title" })).toBeTruthy();
  });

  it("the set-name panel's edge is the strong rule", () => {
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    const panel = screen.getByLabelText("Set name in titles").closest("div[class*='border-rule-strong']")!;
    expect(panel.className).toContain("border-rule-strong");
  });
});

describe("TitleTile Drop Team / Drop Number when necessary (NEO-711)", () => {
  const LEAF = "leaf-1" as never;
  const reasonOf = (team: boolean, number: boolean, title = SHORT): ListingTitleCutReason => ({
    title,
    cut: { team, number },
    releasedBy: { team: team && !number, number: number && !team, both: true },
  });
  /** A card of this checklist whose current title was cut, and why. */
  const cutCard = (reason: ListingTitleCutReason | undefined, extra: Record<string, unknown> = {}) =>
    cardOf("c1", {
      selectorOptionId: LEAF,
      listingTitleTruncated: true,
      ...(reason ? { listingTitleCutReason: reason } : {}),
      ...extra,
    });
  const blueCut = attn({ level: "check", kind: "titleCut" });
  const OFF: TitleDrops = { team: false, number: false };

  function renderWithDrops(
    row: TidyRow,
    titleDrops: TitleDrops | undefined,
    attention: TidyAttention = blueCut,
  ) {
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention,
      leafId: LEAF,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
      ...(titleDrops ? { titleDrops } : {}),
    };
    return render(
      <AnsweredProvider value={() => {}}>
        <TitleTile {...props} />
      </AnsweredProvider>,
    );
  }
  const team = () => screen.getByRole("button", { name: "Drop Team when necessary" });
  const number = () => screen.getByRole("button", { name: "Drop Number when necessary" });
  const anyChip = () => screen.queryByRole("button", { name: /when necessary/ });

  it("a card that lost its whole team shows Drop Team, not pressed, named by its text alone", () => {
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    expect(team().getAttribute("aria-pressed")).toBe("false");
    expect(team().textContent).toBe("Drop Team when necessary");
    expect(screen.queryByRole("button", { name: "Drop Number when necessary" })).toBeNull();
  });

  it("a card that lost its number shows Drop Number only", () => {
    renderWithDrops(cutCard(reasonOf(false, true)), OFF);
    expect(number().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("button", { name: "Drop Team when necessary" })).toBeNull();
  });

  it("a card that lost both shows both, team first", () => {
    renderWithDrops(cutCard(reasonOf(true, true)), OFF);
    const names = screen.getAllByRole("button", { name: /when necessary/ }).map((b) => b.textContent);
    expect(names).toEqual(["Drop Team when necessary", "Drop Number when necessary"]);
  });

  it("pressed is the checklist's stored setting", () => {
    renderWithDrops(cutCard(reasonOf(true, true)), { team: false, number: true });
    expect(team().getAttribute("aria-pressed")).toBe("false");
    expect(number().getAttribute("aria-pressed")).toBe("true");
  });

  it("pressing writes the setting on the card's own checklist row; pressing a pressed chip turns it off", async () => {
    const view = renderWithDrops(cutCard(reasonOf(true, true)), OFF);
    fireEvent.click(team());
    await waitFor(() => expect(mockSetTitleDrop).toHaveBeenCalledWith({ id: LEAF, which: "team", on: true }));
    // Nothing but the setting is written, and the chip waits for the stored value.
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(team().getAttribute("aria-pressed")).toBe("false");
    view.unmount();
    renderWithDrops(cutCard(reasonOf(true, true)), { team: false, number: true });
    fireEvent.click(number());
    await waitFor(() => expect(mockSetTitleDrop).toHaveBeenLastCalledWith({ id: LEAF, which: "number", on: false }));
  });

  it("both chips wait while a write is in flight", async () => {
    let finish: (v: null) => void = () => {};
    mockSetTitleDrop.mockImplementation(() => new Promise<null>((resolve) => (finish = resolve)));
    renderWithDrops(cutCard(reasonOf(true, true)), OFF);
    fireEvent.click(team());
    await waitFor(() => expect(team().getAttribute("aria-disabled")).toBe("true"));
    expect(number().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(number());
    expect(mockSetTitleDrop).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
    await waitFor(() => expect(team().getAttribute("aria-disabled")).toBeNull());
  });

  it("a failed write says so on the tile's alert line", async () => {
    mockSetTitleDrop.mockRejectedValue(new Error("boom"));
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    fireEvent.click(team());
    expect((await screen.findByRole("alert")).textContent).toBe("Didn't save, try again.");
  });

  /** The tile's success line: the one "Set name saved." also uses. */
  const savedLine = () =>
    screen.getAllByRole("status").find((el) => el.className.includes("text-neon-green-text") && !el.id)!;
  const alertLine = () => screen.getByRole("alert");

  it("a saved write says so on the tile's status line, in the Attributes panel's words", async () => {
    const view = renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    fireEvent.click(team());
    await waitFor(() => expect(savedLine().textContent).toBe("Saved Drop Team when necessary"));
    view.unmount();
    renderWithDrops(cutCard(reasonOf(false, true)), { team: false, number: true });
    fireEvent.click(number());
    await waitFor(() => expect(savedLine().textContent).toBe("Cleared Drop Number when necessary"));
  });

  it("the next press clears the saved line", async () => {
    renderWithDrops(cutCard(reasonOf(true, true)), OFF);
    fireEvent.click(team());
    await waitFor(() => expect(savedLine().textContent).toBe("Saved Drop Team when necessary"));
    mockSetTitleDrop.mockImplementation(() => new Promise<null>(() => {}));
    fireEvent.click(number());
    await waitFor(() => expect(savedLine().textContent).toBe(""));
  });

  it("a press leaves an error another tile action owns alone", async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error("title boom"));
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge RC" } });
    await act(async () => {
      fireEvent.keyDown(titleField(), { key: "Enter" });
    });
    await waitFor(() => expect(alertLine().textContent).toBe("Didn't save, try again."));
    fireEvent.click(team());
    await waitFor(() => expect(savedLine().textContent).toBe("Saved Drop Team when necessary"));
    expect(alertLine().textContent).toBe("Didn't save, try again.");
  });

  it("a press clears the toggle's own error", async () => {
    mockSetTitleDrop.mockRejectedValueOnce(new Error("boom"));
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    fireEvent.click(team());
    await waitFor(() => expect(alertLine().textContent).toBe("Didn't save, try again."));
    mockSetTitleDrop.mockImplementationOnce(() => new Promise<null>(() => {}));
    fireEvent.click(team());
    await waitFor(() => expect(alertLine().textContent).toBe(""));
  });

  it("a failure over the same words empties the alert for a frame, so it is announced again", async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error("title boom"));
    mockSetTitleDrop.mockRejectedValueOnce(new Error("boom"));
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge RC" } });
    await act(async () => {
      fireEvent.keyDown(titleField(), { key: "Enter" });
    });
    await waitFor(() => expect(alertLine().textContent).toBe("Didn't save, try again."));
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(alertLine().textContent ?? ""));
    observer.observe(alertLine(), { childList: true, characterData: true, subtree: true });
    fireEvent.click(team());
    await waitFor(() => expect(seen).toEqual(["", "Didn't save, try again."]));
    observer.disconnect();
    expect(savedLine().textContent).toBe("");
  });

  it("stays, pressed, on a card the setting has released (the tile turns plain)", () => {
    renderWithDrops(cutCard(reasonOf(true, false)), { team: true, number: false }, none);
    expect(team().getAttribute("aria-pressed")).toBe("true");
  });

  it("shows nothing on a card with no reason, or a reason about another title", () => {
    const view = renderWithDrops(cutCard(undefined), OFF);
    expect(anyChip()).toBeNull();
    view.unmount();
    renderWithDrops(cutCard(reasonOf(true, false, "An older title")), OFF);
    expect(anyChip()).toBeNull();
  });

  it("shows nothing on a guest card (from another checklist)", () => {
    renderWithDrops(cutCard(reasonOf(true, true), { selectorOptionId: "other-leaf", isCrossListed: true }), {
      team: true,
      number: true,
    });
    expect(anyChip()).toBeNull();
  });

  it("a tile rendered alone (no settings handed in) shows no chips", () => {
    renderWithDrops(cutCard(reasonOf(true, false)), undefined);
    expect(anyChip()).toBeNull();
  });

  it("sits under the Left out pills and above Regenerate", () => {
    renderWithDrops(cutCard(reasonOf(true, false)), OFF);
    const regenerate = screen.getByRole("button", { name: "Regenerate card title" });
    expect(team().compareDocumentPosition(regenerate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("TitleTile over 80: only the extra characters are pink, and the pills stay (NEO-712)", () => {
  const withTeam = { ...inputs, teamNames: ["Seattle Mariners"] };
  const over = attn({ level: "fix", kind: "titleOverLimit" });
  const overCard = () => cardOf("c1", { listingTitle: LONG });
  const mirror = () => document.querySelector("[data-overflow-mirror]") as HTMLElement;
  const marked = () => mirror().querySelector("mark")?.textContent ?? null;
  const pillButton = (name: string) => screen.getByRole("button", { name: `Put back ${name}` });

  beforeEach(() => {
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: withTeam };
  });

  it("keeps the tile pink, but the box wears no pink edge, ring or tint of its own", () => {
    renderTile(overCard(), over);
    expect(screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level")).toBe("fix");
    const field = titleField();
    expect(field.hasAttribute("data-over")).toBe(false);
    expect(field.className).not.toContain("data-[over=true]");
    expect(field.className).not.toContain("neon-pink");
    // Still invalid to a screen reader and described by the over-the-limit line.
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const alertId = field.getAttribute("aria-describedby");
    expect(document.getElementById(alertId ?? "")?.textContent).toBe("Over the limit, so it opens ready to edit.");
  });

  it("paints exactly the characters after the 80th, and none of the first 80", () => {
    renderTile(overCard(), over);
    expect(LONG.length).toBeGreaterThan(80);
    expect(marked()).toBe(LONG.slice(80));
    expect(mirror().getAttribute("data-head")).toBe(LONG.slice(0, 80));
    expect(mirror().getAttribute("aria-hidden")).toBe("true");
    // The field's words are in the page once: the mirror's head is CSS content, not text.
    expect(mirror().textContent).toBe(LONG.slice(80));
  });

  it("follows the typing live: the mark grows, shrinks and goes at 80", () => {
    renderTile(overCard(), over);
    const field = titleField();
    fireEvent.change(field, { target: { value: `${"a".repeat(80)}bc` } });
    expect(marked()).toBe("bc");
    fireEvent.change(field, { target: { value: `${"a".repeat(80)}b` } });
    expect(marked()).toBe("b");
    fireEvent.change(field, { target: { value: "a".repeat(80) } });
    expect(marked()).toBeNull();
    expect(mirror().querySelector("mark")).toBeNull();
  });

  it("shows the pills while the title is over 80", () => {
    renderTile(overCard(), over);
    expect(leftOutPills()).toEqual(["Seattle Mariners"]);
  });

  it("a hand-cut shows up as a pill, and the pill is there to put it back", () => {
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    // Seattle Mariners is the only thing out; cut the number by hand.
    expect(leftOutPills()).toEqual(["Seattle Mariners"]);
    fireEvent.change(titleField(), { target: { value: "2024 Topps Chrome Update Aaron Judge RC Rookie" } });
    expect(leftOutPills()).toEqual(["Seattle Mariners", "#USC118"]);
  });

  it("pressing a pill puts the piece back where the generator places it, as a draft", () => {
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.click(pillButton("Seattle Mariners"));
    expect(titleField().value).toBe("2024 Topps Chrome Update Aaron Judge #USC118 RC Seattle Mariners Rookie");
    // A draft: nothing is saved until Save title or Enter.
    expect(mockUpdateCard).not.toHaveBeenCalled();
    // The piece is in the title now, so its pill is gone.
    expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    fireEvent.keyDown(titleField(), { key: "Enter" });
    expect(mockUpdateCard).toHaveBeenCalledWith({
      id: "c1",
      listingTitle: "2024 Topps Chrome Update Aaron Judge #USC118 RC Seattle Mariners Rookie",
    });
  });

  it("opens the editor when it was closed, and puts focus in the field", async () => {
    renderTile(cardOf("c1"));
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
    // Focus is on the pill when it is pressed, and the pill goes with the put-back:
    // focus must be moved into the field, not left to fall to the page.
    pillButton("Seattle Mariners").focus();
    expect(document.activeElement).toBe(pillButton("Seattle Mariners"));
    fireEvent.click(pillButton("Seattle Mariners"));
    expect(titleField().value).toBe("2024 Topps Chrome Update Aaron Judge #USC118 RC Seattle Mariners Rookie");
    await waitFor(() => expect(document.activeElement).toBe(titleField()));
    expect(titleField().selectionStart).toBe(titleField().value.length);
  });

  it("a put-back that changes nothing leaves the title, the editor and focus where they were", async () => {
    putBackChangesNothing = true;
    renderTile(cardOf("c1"));
    const nextFrame = () =>
      act(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    // Opening the editor moves focus into it on its own; let that settle first.
    await nextFrame();
    const before = titleField().value;
    const pill = pillButton("Seattle Mariners");
    pill.focus();
    fireEvent.click(pill);
    // Past the animation frame the put-back would have moved focus on.
    await nextFrame();
    expect(titleField().value).toBe(before);
    expect(document.activeElement).toBe(pill);
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(leftOutPills()).toEqual(["Seattle Mariners"]);
  });

  it("a put-back that goes over 80 keeps the pills, paints the extra, and says it is over", () => {
    const longTeam = "Seattle Mariners Of The Pacific Northwest Baseball Club";
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: { ...inputs, teamNames: [longTeam] } };
    renderTile(cardOf("c1", { listingTitle: `${SHORT} #` }));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.click(pillButton(longTeam));
    expect(titleField().value.length).toBeGreaterThan(80);
    expect(marked()).toBe(titleField().value.slice(80));
    expect(screen.getByText("Over the limit, so it opens ready to edit.")).toBeTruthy();
    // The cut-more-and-add-back flow: another pill still reachable while over.
    fireEvent.change(titleField(), { target: { value: titleField().value.replace(" #USC118", "") } });
    expect(leftOutPills()).toContain("#USC118");
    expect(pillButton("#USC118")).toBeTruthy();
  });

  it("does nothing while a save is in flight", async () => {
    let finish: () => void = () => {};
    mockUpdateCard.mockReturnValue(new Promise<null>((resolve) => (finish = () => resolve(null))));
    renderTile(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: SHORT } });
    fireEvent.keyDown(titleField(), { key: "Enter" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy());
    const before = titleField().value;
    fireEvent.click(pillButton("Seattle Mariners"));
    expect(titleField().value).toBe(before);
    // The save is the only write: the press added no second one.
    expect(mockUpdateCard).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  describe("while the set name is being shortened, the pills read what the box shows", () => {
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    const typeSetName = (v: string) =>
      fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: v } });
    const BOX = "TC Update";

    it("a piece the preview already has is not offered back (the stored title lacks it)", () => {
      // Stored title leaves the team out; the preview with the typed name says it.
      expect(assessListingTitle({ ...withTeam, setShortName: BOX }).title).toContain("Seattle Mariners");
      renderTile(cardOf("c1", { listingTitle: SHORT }));
      expect(leftOutPills()).toEqual(["Seattle Mariners"]);
      open();
      typeSetName(BOX);
      expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    });

    it("a piece only the preview leaves out is offered, though the stored title has it, and the put-back lands in the preview", () => {
      // The team is too long to ride with this card's title, so the preview built with
      // the typed name leaves it out; the stored title (typed by hand once) has it.
      const longTeam = "Seattle Mariners Of The Pacific Northwest Baseball Club";
      const longTeamInputs = { ...inputs, teamNames: [longTeam] };
      previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: longTeamInputs };
      const previewTitle = assessListingTitle({ ...longTeamInputs, setShortName: BOX }).title;
      expect(previewTitle).not.toContain("Seattle");
      renderTile(cardOf("c1", { listingTitle: `${SHORT} ${longTeam}` }));
      expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
      open();
      typeSetName(BOX);
      // Only the team: the set name stands in for the description, so the year and
      // set words it replaced are not "left out" of the preview.
      expect(leftOutPills()).toEqual([longTeam]);
      fireEvent.click(pillButton(longTeam));
      // The put-back acted on the preview, not the stored title: the team once, the box text kept.
      expect(titleField().value).toBe(`TC Update Aaron Judge #USC118 RC ${longTeam} Rookie`);
      expect(titleField().value.match(/Seattle/g)).toHaveLength(1);
      expect(titleField().value.startsWith(BOX)).toBe(true);
      expect(screen.queryByRole("list", { name: "Left out to fit" })).toBeNull();
    });
  });
});

describe("TitleTile set name over 80: pink tail, meter, held save (NEO-839)", () => {
  const WORDS = "Chrome Update Series Extended Edition Collection Anniversary Platinum Sapphire Refractor Box";
  const setNameInputs = { ...inputs, setName: WORDS, year: "2024" };
  const WHOLE = `2024 ${WORDS}`;
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
  const box = () => screen.getByLabelText("Set name in titles") as HTMLTextAreaElement;
  const panelMirror = () => box().parentElement!.querySelector("[data-overflow-mirror]") as HTMLElement;
  const panelMark = () => panelMirror().querySelector("mark")?.textContent ?? null;
  const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
  const applyButton = (n: number) => screen.getByRole("button", { name: `Save and apply to all ${n} cards` });
  const pressEnter = async () => {
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
  };

  beforeEach(() => {
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: setNameInputs };
  });

  it("shows the whole description uncut, with the tail past 80 pink and the meter saying how far over", () => {
    expect(WHOLE.length).toBeGreaterThan(80);
    renderTile(cardOf("c1"));
    open();
    expect(box().value).toBe(WHOLE);
    expect(panelMark()).toBe(WHOLE.slice(80));
    expect(panelMirror().getAttribute("data-head")).toBe(WHOLE.slice(0, 80));
    expect(screen.getByText(`${WHOLE.length}/80`)).toBeTruthy();
    expect(screen.getByText(`${WHOLE.length - 80} over`)).toBeTruthy();
    expect(box().getAttribute("aria-invalid")).toBe("true");
    const alert = document.getElementById(box().getAttribute("aria-describedby") ?? "");
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(alert?.textContent).toBe(
      `Set name is ${WHOLE.length} characters, ${WHOLE.length - 80} over the 80-character limit. Shorten it before saving.`,
    );
  });

  it("holds the save while over: the button is aria-disabled and presses nothing, and Enter writes nothing", async () => {
    const leaf = [cardOf("c1"), cardOf("c2")];
    renderTile(leaf[0], none, leaf);
    open();
    const button = applyButton(2);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(button);
    });
    await pressEnter();
    expect(mockApplySetName).not.toHaveBeenCalled();
    // Still open, still the same count (never "0 cards").
    expect(box()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Save and apply to all 0 cards/ })).toBeNull();
  });

  it("saves once the name is trimmed to fit, by the button and by Enter", async () => {
    const leaf = [cardOf("c1"), cardOf("c2")];
    renderTile(leaf[0], none, leaf);
    open();
    type(WHOLE.slice(0, 80));
    expect(panelMark()).toBeNull();
    expect(screen.getByText("80/80")).toBeTruthy();
    expect(box().getAttribute("aria-invalid")).toBeNull();
    expect(box().getAttribute("aria-describedby")).toBeNull();
    expect(applyButton(2).getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(applyButton(2));
    });
    expect(mockApplySetName).toHaveBeenCalledWith({
      leafId: "leaf-1",
      cardId: "c1",
      listingShortName: WHOLE.slice(0, 80),
      regenerateListing: true,
    });
  });

  it("Enter saves a name that fits", async () => {
    renderTile(cardOf("c1"));
    open();
    type("TC Update");
    await pressEnter();
    expect(mockApplySetName).toHaveBeenCalledWith(expect.objectContaining({ listingShortName: "TC Update" }));
  });

  it("measures the trimmed name, as the server does: trailing spaces never make it over", async () => {
    renderTile(cardOf("c1"));
    open();
    type(`${"a".repeat(80)}   `);
    expect(screen.getByText("80/80")).toBeTruthy();
    expect(box().getAttribute("aria-invalid")).toBeNull();
    await pressEnter();
    expect(mockApplySetName).toHaveBeenCalledWith(expect.objectContaining({ listingShortName: "a".repeat(80) }));
  });

  it("keeps the value one line: a pasted line break is a space", () => {
    renderTile(cardOf("c1"));
    open();
    type("TC\nUpdate");
    expect(box().value).toBe("TC Update");
  });

  it("is a textarea that stays editable except while saving", () => {
    renderTile(cardOf("c1"));
    open();
    expect(box().tagName).toBe("TEXTAREA");
    expect(box().readOnly).toBe(false);
  });

  it("opens with the caret at the end of the name, not the start", async () => {
    renderTile(cardOf("c1"));
    open();
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(WHOLE.length);
    expect(box().selectionEnd).toBe(WHOLE.length);
  });

  it("opens focused with the caret at the end in the same click, and a selection made right after survives the next frame", async () => {
    renderTile(cardOf("c1"));
    open();
    // No frame awaited or flushed: the click itself placed focus and caret.
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(WHOLE.length);
    expect(box().selectionEnd).toBe(WHOLE.length);
    // Select all (as Ctrl+A would) straight after the click, then let a frame run.
    box().setSelectionRange(0, WHOLE.length);
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(box().selectionStart).toBe(0);
    expect(box().selectionEnd).toBe(WHOLE.length);
  });

  it("an 81-character name marks exactly one character, reads 81/80 and 1 over, and holds the save", async () => {
    const leaf = [cardOf("c1"), cardOf("c2")];
    renderTile(leaf[0], none, leaf);
    open();
    type("a".repeat(81));
    expect(panelMark()).toBe("a");
    expect(panelMirror().getAttribute("data-head")).toBe("a".repeat(80));
    expect(screen.getByText("81/80")).toBeTruthy();
    expect(screen.getByText("1 over")).toBeTruthy();
    expect(applyButton(2).getAttribute("aria-disabled")).toBe("true");
    await pressEnter();
    expect(mockApplySetName).not.toHaveBeenCalled();
  });

  it("the held button is described by the alert only while over", () => {
    const leaf = [cardOf("c1"), cardOf("c2")];
    renderTile(leaf[0], none, leaf);
    open();
    const alertId = box().getAttribute("aria-describedby");
    expect(alertId).toBeTruthy();
    expect(applyButton(2).getAttribute("aria-describedby")).toBe(alertId);
    expect(document.getElementById(alertId!)?.getAttribute("role")).toBe("alert");
    type("TC Update");
    expect(applyButton(2).getAttribute("aria-describedby")).toBeNull();
  });

  it("while a save is pending the box is read-only and aria-disabled, and both clear after", async () => {
    let finish: (v: { scheduled: boolean }) => void = () => {};
    mockApplySetName.mockImplementationOnce(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    renderTile(cardOf("c1"));
    open();
    type("TC Update");
    expect(box().readOnly).toBe(false);
    expect(box().getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(box(), { key: "Enter" });
    });
    expect(box().readOnly).toBe(true);
    expect(box().getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      finish({ scheduled: false });
    });
    // Saved: the panel closes; reopened, the box is editable again.
    expect(screen.queryByLabelText("Set name in titles")).toBeNull();
    open();
    expect(box().readOnly).toBe(false);
    expect(box().getAttribute("aria-disabled")).toBeNull();
  });
});

/**
 * NEO-839: the walk's side, as the tile sees it. A registry that counts the
 * holds taken and still held, and the inline stack with the walk's Esc: while a
 * part is open Esc closes it, and with none open it would mean "Save for later".
 */
describe("TitleTile: a title in the box over 80 holds the walk's Save & next (NEO-839)", () => {
  let live: number;
  let taken: number;
  let credit: number;
  let saveForLater: number;
  const registry = {
    register: () => () => {},
    hold: () => {
      live += 1;
      taken += 1;
      return () => {
        live -= 1;
      };
    },
    discount: () => {
      credit += 1;
      return () => {
        credit -= 1;
      };
    },
  };

  function WalkKeys({ children }: { children: React.ReactNode }) {
    const closeTop = useCloseTopInlinePart();
    const open = useInlineStackOpen();
    return (
      <div
        data-testid="walk"
        data-inline-open={open ? "yes" : "no"}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          if (!closeTop()) saveForLater += 1;
        }}
      >
        {children}
      </div>
    );
  }

  const inWalk = (row: TidyRow, attention: TidyAttention = none) => {
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention,
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
    };
    return (
      <BeforeSaveProvider value={registry}>
        <InlineStackProvider>
          <WalkKeys>
            <AnsweredProvider value={() => {}}>
              <TitleTile {...props} />
            </AnsweredProvider>
          </WalkKeys>
        </InlineStackProvider>
      </BeforeSaveProvider>
    );
  };
  const mountInWalk = (row: TidyRow, attention?: TidyAttention) => render(inWalk(row, attention));
  const level = () => screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level");
  const regenerate = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Regenerate card title" }));
    });
  };

  beforeEach(() => {
    live = 0;
    taken = 0;
    credit = 0;
    saveForLater = 0;
    previewResult = { title: LONG, coreFits: false, dropped: [], inputs };
  });

  it("a Regenerate that comes back over 80 on a fitting stored title is pink, held once, and saves nothing", async () => {
    expect(LONG.length).toBeGreaterThan(80);
    mountInWalk(cardOf("c1"));
    expect(level()).toBe("plain");
    expect(live).toBe(0);
    await regenerate();
    expect(titleField().value).toBe(LONG);
    expect(level()).toBe("fix");
    expect(live).toBe(1);
    expect(screen.getByText("Over the limit, so it opens ready to edit.")).toBeTruthy();
    expect(screen.getByText(`${LONG.length}/80`)).toBeTruthy();
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("trimming the box to fit clears the pink and the hold", async () => {
    mountInWalk(cardOf("c1"));
    await regenerate();
    expect(live).toBe(1);
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(level()).toBe("plain");
    expect(live).toBe(0);
    // Typing it long again holds again.
    fireEvent.change(titleField(), { target: { value: LONG } });
    expect(level()).toBe("fix");
    expect(live).toBe(1);
  });

  it("Esc closes the editor Regenerate opened, back to the saved title, and does not close the walk", async () => {
    mountInWalk(cardOf("c1"));
    await regenerate();
    // The press owns Esc: an inline part is open, though nothing was typed.
    expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("yes");
    fireEvent.keyDown(screen.getByRole("button", { name: "Regenerate card title" }), { key: "Escape" });
    expect(saveForLater).toBe(0);
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
    expect(screen.getByText(SHORT)).toBeTruthy();
    expect(level()).toBe("plain");
    expect(live).toBe(0);
    expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("Esc in the box does the same", async () => {
    mountInWalk(cardOf("c1"));
    await regenerate();
    fireEvent.keyDown(titleField(), { key: "Escape" });
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
    expect(live).toBe(0);
    expect(saveForLater).toBe(0);
  });

  it("a stored title over 80 is the one attention item: no hold of its own, and untouched it is not credited back", () => {
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    expect(level()).toBe("fix");
    expect(live).toBe(0);
    expect(credit).toBe(0);
    // Typed over 80 again: still the one item, no second hold.
    fireEvent.change(titleField(), { target: { value: `${LONG} and more words` } });
    expect(level()).toBe("fix");
    expect(live).toBe(0);
    expect(credit).toBe(0);
    expect(taken).toBe(0);
  });

  it("a stored title over 80 with a valid title in the box no longer holds: credited back, not pink, until the box stops fitting", () => {
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(level()).toBe("plain");
    expect(credit).toBe(1);
    expect(live).toBe(0);
    // Over again: the item holds again, counted once (the credit goes, no hold added).
    fireEvent.change(titleField(), { target: { value: LONG } });
    expect(level()).toBe("fix");
    expect(credit).toBe(0);
    expect(live).toBe(0);
    // Blank: held.
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(credit).toBe(1);
    fireEvent.change(titleField(), { target: { value: "   " } });
    expect(level()).toBe("fix");
    expect(credit).toBe(0);
    expect(live).toBe(0);
    // Put back to the stored words: nothing to write, so nothing credited.
    fireEvent.change(titleField(), { target: { value: LONG } });
    expect(credit).toBe(0);
    expect(level()).toBe("fix");
  });

  it("Esc out of a valid box over a stored title over 80 puts the item back", () => {
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(credit).toBe(1);
    fireEvent.keyDown(titleField(), { key: "Escape" });
    expect(credit).toBe(0);
    expect(level()).toBe("fix");
    expect(live).toBe(0);
  });

  it("the credit goes with the tile (the next card never inherits it)", () => {
    const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(credit).toBe(1);
    view.rerender(inWalk(cardOf("c2", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" })));
    expect(credit).toBe(0);
    view.unmount();
    expect(credit).toBe(0);
  });

  it("a stored title that fits is never credited: a box over 80 holds, as before", async () => {
    mountInWalk(cardOf("c1"));
    await regenerate();
    expect(credit).toBe(0);
    expect(live).toBe(1);
  });

  it("an emptied box is flagged invalid, and a filled one is not", async () => {
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.change(titleField(), { target: { value: "" } });
    expect(titleField().getAttribute("aria-invalid")).toBe("true");
    expect(titleField().getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(titleField(), { target: { value: SHORT } });
    expect(titleField().getAttribute("aria-invalid")).toBeNull();
  });

  it("a stored title over 80 that opened itself keeps its Esc: Save for later", () => {
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    fireEvent.keyDown(screen.getByTestId("walk"), { key: "Escape" });
    expect(saveForLater).toBe(1);
  });

  it("a Regenerate that fits saves, and never shows pink or takes a hold on the way", async () => {
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs };
    mountInWalk(cardOf("c1", { listingTitle: "Judge RC" }));
    await regenerate();
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: SHORT });
    expect(taken).toBe(0);
    expect(level()).toBe("plain");
    expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
  });

  it("the set name preview moves the tile: over 80 pinks and holds, fitting lets go", () => {
    const WORDS = "Chrome Update Series Extended Edition Collection Anniversary Platinum Sapphire Refractor Box";
    const longInputs = { ...inputs, setName: WORDS };
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: longInputs };
    mountInWalk(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    const box = screen.getByLabelText("Set name in titles");
    const typed = (v: string) => fireEvent.change(box, { target: { value: v } });
    const previewed = (name: string) => assessListingTitle({ ...longInputs, setShortName: name }).title;
    typed(WORDS);
    expect(previewed(WORDS).length).toBeGreaterThan(80);
    expect(level()).toBe("fix");
    expect(live).toBe(1);
    typed("TC Update");
    expect(previewed("TC Update").length).toBeLessThanOrEqual(80);
    expect(level()).toBe("plain");
    expect(live).toBe(0);
    typed(WORDS);
    expect(live).toBe(1);
    // Esc closes the set name field; the box is the saved title again.
    fireEvent.keyDown(box, { key: "Escape" });
    expect(level()).toBe("plain");
    expect(live).toBe(0);
  });

  it("a stored title over 80 whose fitting box is previewed over by a set name stays held, counted once", async () => {
    const WORDS = "Chrome Update Series Extended Edition Collection Anniversary Platinum Sapphire Refractor Box";
    const longInputs = { ...inputs, setName: WORDS };
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: longInputs };
    mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
    // A Regenerate puts a fitting title in the box (its write still going): the stored one no
    // longer holds the card.
    mockUpdateCard.mockImplementationOnce(() => new Promise<null>(() => {}));
    await regenerate();
    expect(titleField().value).toBe(SHORT);
    expect(credit).toBe(1);
    expect(level()).toBe("plain");
    // Trying a long set name previews the title over 80: held again, and only once.
    fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: WORDS } });
    expect(level()).toBe("fix");
    expect(live).toBe(1);
    expect(credit).toBe(1);
  });

  it("lets go when the tile goes (the next card), and the next card starts with none", async () => {
    const view = mountInWalk(cardOf("c1"));
    await regenerate();
    expect(live).toBe(1);
    view.rerender(inWalk(cardOf("c2")));
    expect(live).toBe(0);
    expect(level()).toBe("plain");
    view.unmount();
    expect(live).toBe(0);
  });

  describe("the box follows the stored title (NEO-839)", () => {
    const overItem = attn({ level: "fix", kind: "titleOverLimit" });
    const LONGER = `${LONG} Parallel`;
    const FITS_OTHER = "2024 Topps Chrome Update Aaron Judge RC";
    const pillButton = (name: string) => screen.getByRole("button", { name: `Put back ${name}` });

    it("a stored title over 80 that is rewritten to fit, its attention gone: the box closes, plain, no hold", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      expect(titleField().value).toBe(LONG);
      expect(level()).toBe("fix");
      expect(live).toBe(0);
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
      expect(screen.getByText(FITS_OTHER)).toBeTruthy();
      expect(level()).toBe("plain");
      expect(live).toBe(0);
      expect(taken).toBe(0);
      expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
      expect(screen.queryByText("Over the limit, so it opens ready to edit.")).toBeNull();
      expect(screen.queryByText("Fits now. Enter saves it.")).toBeNull();
      expect(mockUpdateCard).not.toHaveBeenCalled();
    });

    it("a stored title over 80 rewritten to another over title: the box shows the new one, counted by attention only", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      view.rerender(inWalk(cardOf("c1", { listingTitle: LONGER }), overItem));
      expect(titleField().value).toBe(LONGER);
      expect(level()).toBe("fix");
      expect(live).toBe(0);
      expect(taken).toBe(0);
      expect(screen.getByText(`${LONGER.length}/80`)).toBeTruthy();
    });

    it("an editor the operator opened stays open, showing the new stored title", () => {
      const view = mountInWalk(cardOf("c1"));
      fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
      expect(titleField().value).toBe(SHORT);
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER })));
      expect(titleField().value).toBe(FITS_OTHER);
      expect(level()).toBe("plain");
      expect(live).toBe(0);
      expect(screen.queryByText("Fits now. Enter saves it.")).toBeNull();
    });

    it("a self-opened editor the operator has focused stays open, and keeps focus, when the new title fits", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      act(() => titleField().focus());
      expect(document.activeElement).toBe(titleField());
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(titleField().value).toBe(FITS_OTHER);
      expect(document.activeElement).toBe(titleField());
      expect(level()).toBe("plain");
      expect(live).toBe(0);
    });

    it("a self-opened editor the walk focused stays open and focused when the new title fits, and is still stepped past (NEO-862)", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      act(() => focusWithoutOpening(titleField()));
      expect(document.activeElement).toBe(titleField());
      expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(titleField().value).toBe(FITS_OTHER);
      expect(document.activeElement).toBe(titleField());
      expect(level()).toBe("plain");
      expect(live).toBe(0);
      // The walk's focus is not a touch: the settled card is not held open by the box.
      expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
    });

    it("a self-opened editor the walk focused and then left closes when the new title fits (NEO-862)", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      act(() => focusWithoutOpening(titleField()));
      act(() => titleField().blur());
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
      expect(screen.getByText(FITS_OTHER)).toBeTruthy();
    });

    it("words the operator typed are never replaced, and still hold when over 80", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      fireEvent.change(titleField(), { target: { value: LONGER } });
      expect(live).toBe(0);
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(titleField().value).toBe(LONGER);
      // Attention is gone, so the box alone holds it now.
      expect(level()).toBe("fix");
      expect(live).toBe(1);
    });

    it("typed words that fit survive too, with their note", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      fireEvent.change(titleField(), { target: { value: "Judge RC typed" } });
      expect(screen.getByText("Fits now. Enter saves it.")).toBeTruthy();
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(titleField().value).toBe("Judge RC typed");
      expect(screen.getByText("Fits now. Enter saves it.")).toBeTruthy();
      expect(live).toBe(0);
    });

    it("a put-back piece counts as the operator's own words and survives", () => {
      previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: { ...inputs, teamNames: ["Seattle Mariners"] } };
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), overItem);
      fireEvent.click(pillButton("Seattle Mariners"));
      const built = titleField().value;
      expect(built).toContain("Seattle Mariners");
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER }), none));
      expect(titleField().value).toBe(built);
      // And on an editor the operator opened over a fitting title.
      view.rerender(inWalk(cardOf("c2", { listingTitle: SHORT })));
      fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
      fireEvent.click(pillButton("Seattle Mariners"));
      const built2 = titleField().value;
      view.rerender(inWalk(cardOf("c2", { listingTitle: FITS_OTHER })));
      expect(titleField().value).toBe(built2);
    });

    it("an unsaved Regenerate over 80 is not typing: it follows the stored title, and the hold lets go", async () => {
      const view = mountInWalk(cardOf("c1"));
      await regenerate();
      expect(titleField().value).toBe(LONG);
      expect(live).toBe(1);
      view.rerender(inWalk(cardOf("c1", { listingTitle: FITS_OTHER })));
      expect(titleField().value).toBe(FITS_OTHER);
      expect(level()).toBe("plain");
      expect(live).toBe(0);
      expect(mockUpdateCard).not.toHaveBeenCalled();
    });
  });

  it("applying a set name forgets the typing, so the next Shorten previews again (NEO-839)", async () => {
    const WORDS = "Chrome Update Series Extended Edition Collection Anniversary Platinum Sapphire Refractor Box";
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: { ...inputs, setName: WORDS } };
    mountInWalk(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    fireEvent.change(titleField(), { target: { value: "Judge typed" } });
    const shorten = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    const nameBox = () => screen.getByLabelText("Set name in titles");
    shorten();
    fireEvent.change(nameBox(), { target: { value: "TC Update" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and apply to all 1 card" }));
    });
    expect(mockApplySetName).toHaveBeenCalled();
    expect(screen.queryByLabelText("Set name in titles")).toBeNull();
    // Too long a name: the title previews into the box, pinks and holds.
    shorten();
    fireEvent.change(nameBox(), { target: { value: WORDS } });
    expect(level()).toBe("fix");
    expect(live).toBe(1);
  });

  it("applying a set name forgets the keystroke too: the next over-80 preview is a status, not an alert (NEO-839)", async () => {
    const WORDS = "Chrome Update Series Extended Edition Collection Anniversary Platinum Sapphire Refractor Box";
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: { ...inputs, setName: WORDS } };
    mountInWalk(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    // Typing past 80 is announced as an alert.
    fireEvent.change(titleField(), { target: { value: LONG } });
    expect(screen.getByText("Over the limit, so it opens ready to edit.").getAttribute("role")).toBe("alert");
    const shorten = () => fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    shorten();
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "TC Update" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and apply to all 1 card" }));
    });
    expect(mockApplySetName).toHaveBeenCalled();
    shorten();
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: WORDS } });
    // The preview, not a keystroke, put the title over: a status, said politely.
    expect(screen.getByText("Over the limit, so it opens ready to edit.").getAttribute("role")).toBe("status");
  });

  describe("a Regenerate in flight keeps the box open until it has finished (NEO-839)", () => {
    const REBUILT = "2024 Topps Chrome Update Aaron Judge RC rebuilt";
    let releaseSecond: (() => void) | undefined;
    let failSecond: (() => void) | undefined;
    beforeEach(() => {
      releaseSecond = undefined;
      failSecond = undefined;
      previewResult = { title: REBUILT, coreFits: true, dropped: [], inputs };
      mockUpdateCard.mockImplementation((args: Record<string, unknown>) =>
        args.regenerateDescription
          ? new Promise((resolve, reject) => {
              releaseSecond = () => resolve(null);
              failSecond = () => reject(new Error("description failed"));
            })
          : Promise.resolve(null),
      );
    });

    it("the first write changes the stored title: the box stays, Saving, then closes when the second write lands", async () => {
      const view = mountInWalk(cardOf("c1"));
      await regenerate();
      expect(mockUpdateCard).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
      // The first write reaches the page: the stored title is now the rebuilt one.
      view.rerender(inWalk(cardOf("c1", { listingTitle: REBUILT })));
      expect(titleField().value).toBe(REBUILT);
      expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit title" })).toBeNull();
      await act(async () => {
        releaseSecond?.();
      });
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
      expect(screen.getByRole("button", { name: "Edit title" })).toBeTruthy();
      expect(screen.getByText(REBUILT)).toBeTruthy();
    });

    it("a description rebuild that fails still closes the box, and leaves nothing open", async () => {
      const view = mountInWalk(cardOf("c1"));
      await regenerate();
      view.rerender(inWalk(cardOf("c1", { listingTitle: REBUILT })));
      expect(titleField().value).toBe(REBUILT);
      await act(async () => {
        failSecond?.();
      });
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
      expect(screen.getByRole("button", { name: "Edit title" })).toBeTruthy();
      expect(screen.queryAllByRole("alert").every((el) => el.textContent === "")).toBe(true);
      expect(screen.getByTestId("walk").getAttribute("data-inline-open")).toBe("no");
    });

    it("a first write that fails leaves the box open on the title, with the refusal, not Saving", async () => {
      mockUpdateCard.mockImplementation(() => Promise.reject(new Error("nope")));
      mountInWalk(cardOf("c1"));
      await regenerate();
      expect(titleField().value).toBe(REBUILT);
      expect(screen.getByRole("button", { name: "Save title" })).toBeTruthy();
      expect(screen.getAllByRole("alert").length).toBeGreaterThan(0);
    });

    it("an editor that is not saving still closes when the stored title changes under it", () => {
      const view = mountInWalk(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
      view.rerender(inWalk(cardOf("c1", { listingTitle: "2024 Topps Chrome Update Aaron Judge RC" }), none));
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
    });
  });

  describe("the Regenerate confirmation lasts only as long as the draft it is about (NEO-839)", () => {
    const CONFIRM = "Regenerate again to replace the title you have typed.";
    const askConfirm = () => {
      fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
      fireEvent.change(titleField(), { target: { value: "My own wording" } });
      fireEvent.click(screen.getByRole("button", { name: "Regenerate card title" }));
      expect(screen.getByText(CONFIRM)).toBeTruthy();
    };

    it("goes when Esc closes the editor on the typed words", () => {
      mountInWalk(cardOf("c1"));
      askConfirm();
      fireEvent.keyDown(titleField(), { key: "Escape" });
      expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
      expect(screen.queryByText(CONFIRM)).toBeNull();
    });

    it("goes when the typed words are saved", async () => {
      mountInWalk(cardOf("c1"));
      askConfirm();
      await act(async () => {
        fireEvent.keyDown(titleField(), { key: "Enter" });
      });
      expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: "My own wording" });
      expect(screen.queryByText(CONFIRM)).toBeNull();
    });

    it("goes when the stored title becomes the very words in the box", () => {
      const view = mountInWalk(cardOf("c1"));
      askConfirm();
      view.rerender(inWalk(cardOf("c1", { listingTitle: "My own wording" })));
      expect(titleField().value).toBe("My own wording");
      expect(screen.queryByText(CONFIRM)).toBeNull();
    });

    it("stays while the typed words differ from the stored title, even as it changes", () => {
      const view = mountInWalk(cardOf("c1"));
      askConfirm();
      view.rerender(inWalk(cardOf("c1", { listingTitle: "2024 Topps Chrome Update Aaron Judge RC" })));
      expect(titleField().value).toBe("My own wording");
      expect(screen.getByText(CONFIRM)).toBeTruthy();
    });
  });

  it("outside a walk it is a no-op", async () => {
    renderTile(cardOf("c1"));
    await regenerate();
    expect(level()).toBe("fix");
    expect(titleField().value).toBe(LONG);
  });
});

describe("TitleTile: Save & next writes the title in the box first (NEO-839)", () => {
  const TRIMMED = "2024 Topps Chrome Update Aaron Judge RC";
  const withTeam = { ...inputs, teamNames: ["Seattle Mariners"] };
  let live: number;
  let walk: ReturnType<typeof createBeforeSaveRegistry>;

  const mount = (row: TidyRow, attention: TidyAttention = none) => {
    walk = createBeforeSaveRegistry();
    const registry = {
      ...walk.registry,
      hold: () => {
        live += 1;
        return () => {
          live -= 1;
        };
      },
    };
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention,
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
    };
    return render(
      <BeforeSaveProvider value={registry}>
        <InlineStackProvider>
          <AnsweredProvider value={() => {}}>
            <TitleTile {...props} />
          </AnsweredProvider>
        </InlineStackProvider>
      </BeforeSaveProvider>,
    );
  };
  const edit = () => fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
  const type = (value: string) => fireEvent.change(titleField(), { target: { value } });
  const saveAndNext = async () => {
    let ok: boolean | undefined;
    await act(async () => {
      ok = await walk.run();
    });
    return ok;
  };
  const level = () => screen.getByRole("group", { name: "Listing title" }).getAttribute("data-tidy-level");

  beforeEach(() => {
    live = 0;
    previewResult = { title: SHORT, coreFits: true, dropped: [], inputs: withTeam };
  });

  it("writes a trimmed edit once, as Save title does, and the editor closes", async () => {
    mount(cardOf("c1"));
    edit();
    type(`  ${TRIMMED}  `);
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).toHaveBeenCalledTimes(1);
    expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", listingTitle: TRIMMED });
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
  });

  it("writes what Save title writes (same call, same arguments)", async () => {
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledTimes(1));
    const viaButton = mockUpdateCard.mock.calls[0][0];
    cleanup();
    mockUpdateCard.mockClear();
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    await saveAndNext();
    expect(mockUpdateCard.mock.calls).toEqual([[viaButton]]);
  });

  it("writes nothing for an editor opened and left alone, or put back to the stored words", async () => {
    mount(cardOf("c1"));
    edit();
    expect(await saveAndNext()).toBe(true);
    type(TRIMMED);
    type(SHORT);
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("writes nothing when the editor is closed", async () => {
    mount(cardOf("c1"));
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("a failed save returns false, keeps the typed text and says so on the tile", async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error("nope"));
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    expect(await saveAndNext()).toBe(false);
    expect(titleField().value).toBe(TRIMMED);
    // The walk's own line says it; the tile adds nothing with the same words.
    expect(screen.queryByText("Didn't save, try again.")).toBeNull();
    // Pressing again writes it.
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("Card title for #USC118")).toBeNull();
  });

  it("a failed Save & next with a reason from the server shows that reason on the tile", async () => {
    mockUpdateCard.mockRejectedValueOnce(new ConvexError("That title is already used."));
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    expect(await saveAndNext()).toBe(false);
    expect(screen.getByText("That title is already used.")).toBeTruthy();
    expect(titleField().value).toBe(TRIMMED);
  });

  it("a failed Save title (not Save & next) still says Didn't save, try again. on the tile", async () => {
    mockUpdateCard.mockRejectedValueOnce(new Error("nope"));
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    expect(await screen.findByText("Didn't save, try again.")).toBeTruthy();
  });

  it("a title over 80 is never written (the walk is held for it)", async () => {
    mount(cardOf("c1"));
    edit();
    type(LONG);
    expect(live).toBe(1);
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("writes a put-back piece", async () => {
    mount(cardOf("c1"));
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Put back Seattle Mariners" }));
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).toHaveBeenCalledWith({
      id: "c1",
      listingTitle: "2024 Topps Chrome Update Aaron Judge #USC118 RC Seattle Mariners Rookie",
    });
  });

  it("waits for a Save title already in flight and does not write twice", async () => {
    let finish!: () => void;
    mockUpdateCard.mockImplementationOnce(() => new Promise<null>((resolve) => (finish = () => resolve(null))));
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("button", { name: "Saving…" });
    let result: boolean | undefined;
    let settled = false;
    const pending = walk.run().then((ok) => {
      result = ok;
      settled = true;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(settled).toBe(false);
    await act(async () => {
      finish();
      await pending;
    });
    expect(result).toBe(true);
    expect(mockUpdateCard).toHaveBeenCalledTimes(1);
  });

  it("a Save title in flight that fails holds the walk, text kept", async () => {
    let fail!: () => void;
    mockUpdateCard.mockImplementationOnce(() => new Promise<null>((_, reject) => (fail = () => reject(new Error("no")))));
    mount(cardOf("c1"));
    edit();
    type(TRIMMED);
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await screen.findByRole("button", { name: "Saving…" });
    let result: boolean | undefined;
    const pending = walk.run().then((ok) => (result = ok));
    await act(async () => {
      fail();
      await pending;
    });
    expect(result).toBe(false);
    expect(titleField().value).toBe(TRIMMED);
    expect(mockUpdateCard).toHaveBeenCalledTimes(1);
  });

  it("never writes the live set-name preview, only the box", async () => {
    mount(cardOf("c1"));
    fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
    fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "TC" } });
    expect(await saveAndNext()).toBe(true);
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(mockApplySetName).not.toHaveBeenCalled();
  });

  it("an answer after the save does not reach the next card (the tile is gone when the frame comes)", async () => {
    const answered = vi.fn();
    const row = cardOf("c1");
    walk = createBeforeSaveRegistry();
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention: none,
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
    };
    const view = render(
      <BeforeSaveProvider value={walk.registry}>
        <InlineStackProvider>
          <AnsweredProvider value={answered}>
            <TitleTile {...props} />
          </AnsweredProvider>
        </InlineStackProvider>
      </BeforeSaveProvider>,
    );
    edit();
    type(TRIMMED);
    await act(async () => {
      await walk.run();
    });
    // The walk moved on: Save & next's write is quiet, and nothing answers for it.
    view.unmount();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(answered).not.toHaveBeenCalled();
  });

  it("a Save title that finishes as the walk moves on does not answer for the next card", async () => {
    const answered = vi.fn();
    const row = cardOf("c1");
    walk = createBeforeSaveRegistry();
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention: none,
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
    };
    const tile = (
      <BeforeSaveProvider value={walk.registry}>
        <InlineStackProvider>
          <AnsweredProvider value={answered}>
            <TitleTile {...props} />
          </AnsweredProvider>
        </InlineStackProvider>
      </BeforeSaveProvider>
    );
    // Frames are run by hand: the answer must not need one.
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const runFrames = () => frames.splice(0).forEach((cb) => cb(0));
    try {
      // Control: still on the card when the write lands, focus lost to the page: it answers, at once.
      let view = render(tile);
      edit();
      type(TRIMMED);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save title" }));
      });
      expect(answered).toHaveBeenCalledTimes(1);
      runFrames();
      expect(answered).toHaveBeenCalledTimes(1);
      view.unmount();
      frames.length = 0;
      answered.mockClear();
      // The card changed before the write landed: nothing is said for the next one.
      let land!: () => void;
      mockUpdateCard.mockImplementationOnce(() => new Promise<null>((resolve) => (land = () => resolve(null))));
      view = render(tile);
      edit();
      type(TRIMMED);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save title" }));
      });
      view.unmount();
      await act(async () => land());
      runFrames();
    } finally {
      raf.mockRestore();
    }
    expect(answered).not.toHaveBeenCalled();
  });

  describe("a blank box holds the walk like an over-80 title", () => {
    it("holds once, pink, writes nothing, and says nothing of fitting", async () => {
      mount(cardOf("c1"));
      edit();
      expect(live).toBe(0);
      type("");
      expect(live).toBe(1);
      expect(level()).toBe("fix");
      expect(screen.queryByText("Fits now. Enter saves it.")).toBeNull();
      expect(await saveAndNext()).toBe(true);
      expect(mockUpdateCard).not.toHaveBeenCalled();
    });

    it("whitespace only holds too, and a line break is whitespace", () => {
      mount(cardOf("c1"));
      edit();
      type("   ");
      expect(live).toBe(1);
      expect(level()).toBe("fix");
      type(" \n ");
      expect(live).toBe(1);
    });

    it("typing a valid title lets go, clearing again holds again", () => {
      mount(cardOf("c1"));
      edit();
      type("");
      expect(live).toBe(1);
      type(TRIMMED);
      expect(live).toBe(0);
      expect(level()).toBe("plain");
      type("");
      expect(live).toBe(1);
    });

    it("Esc back to the saved title lets go", () => {
      mount(cardOf("c1"));
      edit();
      type("");
      expect(live).toBe(1);
      fireEvent.keyDown(titleField(), { key: "Escape" });
      expect(live).toBe(0);
      expect(level()).toBe("plain");
      expect(screen.getByText(SHORT)).toBeTruthy();
    });

    it("clearing an over-80 box never says it fits, and the hold is the same one", () => {
      mount(cardOf("c1"));
      edit();
      type(LONG);
      expect(live).toBe(1);
      type("");
      expect(live).toBe(1);
      expect(screen.queryByText("Fits now. Enter saves it.")).toBeNull();
      expect(screen.queryByText("Over the limit, so it opens ready to edit.")).toBeNull();
    });

    it("is counted once with a stored title over 80 (attention already holds it)", () => {
      mount(cardOf("c1", { listingTitle: LONG }), attn({ level: "fix", kind: "titleOverLimit" }));
      type("");
      expect(level()).toBe("fix");
      expect(live).toBe(0);
    });

    it("a blank stored title with the editor closed behaves as today", () => {
      mount(cardOf("c1", { listingTitle: "" }));
      expect(live).toBe(0);
      expect(level()).toBe("plain");
      expect(screen.getByText("No title yet")).toBeTruthy();
    });

    it("judges the box, not the set-name preview", () => {
      mount(cardOf("c1"));
      edit();
      fireEvent.click(screen.getByRole("button", { name: "Shorten the set name for every card" }));
      fireEvent.change(screen.getByLabelText("Set name in titles"), { target: { value: "" } });
      expect(live).toBe(0);
    });
  });
});

/**
 * NEO-862 — a box that opened itself (a title over 80) registers as an open inline part only
 * once the operator touches it. Focus the walk places in it (`focusWithoutOpening`, as
 * `placeFocus` does) is not a touch, so a card that settles beneath it can be stepped past.
 */
describe("TitleTile: focus the walk places is not the operator's (NEO-862)", () => {
  function Probe() {
    return <output data-testid="inline">{useInlineStackOpen() ? "open" : "none"}</output>;
  }
  const mountOpen = () => {
    const row = cardOf("c1", { listingTitle: LONG });
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention: attn({ level: "fix", kind: "titleOverLimit" }),
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Topps Chrome Update",
    };
    return render(
      <InlineStackProvider>
        <AnsweredProvider value={() => {}}>
          <TitleTile {...props} />
        </AnsweredProvider>
        <Probe />
      </InlineStackProvider>,
    );
  };
  const inline = () => screen.getByTestId("inline").textContent;

  it("registers nothing for the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(titleField()));
    expect(document.activeElement).toBe(titleField());
    expect(inline()).toBe("none");
  });

  it("registers a focus the operator moves there", () => {
    mountOpen();
    act(() => titleField().focus());
    expect(inline()).toBe("open");
  });

  it("registers a key pressed in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(titleField()));
    fireEvent.keyDown(titleField(), { key: "a" });
    expect(inline()).toBe("open");
  });

  it("registers a click in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(titleField()));
    fireEvent.pointerDown(titleField());
    expect(inline()).toBe("open");
  });

  it("registers a click with no pointer down, after the walk's own focus (a screen reader or voice click)", () => {
    mountOpen();
    act(() => focusWithoutOpening(titleField()));
    expect(inline()).toBe("none");
    fireEvent.click(titleField());
    expect(inline()).toBe("open");
  });

  it("registers typing in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(titleField()));
    fireEvent.change(titleField(), { target: { value: `${LONG}!` } });
    expect(inline()).toBe("open");
  });
});
