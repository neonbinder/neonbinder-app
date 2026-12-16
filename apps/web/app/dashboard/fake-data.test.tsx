import { describe, expect, it } from "vitest";
import { initialCollectionState, MAIN_BINDER_ID } from "@/app/collection/final/store";
import { BULK_BOX_ID } from "@/app/collection/final/data/sample/bulkBox";
import { binders as seedBinders, evaluateRule, getCard as getFixtureCard } from "@/app/collection/prototypes/_shared/data";
import { cards as fixtureCards } from "@/app/collection/prototypes/_shared/data";
import { bindersOf, getDashboard } from "./fake-data";

// The demo dashboard opens each card's panel on the demo's collection store,
// so every card the dashboard names must sit where the store keeps it.
const store = initialCollectionState();
const containers = new Map(store.containers.map((c) => [c.id, c]));
const data = getDashboard();

function copiesOf(cardId: string) {
  return store.copies.filter((c) => c.cardId === cardId);
}

function inBoxes(cardId: string): number {
  return copiesOf(cardId)
    .filter((c) => containers.get(c.homeId)?.kind === "box")
    .reduce((n, c) => n + c.quantity, 0);
}

describe("the demo dashboard agrees with the demo store", () => {
  it("files every Fresh Pull in the binder it names", () => {
    const pulls = data.additions.flatMap((b) => b.cards);
    expect(pulls.length).toBeGreaterThan(0);
    for (const pull of pulls) {
      const homes = copiesOf(pull.id).map((c) => containers.get(c.homeId));
      expect(homes.some((h) => h?.kind === "binder" && h.name === pull.binderName), `${pull.title} in ${pull.binderName}`).toBe(true);
    }
    for (const b of data.additions) {
      expect(b.binders.reduce((n, x) => n + x.count, 0)).toBe(b.cards.length);
    }
  });

  it("lists every New Listing as the store's own box line: the box, the quantity, the price", () => {
    expect(data.newListings.length).toBeGreaterThan(0);
    for (const l of data.newListings) {
      const line = store.copies.find((c) => c.id === l.lineId);
      expect(line?.cardId).toBe(l.id);
      expect(line?.homeId).toBe(l.boxId);
      expect(containers.get(l.boxId)?.kind).toBe("box");
      expect(containers.get(l.boxId)?.name).toBe(l.boxName);
      expect(line?.quantity).toBe(l.quantity);
      // The line's own price, else its checklist's common price (the demo seeds one, NEO-844).
      const price = line?.minPrice ?? store.commonPrices?.[l.card.variant.id];
      expect(l.priceCents).toBe(price === undefined ? null : Math.round(price * 100));
    }
  });

  it("sells only cards the boxes hold, and an oversold line counts what they really hold", () => {
    const lines = data.sales?.unshipped.flatMap((s) => s.lines) ?? [];
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      if (!line.card) continue;
      expect(inBoxes(line.card.id), line.card.title).toBeGreaterThan(0);
      if (line.problem?.kind === "oversold") {
        expect(line.problem.inBoxes).toBe(inBoxes(line.card.id));
        expect(line.problem.sold).toBeGreaterThan(line.problem.inBoxes);
      }
    }
  });

  it("flags no sale line but an oversold one, and a title-only line is no problem", () => {
    const orders = data.sales?.unshipped ?? [];
    for (const line of orders.flatMap((s) => s.lines)) {
      if (line.problem) expect(line.problem.kind).toBe("oversold");
    }
    const titleOnly = orders.filter((o) => o.lines.every((l) => !l.card));
    expect(titleOnly.length).toBeGreaterThan(0);
    for (const o of titleOnly) {
      expect(o.firstCard).toBeNull();
      expect(o.hasProblem).toBe(false);
      expect(o.lines.every((l) => l.title)).toBe(true);
    }
  });

  it("holds back only cards in a box", () => {
    const held = data.syncStatus?.problems.flatMap((p) => p.cards) ?? [];
    expect(held.length).toBeGreaterThan(0);
    for (const { card } of held) expect(inBoxes(card.id), card.title).toBeGreaterThan(0);
  });

  it("chases exactly the store's Want List, for the binder each want names", () => {
    expect(data.wantList.map((w) => w.id)).toEqual(store.wants.map((w) => w.cardId));
    data.wantList.forEach((w, i) => {
      const binderId = store.wants[i].binderId;
      expect(w.forBinder).toBe(binderId ? (containers.get(binderId)?.name ?? null) : null);
    });
  });

  it("cheers the 1989 Score set the store owns whole, Barry Sanders last, today's pulls first", () => {
    const done = data.justCompleted;
    expect(done).not.toBeNull();
    expect(done!.total).toBe(330);
    expect(done!.lastCard.cardNumber).toBe("257");
    expect(done!.cards.length).toBeGreaterThan(0);
    expect(done!.cards.length).toBeLessThanOrEqual(9);
    expect(done!.cards[0].id).toBe(done!.lastCard.id);
    // Every card the cheer shows is one the store holds.
    for (const card of done!.cards) expect(copiesOf(card.id).length, card.id).toBeGreaterThan(0);
    // And the store holds every card of the set's base checklist.
    const base = fixtureCards.filter((c) => c.setId === "1989-score-football" && c.variantPath.type === "Base");
    expect(base).toHaveLength(330);
    expect(base.every((c) => copiesOf(c.id).length > 0)).toBe(true);
  });

  it("files a Fresh Pull that is also on the Want List: today's Barry Sanders, wanted graded", () => {
    const wanted = new Set(data.wantList.map((w) => w.id));
    const today = data.additions[0];
    expect(today.whenLabel).toBe("Today");
    const barry = today.cards.find((c) => c.id === data.justCompleted?.lastCard.id);
    expect(barry, "Barry Sanders among today's pulls").toBeDefined();
    expect(wanted.has(barry!.id)).toBe(true);
  });

  it("stands the store's boxes in use on the shelf, each with what it holds", () => {
    const boxes = data.shelfBoxes ?? [];
    expect(boxes.length).toBeGreaterThan(0);
    expect(data.totals.boxes).toBe(boxes.length);
    for (const box of boxes) {
      expect(containers.get(box.id)?.kind).toBe("box");
      const held = store.copies.filter((c) => c.homeId === box.id).reduce((n, c) => n + c.quantity, 0);
      expect(box.cardCount).toBe(held);
      expect(box.cardCount).toBeGreaterThan(0);
    }
  });

  it("piles up for trade exactly the store's flagged copies", () => {
    const flagged = store.copies.filter((c) => c.upForTrade);
    expect(data.tradePile.count).toBe(flagged.reduce((n, c) => n + c.quantity, 0));
    expect(new Set(data.tradePile.cards.map((c) => c.id))).toEqual(new Set(flagged.map((c) => c.cardId)));
  });

  it("counts Main as the store files it, up-for-trade copies included", () => {
    const main = bindersOf(data).find((b) => b.id === "main");
    const held = store.copies.filter((c) => c.homeId === MAIN_BINDER_ID).reduce((n, c) => n + c.quantity, 0);
    expect(main?.cardCount).toBe(held);
  });

  it("guesses in the hopper only at cards the collector does not own yet", () => {
    const guesses = data.intake.uploads.flatMap((u) => u.guesses);
    expect(guesses.length).toBeGreaterThan(0);
    for (const guess of guesses) expect(copiesOf(guess.id), guess.title).toHaveLength(0);
  });

  it("counts a Bulk box card as had in no checklist or board (a card for sale is not owned, NEO-359)", () => {
    const bulkOnly = new Set(
      store.copies
        .filter((c) => c.homeId === "box-bulk")
        .map((c) => c.cardId)
        .filter((id) => copiesOf(id).every((c) => c.homeId === "box-bulk")),
    );
    expect(bulkOnly.size).toBeGreaterThan(50);
    const contenders = data.building.find((b) => b.setId === "1996-playoff-contenders");
    expect(contenders, "the Contenders board stays").toBeDefined();
    expect(contenders!.need).toBeGreaterThan(0);
    for (const b of data.building) {
      const had = new Set(b.baseBulbs.filter((x) => x.owned).map((x) => x.cardNumber));
      for (const card of fixtureCards.filter((c) => c.setId === b.setId && c.variantPath.type === "Base" && c.variation === null && bulkOnly.has(c.id))) {
        expect(had.has(card.cardNumber), `${b.setLabel} #${card.cardNumber}`).toBe(false);
        expect(b.neededNumbers, `${b.setLabel} #${card.cardNumber}`).toContain(card.cardNumber);
      }
    }
  });
});

