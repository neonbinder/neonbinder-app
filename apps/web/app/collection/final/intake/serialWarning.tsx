import { useEffect, useRef, useState } from "react";
import { serialWarning } from "@/lib/collection/serial-odd";

/**
 * NEO-939 — when an odd serial number is said: judged as the collector leaves
 * the field, never per keystroke, and gone as soon as the value is fine. A value
 * nobody is typing in (one NB read) is judged as it stands.
 */
export interface SerialJudge {
  /** What the field for `key`, showing `value`, says. */
  warning: (key: string, value: string) => string | null;
  arrive: (key: string, value: string) => void;
  change: (key: string, value: string) => void;
  leave: () => void;
}

export function useSerialJudge(): SerialJudge {
  /** The field being typed in, and what it said when the collector arrived. */
  const [editing, setEditing] = useState<{ key: string; held: string | null } | null>(null);
  const turn = useRef(0);
  const pressed = useRef(false);
  useEffect(() => {
    const down = () => {
      pressed.current = true;
    };
    const up = () => {
      pressed.current = false;
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);
  return {
    warning: (key, value) => {
      const now = serialWarning(value);
      return editing?.key !== key || now === null ? now : editing.held;
    },
    arrive: (key, value) => {
      turn.current += 1;
      setEditing({ key, held: serialWarning(value) });
    },
    change: (key, value) => {
      if (serialWarning(value) !== null) return;
      setEditing((now) => (now?.key === key && now.held !== null ? { key, held: null } : now));
    },
    leave: () => {
      const at = turn.current;
      // After the click that took focus has landed: a line appearing under the
      // field must not move the button being pressed (a Save below it).
      const judge = () =>
        setTimeout(() => {
          if (turn.current === at) setEditing(null);
        }, 0);
      if (pressed.current) window.addEventListener("pointerup", judge, { once: true, capture: true });
      else judge();
    },
  };
}

/**
 * The warning by the field. Always in the tree, so it is read out politely once,
 * as its words arrive.
 */
export function SerialWarning({ id, text }: { id: string; text: string | null }) {
  return (
    <span id={id} aria-live="polite" className={text ? "basis-full text-xs text-notice-warn-ink wrap-anywhere" : "sr-only"}>
      {text}
    </span>
  );
}
