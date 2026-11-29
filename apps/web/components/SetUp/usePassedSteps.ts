import { useCallback, useState } from "react";
import { isStepKey, type StepKey } from "./steps";

/**
 * NEO-681 — the steps the admin has moved past in this tab, kept in
 * sessionStorage per set so a refresh keeps the marks. UI navigation state
 * only: it says where the admin has been, never an answer (invariant 9).
 */

const storageKey = (setId: string) => `nb.setUp.passed.${setId}`;

function read(setId: string): ReadonlySet<StepKey> {
  try {
    const raw = window.sessionStorage.getItem(storageKey(setId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((k): k is StepKey => typeof k === "string" && isStepKey(k)) : []);
  } catch {
    return new Set();
  }
}

export function usePassedSteps(setId: string): {
  passed: ReadonlySet<StepKey>;
  markPassed: (step: StepKey) => void;
} {
  const [passed, setPassed] = useState(() => read(setId));
  const markPassed = useCallback(
    (step: StepKey) => {
      setPassed((prev) => {
        if (prev.has(step)) return prev;
        const next = new Set(prev).add(step);
        try {
          window.sessionStorage.setItem(storageKey(setId), JSON.stringify([...next]));
        } catch {
          // The marks just reset on refresh.
        }
        return next;
      });
    },
    [setId],
  );
  return { passed, markPassed };
}
