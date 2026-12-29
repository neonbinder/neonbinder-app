/**
 * NEO-831 — what a price-sticker print holds, as pure rules.
 *
 * A host (the inventory checklist, an Add Cards run, a card panel line) hands
 * over the box copies it wants stickers for. `saleStickers.mint` answers per
 * copy with a token or a refusal; this turns the copies and the answers into
 * the pages to print, in card number order (NEO-1074), and the lines to say
 * about what was left out that the seller can fix.
 *
 * No condition lives here that the server does not already decide: a refusal
 * is the server's word (no price, no cert, no public profile), and this only
 * words it. A card under the seller's minimum is refused like any other and
 * never prints, but is not listed (NEO-1074).
 */

import { playerNameParts } from "../playerName";
import { stickerUrl } from "@/lib/sale/sticker-link";
import type { PriceStickerPage } from "@/lib/print/price-sticker-html";
import type { api } from "@/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { compareCardNumbers } from "../data/labels";
import type { Card, Copy } from "../data/types";

/**
 * What `saleStickers.mint` returns. `username: null` and the stickers all refused
 * `no_profile` come as one branch of a union; a merge of several answers is the
 * plain shape, so this names it.
 */
export type MintResult = {
  username: string | null;
  stickers: FunctionReturnType<typeof api.saleStickers.mint>["stickers"];
};

/** Why a copy got no sticker (`convex/saleStickers.ts`). */
export type Refusal = Extract<MintResult["stickers"][number], { refusal: string }>["refusal"];

/** The refusals a print says something about: the ones the seller can fix. */
export type ListedRefusal = Exclude<Refusal, "under_minimum">;

/**
 * The most copies one `mint` call takes (`MAX_MINT_COPIES`, `convex/saleStickers.ts`;
 * a component cannot import a bound from a server module, so it is kept in step by hand).
 */
export const MINT_AT_A_TIME = 200;

/** One box copy line a host wants stickers for. */
export interface StickerCopy {
  copyId: string;
  /** Copies on the line: the count rule below reads it. */
  quantity: number;
  /** NEO-1102 — for a host that keeps a printed count: the line's count once these have printed. */
  printedTotal?: number;
  /** The card's number: the print order (NEO-1074). */
  cardNumber: string;
  /** `#38 Griffey`: how a left-out card is named. The line under the code is the server's (`PlannedSticker.caption`). */
  caption: string;
}

/**
 * Q2 — how many stickers one line prints: one per copy held, so every card on
 * the table gets its own (D2: "each scan adds one, up to the quantity held").
 * The one place the count is decided.
 */
export function stickersFor(copy: Pick<StickerCopy, "quantity">): number {
  return Math.max(1, Math.floor(copy.quantity));
}

/** `#38 Griffey`: the card number and the first player's surname. Display only. */
export function stickerCaption(cardNumber: string, playerName: string | undefined): string {
  const surname = playerName ? playerNameParts(playerName).last : "";
  return surname ? `#${cardNumber} ${surname}` : `#${cardNumber}`;
}

/**
 * The stickers a checklist asks for: a copy of each card shown, box copies only
 * (never a binder's), in every box.
 */
export function checklistStickerCopies(
  shown: readonly Pick<Card, "id" | "cardNumber" | "players">[],
  copies: readonly Pick<Copy, "id" | "cardId" | "quantity" | "homeId" | "homeKind">[],
): StickerCopy[] {
  const cards = new Map(shown.map((c) => [c.id, c]));
  return copies.flatMap((copy) => {
    const card = cards.get(copy.cardId);
    if (!card || copy.homeKind !== "box") return [];
    const caption = stickerCaption(card.cardNumber, card.players[0]?.name);
    return [{ copyId: copy.id, quantity: copy.quantity, cardNumber: card.cardNumber, caption }];
  });
}

/** The copy ids to send, in `MINT_AT_A_TIME` runs. */
export function mintRuns(copies: readonly StickerCopy[]): string[][] {
  const ids = [...new Set(copies.map((c) => c.copyId))];
  const runs: string[][] = [];
  for (let i = 0; i < ids.length; i += MINT_AT_A_TIME) runs.push(ids.slice(i, i + MINT_AT_A_TIME));
  return runs;
}

