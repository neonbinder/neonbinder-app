import { useCallback, useEffect, useRef, useState } from "react";

/** How long a spoken line stays in its live region before it is emptied. */
export const MESSAGE_MS = 5000;

/**
 * NEO-781 — a line for a live region that does not outlive its moment: it
 * is emptied `MESSAGE_MS` after it is said (so the same line said again
 * later is a change, and is announced), `clear()` empties it at once (the
 * next pick), and it starts empty each time `active` turns on (a reopened
 * panel never replays what it said last time). The timer dies with the host.
 */
export function useTransientMessage(active: boolean) {
  const [message, setMessage] = useState("");
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (active) setMessage("");
  }
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const clear = useCallback(() => {
    stop();
    setMessage("");
  }, [stop]);
  const say = useCallback(
    (text: string) => {
      stop();
      setMessage(text);
      timer.current = setTimeout(() => {
        timer.current = null;
        setMessage("");
      }, MESSAGE_MS);
    },
    [stop],
  );
  useEffect(() => stop, [stop]);
  return { message, say, clear };
}
