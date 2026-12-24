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

/** Runs `then` once the press under way has ended and its click has landed. */
function afterPress(then: () => void) {
  const ended = new AbortController();
  const end = () => {
    ended.abort();
    setTimeout(then, 0);
  };
  window.addEventListener("pointerup", end, { capture: true, signal: ended.signal });
  window.addEventListener("pointercancel", end, { capture: true, signal: ended.signal });
}

export function useSerialJudge(): SerialJudge {
  /** The field being typed in, and what it said when the collector arrived. */
  const [editing, setEditing] = useState<{ key: string; held: string | null } | null>(null);
  /** The field a press on another serial field left: it keeps what it said until the press ends. */
  const [leaving, setLeaving] = useState<{ key: string; held: string | null } | null>(null);
  const turn = useRef(0);
  const pressed = useRef(false);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      // A right click's menu can swallow its release.
      if (e.button > 0) return;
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
      if (leaving?.key === key && editing?.key !== key && now !== null) return leaving.held;
      return editing?.key !== key || now === null ? now : editing.held;
    },
    arrive: (key, value) => {
      turn.current += 1;
      if (pressed.current && editing && editing.key !== key) {
        setLeaving(editing);
        afterPress(() => setLeaving(null));
      }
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
      const judge = () => {
        if (turn.current === at) setEditing(null);
      };
      if (pressed.current) afterPress(judge);
      else setTimeout(judge, 0);
    },
  };
}

/**
 * The warning by the field. Always in the tree, so it is read out politely once,
 * as its words arrive. `card` says whose number it is, for a listener whose
 * focus has moved on.
 */
export function SerialWarning({ id, text, card }: { id: string; text: string | null; card?: string }) {
  return (
    <span id={id} aria-live="polite" className={text ? "basis-full text-xs text-notice-warn-ink wrap-anywhere" : "sr-only"}>
      {text && card && <span className="sr-only">{card}: </span>}
      {text && <span>{text}</span>}
    </span>
  );
}
