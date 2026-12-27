import { useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Theme } from "@radix-ui/themes";
import { TITLE_TAKEN } from "@/lib/collection/title-add-on";
import { cardsInSet, sets } from "../prototypes/_shared/data";
import CardDetail, { type HeldBack } from "./CardDetail";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import { CollectionStoreContext, SideProvider, useCollectionActions, useCopiesOf } from "./data/store";
import type { Card, Copy, Side } from "./data/types";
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

/** A fixture card no demo copy is of, made a 1/1 (or numbered to `server.printRun`). */
function oneOfOne(): Card {
  const owned = new Set(initialCollectionState().copies.map((c) => c.cardId));
  const free = sets.flatMap((set) => cardsInSet(set.id)).find((c) => !owned.has(c.id))!;
  return { ...demoCard(free.id)!, printRun: server.printRun };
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

/**
 * What the server says it held: nothing, the card's oldest copy, a copy that is
 * gone, or no answer yet. `addGate` keeps an add from answering after its line
 * is drawn, as a slow server does.
 */
const server: {
  namesOldest: boolean;
  namesGone: boolean;
  waiting: boolean;
  heldId: string | null | undefined;
  printRun: number;
  addGate: Promise<void> | null;
  asked: string[];
  /** NEO-973: the reason each ask was for, the copy (by its place) the server names, and which notes' copies have a photo. */
  reasons: string[];
  namesNth: number | null;
  pictured: string[];
} = { namesOldest: false, namesGone: false, waiting: false, heldId: null, printRun: 1, addGate: null, asked: [], reasons: [], namesNth: null, pictured: [] };

/** The store's copies of a card, those whose note is in `server.pictured` with a photo. */
function usePictured(copies: readonly Copy[] | undefined) {
  return useMemo(() => copies?.map((c) => (server.pictured.includes(c.notes) ? { ...c, hasPhotos: true } : c)), [copies]);
}

function WithTitleFacts({ children }: { children: ReactNode }) {
  const store = useContext(CollectionStoreContext)!;
  const useCopiesOfPictured = (id: Parameters<typeof store.data.useCopiesOf>[0]) => usePictured(store.data.useCopiesOf(id));
  return (
    <CollectionStoreContext.Provider
      value={{
        ...store,
        capabilities: { ...store.capabilities, marketplaceListing: true },
        data: { ...store.data, useCopiesOf: useCopiesOfPictured },
        actions: {
          ...store.actions,
          addLineItem: async (...args: Parameters<typeof store.actions.addLineItem>) => {
            const added = await store.actions.addLineItem(...args);
            if (server.addGate) await server.addGate;
            return added;
          },
        },
        listing: stubListing({
          useCopyTitleFacts: (id) => (id ? FACTS : undefined),
          useHeldCopy: (id, platform, reason) => {
            if (id) {
              server.asked.push(platform);
              server.reasons.push(reason);
            }
            return id ? server.heldId : undefined;
          },
        }),
      }}
    >
      {children}
    </CollectionStoreContext.Provider>
  );
}

/** The server's answer, settled before the panel first draws. */
function nameHeldCopy(ids: readonly string[]) {
  const nth = server.namesNth !== null ? ids[server.namesNth] : null;
  server.heldId = server.waiting ? undefined : server.namesOldest ? ids[0] : server.namesGone ? "gone" : nth;
}

/** Draws the panel once the copies it is about are in the store. */
type SeedOptions = {
  labels?: (string | undefined)[];
  quantities?: number[];
  binders?: number[];
  prices?: (number | undefined)[];
  serials?: (string | undefined)[];
  slabs?: number[];
};

function Seeded({ card, notes, held, options }: { card: Card; notes: string[]; held?: HeldBack; options: SeedOptions }) {
  const writes = useCollectionActions();
  const copies = useCopiesOf(card.id);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void (async () => {
      for (const [i, note] of notes.entries()) {
        const home = options.binders?.includes(i) ? {} : { homeId: UNSORTED_BOX_ID };
        await writes.addLineItem(card, { quantity: options.quantities?.[i] ?? 1, condition: "Near Mint", acquiredAt: "", notes: note, listingLabel: options.labels?.[i], minPrice: options.prices?.[i], serialNumber: options.serials?.[i], ...(options.slabs?.includes(i) ? { graded: { grader: "PSA", grade: "9" } } : {}), ...home }, { keepsOwnLine: true });
      }
    })();
  }, [card, notes, writes, options]);
  if ((copies?.length ?? 0) < notes.length) return null;
  nameHeldCopy(copies!.map((c) => c.id));
  return <CardDetail card={card} onCancelAdd={() => {}} held={held} />;
}

