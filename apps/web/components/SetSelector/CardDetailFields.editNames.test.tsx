/**
 * NEO-706, NEO-742 — the drawer's "Edit names" pencil in `CardDetailFields`: it
 * shows and prefills the card's players' printed names (never `cardName`), and
 * saving writes them through `tidyEditNames.editCardNames`, announces
 * "Saved names" plus a note per link, and puts focus back on the pencil.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    tidyEditNames: { editCardNames: "tidyEditNames.editCardNames" },
    players: { getManyByIds: "players.getManyByIds" },
    selectorOptions: {
      updateCard: "updateCard",
      setCardFeature: "setCardFeature",
      setCardVariationParent: "setCardVariationParent",
      getCardChecklist: "getCardChecklist",
      getCrossListingsForCard: "getCrossListingsForCard",
      removeCrossListing: "removeCrossListing",
      previewListingTitle: "previewListingTitle",
    },
    cardSecondaryPlayers: { setSecondaryPlayers: "cardSecondaryPlayers.setSecondaryPlayers" },
  },
}));

const mutations: Record<string, ReturnType<typeof vi.fn>> = {};
vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: vi.fn() }),
  useMutation: (ref: string) => (mutations[ref] ??= vi.fn().mockResolvedValue(null)),
  useQuery: () => undefined,
}));

vi.mock("./CardLeagueRow", () => ({ default: () => <div /> }));
vi.mock("./TeamPicker", () => ({ default: () => <div /> }));
vi.mock("./PlayerPicker", () => ({ default: () => <div aria-label="Player picker (stub)" /> }));

import { CardDetailFields, useFieldToast, type CardDetailCard } from "./CardDetailFields";
import type { Id } from "../../convex/_generated/dataModel";

const card: CardDetailCard = {
  _id: "card-1" as unknown as Id<"cardChecklist">,
  selectorOptionId: "leaf-1" as unknown as Id<"selectorOptions">,
  cardNumber: "42",
  cardName: "Mike Trout",
  playerLinks: [{ playerId: "player-1" as unknown as Id<"players">, nameOnCard: "Mike Trout" }],
  playerIds: [],
  teamOnCardIds: [],
  attributes: [],
  platformData: {},
  features: {},
};
const chain = [
  { level: "sport", value: "Baseball" },
  { level: "year", value: "2024" },
];

function Host({
  withName = card,
  sections = ["players"],
}: {
  withName?: CardDetailCard;
  sections?: ("players" | "name")[];
}) {
  const status = useFieldToast();
  return (
    <>
      <CardDetailFields card={withName} ancestorChain={chain} sections={sections} status={status} />
      <div role="status">{status.toast}</div>
    </>
  );
}

const editNames = () => (mutations["tidyEditNames.editCardNames"] ??= vi.fn().mockResolvedValue(null));
const pencil = () => screen.getByRole("button", { name: "Edit names" });
async function saveText(text: string) {
  fireEvent.click(pencil());
  const field = screen.getByRole("textbox", { name: "Names on this card" });
  fireEvent.change(field, { target: { value: text } });
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
  });
}

beforeEach(() => {
  for (const k of Object.keys(mutations)) delete mutations[k];
});

describe("CardDetailFields Edit names (NEO-706)", () => {
  it("shows the card's text beside the pencil, and hides it while the field stands in its place", () => {
    render(<Host />);
    expect(screen.getByText("Mike Trout")).toBeTruthy();
    fireEvent.click(pencil());
    expect(screen.queryByText("Mike Trout", { selector: "p" })).toBeNull();
    expect((screen.getByRole("textbox", { name: "Names on this card" }) as HTMLTextAreaElement).value).toBe("Mike Trout");
  });

  it("shows the pencil on a card with no players", () => {
    render(<Host withName={{ ...card, playerLinks: undefined }} />);
    expect(pencil()).toBeTruthy();
    expect(screen.queryByText("Mike Trout", { selector: "p" })).toBeNull();
  });

  it("reads the players' printed names, linked then waiting, when cardName says something else", () => {
    render(
      <Host
        withName={{
          ...card,
          cardName: "1963 Topps Pete Rose #537 Graded",
          playerLinks: [{ playerId: "player-2" as unknown as Id<"players">, nameOnCard: "Pete Rose" }],
          pendingPlayerNames: ["Tony Perez"],
        }}
      />,
    );
    expect(screen.getByText("Pete Rose / Tony Perez", { selector: "p" })).toBeTruthy();
    expect(screen.queryByText(/Topps/)).toBeNull();
    fireEvent.click(pencil());
    expect((screen.getByRole("textbox", { name: "Names on this card" }) as HTMLTextAreaElement).value).toBe(
      "Pete Rose / Tony Perez",
    );
  });

  it("saves the text with the card id and announces 'Saved names' when nothing linked", async () => {
    editNames().mockResolvedValue({ linked: [] });
    render(<Host />);
    await saveText("Mike Trout / Shohei Ohtani");
    expect(editNames()).toHaveBeenCalledExactlyOnceWith({ cardId: "card-1", text: "Mike Trout / Shohei Ohtani" });
    expect(screen.getByRole("status").textContent).toBe("Saved names");
  });

  it("announces a note for every link made", async () => {
    editNames().mockResolvedValue({
      linked: [
        { printed: "Mike Trout", player: "Michael Trout" },
        { printed: "Ohtani", player: "Shohei Ohtani" },
      ],
    });
    render(<Host />);
    await saveText("Mike Trout / Ohtani");
    expect(screen.getByRole("status").textContent).toBe(
      "Saved names. Linked Mike Trout to Michael Trout. Linked Ohtani to Shohei Ohtani.",
    );
  });

  it("says 'Linked X.' when the printed name is the player's own name, and keeps 'X to Y' when they differ", async () => {
    editNames().mockResolvedValue({
      linked: [
        { printed: "Mike Trout", player: "Mike Trout" },
        { printed: "Ohtani", player: "Shohei Ohtani" },
      ],
    });
    render(<Host />);
    await saveText("Mike Trout / Ohtani");
    expect(screen.getByRole("status").textContent).toBe("Saved names. Linked Mike Trout. Linked Ohtani to Shohei Ohtani.");
  });

  it("puts focus back on the pencil after a save", async () => {
    editNames().mockResolvedValue({ linked: [] });
    render(<Host />);
    await saveText("Someone Else");
    expect(document.activeElement).toBe(pencil());
  });

  it("shows a refusal, keeps the field and announces nothing", async () => {
    editNames().mockRejectedValue(new Error("Server Error"));
    render(<Host />);
    await saveText("Someone Else");
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Names on this card" }) as HTMLTextAreaElement).value).toBe("Someone Else");
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

describe("CardDetailFields Apply to card name (NEO-742)", () => {
  const updateCard = () => (mutations["updateCard"] ??= vi.fn().mockResolvedValue(null));
  const rsoe: CardDetailCard = {
    ...card,
    cardName: "Pete Rsoe MGR",
    playerLinks: [{ playerId: "player-2" as unknown as Id<"players">, nameOnCard: "Pete Rsoe" }],
  };
  const apply = () => screen.queryByRole("button", { name: "Apply to card name" });

  beforeEach(() => {
    editNames().mockResolvedValue({ linked: [] });
  });

  it("is absent until a names edit is saved", () => {
    render(<Host withName={rsoe} />);
    expect(apply()).toBeNull();
  });

  it("appears after a save that fixes a spelling the card name holds", async () => {
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    expect(apply()).toBeTruthy();
  });

  it("writes the swapped card name through the Card name save, announces it and goes away", async () => {
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    expect(updateCard()).toHaveBeenCalledExactlyOnceWith({ id: "card-1", cardName: "Pete Rose MGR" });
    expect(screen.getByRole("status").textContent).toBe("Saved Card name");
    expect(apply()).toBeNull();
  });

  it("shows the swapped spelling in the focused Card name box, and a blur does not save the old one back", async () => {
    const { rerender } = render(<Host withName={rsoe} sections={["name", "players"]} />);
    await saveText("Pete Rose");
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    const field = screen.getByRole("textbox", { name: "Card name" }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Pete Rose MGR");
    // The server's echo arrives while the box is focused; blur must not re-save.
    rerender(<Host withName={{ ...rsoe, cardName: "Pete Rose MGR" }} sections={["name", "players"]} />);
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(field.value).toBe("Pete Rose MGR");
    expect(updateCard()).toHaveBeenCalledExactlyOnceWith({ id: "card-1", cardName: "Pete Rose MGR" });
    expect(updateCard()).not.toHaveBeenCalledWith({ id: "card-1", cardName: "Pete Rsoe MGR" });
  });

  it("is absent when the card name does not hold the old spelling", async () => {
    render(<Host withName={{ ...rsoe, cardName: "Team Card" }} />);
    await saveText("Pete Rose");
    expect(apply()).toBeNull();
  });

  it("is absent when the names are not the same count before and after", async () => {
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose / Johnny Bench");
    expect(apply()).toBeNull();
  });

  it("stays after a refused write, with the refusal", async () => {
    updateCard().mockRejectedValue(new Error("Server Error"));
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(apply()).toBeTruthy();
  });

  it("reads aria-disabled, never disabled, while the write is in flight", async () => {
    let finish: (v: unknown) => void = () => {};
    updateCard().mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    expect(apply()?.getAttribute("aria-disabled")).toBeNull();
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    expect(apply()?.getAttribute("aria-disabled")).toBe("true");
    expect((apply() as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      finish(null);
    });
    updateCard().mockResolvedValue(null);
  });

  it("points the button at the refusal while it shows, and at nothing otherwise", async () => {
    updateCard().mockRejectedValue(new Error("Server Error"));
    render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    expect(apply()?.getAttribute("aria-describedby")).toBeNull();
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    const alert = screen.getByRole("alert");
    expect(alert.id).not.toBe("");
    expect(apply()?.getAttribute("aria-describedby")).toBe(alert.id);
    updateCard().mockResolvedValue(null);
  });

  it("does not show a refusal on another card", async () => {
    updateCard().mockRejectedValue(new Error("Server Error"));
    const { rerender } = render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    await act(async () => {
      fireEvent.click(apply() as HTMLElement);
    });
    const refusal = screen.getByRole("alert").textContent as string;
    expect(refusal).toBeTruthy();
    rerender(<Host withName={{ ...rsoe, _id: "card-2" as unknown as Id<"cardChecklist"> }} />);
    expect(screen.queryByText(refusal)).toBeNull();
    // Back on the first card it is still its own.
    rerender(<Host withName={rsoe} />);
    expect(screen.queryByText(refusal)).toBeTruthy();
    updateCard().mockResolvedValue(null);
  });

  it("goes when the drawer shows another card", async () => {
    const { rerender } = render(<Host withName={rsoe} />);
    await saveText("Pete Rose");
    expect(apply()).toBeTruthy();
    rerender(<Host withName={{ ...rsoe, _id: "card-2" as unknown as Id<"cardChecklist"> }} />);
    expect(apply()).toBeNull();
  });
});
