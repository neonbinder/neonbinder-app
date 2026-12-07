/**
 * NEO-743 — the attributes panel lists every chip in `ATTRIBUTE_TOKENS`, so
 * MGR and the card-type chips (TC, CL, LL, AS, HL, RB, PS, AW, CO, DP, 1st)
 * are toggles beside the ones that were there. FY stays a read-only tag.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
// jest-dom is not installed here; this is the engine its matcher wraps
// (a dependency of @testing-library/dom).
import { computeAccessibleDescription } from "dom-accessibility-api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockUpdateCard = vi.fn();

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

vi.mock("convex/react", () => ({
  useConvex: () => ({ mutation: vi.fn() }),
  useMutation: (ref: string) => (ref === "updateCard" ? mockUpdateCard : vi.fn()),
  useQuery: () => undefined,
}));

vi.mock("./CardLeagueRow", () => ({ default: () => <div /> }));
vi.mock("./TeamPicker", () => ({ default: () => <div /> }));
vi.mock("./PlayerPicker", () => ({ default: () => <div /> }));

import { CardDetailFields, useFieldToast, type CardDetailCard } from "./CardDetailFields";
import type { Id } from "../../convex/_generated/dataModel";

const makeCard = (attributes: string[]): CardDetailCard => ({
  _id: "card-1" as unknown as Id<"cardChecklist">,
  selectorOptionId: "leaf-1" as unknown as Id<"selectorOptions">,
  cardNumber: "42",
  cardName: "Mike Trout",
  playerIds: [],
  teamOnCardIds: [],
  attributes,
  platformData: {},
  features: {},
});

function Host({ attributes, card }: { attributes: string[]; card?: Partial<CardDetailCard> }) {
  const status = useFieldToast();
  return (
    <CardDetailFields
      card={{ ...makeCard(attributes), ...card }}
      ancestorChain={[{ level: "sport", value: "Baseball" }]}
      sections={["attributes"]}
      status={status}
    />
  );
}

const group = () => screen.getByRole("group", { name: "Card attributes" });
const toggleNames = () =>
  within(group())
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateCard.mockResolvedValue(undefined);
});

describe("Card attributes toggles (NEO-743)", () => {
  it("keeps the existing chips in their order and adds MGR and the card-type chips", () => {
    render(<Host attributes={[]} />);
    expect(toggleNames()).toEqual([
      "Toggle RC",
      "Toggle AU",
      "Toggle RELIC",
      "Toggle SP",
      "Toggle SSP",
      "Toggle #'d",
      "Toggle Reprint",
      "Toggle Case Hit",
      "Toggle Prospect",
      "Toggle MGR",
      "Toggle VAR",
      "Toggle ERR",
      "Toggle UER",
      "Toggle EXCH",
      "Toggle TC",
      "Toggle CL",
      "Toggle LL",
      "Toggle AS",
      "Toggle HL",
      "Toggle RB",
      "Toggle PS",
      "Toggle AW",
      "Toggle CO",
      "Toggle DP",
      "Toggle 1st",
    ]);
  });

  it("shows a stored card-type chip pressed, and a stored MGR as a toggle, not a read-only tag", () => {
    render(<Host attributes={["TC", "MGR", "1ST"]} />);
    expect(screen.getByRole("button", { name: "Toggle TC" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Toggle MGR" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Toggle 1st" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Toggle LL" }).getAttribute("aria-pressed")).toBe("false");
    // Nothing is left over as a read-only tag.
    expect(within(group()).queryByTitle(/not editable here/)).toBeNull();
  });

  it("titles each card-type chip with its long form on hover", () => {
    render(<Host attributes={[]} />);
    expect(screen.getByRole("button", { name: "Toggle AW" }).getAttribute("title")).toBe("Award Winner");
    expect(screen.getByRole("button", { name: "Toggle 1st" }).getAttribute("title")).toBe("First Card");
    expect(screen.getByRole("button", { name: "Toggle TC" }).getAttribute("title")).toBe("Team Card");
  });

  it("turns a card-type chip on and off by sending the full chip list", async () => {
    const { unmount } = render(<Host attributes={["RC"]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Toggle LL" }));
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["RC", "LL"] });
    unmount();

    render(<Host attributes={["RC", "1ST", "TC"]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Toggle 1st" }));
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["RC", "TC"] });
  });

  it("MGR toggles the same way", async () => {
    render(<Host attributes={[]} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Toggle MGR" }));
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["MGR"] });
  });

  it("FY and any other raw token stay read-only tags", () => {
    render(<Host attributes={["FY", "ASR"]} />);
    expect(screen.queryByRole("button", { name: "Toggle FY" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Toggle ASR" })).toBeNull();
    const tags = within(group()).getAllByTitle(/not editable here/);
    expect(tags.map((t) => t.textContent)).toEqual(["FY", "ASR"]);
  });
  it("a bare abbreviation says what it is to a screen reader, and its name and text stay as they were", () => {
    render(<Host attributes={[]} />);
    const described = (name: string) => {
      const button = screen.getByRole("button", { name });
      const ids = (button.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
      return { button, text: ids.map((id) => document.getElementById(id)?.textContent) };
    };
    const tc = described("Toggle TC");
    expect(tc.text).toEqual(["Team Card"]);
    expect(tc.button.textContent).toBe("TC");
    // The long form is the description and nothing else: the span is `hidden`,
    // so it is not in the accessibility tree as text a second time.
    expect(computeAccessibleDescription(tc.button)).toBe("Team Card");
    expect(computeAccessibleDescription(screen.getByRole("button", { name: "Toggle 1st" }))).toBe("First Card");
    expect(computeAccessibleDescription(screen.getByRole("button", { name: "Toggle LL" }))).toBe("League Leaders");
    const longForm = document.getElementById(
      (tc.button.getAttribute("aria-describedby") ?? "").split(" ")[0]!,
    )!;
    expect(longForm.hidden).toBe(true);
    expect(longForm.className).not.toContain("sr-only");
    expect(described("Toggle 1st").text).toEqual(["First Card"]);
    expect(described("Toggle LL").text).toEqual(["League Leaders"]);
    // A chip with no long form (RC) has nothing to describe.
    expect(screen.getByRole("button", { name: "Toggle RC" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("VAR, ERR, UER and EXCH keep the description they had: none, or just the implied note", () => {
    render(<Host attributes={[]} card={{ cardVariation: "Photo" }} />);
    const ids = (name: string) =>
      (screen.getByRole("button", { name }).getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
    expect(ids("Toggle VAR").map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Set by the variation name",
    ]);
    for (const name of ["Toggle ERR", "Toggle UER", "Toggle EXCH"]) expect(ids(name)).toEqual([]);
  });
});