function show(notes: string[], held?: HeldBack, side: Side = "collection", labels: (string | undefined)[] = [], more: SeedOptions = {}) {
  const card = oneOfOne();
  const options: SeedOptions = { labels, ...more };
  render(
    <Theme>
      <MemoryRouter>
        <DemoCollectionProvider storageKey="nb-test-title-add-on">
          <PageApiContext.Provider value={api}>
            <WithTitleFacts>
              <SideProvider value={side}>
                <Seeded card={card} notes={notes} held={held} options={options} />
              </SideProvider>
            </WithTitleFacts>
          </PageApiContext.Provider>
        </DemoCollectionProvider>
      </MemoryRouter>
    </Theme>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  server.namesOldest = false;
  server.printRun = 1;
  server.namesGone = false;
  server.waiting = false;
  server.addGate = null;
  server.asked.length = 0;
  server.reasons.length = 0;
  server.namesNth = null;
  server.pictured = [];
});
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
    // The line under the field, and the same words once in the status.
    const said = screen.getByText(TITLE_TAKEN, { selector: "p:not([role])" });
    const status = () => within(said.closest("form")!).getAllByRole("status").map((s) => s.textContent);
    expect(status()).toContain(TITLE_TAKEN);
    // A note, not a bad entry: the words can be saved as they are.
    expect(field.getAttribute("aria-invalid")).toBe("false");
    const form = said.closest("form")!;
    const from = screen.getByRole("group", { name: "From your note" });
    // "Waist-up portrait" is too long for the title.
    expect(within(from).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Use hair down",
      "Use FOX backdrop",
    ]);
    fireEvent.click(within(from).getByRole("button", { name: "Use FOX backdrop" }));
    expect(field.value).toBe("FOX backdrop");
    expect(screen.queryByText(TITLE_TAKEN)).toBeNull();
    expect(within(form).getAllByRole("status").map((s) => s.textContent)).toContain("Title add-on: FOX backdrop.");
    // The next keystroke ends the announcement.
    fireEvent.change(field, { target: { value: "FOX backdrop2" } });
    expect(within(form).getAllByRole("status").map((s) => s.textContent)).not.toContain("Title add-on: FOX backdrop.");
    fireEvent.change(field, { target: { value: "FOX backdrop" } });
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
    expect(within(boxForm).getByText(TITLE_TAKEN, { selector: "p:not([role])" })).toBeTruthy();
  });

  it("stays in the add form once shown, and keeps the keyboard", async () => {
    server.printRun = 50;
    show([GQ], undefined, "inventory");
    fireEvent.click(await screen.findByRole("button", { name: /^Add another copy of / }));
    const form = screen.getByRole("button", { name: "Add to inventory" }).closest("form")!;
    expect(within(form).queryByRole("textbox", { name: "Title add-on" })).toBeNull();
    const serial = within(form).getByRole("textbox", { name: "Serial number (out of 50)" });
    fireEvent.change(serial, { target: { value: "12/50" } });
    const field = within(form).getByRole<HTMLInputElement>("textbox", { name: "Title add-on" });
    fireEvent.change(field, { target: { value: "FOX" } });
    // No longer a copy that lists by itself, and then no words either.
    fireEvent.change(serial, { target: { value: "" } });
    field.focus();
    fireEvent.change(field, { target: { value: "" } });
    expect(within(form).getByRole("textbox", { name: "Title add-on" })).toBe(field);
    expect(document.activeElement).toBe(field);
  });

  it("opens the copy the server held, not the one it would have picked", async () => {
    server.namesOldest = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" });
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Title add-on" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    const notes = within(field.closest("form")!).getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" });
    expect(notes.value).toBe(GQ);
  });

  /** The note in the form the keyboard was put in: which copy the panel opened. */
  async function openedNote() {
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Title add-on" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    return within(field.closest("form")!).getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value;
  }

  it("with none named, opens the newest copy that has no words yet, over a newer one that has", async () => {
    show([GQ, FOX], { platform: "myslabs", reason: "sharedTitle" }, "collection", [undefined, "FOX backdrop"]);
    expect(await openedNote()).toBe(GQ);
    expect(server.asked).toContain("myslabs");
    expect(server.asked).not.toContain("ebay");
  });

  it("with none named and every copy worded, opens the newest", async () => {
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" }, "collection", ["GQ", "FOX"]);
    expect(await openedNote()).toBe(FOX);
  });

  it("picks a copy itself when the named one is no longer there", async () => {
    server.namesGone = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" });
    expect(await openedNote()).toBe(FOX);
  });

  it("with none named and a line holding two copies, opens that line on Quantity and says to split it", async () => {
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" }, "collection", [], { quantities: [2, 1] });
    const said = "Held back from eBay: this line holds more than one copy of a 1/1. Set it to 1 and add the other as its own copy.";
    expect(await screen.findByText(said)).toBeTruthy();
    const form = screen.getByRole("button", { name: "Save copy" }).closest("form")!;
    const quantity = within(form).getByRole("spinbutton", { name: "Quantity" });
    await waitFor(() => expect(document.activeElement).toBe(quantity));
    expect(within(form).getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value).toBe(GQ);
  });

  it("opens the named copy on its title although another line holds two", async () => {
    server.namesOldest = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" }, "collection", [], { quantities: [1, 2] });
    expect(await openedNote()).toBe(GQ);
    expect(screen.getByText(/another copy of this card already lists under this title\. Add a few words/)).toBeTruthy();
  });

  it("falls back to its own pick when the named copy is no longer in a box", async () => {
    server.namesOldest = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" }, "collection", [], { binders: [0] });
    expect(await openedNote()).toBe(FOX);
  });

  it.each(["another copy's Edit", "Add"])("a held copy still being asked for does not open over %s", async (pressed) => {
    server.waiting = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" });
    await screen.findByText(/^Held back from eBay/);
    if (pressed === "Add") {
      fireEvent.click(await screen.findByRole("button", { name: /^Add another copy of / }));
    } else {
      fireEvent.click((await screen.findAllByRole("button", { name: /^Edit / }))[0]);
    }
    const opened = () => screen.getByRole("button", { name: pressed === "Add" ? "Add to collection" : "Save copy" }).closest("form")!;
    fireEvent.change(within(opened()).getByRole("textbox", { name: "Notes" }), { target: { value: "typed" } });
    // The answer lands: the next draw of the panel must not open a copy over this form.
    server.waiting = false;
    server.heldId = null;
    fireEvent.change(within(opened()).getByRole("textbox", { name: "Notes" }), { target: { value: "typed more" } });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(within(opened()).getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value).toBe("typed more");
    expect(screen.getAllByRole("button", { name: /^(Save copy|Add to collection)$/ })).toHaveLength(1);
  });

  it("opens no form while the server has not said which copy it held", async () => {
    server.waiting = true;
    show([GQ, FOX], { platform: "ebay", reason: "sharedTitle" });
    await screen.findByText(/^Held back from eBay/);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("button", { name: "Save copy" })).toBeNull();
  });

  it("does not say the title is taken while an add is on its way and its own line is already listed", async () => {
    let answer!: () => void;
    show([GQ], undefined, "inventory");
    fireEvent.click(await screen.findByRole("button", { name: /^Add another copy of / }));
    const form = screen.getByRole("button", { name: "Add to inventory" }).closest("form")!;
    fireEvent.change(within(form).getByRole("textbox", { name: "Title add-on" }), { target: { value: "FOX backdrop" } });
    expect(within(form).queryByText(TITLE_TAKEN)).toBeNull();
    server.addGate = new Promise<void>((resolve) => (answer = resolve));
    fireEvent.click(within(form).getByRole("button", { name: "Add to inventory" }));
    // The new line is drawn with the draft's own words, and the form still open.
    expect(await screen.findByRole("button", { name: /^Edit .*, FOX backdrop$/ })).toBeTruthy();
    expect(within(form).getByRole<HTMLInputElement>("textbox", { name: "Title add-on" }).value).toBe("FOX backdrop");
    expect(within(form).queryByText(TITLE_TAKEN)).toBeNull();
    await act(async () => answer());
  });
});

