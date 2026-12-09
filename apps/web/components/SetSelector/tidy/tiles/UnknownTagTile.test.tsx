/**
 * NEO-743 — "Card tag": a blue tile per unknown tag on the card, with the
 * cards that carry it, a Name field (Enter saves) and "Drop from listings".
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: { attributeTags: { define: "define", drop: "drop", mapToChip: "mapToChip" } },
}));
const mockDefine = vi.fn();
const mockDrop = vi.fn();
const mockMapToChip = vi.fn();
vi.mock("convex/react", () => ({
  useMutation: (ref: string) =>
    ref === "define" ? mockDefine : ref === "drop" ? mockDrop : ref === "mapToChip" ? mockMapToChip : vi.fn(),
}));

import { AnsweredProvider } from "../answered";
import UnknownTagTile, { NAME_COUNTER_FROM, TAG_CARDS_SHOWN, cardsCarryingTag } from "./UnknownTagTile";
import { MAPPABLE_CHIP_TOKENS } from "../../../../convex/lib/cardAttributes";
import type { TidyAttention, TidyRow, TidyTileProps } from "../tile-types";

const mk = (id: string, number: string, name: string, attributes: string[]) =>
  ({ _id: id, cardNumber: number, cardName: name, attributes }) as unknown as TidyRow;

const row = mk("card-1", "7", "Jo Smith", ["BKS", " bks ", "RC"]);

const withTokens = (...tokens: string[]): TidyAttention =>
  ({ level: "check", items: [{ level: "check", kind: "unknownTag", tokens }] }) as TidyAttention;
const none: TidyAttention = { level: "none", items: [] };

function renderTile(
  attention: TidyAttention,
  leafCards: TidyRow[] = [row],
  onAnswered: (message?: string, options?: { keepFocus?: boolean }) => void = () => {},
) {
  const props: TidyTileProps = {
    row,
    context: undefined,
    attention,
    leafId: "leaf-1" as never,
    sportId: undefined,
    leafCards,
    setName: "Set",
  };
  return render(
    <AnsweredProvider value={onAnswered}>
      <UnknownTagTile {...props} />
    </AnsweredProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDefine.mockResolvedValue(null);
  mockDrop.mockResolvedValue(null);
  mockMapToChip.mockResolvedValue(null);
});

describe("cardsCarryingTag", () => {
  it("matches a chip as the title reads it (trimmed, upper-cased) and caps the list", () => {
    const cards = Array.from({ length: TAG_CARDS_SHOWN + 3 }, (_, i) => mk(`c${i}`, String(i + 1), `P${i}`, ["bks"]));
    cards.push(mk("x", "99", "Other", ["RC"]));
    const out = cardsCarryingTag(cards, "BKS");
    expect(out.count).toBe(TAG_CARDS_SHOWN + 3);
    expect(out.text).toBe("#1 P0, #2 P1, #3 P2, #4 P3, #5 P4 and 3 more");
  });

  it("compares normalized forms on both sides: a padded or lower-case token still finds its cards (S5)", () => {
    const cards = [mk("a", "1", "A", [" bks "]), mk("b", "2", "B", ["BKS"]), mk("c", "3", "C", ["RC"])];
    for (const token of ["bks", " BKS ", "BKS"]) {
      expect(cardsCarryingTag(cards, token), JSON.stringify(token)).toEqual({ count: 2, text: "#1 A, #2 B" });
    }
  });

  it("shows the number alone for a card with no name", () => {
    expect(cardsCarryingTag([mk("a", "5", " ", ["BKS"])], "BKS").text).toBe("#5");
  });
});

describe("UnknownTagTile", () => {
  it("renders nothing without an unknownTag item", () => {
    const { container } = renderTile(none);
    expect(container.textContent).toBe("");
  });

  it("is a blue check with the token, the cards carrying it, a Name field and both actions", () => {
    renderTile(withTokens("BKS"), [row, mk("c2", "8", "Al Jones", ["BKS"]), mk("c3", "9", "No Tag", [])]);
    const tile = screen.getByRole("group", { name: "Card tag" });
    expect(tile.getAttribute("data-tidy-level")).toBe("check");
    expect(within(tile).getByText("BKS")).toBeTruthy();
    expect(within(tile).getByText("On 2 cards in this set: #7 Jo Smith, #8 Al Jones.")).toBeTruthy();
    expect(within(tile).getByRole("textbox", { name: "Name for BKS" })).toBeTruthy();
    expect(within(tile).getByRole("button", { name: "Save name for BKS" })).toBeTruthy();
    expect(within(tile).getByRole("button", { name: "Drop from listings: BKS" }).textContent).toBe("Drop from listings");
  });

  it("says what it covers: every card in NeonBinder, not this set", () => {
    renderTile(withTokens("BKS", "ZZ"));
    expect(screen.getByText("Applies to BKS on every card in NeonBinder.")).toBeTruthy();
    expect(screen.getByText("Applies to ZZ on every card in NeonBinder.")).toBeTruthy();
  });

  it("opens with the plain sentence, singular and plural", () => {
    const { unmount } = renderTile(withTokens("BKS"));
    expect(screen.getByText("No name yet, so it prints in the title as it is.")).toBeTruthy();
    unmount();
    renderTile(withTokens("BKS", "ZZ"));
    expect(screen.getByText("No name yet, so they print in the title as they are.")).toBeTruthy();
  });

  it("captions the Name field and wears the neutral chip, not orange", () => {
    renderTile(withTokens("BKS"));
    expect(screen.getByText("Name")).toBeTruthy();
    const pill = screen.getByText("BKS");
    expect(pill.className).toContain("bg-chip");
    expect(pill.className).toContain("border-control");
    expect(pill.className).not.toContain("orange");
  });

  it("the count joins the Name field's description, and the error after it; the count is no live region", () => {
    renderTile(withTokens("BKS"));
    const input = screen.getByRole("textbox", { name: "Name for BKS" });
    expect(input.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(input, { target: { value: "x".repeat(NAME_COUNTER_FROM) } });
    const counter = screen.getByText("30 of 40");
    expect(counter.id).not.toBe("");
    expect(counter.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(counter.id);
    fireEvent.change(input, { target: { value: "x".repeat(44) } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toBe(`${counter.id} ${alert.id}`);
  });

  it("counts the name from 30 characters and says nothing before", () => {
    renderTile(withTokens("BKS"));
    const input = screen.getByRole("textbox", { name: "Name for BKS" });
    fireEvent.change(input, { target: { value: "x".repeat(NAME_COUNTER_FROM - 1) } });
    expect(screen.queryByText(/ of 40$/)).toBeNull();
    fireEvent.change(input, { target: { value: "x".repeat(NAME_COUNTER_FROM) } });
    expect(screen.getByText("30 of 40")).toBeTruthy();
    fireEvent.change(input, { target: { value: "x".repeat(44) } });
    expect(screen.getByText("44 of 40").className).toContain("text-neon-pink-text");
  });

  it("gives every unknown tag its own block with distinct control names", () => {
    renderTile(withTokens("BKS", "ZZ"));
    expect(screen.getByRole("group", { name: "Card tags" })).toBeTruthy();
    for (const t of ["BKS", "ZZ"]) {
      expect(screen.getByRole("textbox", { name: `Name for ${t}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Save name for ${t}` })).toBeTruthy();
      expect(screen.getByRole("button", { name: `Drop from listings: ${t}` })).toBeTruthy();
    }
  });

  it("Save defines the token with the typed name and this card, then hands focus on", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(screen.getByRole("textbox", { name: "Name for BKS" }), { target: { value: " Black Star. " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name for BKS" })));
    expect(mockDefine).toHaveBeenCalledTimes(1);
    expect(mockDefine).toHaveBeenCalledWith({ token: "BKS", name: "Black Star", cardId: "card-1" });
    expect(mockDrop).not.toHaveBeenCalled();
    expect(onAnswered).toHaveBeenCalledWith("Named BKS: Black Star.", { tag: true });
  });

  it("Enter in the field saves", async () => {
    renderTile(withTokens("BKS"));
    const input = screen.getByRole("textbox", { name: "Name for BKS" });
    fireEvent.change(input, { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(mockDefine).toHaveBeenCalledWith({ token: "BKS", name: "Black Star", cardId: "card-1" });
  });

  it("a blank name is refused in place, without a call", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name for BKS" })));
    expect(screen.getByRole("alert").textContent).toBe("A name can't be blank.");
    expect(mockDefine).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for BKS" }));
  });

  it("Drop from listings drops the token for this card", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop from listings: BKS" })));
    expect(mockDrop).toHaveBeenCalledWith({ token: "BKS", cardId: "card-1" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(onAnswered).toHaveBeenCalledWith("Dropped BKS from listings.", { tag: true });
  });

  it("shows the server's refusal in an alert and does not hand focus on", async () => {
    mockDefine.mockRejectedValue(
      Object.assign(new Error("Server Error"), { data: "NeonBinder already knows that tag, so it can't be renamed." }),
    );
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(screen.getByRole("textbox", { name: "Name for BKS" }), { target: { value: "x" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name for BKS" })));
    expect(screen.getByRole("alert").textContent).toBe("NeonBinder already knows that tag, so it can't be renamed.");
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("a refused drop says so too", async () => {
    mockDrop.mockRejectedValue(Object.assign(new Error("Server Error"), { data: "That card is gone. Refresh and try again." }));
    renderTile(withTokens("BKS"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop from listings: BKS" })));
    expect(screen.getByRole("alert").textContent).toBe("That card is gone. Refresh and try again.");
  });

  it("a second press while a write is in flight writes once, and both buttons read as disabled", async () => {
    let release: (v: null) => void = () => {};
    mockDefine.mockReturnValue(new Promise((r) => (release = r)));
    renderTile(withTokens("BKS"));
    fireEvent.change(screen.getByRole("textbox", { name: "Name for BKS" }), { target: { value: "Black Star" } });
    const save = screen.getByRole("button", { name: "Save name for BKS" });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(mockDefine).toHaveBeenCalledTimes(1);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    // A6: the name says what is happening while it does.
    expect(save.getAttribute("aria-label")).toBe("Saving name for BKS");
    expect(screen.queryByRole("button", { name: "Save name for BKS" })).toBeNull();
    expect(save.textContent).toBe("Saving…");
    expect(screen.getByRole("button", { name: "Drop from listings: BKS" }).getAttribute("aria-disabled")).toBe("true");
    await act(async () => release(null));
  });
});

describe("UnknownTagTile focus between blocks (A4)", () => {
  it("with another tag still waiting, Save keeps focus off the walk and moves it to that tag's Name field", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    const first = screen.getByRole("textbox", { name: "Name for BKS" });
    first.focus();
    fireEvent.change(first, { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(first, { key: "Enter" }));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith("Named BKS: Black Star.", { keepFocus: true, tag: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for ZZ" }));
  });

  it("Drop does the same, and the last block's focus goes to the one before it", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop from listings: ZZ" })));
    expect(onAnswered).toHaveBeenCalledWith("Dropped ZZ from listings.", { keepFocus: true, tag: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for BKS" }));
  });

  it("the card's last tag keeps the default: no options, so the walk lands on Save & next", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(screen.getByRole("textbox", { name: "Name for BKS" }), { target: { value: "Black Star" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name for BKS" })));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0]).toEqual(["Named BKS: Black Star.", { tag: true }]);
  });

  it("a refused save moves focus nowhere", async () => {
    mockDefine.mockRejectedValue(new Error("Server Error"));
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    const first = screen.getByRole("textbox", { name: "Name for BKS" });
    first.focus();
    fireEvent.change(first, { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(first, { key: "Enter" }));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
  });
});

describe("UnknownTagTile: match a chip (Jason, 2026-12-07: 'Yes, offer chips too')", () => {
  const picker = (token = "BKS") => screen.getByRole("combobox", { name: `Or match a chip for ${token}` });

  it("the caption is a label tied to the picker, and the picker keeps its own name", () => {
    renderTile(withTokens("BKS"));
    const caption = screen.getByText("Or match a chip");
    expect(caption.closest("label")?.contains(picker())).toBe(true);
    expect(picker().getAttribute("aria-label")).toBe("Or match a chip for BKS");
  });

  it("offers every chip the server allows, by long form, under a visible caption", () => {
    renderTile(withTokens("BKS"));
    expect(screen.getByText("Or match a chip")).toBeTruthy();
    const options = within(picker()).getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toBe("Pick a chip");
    expect(options.slice(1)).toHaveLength(MAPPABLE_CHIP_TOKENS.length);
    expect(options).toContain("Coach (CO)");
    expect(options).toContain("First Card (1st)");
    expect(options).toContain("Rookie Card (RC)");
  });

  it("choosing a chip writes nothing until Match is pressed", () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(picker(), { target: { value: "CO" } });
    expect(mockMapToChip).not.toHaveBeenCalled();
  });

  it("Match maps the token to the chosen chip for this card and says so", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(picker(), { target: { value: "CO" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Match chip for BKS" })));
    expect(mockMapToChip).toHaveBeenCalledWith({ token: "BKS", chip: "CO", cardId: "card-1" });
    expect(mockDefine).not.toHaveBeenCalled();
    expect(mockDrop).not.toHaveBeenCalled();
    expect(onAnswered).toHaveBeenCalledWith("Matched BKS to Coach (CO).", { tag: true });
  });

  it("Match with no chip picked is refused in place and focuses the picker", async () => {
    renderTile(withTokens("BKS"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Match chip for BKS" })));
    expect(screen.getByRole("alert").textContent).toBe("Pick a chip to match.");
    expect(mockMapToChip).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(picker());
  });

  it("shows the server's refusal in the alert", async () => {
    mockMapToChip.mockRejectedValue(
      Object.assign(new Error("Server Error"), { data: "Pick one of NeonBinder's card-type chips for that tag." }),
    );
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(picker(), { target: { value: "CO" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Match chip for BKS" })));
    expect(screen.getByRole("alert").textContent).toBe("Pick one of NeonBinder's card-type chips for that tag.");
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it("with another tag waiting, Match moves focus to that tag's Name field", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    fireEvent.change(picker(), { target: { value: "AS" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Match chip for BKS" })));
    expect(onAnswered).toHaveBeenCalledWith("Matched BKS to All-Star (AS).", { keepFocus: true, tag: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for ZZ" }));
  });

  it("reads as busy while the write is in flight, and names every control distinctly with no DOM id", async () => {
    let release: (v: null) => void = () => {};
    mockMapToChip.mockReturnValue(new Promise((r) => (release = r)));
    renderTile(withTokens("BKS", "ZZ"));
    fireEvent.change(picker(), { target: { value: "CO" } });
    const match = screen.getByRole("button", { name: "Match chip for BKS" });
    fireEvent.click(match);
    fireEvent.click(match);
    expect(mockMapToChip).toHaveBeenCalledTimes(1);
    expect(match.getAttribute("aria-label")).toBe("Matching chip for BKS");
    expect(match.textContent).toBe("Matching…");
    expect(picker().getAttribute("aria-disabled")).toBe("true");
    await act(async () => release(null));

    const names = [...screen.getAllByRole("button"), ...screen.getAllByRole("combobox"), ...screen.getAllByRole("textbox")].map(
      (el) => el.getAttribute("aria-label"),
    );
    expect(new Set(names).size).toBe(names.length);
    for (const el of screen.getAllByRole("combobox")) expect(el.getAttribute("id")).toBeNull();
  });
});