/** Several `mint` answers as one. */
export function mergeMints(answers: readonly MintResult[]): MintResult {
  return {
    username: answers[0]?.username ?? null,
    stickers: answers.flatMap((a) => a.stickers),
  };
}

/** One sticker, once per copy it prints for. Copies with their own serial numbers share a token but not a caption, so each caption is its own. */
export interface PlannedSticker {
  token: string;
  dollars: number;
  /** The line under the code, as `saleStickers.mint` answered it (the dealer's own, else the card's). */
  caption: string;
  /** How many of it print (the count rule, summed over every line that shares the sticker). */
  count: number;
}

/** Cards left out for one reason. */
export interface LeftOut {
  reason: ListedRefusal;
  /** Each left-out card once, as the seller knows it. */
  captions: string[];
}

export interface StickerPlan {
  /** The seller's public username; null: no public profile. */
  username: string | null;
  stickers: PlannedSticker[];
  /** How many pages print. */
  total: number;
  leftOut: LeftOut[];
  /** NEO-1102 — the copy lines whose stickers are in this print: none that the server refused. */
  printed: StickerCopy[];
}

/** What each refusal says, the seller's own words for what to do about it. */
export const REFUSAL_LINE: Record<ListedRefusal, string> = {
  no_profile: "Set up your public profile to print stickers",
  no_price: "No price yet",
  caption_too_long: "Caption too long. Shorten it on the card",
  no_cert: "Add the cert number to print a sticker",
  own_card: "Only catalog cards can print stickers",
  not_in_box: "Move it into a box to print a sticker",
  not_found: "Couldn't find this copy. Refresh and try again",
};

/** The order the left-out lines read in. */
const REFUSAL_ORDER: ListedRefusal[] = ["no_profile", "no_price", "caption_too_long", "no_cert", "own_card", "not_in_box", "not_found"];

/**
 * The copies and the server's answers, as pages to print and what was left out.
 * Both read in card number order, whatever order the host handed the copies in;
 * equal numbers keep that order.
 */
export function planStickers(copies: readonly StickerCopy[], minted: MintResult): StickerPlan {
  const answers = new Map(minted.stickers.map((s) => [s.copyId as string, s]));
  const byPrint = new Map<string, PlannedSticker>();
  const refused = new Map<ListedRefusal, Set<string>>();
  const printed: StickerCopy[] = [];

  for (const copy of [...copies].sort((a, b) => compareCardNumbers(a.cardNumber, b.cardNumber))) {
    const answer = answers.get(copy.copyId);
    if (answer === undefined || "refusal" in answer) {
      const reason = answer === undefined ? "not_found" : answer.refusal;
      if (reason === "under_minimum") continue;
      const names = refused.get(reason) ?? new Set<string>();
      names.add(copy.caption);
      refused.set(reason, names);
      continue;
    }
    printed.push(copy);
    const print = JSON.stringify([answer.token, answer.caption]);
    const made = byPrint.get(print);
    if (made) made.count += stickersFor(copy);
    else byPrint.set(print, { token: answer.token, dollars: answer.dollars, caption: answer.caption, count: stickersFor(copy) });
  }

  const stickers = [...byPrint.values()];
  return {
    username: minted.username,
    stickers,
    total: stickers.reduce((n, s) => n + s.count, 0),
    printed,
    leftOut: REFUSAL_ORDER.flatMap((reason) => {
      const names = refused.get(reason);
      return names ? [{ reason, captions: [...names] }] : [];
    }),
  };
}

/**
 * The pages the printer is fed: each sticker as many times as it counts, in
 * order, with the price unless the seller turned it off (D4's price-free print).
 */
export function stickerPages(plan: StickerPlan, withPrice: boolean): PriceStickerPage[] {
  if (plan.username === null) return [];
  const username = plan.username;
  return plan.stickers.flatMap((s) =>
    Array.from({ length: s.count }, () => ({
      url: stickerUrl(username, s.token),
      ...(withPrice ? { dollars: s.dollars } : {}),
      caption: s.caption,
    })),
  );
}