/** NEO-973: two copies of one card held for a photo or a price must open the one that lacks it. */
describe("a card held back for a photo or a price", () => {
  const PHOTO = { platform: "ebay", reason: "noPhoto" } as const;
  const PRICE = { platform: "ebay", reason: "noPrice" } as const;
  const HAS_PHOTO = "the pictured one";
  const BARE = "the bare one";
  const THIRD = "a third one";

  const openForm = async () => (await screen.findByRole("button", { name: "Save copy" })).closest("form")!;
  const noteOf = (form: HTMLElement) => within(form).getByRole<HTMLTextAreaElement>("textbox", { name: "Notes" }).value;
  /** The note of the copy opened for a photo, once the keyboard is on its "Add front". */
  async function openedForPhoto() {
    const form = await openForm();
    await waitFor(() => expect(document.activeElement?.getAttribute("data-copy-photo-add")).toBe("front"));
    return noteOf(form);
  }
  async function openedForPrice() {
    const form = await openForm();
    await waitFor(() => expect(document.activeElement?.hasAttribute("data-copy-price")).toBe(true));
    return noteOf(form);
  }

  it("opens the copy the server held for its photo, not the first copy in a box", async () => {
    server.pictured = [HAS_PHOTO];
    server.namesNth = 1;
    show([HAS_PHOTO, BARE], PHOTO);
    expect(await openedForPhoto()).toBe(BARE);
    expect(server.reasons).toContain("noPhoto");
  });

  it("with none named (a shared listing), opens a copy that has no photo", async () => {
    server.printRun = 100;
    server.pictured = [HAS_PHOTO];
    show([HAS_PHOTO, BARE], PHOTO);
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("with none named, takes an ordinary copy before one that lists by itself", async () => {
    server.printRun = 50;
    show([THIRD, BARE], PHOTO, "collection", [], { serials: ["1/50"] });
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("with none named, passes over a slab, which eBay never lists", async () => {
    server.printRun = 100;
    show([THIRD, BARE], PHOTO, "collection", [], { slabs: [0] });
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("opens the other copy without a photo when the named one has since been given one", async () => {
    server.pictured = [HAS_PHOTO];
    server.namesNth = 0;
    show([HAS_PHOTO, BARE], PHOTO);
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("opens the named copy when it has a photo and no other lacks one (the photo could not be sent)", async () => {
    server.pictured = [HAS_PHOTO, THIRD];
    server.namesNth = 1;
    show([HAS_PHOTO, THIRD], PHOTO);
    expect(await openedForPhoto()).toBe(THIRD);
  });

  it("picks a copy without a photo when the named one is gone", async () => {
    server.pictured = [HAS_PHOTO];
    server.namesGone = true;
    show([HAS_PHOTO, BARE], PHOTO);
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("picks a copy without a photo when the named one has moved to a binder", async () => {
    server.pictured = [HAS_PHOTO];
    server.namesNth = 2;
    show([HAS_PHOTO, BARE, THIRD], PHOTO, "collection", [], { binders: [2] });
    expect(await openedForPhoto()).toBe(BARE);
  });

  it("opens no form while the server has not said which copy it held", async () => {
    server.waiting = true;
    show([HAS_PHOTO, BARE], PHOTO);
    await screen.findByText(/^Held back from eBay/);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole("button", { name: "Save copy" })).toBeNull();
  });

  it("opens the copy the server held for its price, on Price", async () => {
    server.namesNth = 1;
    show([THIRD, BARE], PRICE);
    expect(await openedForPrice()).toBe(BARE);
    expect(server.reasons).toContain("noPrice");
  });

  it("with none named for a price, opens a copy with no price of its own", async () => {
    server.printRun = 100;
    show([THIRD, BARE], PRICE, "collection", [], { prices: [5, undefined] });
    expect(await openedForPrice()).toBe(BARE);
  });
});
