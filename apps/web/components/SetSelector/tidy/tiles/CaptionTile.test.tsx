/**
 * NEO-831 — "Caption": pink over 20 and then open to edit, blue from 16 to 20
 * and for a Rule 3 fallback (a note on the field, never a walk item), Enter
 * saves, nothing over 20 or blank saves.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: { selectorOptions: { updateCard: "updateCard" } },
}));
const mockUpdateCard = vi.fn();
vi.mock("convex/react", () => ({
  useMutation: (ref: string) => (ref === "updateCard" ? mockUpdateCard : vi.fn()),
}));

import { AnsweredProvider } from "../answered";
import { InlineStackProvider, useInlineStackOpen } from "../inline-stack";
import { focusWithoutOpening } from "../../../primitives/Autocomplete";
import { firstFocusTarget } from "../focus-target";
import CaptionTile, { CAPTION_BLUE_NOTE, CAPTION_PINK_NOTE } from "./CaptionTile";
import type { TidyAttention, TidyRow, TidyTileProps } from "../tile-types";

const none: TidyAttention = { level: "none", items: [] };
const pink = (length: number): TidyAttention =>
  ({ level: "fix", items: [{ level: "fix", kind: "captionOverLimit", length }] }) as unknown as TidyAttention;

const cardOf = (stickerCaption: string | undefined) =>
  ({ _id: "c1", cardNumber: "38", cardName: "Ken Griffey Jr.", stickerCaption, attributes: [] }) as unknown as TidyRow;

function renderTile(
  row: TidyRow,
  attention: TidyAttention = none,
  context: TidyTileProps["context"] = undefined,
  onAnswered: () => void = () => {},
) {
  const props: TidyTileProps = {
    row,
    context,
    attention,
    leafId: "leaf-1" as never,
    sportId: undefined,
    leafCards: [row],
    setName: "Score",
  };
  const tree = (p: TidyTileProps) => (
    <AnsweredProvider value={onAnswered}>
      <CaptionTile {...p} />
    </AnsweredProvider>
  );
  const view = render(tree(props));
  // A fresh element each time, so React does not bail out of the re-render.
  const rerenderWith = (next: TidyRow, nextAttention: TidyAttention) =>
    view.rerender(tree({ ...props, row: next, attention: nextAttention, leafCards: [next] }));
  return Object.assign(view, { rerenderWith });
}

const level = () => screen.getByRole("group", { name: /Caption/ }).getAttribute("data-tidy-level");
const field = () => screen.getByRole("textbox", { name: "Caption for #38" }) as HTMLInputElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateCard.mockResolvedValue(null);
});
afterEach(cleanup);

describe("CaptionTile level", () => {
  it("is a quiet tile with Edit caption up to 15 characters", () => {
    renderTile(cardOf("#38 Griffey"));
    expect(level()).toBe("plain");
    expect(screen.getByText("#38 Griffey")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit caption" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(CAPTION_BLUE_NOTE)).toBeNull();
    expect(screen.queryByText(CAPTION_PINK_NOTE)).toBeNull();
  });

  it("is blue from 16 to 20 characters with the card panel's note, and the field stays text", () => {
    renderTile(cardOf("Gold Refractor Judge"), none);
    expect(level()).toBe("check");
    expect(screen.getByText(CAPTION_BLUE_NOTE)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("is blue for the number and name at 15 or fewer, because the server says so", () => {
    renderTile(cardOf("#DC5 Thomas"), none, { stickerCaptionLevel: "check" } as TidyTileProps["context"]);
    expect(level()).toBe("check");
    expect(screen.getByText("The full caption didn't fit, so this uses the number and name.")).toBeTruthy();
    expect(screen.queryByText(CAPTION_BLUE_NOTE)).toBeNull();
  });

  it("grades by length alone while the server's level has not arrived", () => {
    renderTile(cardOf("#DC5 Thomas"), none, undefined);
    expect(level()).toBe("plain");
  });

  it("is pink over 20 characters and opens ready to edit", () => {
    const long = "Dugout Collection Griffey";
    renderTile(cardOf(long), pink(long.length));
    expect(level()).toBe("fix");
    expect(field().value).toBe(long);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(CAPTION_PINK_NOTE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save caption" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("hands the walk its text box, not the held Save caption, when only the caption is pink (NEO-842's focus rule)", () => {
    const long = "Dugout Collection Griffey";
    renderTile(cardOf(long), pink(long.length));
    expect(firstFocusTarget(screen.getByRole("group", { name: "Caption" }))).toBe(field());
  });

  it("says there is no caption yet when the card has none", () => {
    renderTile(cardOf(undefined));
    expect(screen.getByText("No caption yet")).toBeTruthy();
    expect(level()).toBe("plain");
  });
});

describe("CaptionTile editing", () => {
  it("Edit caption opens the field, Enter saves the squashed text and the walk moves on", async () => {
    const onAnswered = vi.fn();
    renderTile(cardOf("#38 Griffey"), none, undefined, onAnswered);
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("  38   Griffey ");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", stickerCaption: "38 Griffey" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    await waitFor(() => expect(onAnswered).toHaveBeenCalled());
  });

  it("Save caption saves too", async () => {
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("Griffey");
    fireEvent.click(screen.getByRole("button", { name: "Save caption" }));
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalledWith({ id: "c1", stickerCaption: "Griffey" }));
  });

  it("a pressed Save caption answers the walk, though its focus is on the Edit caption it became", async () => {
    const onAnswered = vi.fn();
    renderTile(cardOf("#38 Griffey"), none, undefined, onAnswered);
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    await waitFor(() => expect(document.activeElement).toBe(field()));
    type("Griffey");
    const save = screen.getByRole("button", { name: "Save caption" });
    act(() => save.focus());
    fireEvent.click(save);
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
  });

  it("a save leaves the focus alone when the operator has moved to another control", async () => {
    const onAnswered = vi.fn();
    renderTile(cardOf("#38 Griffey"), none, undefined, onAnswered);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
      await waitFor(() => expect(document.activeElement).toBe(field()));
      type("Griffey");
      const save = screen.getByRole("button", { name: "Save caption" });
      act(() => save.focus());
      fireEvent.click(save);
      act(() => elsewhere.focus());
      await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
      await act(async () => {
        for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
      expect(onAnswered).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("Escape closes the field without saving", () => {
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("Something else");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("#38 Griffey")).toBeTruthy();
    expect(mockUpdateCard).not.toHaveBeenCalled();
  });

  it("will not save over 20 characters: pink note, no call, Save held", () => {
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("x".repeat(21));
    expect(screen.getByText(CAPTION_PINK_NOTE)).toBeTruthy();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toContain(CAPTION_PINK_NOTE);
    expect(field().getAttribute("aria-invalid")).toBe("true");
    fireEvent.keyDown(field(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Save caption" }));
    expect(mockUpdateCard).not.toHaveBeenCalled();
    // 20 saves; the note goes and "Fits now" says so.
    type("x".repeat(20));
    expect(screen.queryByText(CAPTION_PINK_NOTE)).toBeNull();
    expect(screen.getByText("Fits now. Enter saves it.")).toBeTruthy();
  });

  it("will not save a blank caption", () => {
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("   ");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(mockUpdateCard).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save caption" }).getAttribute("aria-disabled")).toBe("true");
    // Enter on a blank says why, in an alert; typing again takes the line down.
    expect(screen.getByRole("alert").textContent).toBe("Caption can't be blank.");
    type("Gold");
    expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
  });

  it("grades a draft by its length as it is typed", () => {
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("x".repeat(17));
    expect(screen.getByText(CAPTION_BLUE_NOTE)).toBeTruthy();
    type("x".repeat(15));
    expect(screen.queryByText(CAPTION_BLUE_NOTE)).toBeNull();
    expect(screen.getByText("15/20")).toBeTruthy();
  });

  it("keeps the field open and says so when the server refuses", async () => {
    mockUpdateCard.mockRejectedValue(new Error("Caption is 21 characters; the limit is 20."));
    renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("Griffey");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => (a.textContent ?? "") !== "")).toBe(true));
    expect(field().value).toBe("Griffey");
  });
});

describe("CaptionTile when another answer rewrites the stored caption", () => {
  const long = "1 Ada Sbtbase Cameo Pitcher";

  it("an untouched self-opened draft follows the new caption and the tile leaves pink", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    expect(field().value).toBe(long);
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(level()).toBe("plain");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("#38 Griffey")).toBeTruthy();
    expect(screen.queryByText(CAPTION_PINK_NOTE)).toBeNull();
  });

  it("an untouched draft stays open on the new text when the new caption is still over 20", () => {
    const next = "2 Bea Sbtbase Cameo Catcher";
    const view = renderTile(cardOf(long), pink(long.length));
    view.rerenderWith(cardOf(next), pink(next.length));
    expect(field().value).toBe(next);
    expect(level()).toBe("fix");
  });

  it("a closed tile opens when the new caption is over 20", () => {
    const view = renderTile(cardOf("#38 Griffey"));
    view.rerenderWith(cardOf(long), pink(long.length));
    expect(field().value).toBe(long);
    expect(level()).toBe("fix");
  });

  it("a draft the operator typed into is never overwritten", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    type("my own words");
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(field().value).toBe("my own words");
  });
});

describe("CaptionTile focus and announcement when a rewrite closes the box", () => {
  const long = "1 Ada Sbtbase Cameo Pitcher";
  const live = () => Array.from(document.querySelectorAll('[role="status"]')).map((n) => n.textContent ?? "");

  it("puts focus on Edit caption when the field held it", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    act(() => field().focus());
    expect(document.activeElement).toBe(field());
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit caption" }));
  });

  it("keeps focus on the button when the Save button held it (the node becomes Edit caption)", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    const save = screen.getByRole("button", { name: "Save caption" });
    act(() => save.focus());
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit caption" }));
  });

  it("leaves focus alone when it was on another control", () => {
    const other = document.createElement("button");
    document.body.appendChild(other);
    const view = renderTile(cardOf(long), pink(long.length));
    act(() => other.focus());
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("leaves focus on the page when nothing in the tile held it", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(document.activeElement).toBe(document.body);
  });

  it("says the new caption, and says nothing on mount", () => {
    const view = renderTile(cardOf(long), pink(long.length));
    expect(live().join("")).not.toContain("Caption is now");
    view.rerenderWith(cardOf("#38 Griffey"), none);
    expect(live().join("")).toContain('Caption is now "#38 Griffey"');
  });

  it("says nothing after the operator's own save", async () => {
    const view = renderTile(cardOf("#38 Griffey"));
    fireEvent.click(screen.getByRole("button", { name: "Edit caption" }));
    type("Griffey");
    fireEvent.keyDown(field(), { key: "Enter" });
    // The query reflects the save before the mutation's own continuation runs.
    view.rerenderWith(cardOf("Griffey"), none);
    await waitFor(() => expect(mockUpdateCard).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(live().join("")).not.toContain("Caption is now");
  });
});

/**
 * NEO-862 — a box that opened itself (a caption over 20) registers as an open inline part only
 * once the operator touches it. Focus the walk places in it (`focusWithoutOpening`, as
 * `placeFocus` does) is not a touch, so a card that settles beneath it can be stepped past.
 */
