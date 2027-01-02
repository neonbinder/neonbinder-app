/**
 * NEO-992 — the smaller pages a failed Update Cards page is asked for again, in
 * order. Pure, so the web's page-by-page run (`UpdateCardsControl`) and
 * `cardFeaturesResolve.updateCards` share the one list.
 */
export const UPDATE_CARDS_RETRY_PAGE_SIZES: readonly number[] = [10, 1];
