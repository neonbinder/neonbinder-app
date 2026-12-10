import { useCallback, useEffect, useRef } from "react";

/** How long a pick has to stand still before it is committed. */
export const SETTLE_MS = 800;

/**
 * NEO-781 — holds the latest pick and commits it once it has stood still for
 * `delayMs`. A new value replaces the pending one and restarts the timer;
 * `flush()` commits a pending value at once; `cancel()` and unmounting drop it.
 */
export function useSettledPick<T>(commit: (value: T) => void, delayMs: number = SETTLE_MS) {
  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
  });
  const pending = useRef<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const flush = useCallback(() => {
    stop();
    const held = pending.current;
    pending.current = null;
    if (held) latest.current(held.value);
  }, [stop]);

  /** Drops a pending value without committing it (a pick abandoned before it settled). */
  const cancel = useCallback(() => {
    stop();
    pending.current = null;
  }, [stop]);

  const set = useCallback(
    (value: T) => {
      stop();
      pending.current = { value };
      timer.current = setTimeout(flush, delayMs);
    },
    [stop, flush, delayMs],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      pending.current = null;
    },
    [],
  );

  return { set, flush, cancel };
}
