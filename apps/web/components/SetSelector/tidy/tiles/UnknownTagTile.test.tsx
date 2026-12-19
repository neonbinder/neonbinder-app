/**
 * NEO-743 / NEO-915 — "Card tag": a blue tile per unknown tag on the card, with
 * the cards that carry it, a Chip and a Name field, ONE Save, and "Drop from
 * listings".
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../convex/_generated/api", () => ({
  api: { attributeTags: { list: "list", save: "save" } },
}));
const mockSave = vi.fn();
let listRows: Array<{ token: string; meaning: { chip?: string; name?: string }; lastUpdated: number }> | undefined = [];
vi.mock("convex/react", () => ({
  useMutation: (ref: string) => (ref === "save" ? mockSave : vi.fn()),
  useQuery: (ref: string) => (ref === "list" ? listRows : undefined),
}));

import { AnsweredProvider } from "../answered";
import UnknownTagTile, { NAME_COUNTER_FROM, TAG_CARDS_SHOWN, cardsCarryingTag } from "./UnknownTagTile";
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
  mockSave.mockResolvedValue(null);
  listRows = [
    { token: "HC", meaning: { chip: "CO", name: "Coach" }, lastUpdated: 1 },
    { token: "PC", meaning: { chip: "CO" }, lastUpdated: 2 },
  ];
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
  const chip = (t = "BKS") => screen.getByRole("combobox", { name: `Chip for tag ${t}` }) as HTMLInputElement;
  const name = (t = "BKS") => screen.getByRole("textbox", { name: `Name for tag ${t}` }) as HTMLInputElement;
  const save = (t = "BKS") => screen.getByRole("button", { name: `Save tag ${t}` });
  const drop = (t = "BKS") => screen.getByRole("button", { name: `Drop from listings: ${t}` });
  const shown = () => screen.getAllByRole("alert").filter((el) => el.textContent);

  it("renders nothing without an unknownTag item", () => {
    const { container } = renderTile(none);
    expect(container.textContent).toBe("");
  });

  it("is a blue check with the token, the cards carrying it, Chip and Name fields and both actions", () => {
    renderTile(withTokens("BKS"), [row, mk("c2", "8", "Al Jones", ["BKS"]), mk("c3", "9", "No Tag", [])]);
    const tile = screen.getByRole("group", { name: "Card tag" });
    expect(tile.getAttribute("data-tidy-level")).toBe("check");
    expect(within(tile).getByText("BKS")).toBeTruthy();
    expect(within(tile).getByText("On 2 cards in this set: #7 Jo Smith, #8 Al Jones.")).toBeTruthy();
    expect(chip()).toBeTruthy();
    expect(name()).toBeTruthy();
    expect(save().textContent).toBe("Save");
    expect(drop().textContent).toBe("Drop from listings");
    expect(screen.getByText("Chip")).toBeTruthy();
    expect(screen.getByText("Name")).toBeTruthy();
    // One Save: no second "Match" button any more.
    expect(screen.queryByRole("button", { name: /^Match chip/ })).toBeNull();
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

  it("wears the neutral chip, not orange", () => {
    renderTile(withTokens("BKS"));
    const pill = screen.getByText("BKS");
    expect(pill.className).toContain("bg-chip");
    expect(pill.className).toContain("border-control");
    expect(pill.className).not.toContain("orange");
  });

  it("the count joins the Name field's description, and the error after it; the count is no live region", () => {
    renderTile(withTokens("BKS"));
    const input = name();
    expect(input.getAttribute("aria-describedby")).toBeNull();
    fireEvent.change(input, { target: { value: "x".repeat(NAME_COUNTER_FROM) } });
    const counter = screen.getByText("30 of 40");
    expect(counter.id).not.toBe("");
    expect(counter.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
    expect(input.getAttribute("aria-describedby")).toBe(counter.id);
    fireEvent.change(input, { target: { value: "x".repeat(44) } });
    fireEvent.keyDown(input, { key: "Enter" });
    const alert = shown()[0];
    expect(input.getAttribute("aria-describedby")).toBe(`${counter.id} ${alert.id}`);
    expect(screen.getByText("44 of 40").className).toContain("text-neon-pink-text");
  });

  it("counts the name from 30 characters and says nothing before", () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(name(), { target: { value: "x".repeat(NAME_COUNTER_FROM - 1) } });
    expect(screen.queryByText(/ of 40$/)).toBeNull();
  });

  it("gives every unknown tag its own block with distinct control names and no DOM id", () => {
    renderTile(withTokens("BKS", "ZZ"));
    expect(screen.getByRole("group", { name: "Card tags" })).toBeTruthy();
    for (const t of ["BKS", "ZZ"]) {
      expect(chip(t)).toBeTruthy();
      expect(name(t)).toBeTruthy();
      expect(save(t)).toBeTruthy();
      expect(drop(t)).toBeTruthy();
    }
    const controls = [...screen.getAllByRole("button"), ...screen.getAllByRole("combobox"), ...screen.getAllByRole("textbox")];
    const names = controls.map((el) => el.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
    for (const el of controls) expect(el.getAttribute("id")).toBeNull();
  });

  it("Save sends the chip and the name together with this card, then hands focus on", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(chip(), { target: { value: " BK " } });
    fireEvent.change(name(), { target: { value: " Black Star. " } });
    expect(mockSave).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(save()));
    expect(mockSave).toHaveBeenCalledExactlyOnceWith({ token: "BKS", chip: "BK", name: "Black Star", cardId: "card-1" });
    expect(onAnswered).toHaveBeenCalledWith("Saved BKS.", { tag: true });
  });

  it("a name alone, or a chip alone, is enough", async () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(name(), { target: { value: "Black Star" } });
    await act(async () => fireEvent.click(save()));
    expect(mockSave).toHaveBeenLastCalledWith({ token: "BKS", name: "Black Star", cardId: "card-1" });
    fireEvent.change(name(), { target: { value: "" } });
    fireEvent.change(chip(), { target: { value: "BK" } });
    await act(async () => fireEvent.click(save()));
    expect(mockSave).toHaveBeenLastCalledWith({ token: "BKS", chip: "BK", cardId: "card-1" });
  });

  it("Enter in either field saves; in Chip it keeps what was typed over a suggestion", async () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(chip(), { target: { value: "C" } });
    // HC and PC use CO: suggested, but not taken by Enter.
    expect(screen.getByRole("listbox")).toBeTruthy();
    await act(async () => fireEvent.keyDown(chip(), { key: "Enter" }));
    expect(mockSave).toHaveBeenLastCalledWith({ token: "BKS", chip: "C", cardId: "card-1" });
    fireEvent.change(chip(), { target: { value: "" } });
    fireEvent.change(name(), { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(name(), { key: "Enter" }));
    expect(mockSave).toHaveBeenLastCalledWith({ token: "BKS", name: "Black Star", cardId: "card-1" });
  });

  it("an arrow and Enter takes a suggestion without saving", async () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(chip(), { target: { value: "c" } });
    const option = within(screen.getByRole("listbox")).getByRole("option");
    expect(option.textContent).toContain("Used by HC, PC");
    fireEvent.keyDown(chip(), { key: "ArrowDown" });
    await act(async () => fireEvent.keyDown(chip(), { key: "Enter" }));
    expect(chip().value).toBe("CO");
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("saving with neither is refused, with a short line, no call, and focus on Chip", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(name(), { target: { value: "   " } });
    await act(async () => fireEvent.click(save()));
    expect(shown()).toHaveLength(1);
    expect(shown()[0].textContent).toBe(
      "Add a chip or a name. To leave the tag out of listings, use Drop from listings.",
    );
    expect(chip().getAttribute("aria-describedby")).toBe(shown()[0].id);
    expect(mockSave).not.toHaveBeenCalled();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip());
    // Typing clears it.
    fireEvent.change(chip(), { target: { value: "B" } });
    expect(shown()).toHaveLength(0);
  });

  it("a built-in's text is refused under Chip, in the server's words, with the text kept", async () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(chip(), { target: { value: "SP" } });
    await act(async () => fireEvent.click(save()));
    expect(shown()[0].textContent).toBe("NeonBinder already uses SP for its own chip. Pick different letters.");
    expect(chip().value).toBe("SP");
    expect(chip().getAttribute("aria-invalid")).toBe("true");
    expect(mockSave).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip());
  });

  it("a bad name is refused under Name and focuses it", async () => {
    renderTile(withTokens("BKS"));
    fireEvent.change(name(), { target: { value: "Black (Star)" } });
    await act(async () => fireEvent.click(save()));
    expect(shown()[0].textContent).toBe("A name can't hold brackets.");
    expect(name().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(name());
  });

  it("Drop from listings sends neither field for this card", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(chip(), { target: { value: "BK" } });
    await act(async () => fireEvent.click(drop()));
    expect(mockSave).toHaveBeenCalledExactlyOnceWith({ token: "BKS", cardId: "card-1" });
    expect(onAnswered).toHaveBeenCalledWith("Dropped BKS from listings.", { tag: true });
  });

  it("shows the server's refusal under the field filled in, keeps the text, and does not hand focus on", async () => {
    mockSave.mockRejectedValue(
      Object.assign(new Error("Server Error"), { data: "There are already 500 tags. Forget one before adding another." }),
    );
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(chip(), { target: { value: "BK" } });
    await act(async () => fireEvent.click(save()));
    expect(shown()[0].textContent).toBe("There are already 500 tags. Forget one before adding another.");
    expect(chip().getAttribute("aria-describedby")).toBe(shown()[0].id);
    expect(chip().value).toBe("BK");
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip());
  });

  it("a refused drop says so too", async () => {
    mockSave.mockRejectedValue(Object.assign(new Error("Server Error"), { data: "That card is gone. Refresh and try again." }));
    renderTile(withTokens("BKS"));
    await act(async () => fireEvent.click(drop()));
    expect(shown()[0].textContent).toBe("That card is gone. Refresh and try again.");
  });

  it("a second press while a write is in flight writes once, and both buttons read as disabled", async () => {
    let release: (v: null) => void = () => {};
    mockSave.mockReturnValue(new Promise((r) => (release = r)));
    renderTile(withTokens("BKS"));
    fireEvent.change(name(), { target: { value: "Black Star" } });
    const button = save();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.keyDown(name(), { key: "Enter" });
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // The name says what is happening while it does.
    expect(button.getAttribute("aria-label")).toBe("Saving tag BKS");
    expect(button.textContent).toBe("Saving…");
    expect(drop().getAttribute("aria-disabled")).toBe("true");
    // Typing holds still, and the field keeps focus.
    fireEvent.change(chip(), { target: { value: "ZZ" } });
    expect(chip().value).toBe("");
    await act(async () => release(null));
  });

  it("stacks Chip over Name below sm and wraps its sentences", () => {
    renderTile(withTokens("BKS"));
    const pair = name().closest("div.grid.grid-cols-1") as HTMLElement;
    expect(pair.className).toContain("sm:grid-cols-[8rem_minmax(0,1fr)]");
    expect(screen.getByText("Applies to BKS on every card in NeonBinder.").className).toContain("wrap-anywhere");
  });
});

describe("UnknownTagTile focus between blocks (A4)", () => {
  const chip = (t: string) => screen.getByRole("combobox", { name: `Chip for tag ${t}` }) as HTMLInputElement;
  const name = (t: string) => screen.getByRole("textbox", { name: `Name for tag ${t}` });

  it("with another tag still waiting, Save keeps focus off the walk and moves it to that tag's Chip field", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    const first = name("BKS");
    first.focus();
    fireEvent.change(first, { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(first, { key: "Enter" }));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith("Saved BKS.", { keepFocus: true, tag: true });
    expect(document.activeElement).toBe(chip("ZZ"));
    // Handed over quietly: the other tag's suggestions did not pop open.
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Drop does the same, and the last block's focus goes to the one before it", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Drop from listings: ZZ" })));
    expect(onAnswered).toHaveBeenCalledWith("Dropped ZZ from listings.", { keepFocus: true, tag: true });
    expect(document.activeElement).toBe(chip("BKS"));
  });

  it("the card's last tag keeps the default: no options, so the walk lands on Save & next", async () => {
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS"), [row], onAnswered);
    fireEvent.change(name("BKS"), { target: { value: "Black Star" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save tag BKS" })));
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered.mock.calls[0]).toEqual(["Saved BKS.", { tag: true }]);
  });

  it("a refused save moves focus on nowhere", async () => {
    mockSave.mockRejectedValue(new Error("Server Error"));
    const onAnswered = vi.fn();
    renderTile(withTokens("BKS", "ZZ"), [row], onAnswered);
    const first = name("BKS");
    first.focus();
    fireEvent.change(first, { target: { value: "Black Star" } });
    await act(async () => fireEvent.keyDown(first, { key: "Enter" }));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip("BKS"));
  });
});