describe("the Bulk box is stock, not collection (NEO-805)", () => {
  // `owned`, smart binders, the shelf's pockets and the cheer all read the
  // seed minus the Bulk box; the totals and box counts deliberately keep it.
  const bulkCopies = store.copies.filter((c) => c.homeId === BULK_BOX_ID);
  const bulkCardIds = new Set(bulkCopies.map((c) => c.cardId));
  const bulkOnly = new Set([...bulkCardIds].filter((id) => copiesOf(id).every((c) => c.homeId === BULK_BOX_ID)));
  const collection = store.copies.filter((c) => c.homeId !== BULK_BOX_ID);

  it("starts from a Bulk box with Bulk-only cards and cards it duplicates (the pins below are not vacuous)", () => {
    expect(bulkOnly.size).toBeGreaterThan(50);
    expect([...bulkCardIds].some((id) => !bulkOnly.has(id))).toBe(true);
  });

  it("counts a smart binder's cards from the collection's copies alone, and lists no Bulk-only card as new", () => {
    const rules = [
      ...seedBinders.flatMap((b) => (b.kind === "smart" ? [{ name: b.name, rule: b.rule }] : [])),
    ];
    expect(rules.length).toBeGreaterThan(0);
    for (const { name, rule } of rules) {
      const summary = data.smartBinders.find((s) => s.name === name);
      expect(summary, name).toBeDefined();
      const expected = collection.filter((c) => evaluateRule(rule, getFixtureCard(c.cardId))).reduce((n, c) => n + c.quantity, 0);
      expect(summary!.cardCount, name).toBe(expected);
    }
    for (const s of data.smartBinders) {
      expect(s.newCards.some((c) => bulkOnly.has(c.id)), s.name).toBe(false);
    }
  });

  it("files no Bulk-only card in any shelf binder's pockets or could-fit list, and counts only the collection's copies in Main", () => {
    const shelf = bindersOf(data);
    expect(shelf.length).toBeGreaterThan(1);
    for (const b of shelf) {
      const filled = b.pockets.flatMap((p) => (p.kind === "card" ? [p.card.id] : []));
      expect(filled.some((id) => bulkOnly.has(id)), `${b.name} pockets`).toBe(false);
      expect(b.couldFit.some((c) => bulkOnly.has(c.id)), `${b.name} could fit`).toBe(false);
    }
    // A smart binder holds what matched before the last visit: the collection's copies, less the new ones not filed yet.
    for (const { name, rule } of seedBinders.flatMap((b) => (b.kind === "smart" ? [{ name: b.name, rule: b.rule }] : []))) {
      const spine = shelf.find((b) => b.name === name)!;
      const unfiled = new Set(spine.couldFit.map((c) => c.id));
      const filedQty = collection
        .filter((c) => evaluateRule(rule, getFixtureCard(c.cardId)) && !unfiled.has(c.cardId))
        .reduce((n, c) => n + c.quantity, 0);
      expect(spine.cardCount, name).toBe(filedQty);
    }
    const heldIn = (id: string) => store.copies.filter((c) => c.homeId === id).reduce((n, c) => n + c.quantity, 0);
    expect(heldIn(BULK_BOX_ID)).toBeGreaterThan(0);
    expect(shelf.find((b) => b.id === "main")?.cardCount).toBe(heldIn(MAIN_BINDER_ID));
  });

  it("orders the 1989 cheer by when each card reached the binder, never by a Bulk duplicate's date", () => {
    const done = data.justCompleted;
    expect(done, "the 1989 list stays complete").not.toBeNull();
    const dupes = done!.cards.filter((c) => bulkCardIds.has(c.id) && !bulkOnly.has(c.id));
    expect(dupes.length, "the cheer shows a card the Bulk box also holds").toBeGreaterThan(0);
    const binderDate = (id: string) => collection.filter((c) => c.cardId === id).map((c) => c.acquiredAt).sort().at(-1) ?? "";
    // After the cards that finished it today, the rest run newest-in-binder first.
    const dates = done!.cards.map((c) => binderDate(c.id));
    const afterToday = dates.slice(done!.cards.findIndex((c) => c.id !== done!.lastCard.id && binderDate(c.id) < "2026-11-08"));
    expect([...afterToday].sort().reverse()).toEqual(afterToday);
  });

  it("keeps the Bulk box in the greeting's total, and the shelf box's count equals its lines", () => {
    expect(data.totals.cards).toBe(store.copies.reduce((n, c) => n + c.quantity, 0));
    const lines = bulkCopies.reduce((n, c) => n + c.quantity, 0);
    expect(lines).toBeGreaterThan(0);
    const shelfBox = data.shelfBoxes?.find((b) => b.id === BULK_BOX_ID);
    expect(shelfBox?.cardCount).toBe(lines);
  });
});
