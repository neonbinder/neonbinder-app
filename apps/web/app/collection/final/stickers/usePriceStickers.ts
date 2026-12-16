import { useCallback } from "react";
import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { mergeMints, mintRuns, type MintResult, type StickerCopy } from "./stickerPlan";

/**
 * NEO-831 — asks `saleStickers.mint` for the stickers of some box copies, in
 * runs of what the server takes at once, one after another. Any run failing
 * fails the whole ask: a print holds every sticker or none.
 *
 * `applyMinimum` (a batch print) leaves out cards under the seller's minimum
 * price; a single print from a card's own panel sends none.
 *
 * Only `PrintPriceStickers` calls it, and only where the store lists
 * (`useListing()`): the public demo has no `saleStickers` to ask.
 */
export function usePriceStickers(): (copies: readonly StickerCopy[], applyMinimum?: boolean) => Promise<MintResult> {
  const mint = useMutation(api.saleStickers.mint);
  return useCallback(
    async (copies, applyMinimum) => {
      const answers: MintResult[] = [];
      for (const copyIds of mintRuns(copies)) {
        answers.push(await mint({ copyIds: copyIds as Id<"collectionCopies">[], ...(applyMinimum ? { applyMinimum } : {}) }));
      }
      return mergeMints(answers);
    },
    [mint],
  );
}
