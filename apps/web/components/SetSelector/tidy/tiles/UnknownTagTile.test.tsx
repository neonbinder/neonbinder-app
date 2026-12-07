/**
 * NEO-743 — "Card tag": a blue tile per unknown tag on the card, with the
 * cards that carry it, a Name field (Enter saves) and "Drop from listings".
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: { attributeTags: { define: "define", drop: "drop" } },
}));
const mockDefine = vi.fn();
const mockDrop = vi.fn();
vi.mock("convex/react", () => ({
  useMutation: (ref: string) => (ref === "define" ? mockDefine : ref === "drop" ? mockDrop : vi.fn()),
}));

import { AnsweredProvider } from "../answered";
import UnknownTagTile, { TAG_CARDS_SHOWN, cardsCarryingTag } from "./UnknownTagTile";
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
    expect(within(tile).getByText("On 2 cards here: #7 Jo Smith, #8 Al Jones.")).toBeTruthy();
    expect(within(tile).getByRole("textbox", { name: "Name for BKS" })).toBeTruthy();
    expect(within(tile).getByRole("button", { name: "Save name for BKS" })).toBeTruthy();
    expect(within(tile).getByRole("button", { name: "Drop from listings: BKS" }).textContent).toBe("Drop from listings");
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
    expect(onAnswered).toHaveBeenCalledWith("Named BKS: Black Star.");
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
    expect(onAnswered).toHaveBeenCalledWith("Dropped BKS from listings.");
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
    expect(onAnswered).toHaveBeenCalledWith("Named BKS: Black Star.", { keepFocus: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for ZZ" }));
  });

  it("Drop does the same, and the last block's focus goes to the one before it", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop from listings: ZZ" })));
    expect(onAnswered).toHaveBeenCalledWith("Dropped ZZ from listings.", { keepFocus: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name for BKS" }));
  });

  it("the card's last tag keeps the default: no options, so the walk lands on Save & next", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(screen.getByRole("textbox", { name: "Name for BKS" }), { target: { value: "Black Star" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save name for BKS" })));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0]).toEqual(["Named BKS: Black Star."]);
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

