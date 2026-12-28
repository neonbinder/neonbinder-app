import { describe, expect, it } from "vitest";
import {
  MINT_AT_A_TIME,
  checklistStickerCopies,
  REFUSAL_LINE,
  mergeMints,
  mintRuns,
  planStickers,
  stickerCaption,
  stickerPages,
  stickersFor,
  type MintResult,
  type StickerCopy,
} from "./stickerPlan";

// Every copy is one card number unless a test says otherwise, so they keep the order given.
const copy = (copyId: string, quantity: number, caption = `#${copyId} Griffey`, cardNumber = "1"): StickerCopy => ({ copyId, quantity, caption, cardNumber });
/** A copy of card `#cardNumber`, its host and server captions both `id`. */
const numbered = (copyId: string, cardNumber: string, quantity = 1) => copy(copyId, quantity, copyId, cardNumber);
const mintedAs = (copyId: string) => minted(copyId, `tok-${copyId}`, 5, copyId);
// The server's caption defaults to what the host calls the card, so a test reads the same either way until it says otherwise.
const minted = (copyId: string, token: string, dollars = 5, caption = `#${copyId} Griffey`) =>
  ({ copyId, token, dollars, caption, quantity: 1, label: "raw" as const }) as MintResult["stickers"][number];
const refused = (copyId: string, refusal: string) => ({ copyId, refusal }) as MintResult["stickers"][number];
const answer = (...stickers: MintResult["stickers"]): MintResult => ({ username: "slugger", stickers });

describe("the count rule (Q2)", () => {
  it("is one sticker per copy held", () => {
    expect(stickersFor({ quantity: 1 })).toBe(1);
    expect(stickersFor({ quantity: 4 })).toBe(4);
  });

  it("sums over every line that shares a sticker, and dedupes the token", () => {
    // A raw card in two conditions is two lines and one sticker; each scan adds one, so each copy gets its own.
    const copies = [copy("a", 2), copy("b", 3)];
    const plan = planStickers(copies, answer(minted("a", "tok-1"), minted("b", "tok-1", 5, "#a Griffey")));
    expect(plan.stickers).toEqual([{ token: "tok-1", dollars: 5, caption: "#a Griffey", count: 5 }]);
    expect(plan.total).toBe(5);
    expect(stickerPages(plan, true)).toHaveLength(5);
  });

  it("keeps each serial-numbered copy's own caption when they share a token (NEO-929)", () => {
    const plan = planStickers(
      [copy("a", 1), copy("b", 1), copy("c", 2)],
      answer(minted("a", "tok-1", 5, "Griffey 146/200"), minted("b", "tok-1", 5, "Griffey 9/200"), minted("c", "tok-1", 5, "Griffey /200")),
    );
    expect(plan.total).toBe(4);
    expect(stickerPages(plan, true).map((p) => p.caption)).toEqual(["Griffey 146/200", "Griffey 9/200", "Griffey /200", "Griffey /200"]);
  });

  it("prints the server's caption (the dealer's own, else the card's), never the host's name for the card", () => {
    const plan = planStickers([copy("a", 1, "#38 Griffey")], answer(minted("a", "tok-a", 5, "Gold /50")));
    expect(plan.stickers[0].caption).toBe("Gold /50");
    expect(stickerPages(plan, true).map((p) => p.caption)).toEqual(["Gold /50"]);
  });

  it("keeps different stickers apart, equal numbers in the order the copies came", () => {
    const plan = planStickers([copy("a", 1), copy("b", 2)], answer(minted("a", "tok-a", 3), minted("b", "tok-b", 9)));
    expect(stickerPages(plan, true).map((p) => [p.caption, p.dollars])).toEqual([
      ["#a Griffey", 3],
      ["#b Griffey", 9],
      ["#b Griffey", 9],
    ]);
  });
});