describe("CaptionTile: focus the walk places is not the operator's (NEO-862)", () => {
  const long = "Dugout Collection Griffey";
  function Probe() {
    return <output data-testid="inline">{useInlineStackOpen() ? "open" : "none"}</output>;
  }
  const mountOpen = () => {
    const row = cardOf(long);
    const props: TidyTileProps = {
      row,
      context: undefined,
      attention: pink(long.length),
      leafId: "leaf-1" as never,
      sportId: undefined,
      leafCards: [row],
      setName: "Score",
    };
    return render(
      <InlineStackProvider>
        <AnsweredProvider value={() => {}}>
          <CaptionTile {...props} />
        </AnsweredProvider>
        <Probe />
      </InlineStackProvider>,
    );
  };
  const inline = () => screen.getByTestId("inline").textContent;

  it("registers nothing for the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(field()));
    expect(document.activeElement).toBe(field());
    expect(inline()).toBe("none");
  });

  it("registers a focus the operator moves there", () => {
    mountOpen();
    act(() => field().focus());
    expect(inline()).toBe("open");
  });

  it("registers a key pressed in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(field()));
    fireEvent.keyDown(field(), { key: "a" });
    expect(inline()).toBe("open");
  });

  it("registers a click in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(field()));
    fireEvent.pointerDown(field());
    expect(inline()).toBe("open");
  });

  it("registers a click with no pointer down, after the walk's own focus (a screen reader or voice click)", () => {
    mountOpen();
    act(() => focusWithoutOpening(field()));
    expect(inline()).toBe("none");
    fireEvent.click(field());
    expect(inline()).toBe("open");
  });

  it("registers typing in the box, after the walk's own focus", () => {
    mountOpen();
    act(() => focusWithoutOpening(field()));
    type("Dugout Collection Griffe");
    expect(inline()).toBe("open");
  });
});
