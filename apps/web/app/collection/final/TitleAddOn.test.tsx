import { useContext, useEffect, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { TITLE_TAKEN } from "@/lib/collection/title-add-on";
import { cardsInSet, sets } from "../prototypes/_shared/data";
import CardDetail, { type HeldBack } from "./CardDetail";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import { CollectionStoreContext, SideProvider, useCollectionActions, useCopiesOf } from "./data/store";
import type { Card, Side } from "./data/types";
import { stubListing } from "./inventory/listing/stubListing";
import { PageApiContext, type PageApi } from "./pageApi";
import { initialCollectionState, UNSORTED_BOX_ID } from "./store";

/**
 * NEO-979 — the card panel's "Title add-on": two copies of a 1/1 need their own
 * words before both can list.
 */
vi.mock("@clerk/clerk-react", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

const FACTS = {
  listingTitle: "2026 HA America's 250 Slideshow of America Jennifer Lopez NNO RELIC /1 Non Sport",
  printRun: 1,
  sport: "Non-Sport",
};
const FOX = "Waist-up portrait, hair down, FOX backdrop.";
const GQ = "Full-length portrait, hair up, GQ backdrop.";

/** A fixture card no demo copy is of, made a 1/1. */
function oneOfOne(): Card {
  const owned = new Set(initialCollectionState().copies.map((c) => c.cardId));
  const free = sets.flatMap((set) => cardsInSet(set.id)).find((c) => !owned.has(c.id))!;
  return { ...demoCard(free.id)!, printRun: 1 };
}

const api: PageApi = {
  openCard: () => {},
  goToChecklists: () => {},
  openSuggestion: () => {},
  notify: () => {},
  inform: () => {},
  undoLast: () => {},
  run: async (write) => write(),
};

function WithTitleFacts({ children }: { children: ReactNode }) {
  const store = useContext(CollectionStoreContext)!;
  return (
    <CollectionStoreContext.Provider
      value={{
        ...store,
        capabilities: { ...store.capabilities, marketplaceListing: true },
        listing: stubListing({ useCopyTitleFacts: (id) => (id ? FACTS : undefined) }),
      }}
    >
      {children}
    </CollectionStoreContext.Provider>
  );
}

/** Draws the panel once the copies it is about are in the store. */
function Seeded({ card, notes, held }: { card: Card; notes: string[]; held?: HeldBack }) {
  const writes = useCollectionActions();
  const copies = useCopiesOf(card.id);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void (async () => {
      for (const note of notes) {
        await writes.addLineItem(card, { quantity: 1, acquiredAt: "", notes: note, homeId: UNSORTED_BOX_ID }, { keepsOwnLine: true });
      }
    })();
  }, [card, notes, writes]);
  return (copies?.length ?? 0) >= notes.length ? <CardDetail card={card} onCancelAdd={() => {}} held={held} /> : null;
}

function show(notes: string[], held?: HeldBack, side: Side = "collection") {
  const card = oneOfOne();
  render(
    <Theme>
      <MemoryRouter>
        <DemoCollectionProvider storageKey="nb-test-title-add-on">
          <PageApiContext.Provider value={api}>
            <WithTitleFacts>
              <SideProvider value={side}>
                <Seeded card={card} notes={notes} held={held} />
              </SideProvider>
            </WithTitleFacts>
          </PageApiContext.Provider>
        </DemoCollectionProvider>
      </MemoryRouter>
    </Theme>,
  );
}

beforeEach(() => window.sessionStorage.clear());
afterEach(cleanup);

describe("Title add-on", () => {
  it("opens a held card's newest copy on the field, with its note's phrases to tap", async () => {
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" });
    expect(
      await screen.findByText(
        "Held back from eBay: another copy of this card already lists under this title. Add a few words to your copy below and it goes up next sync.",
      ),
    ).toBeTruthy();
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Title add-on" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.maxLength).toBe(40);
    expect(screen.getByText(TITLE_TAKEN)).toBeTruthy();
    const from = screen.getByRole("group", { name: "From your note" });
    // "Waist-up portrait" is too long for the title.
    expect(within(from).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Use hair down",
      "Use FOX backdrop",
    ]);
    fireEvent.click(within(from).getByRole("button", { name: "Use FOX backdrop" }));
    expect(field.value).toBe("FOX backdrop");
    expect(screen.queryByText(TITLE_TAKEN)).toBeNull();
    expect(screen.getByText("79/80").parentElement!.textContent).toBe(
      "Title: 2026 HA America's 250 Slideshow of America Jennifer Lopez RELIC /1 FOX backdrop 79/80",
    );

    // Saved, the line says the words and they name its buttons.
    fireEvent.click(screen.getByRole("button", { name: "Save copy" }));
    expect(await screen.findByRole("button", { name: /^Edit .*, Raw.*, FOX backdrop$/ })).toBeTruthy();
  });

  it("is on a new copy going into a box, and not on one going into a binder", async () => {
    show([GQ]);
    fireEvent.click(await screen.findByRole("button", { name: /^Add another copy of / }));
    const binderForm = screen.getByRole("button", { name: "Add to collection" }).closest("form")!;
    expect(within(binderForm).queryByRole("textbox", { name: "Title add-on" })).toBeNull();
    cleanup();
    window.sessionStorage.clear();

    show([GQ], undefined, "inventory");
    fireEvent.click(await screen.findByRole("button", { name: /^Add another copy of / }));
    const boxForm = screen.getByRole("button", { name: "Add to inventory" }).closest("form")!;
    expect(within(boxForm).getByRole("textbox", { name: "Title add-on" })).toBeTruthy();
    // Its blank draft would list under the box copy's title, so it says so.
    expect(within(boxForm).getByText(TITLE_TAKEN)).toBeTruthy();
  });
});