describe("card number order (NEO-1074)", () => {
  const captions = (copies: StickerCopy[]) =>
    stickerPages(planStickers(copies, answer(...copies.map((c) => mintedAs(c.copyId)))), true).map((p) => p.caption);

  it("prints copies handed over in scan order in card number order", () => {
    const scanned = [numbered("c100", "100"), numbered("c13b", "13b"), numbered("bdc", "BDC-7"), numbered("c2", "2"), numbered("c13", "13")];
    expect(captions(scanned)).toEqual(["c2", "c13", "c13b", "c100", "bdc"]);
  });

  it("keeps equal numbers in the order given", () => {
    const scanned = [numbered("second", "13"), numbered("first", "2"), numbered("third", "13"), numbered("fourth", "13")];
    expect(captions(scanned)).toEqual(["first", "second", "third", "fourth"]);
  });

  it("keeps a line's copies together", () => {
    expect(captions([numbered("c13", "13", 2), numbered("c2", "2", 3)])).toEqual(["c2", "c2", "c2", "c13", "c13"]);
  });

  it("orders by the card's number, never by what the caption says", () => {
    const copies = [copy("a", 1, "#1 Griffey", "20"), copy("b", 1, "#9 Jones", "3")];
    const plan = planStickers(copies, answer(minted("a", "tok-a", 5, "Gold /50"), minted("b", "tok-b", 5, "Zed")));
    expect(stickerPages(plan, true).map((p) => p.caption)).toEqual(["Zed", "Gold /50"]);
  });

  it("names the left-out cards in number order too", () => {
    const plan = planStickers(
      [numbered("c100", "100"), numbered("c2", "2"), numbered("c13", "13")],
      answer(refused("c100", "no_price"), refused("c2", "no_price"), refused("c13", "no_price")),
    );
    expect(plan.leftOut).toEqual([{ reason: "no_price", captions: ["c2", "c13", "c100"] }]);
  });

  it("leaves the host's list as it was", () => {
    const scanned = [numbered("c100", "100"), numbered("c2", "2")];
    planStickers(scanned, answer());
    expect(scanned.map((c) => c.copyId)).toEqual(["c100", "c2"]);
  });
});

describe("pages", () => {
  const plan = planStickers([copy("a", 1)], answer(minted("a", "tok-a", 25)));

  it("carry the seller's sale link and the price", () => {
    const [page] = stickerPages(plan, true);
    expect(page.url).toContain("neonbinder.io/s/");
    expect(page.url).toContain("tok-a");
    expect(page.dollars).toBe(25);
  });

  it("drop the price, and only the price, when the seller turns it off (D4)", () => {
    const [on] = stickerPages(plan, true);
    const [off] = stickerPages(plan, false);
    expect(off.dollars).toBeUndefined();
    expect("dollars" in off).toBe(false);
    expect({ url: off.url, caption: off.caption }).toEqual({ url: on.url, caption: on.caption });
  });

  it("are none with no public profile", () => {
    const none = planStickers([copy("a", 1)], { username: null, stickers: [refused("a", "no_profile")] });
    expect(stickerPages(none, true)).toEqual([]);
  });
});

