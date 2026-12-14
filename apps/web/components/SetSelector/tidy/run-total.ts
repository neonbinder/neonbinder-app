import { useEffect, useState } from "react";

/**
 * NEO-811 (Jason, 2026-12-13): "count the total possible cards up front and fix that and
 * then just fill it. I don't care if the amount of fill is super accurate; as long as it is
 * reasonably accurate and is every increasing. There are likely some edge cases like
 * unselecting 'Drop number' or another set completing its background work and joining Tidy Up
 * that will cause us to go back down but they should be edge cases not constant through out
 * the process." This replaces NEO-681's "I know that means it can go up and down".
 *
 * The bar's total is fixed once and held for the sitting (the open walk, or the whole Tidy Up
 * All run), in memory, never stored. `measured` is every card the sitting has moved past plus
 * every card still to do, as counted now. Passing a card, or a bulk fix that clears later
 * cards, only shrinks what is left, so `measured` never rises past the held total and the bar
 * moves forward. Only a count that grows (a row joining the run, Drop number turned off)
 * lifts the total, and then the bar can step back.
 *
 * `run` holds the total for a Tidy Up All run (its rows are separate walks, each mounted
 * fresh, so one walk cannot hold it); without one the walk holds its own.
 *
 * Returns the total to draw the bar against; the bar's fill is
 * `(total - remaining) / total`.
 */
export function useSittingTotal(
  measured: number,
  run?: { total: number; raiseTotal: (total: number) => void },
): number {
  const [own, setOwn] = useState(0);
  const held = run ? run.total : own;
  const total = Math.max(held, measured);
  const raise = run?.raiseTotal;
  useEffect(() => {
    if (total <= held) return;
    if (raise) raise(total);
    else setOwn(total);
  }, [total, held, raise]);
  return total;
}
