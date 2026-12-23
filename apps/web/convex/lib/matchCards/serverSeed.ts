/**
 * NEO-940 — the Match Cards state a server reads the dialog's answers from:
 * `seedState` followed by the dispatches `CardPairingModal` makes on mount,
 * in the component's own order (SET_TAGS, then ABSORB, then CHECKLIST_SOURCE
 * when the checklist is a source). Each goes through `reducer`, the dialog's
 * own wrapper, so the rows are ordered exactly as they are on screen.
 *
 * `settled` is true by default: a server reads a fetch that has ended, with
 * every team lookup landed, which is what the dialog's parent tells it with
 * `streamSettled` once the batch is whole.
 */
import type { AttributeTagMap } from "../attributeTags";
import type { PairingInitialData, State } from "./pairingState";
import { reducer, seedMatched, seedState } from "./pairingReducer";

export function serverSeed(
  initialData: PairingInitialData,
  {
    tags,
    checklistSource,
    settled = true,
  }: { tags?: AttributeTagMap; checklistSource: boolean; settled?: boolean },
): State {
  let state = seedState({ initialData, checklistSource, tags });
  state = reducer(state, { type: "SET_TAGS", tags });
  state = reducer(state, {
    type: "ABSORB",
    autoMatched: seedMatched(initialData.autoMatched),
    unmatchedBsc: initialData.unmatchedBsc,
    unmatchedSl: initialData.unmatchedSl,
    checklistOnly: initialData.checklistOnly ?? [],
    settled,
  });
  if (checklistSource) state = reducer(state, { type: "CHECKLIST_SOURCE" });
  return state;
}
