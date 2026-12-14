/**
 * NEO-815 — a stable, append-only split of a growing id list into chunks.
 *
 * A box reads its cards in chunks of `size` ids, one subscription each. Cut
 * from the sorted list afresh every time a page lands, every new id shifts
 * the ids after it, so nearly every chunk's arguments change and every chunk
 * is read again: O(n²) over a whole box. Here an id keeps the chunk it was
 * first given. New ids join the last chunk until it is full, then start
 * another, so a later page changes at most the last chunk and adds new ones;
 * the chunks before it keep their exact arguments.
 *
 * An id that leaves the list leaves its chunk (that one chunk changes once).
 * Returns `prev` itself (same identity) when nothing changed.
 */
export function assignStableChunks(prev: readonly (readonly string[])[], ids: readonly string[], size: number): string[][] {
  const want = new Set(ids);
  const placed = new Set<string>();
  const out: string[][] = [];
  let changed = false;
  for (const old of prev) {
    const kept = old.filter((id) => want.has(id) && !placed.has(id));
    for (const id of kept) placed.add(id);
    if (kept.length !== old.length) changed = true;
    if (kept.length === 0) continue;
    out.push(kept.length === old.length ? (old as string[]) : kept);
  }
  // New ids, in the order the list gives them, each once.
  let tail: string[] | null = null;
  for (const id of ids) {
    if (placed.has(id)) continue;
    placed.add(id);
    changed = true;
    if (!tail) {
      const last = out[out.length - 1];
      if (last && last.length < size) {
        tail = [...last];
        out[out.length - 1] = tail;
      }
    }
    if (!tail || tail.length >= size) {
      tail = [];
      out.push(tail);
    }
    tail.push(id);
  }
  if (!changed && out.length === prev.length) return prev as string[][];
  return out;
}
