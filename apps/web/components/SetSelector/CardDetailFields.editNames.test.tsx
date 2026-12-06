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

function Host({ withName = card }: { withName?: CardDetailCard }) {
  const status = useFieldToast();
  return (
    <>
      <CardDetailFields card={withName} ancestorChain={chain} sections={["players"]} status={status} />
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