describe("what is left out", () => {
  it("names every refusal with its reason, each card once", () => {
    const copies = [copy("a", 1), copy("b", 1), copy("c", 1), copy("d", 1), copy("e", 1), copy("f", 1), copy("g", 1, "#a Griffey")];
    const plan = planStickers(
      copies,
      answer(
        minted("a", "tok-a"),
        refused("b", "no_price"),
        refused("c", "no_cert"),
        refused("d", "own_card"),
        refused("e", "not_in_box"),
        refused("f", "not_found"),
        refused("g", "no_price"),
      ),
    );
    expect(plan.total).toBe(1);
    expect(plan.leftOut).toEqual([
      { reason: "no_price", captions: ["#b Griffey", "#a Griffey"] },
      { reason: "no_cert", captions: ["#c Griffey"] },
      { reason: "own_card", captions: ["#d Griffey"] },
      { reason: "not_in_box", captions: ["#e Griffey"] },
      { reason: "not_found", captions: ["#f Griffey"] },
    ]);
    expect(REFUSAL_LINE.no_price).toBe("No price yet");
    expect(REFUSAL_LINE.no_cert).toBe("Add the cert number to print a sticker");
    expect(REFUSAL_LINE.no_profile).toBe("Set up your public profile to print stickers");
  });

  it("lists a card whose caption is still over 20 right after the no-price ones, named by the host's caption, and prints the rest", () => {
    const copies = [copy("a", 1), copy("b", 1, "#38 Griffey"), copy("c", 1)];
    const plan = planStickers(
      copies,
      answer(minted("a", "tok-a"), refused("b", "caption_too_long"), refused("c", "no_price")),
    );
    expect(plan.total).toBe(1);
    expect(plan.leftOut).toEqual([
      { reason: "no_price", captions: ["#c Griffey"] },
      { reason: "caption_too_long", captions: ["#38 Griffey"] },
    ]);
    expect(REFUSAL_LINE.caption_too_long).toBe("Caption too long. Shorten it on the card");
  });

  it("says nothing about a card under the dealer's minimum, and does not print it (NEO-1074)", () => {
    const copies = [copy("a", 1), copy("b", 1, "#38 Griffey"), copy("c", 1)];
    const plan = planStickers(copies, answer(minted("a", "tok-a"), refused("b", "under_minimum"), refused("c", "no_price")));
    expect(plan.total).toBe(1);
    expect(stickerPages(plan, true)).toHaveLength(1);
    expect(plan.leftOut).toEqual([{ reason: "no_price", captions: ["#c Griffey"] }]);
    expect(planStickers([copy("b", 1)], answer(refused("b", "under_minimum"))).leftOut).toEqual([]);
  });

  it("reads a copy the server never answered as not found", () => {
    const plan = planStickers([copy("a", 1)], answer());
    expect(plan.leftOut).toEqual([{ reason: "not_found", captions: ["#a Griffey"] }]);
  });

  it("prints the rest when some are left out (S11)", () => {
    const plan = planStickers([copy("a", 1), copy("b", 1)], answer(minted("a", "tok-a"), refused("b", "no_price")));
    expect(plan.total).toBe(1);
    expect(stickerPages(plan, true)).toHaveLength(1);
  });

  it("is no profile for every card, and no pages", () => {
    const plan = planStickers([copy("a", 1), copy("b", 1)], { username: null, stickers: [refused("a", "no_profile"), refused("b", "no_profile")] });
    expect(plan.total).toBe(0);
    expect(plan.leftOut.map((l) => l.reason)).toEqual(["no_profile"]);
  });
});

describe("asking the server", () => {
  it("sends each copy once, in runs the server takes", () => {
    const copies = Array.from({ length: MINT_AT_A_TIME * 2 + 1 }, (_, i) => copy(`c${i}`, 1));
    const runs = mintRuns([...copies, copy("c0", 1)]);
    expect(runs.map((r) => r.length)).toEqual([MINT_AT_A_TIME, MINT_AT_A_TIME, 1]);
    expect(runs.flat()).toHaveLength(copies.length);
  });

  it("merges the runs' answers", () => {
    const merged = mergeMints([answer(minted("a", "t1")), answer(minted("b", "t2"))]);
    expect(merged.username).toBe("slugger");
    expect(merged.stickers.map((s) => s.copyId)).toEqual(["a", "b"]);
  });
});

describe("the caption", () => {
  it("is the number and the first player's surname", () => {
    expect(stickerCaption("38", "Ken Griffey Jr.")).toBe("#38 Griffey");
    expect(stickerCaption("NNO", undefined)).toBe("#NNO");
  });
});

describe("a checklist's stickers", () => {
  const shown = [
    { id: "k1", cardNumber: "38", players: [{ name: "Ken Griffey Jr." }] },
    { id: "k2", cardNumber: "12", players: [] },
  ] as unknown as Parameters<typeof checklistStickerCopies>[0];
  const held = (id: string, cardId: string, homeId: string, quantity: number, homeKind: "box" | "binder" = "box") =>
    ({ id, cardId, homeId, quantity, homeKind }) as Parameters<typeof checklistStickerCopies>[1][number];
  const copies = [held("a", "k1", "box1", 2), held("b", "k1", "box2", 1), held("c", "k2", "box2", 1), held("d", "k1", "binder1", 5, "binder"), held("e", "k9", "box1", 1)];

  it("takes every box's copies of the cards shown, never a binder's", () => {
    expect(checklistStickerCopies(shown, copies)).toEqual([
      { copyId: "a", quantity: 2, cardNumber: "38", caption: "#38 Griffey" },
      { copyId: "b", quantity: 1, cardNumber: "38", caption: "#38 Griffey" },
      { copyId: "c", quantity: 1, cardNumber: "12", caption: "#12" },
    ]);
  });
});
