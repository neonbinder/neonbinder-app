/**
 * NEO-973 — the warning before a change takes a listing down. Jason: "we
 * should warn the user that it will get taken down and if they say yes then
 * we take the listing down."
 *
 * `useTakeDownHost` gives a screen one place to ask from: `prompt()` for each
 * write (`lib/marketplace/take-down`), and `dialog` to draw. Questions queue,
 * one on screen at a time. The warning is the app's `ConfirmDialog`, portalled
 * to <body> inside a Radix `<Theme>` so it sits over a card drawer or a modal
 * that asked for the write, with everything behind it inert. Its keys and
 * presses stop here: Escape closes the warning, never what is under it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";
import { inertBackground } from "@/lib/dom/inert-background";
import {
  createTakeDownQueue,
  takeDownWords,
  type TakeDownPrompt,
  type TakeDownQuestion,
  type TakeDownQueue,
} from "@/lib/marketplace/take-down";
import { ConfirmDialog } from "./confirm-dialog";
import { captureOrigin, keepFocusOnPage, restoreOrigin, type FocusOrigin } from "./take-down-focus";

/** Marks the warning, for a field that must not commit just because the warning took the keyboard. */
const MARK = "data-take-down";

/** True when focus is going into the take-down warning (a blur's `relatedTarget`). */
export function movesIntoTakeDown(to: EventTarget | null): boolean {
  return to instanceof Element && to.closest(`[${MARK}]`) !== null;
}

export interface TakeDownHost {
  /** One write's way to ask. Call it as the write is sent: it remembers where the keyboard is. */
  prompt: () => TakeDownPrompt;
  /** Draw this once, anywhere under the host. */
  dialog: ReactNode;
}

export function useTakeDownHost(): TakeDownHost {
  const [queue] = useState(() => createTakeDownQueue<FocusOrigin | null>());
  const prompt = useCallback((): TakeDownPrompt => {
    let origin = captureOrigin();
    return {
      ask: (data) => {
        // Nothing had the keyboard when the write was sent (a field saving on blur): where it is now.
        origin ??= captureOrigin();
        return queue.ask(data, origin);
      },
      // A yes can take the control away with the line it sat on.
      landed: () => void requestAnimationFrame(() => {
        if (!queue.current()) keepFocusOnPage(origin);
      }),
    };
  }, [queue]);
  return { prompt, dialog: <TakeDownDialog queue={queue} /> };
}

function TakeDownDialog({ queue }: { queue: TakeDownQueue<FocusOrigin | null> }) {
  const question = useSyncExternalStore(queue.subscribe, queue.current);
  // Going away answers no to everything still waiting.
  useEffect(() => queue.attach(), [queue]);
  if (!question) return null;
  const answer = (yes: boolean) => {
    queue.answer(question.id, yes);
    // A frame on, once the page has redrawn what the answer changed.
    requestAnimationFrame(() => {
      if (!queue.current()) restoreOrigin(question.origin);
    });
  };
  return <Warning key={question.id} question={question} onAnswer={answer} />;
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

function Warning({
  question,
  onAnswer,
}: {
  question: TakeDownQuestion<FocusOrigin | null>;
  onAnswer: (yes: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // After `ConfirmDialog` has put the keyboard on Cancel (a child's effect runs first).
  useEffect(() => (ref.current ? inertBackground(ref.current) : undefined), []);
  const words = takeDownWords(question.data);
  return createPortal(
    <Theme>
      {/* Not a control: it only keeps the warning's events from the layers under it. */}
      <div ref={ref} {...{ [MARK]: "" }} onKeyDown={stop} onClick={stop} onMouseDown={stop} onPointerDown={stop}>
        <ConfirmDialog
          title={words.title}
          description={words.body}
          confirmLabel={words.confirm}
          busyLabel="Taking it down…"
          busy={false}
          onConfirm={() => onAnswer(true)}
          onCancel={() => onAnswer(false)}
        />
      </div>
    </Theme>,
    document.body,
  );
}
