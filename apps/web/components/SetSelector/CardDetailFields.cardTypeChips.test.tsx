/**
 * NEO-743 — the attributes panel lists every chip in `ATTRIBUTE_TOKENS`, so
 * MGR and the card-type chips (TC, CL, LL, AS, HL, RB, PS, AW, CO, DP, IR, PB, 1st)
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
import type { AttributeTagMap } from "../../convex/lib/attributeTags";
import { CARD_TYPE_CHIP_TOKENS, attributeShownText } from "../../convex/lib/cardAttributes";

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

function Host({
  attributes,
  card,
  knownTags,
}: {
  attributes: string[];
  card?: Partial<CardDetailCard>;
  knownTags?: AttributeTagMap;
}) {
  const status = useFieldToast();
  return (
    <CardDetailFields
      card={{ ...makeCard(attributes), ...card }}
      knownTags={knownTags}
      ancestorChain={[{ level: "sport", value: "Baseball" }]}
      sections={["attributes"]}
      status={status}
    />
  );
}

const group = () => screen.getByRole("group", { name: "Card attributes" });
const subsetGroup = () => screen.getByRole("group", { name: "Subset attributes" });
const listableList = () => screen.getByRole("list", { name: "Listable" });
const toggleNames = (g: HTMLElement) =>
  within(g)
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"));

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateCard.mockResolvedValue(undefined);
});

describe("Card attributes toggles (NEO-743)", () => {
  it("splits the chips: the established ones under Card attributes, MGR and the card-type chips under Subset attributes", () => {
    render(<Host attributes={[]} />);
    expect(toggleNames(group())).toEqual([
      "Toggle RC",
      "Toggle AU",
      "Toggle RELIC",
      "Toggle SP",
      "Toggle SSP",
      "Toggle #'d",
      "Toggle Reprint",
      "Toggle Case Hit",
      "Toggle Prospect",
      "Toggle VAR",
      "Toggle ERR",
      "Toggle UER",
      "Toggle EXCH",
    ]);
    // MGR first, then the table's card-type chips (never collapsed).
    expect(toggleNames(subsetGroup())).toEqual([
      "Toggle MGR",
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
      "Toggle IR",
      "Toggle PB",
      "Toggle 1st",
    ]);
  });

  it("the Subset split is the table's own: every CARD_TYPE_CHIP_TOKENS chip is in Subset, none in Card attributes", () => {
    render(<Host attributes={[]} />);
    const subset = toggleNames(subsetGroup());
    const card = toggleNames(group());
    for (const token of CARD_TYPE_CHIP_TOKENS) {
      const name = `Toggle ${attributeShownText(token)}`;
      expect(subset).toContain(name);
      expect(card).not.toContain(name);
    }
  });

  it("each section is named by its visible heading: two groups and the Listable list", () => {
    render(<Host attributes={[]} />);
    expect(screen.getByRole("list", { name: "Listable" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Listable" })).toBeNull();
    for (const heading of ["Card attributes", "Subset attributes", "Listable"]) {
      if (heading !== "Listable") expect(screen.getByRole("group", { name: heading })).toBeTruthy();
      expect(screen.getAllByText(heading, { exact: true }).length).toBeGreaterThan(0);
    }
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

  it("a card BSC already built with raw IR and PB shows their toggles pressed, not locked pills", () => {
    render(<Host attributes={["IR", "PB"]} />);
    for (const name of ["Toggle IR", "Toggle PB"]) {
      const button = screen.getByRole("button", { name });
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
    }
    expect(within(subsetGroup()).queryByTitle(/not editable here/)).toBeNull();
    expect(within(group()).queryByTitle(/not editable here/)).toBeNull();
  });

  it("titles each card-type chip with its long form on hover", () => {
    render(<Host attributes={[]} />);
    expect(screen.getByRole("button", { name: "Toggle IR" }).getAttribute("title")).toBe("Instant Replay");
    expect(screen.getByRole("button", { name: "Toggle PB" }).getAttribute("title")).toBe("Pro Bowl");
    expect(screen.getByRole("button", { name: "Toggle AW" }).getAttribute("title")).toBe("Award Winner");
    expect(screen.getByRole("button", { name: "Toggle 1st" }).getAttribute("title")).toBe("First Card");
    expect(screen.getByRole("button", { name: "Toggle TC" }).getAttribute("title")).toBe("Team Card");
  });

  it("titles every chip with its full name, the older ones too, and the implied note still wins", () => {
    const { unmount } = render(<Host attributes={[]} />);
    const title = (name: string) => screen.getByRole("button", { name }).getAttribute("title");
    expect(title("Toggle RC")).toBe("Rookie Card");
    expect(title("Toggle AU")).toBe("Autograph");
    expect(title("Toggle RELIC")).toBe("Relic");
    expect(title("Toggle SP")).toBe("Short Print");
    expect(title("Toggle SSP")).toBe("Super Short Print");
    expect(title("Toggle #'d")).toBe("Serial Numbered");
    expect(title("Toggle Reprint")).toBe("Reprint");
    expect(title("Toggle Case Hit")).toBe("Case Hit");
    expect(title("Toggle Prospect")).toBe("Prospect");
    expect(title("Toggle MGR")).toBe("Manager");
    expect(title("Toggle VAR")).toBe("Variation");
    expect(title("Toggle ERR")).toBe("Error card");
    expect(title("Toggle UER")).toBe("Uncorrected error");
    expect(title("Toggle EXCH")).toBe("Exchange card");
    // Every toggle in all three sections has one.
    for (const button of [...within(group()).getAllByRole("button"), ...within(subsetGroup()).getAllByRole("button")]) {
      expect(button.getAttribute("title")).toBeTruthy();
    }
    unmount();

    render(<Host attributes={[]} card={{ cardVariation: "Photo" }} />);
    expect(screen.getByRole("button", { name: "Toggle VAR" }).getAttribute("title")).toBe(
      "Set by the variation name",
    );
  });

  it("Listable is a list of three chips named by marketplace: BSC is on when the card carries a BSC link, eBay and MySlabs are always on (NEO-793)", () => {
    const { unmount } = render(
      <Host attributes={[]} card={{ platformData: { bsc: { ref: "bsc-1" } } }} />,
    );
    const items = () => within(listableList()).getAllByRole("listitem");
    // No visible "On" / "Off": the state is colour, plus screen-reader-only words.
    expect(items().map((i) => i.textContent)).toEqual([
      "BSC (BuySportsCards), on",
      "eBay, on",
      "MySlabs, on",
    ]);
    expect(items().map((i) => i.getAttribute("title"))).toEqual(["BuySportsCards", "eBay", "MySlabs"]);
    expect(screen.getByText("MySlabs", { exact: false })).toBeTruthy();
    // The state and long form are screen-reader-only text, not a hand-written label or role.
    expect([...items()[0].querySelectorAll(".sr-only")].map((e) => e.textContent)).toEqual([" (BuySportsCards)", ", on"]);
    expect(items()[1].querySelector(".sr-only")?.textContent).toBe(", on");
    // On is a green fill as well as green text and border (WCAG 1.4.1: not
    // border style alone).
    expect(items()[0].className).toContain("text-neon-green-text");
    expect(items()[0].className).toContain("border-neon-green-text");
    expect(items()[0].className).toContain("bg-neon-green/15");
    expect(listableList().getAttribute("role")).toBe("list");
    expect(within(listableList()).queryAllByRole("img")).toHaveLength(0);
    unmount();

    render(<Host attributes={[]} />);
    expect(items().map((i) => i.textContent)).toEqual([
      "BSC (BuySportsCards), off",
      "eBay, on",
      "MySlabs, on",
    ]);
    // Off is a plain chip: no green, no fill, a dashed grey border.
    expect(items()[0].className).not.toContain("neon-green");
    expect(items()[0].className).not.toContain("bg-");
    expect(items()[0].className).toContain("border-dashed");
    expect(items()[1].className).toContain("text-neon-green-text");
    expect(items()[1].className).toContain("bg-neon-green/15");
    expect(items()).toHaveLength(3);
    expect(within(listableList()).queryAllByRole("button")).toHaveLength(0);
  });

  it("the unmatched-* tokens no longer show as pills, and stay stored", () => {
    render(<Host attributes={["unmatched-sl", "unmatched-bsc", "FY"]} />);
    expect(screen.queryByText("BSC only")).toBeNull();
    expect(screen.queryByText("SL only")).toBeNull();
    expect(screen.queryByText(/unmatched/i)).toBeNull();
    // Other read-only tokens still show.
    expect(within(group()).getAllByTitle(/not editable here/).map((t) => t.textContent)).toEqual(["FY"]);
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

describe("a read-only tag pill (NEO-743)", () => {
  const SET_WHEN_MADE = "Set when the card was made or matched — not editable here";
  const NO_NAME = "No name yet. Name it in Tidy Up.";
  const vocabulary: AttributeTagMap = [
    { token: "BKS", meaning: { kind: "named", name: "Black Star" } },
    { token: "SIGNED", meaning: { kind: "dropped" } },
  ];
  const pill = (token: string) =>
    within(group())
      .getAllByText(new RegExp(`^${token}`))
      .find((el) => el.tagName === "SPAN") as HTMLElement;

  it("hovers the name when named, 'Dropped from listings' when dropped, 'No name yet' when nothing defines it", () => {
    render(<Host attributes={["BKS", "SIGNED", "ZZ"]} knownTags={vocabulary} />);
    expect(pill("BKS").getAttribute("title")).toBe("Black Star");
    expect(pill("SIGNED").getAttribute("title")).toBe("Dropped from listings");
    expect(pill("ZZ").getAttribute("title")).toBe(NO_NAME);
  });

  it("shows its state in the pill: 'BKS · Black Star' when named, struck and dashed when dropped, the token alone when unknown (A3)", () => {
    render(<Host attributes={["BKS", "SIGNED", "ZZ"]} knownTags={vocabulary} />);
    expect(pill("BKS").textContent).toBe("BKS · Black Star");
    expect(pill("BKS").className).not.toContain("line-through");
    expect(pill("SIGNED").textContent).toBe("SIGNED (dropped from listings)");
    expect(pill("SIGNED").className).toContain("line-through");
    expect(pill("SIGNED").className).toContain("border-dashed");
    expect(pill("ZZ").textContent).toBe("ZZ");
  });

  it("keeps the old hover while the vocabulary is unread, and for a code chip whatever the vocabulary says", () => {
    const { unmount } = render(<Host attributes={["BKS", "FY"]} />);
    expect(pill("BKS").getAttribute("title")).toBe(SET_WHEN_MADE);
    unmount();
    render(
      <Host
        attributes={["BKS", "FY"]}
        knownTags={[{ token: "FY", meaning: { kind: "named", name: "Not a code chip's word" } }]}
      />,
    );
    expect(pill("BKS").getAttribute("title")).toBe(NO_NAME);
    expect(pill("FY").getAttribute("title")).toBe(SET_WHEN_MADE);
  });
});

describe("a tag matched to a chip (NEO-743, Jason: 'Yes, offer chips too')", () => {
  const matched: AttributeTagMap = [{ token: "HC", meaning: { kind: "chip", chip: "CO" } }];
  const toggle = (name: string) => within(subsetGroup()).getByRole("button", { name });

  it("presses the chip's toggle and shows no pill of its own", () => {
    render(<Host attributes={["HC"]} knownTags={matched} />);
    expect(toggle("Toggle CO").getAttribute("aria-pressed")).toBe("true");
    expect(within(group()).queryByText("HC")).toBeNull();
    expect(screen.queryByText("HC")).toBeNull();
  });

  it("without the vocabulary the same tag is a locked pill and CO is off", () => {
    render(<Host attributes={["HC"]} />);
    expect(toggle("Toggle CO").getAttribute("aria-pressed")).toBe("false");
    expect(within(group()).getByText("HC")).toBeTruthy();
  });

  it("toggling the chip off takes the mapped tag off too, and keeps the others", async () => {
    render(<Host attributes={["RC", "HC"]} knownTags={matched} />);
    await act(async () => {
      fireEvent.click(toggle("Toggle CO"));
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["RC"] });
  });

  it("RC works the same: ROO matched to RC presses Toggle RC and comes off with it", async () => {
    const roo: AttributeTagMap = [{ token: "ROO", meaning: { kind: "chip", chip: "RC" } }];
    render(<Host attributes={["ROO", "AU"]} knownTags={roo} />);
    const rc = within(group()).getByRole("button", { name: "Toggle RC" });
    expect(rc.getAttribute("aria-pressed")).toBe("true");
    expect(within(group()).queryByText("ROO")).toBeNull();
    await act(async () => {
      fireEvent.click(rc);
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["AU"] });
  });

  it("toggling the chip on stores the chip, not the tag", async () => {
    render(<Host attributes={["RC"]} knownTags={matched} />);
    await act(async () => {
      fireEvent.click(toggle("Toggle CO"));
    });
    expect(mockUpdateCard).toHaveBeenLastCalledWith({ id: "card-1", attributes: ["RC", "CO"] });
  });
});

describe("the drawer's three section headings (NEO-743)", () => {
  it("share one case: Card attributes, Subset attributes and Listable are all upper-cased small print", () => {
    render(<Host attributes={[]} />);
    for (const text of ["Card attributes", "Subset attributes", "Listable"]) {
      const heading = screen.getByText(text).closest("[class*='tracking-wide']") as HTMLElement;
      expect(heading, text).toBeTruthy();
      expect(heading.className).toContain("uppercase");
    }
  });
});
