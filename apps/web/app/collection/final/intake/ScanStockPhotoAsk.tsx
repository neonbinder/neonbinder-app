import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isEditableTarget } from "@/lib/dom/is-editable-target";
import Overlay from "../../prototypes/p1/Overlay";
import { QTY_ATTR } from "./ui";

/** How often a waiting question looks again; it opens after two clear looks in a row. */
export const ASK_LOOK_MS = 250;

/**
 * Runs whose question was closed without an answer, so coming back to one from
 * another tab doesn't ask again. Only while this page is loaded: nothing saved.
 */
const dismissedRuns = new Set<Id<"intakeRuns">>();

/**
 * Whether the question has to wait (any key pressed also starts the quiet wait
 * again): a dialog is up (the card drawer, the photo
 * viewer, a confirm), or the collector is typing. A save parks focus in the
 * next card's Count by itself, so that field counts only once something has
 * been typed in it.
 */
function busy(typedIn: Element | null): boolean {
  if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return true;
  const el = document.activeElement;
  if (!el || !(isEditableTarget(el) || el instanceof HTMLSelectElement)) return false;
  return !el.hasAttribute(QTY_ATTR) || el === typedIn;
}

/**
 * NEO-976: the question after a run's first save, whether the
 * collector's card photos may become stock photos. The server says when to ask
 * (`stockPhotoConsent.askForRun`); the save is already done and nothing waits
 * on the answer. "Yes" offers the run's saved cards too. Escape and a
 * click outside answer nothing (Jason, 2026-12-27): the question goes for this
 * run and comes back on a later one, until a button answers it.
 *
 * Focus opens on the title, so an Enter meant for the next card answers
 * nothing, and goes back to where it was on close (`Overlay`).
 */
export default function ScanStockPhotoAsk({
  runId,
  onError,
}: {
  runId: Id<"intakeRuns">;
  /** The answer didn't save. */
  onError: (error: unknown) => void;
}) {
  const ask = useQuery(api.stockPhotoConsent.askForRun, { runId });
  const save = useMutation(api.stockPhotoConsent.set);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(() => dismissedRuns.has(runId));
  const headingId = useId();
  const bodyId = useId();

  // Listening from the start: the collector can type before the question is due.
  const typedIn = useRef<Element | null>(null);
  useEffect(() => {
    const typed = (event: Event) => {
      typedIn.current = event.target instanceof Element ? event.target : null;
    };
    const left = () => {
      typedIn.current = null;
    };
    document.addEventListener("input", typed, true);
    document.addEventListener("focusout", left, true);
    return () => {
      document.removeEventListener("input", typed, true);
      document.removeEventListener("focusout", left, true);
    };
  }, []);

  const due = ask === true && !done;
  // Two looks, so a closing drawer has handed focus back before this takes it.
  useEffect(() => {
    if (!due || open) return;
    let clearBefore = false;
    const look = () => {
      const clear = !busy(typedIn.current);
      if (clear && clearBefore) setOpen(true);
      clearBefore = clear;
    };
    let timer = setInterval(look, ASK_LOOK_MS);
    // Tabbing or arrowing on: the question must not land under the next key.
    const restart = () => {
      clearInterval(timer);
      clearBefore = false;
      timer = setInterval(look, ASK_LOOK_MS);
    };
    document.addEventListener("keydown", restart, true);
    return () => {
      clearInterval(timer);
      document.removeEventListener("keydown", restart, true);
    };
  }, [due, open]);

  if (!due || !open) return null;

  const answer = (allowed: boolean) => {
    setDone(true);
    void save(allowed ? { allowed, runId } : { allowed }).catch(onError);
  };

  const dismiss = () => {
    dismissedRuns.add(runId);
    setDone(true);
  };

  return (
    <Overlay labelledBy={headingId} onClose={dismiss} variant="modal">
      {/* gap, not space-y: `m-0` on the heading and lines would cancel its margins. */}
      <div className="flex flex-col gap-4">
        <h2
          id={headingId}
          tabIndex={-1}
          aria-describedby={bodyId}
          className="m-0 text-lg font-bold text-ink text-balance focus:outline-none"
        >
          Share your card photos with the hobby?
        </h2>
        <div id={bodyId} className="flex flex-col gap-2 text-sm text-ink-2 text-pretty">
          <p className="m-0">
            Your card photos, serial numbers and all, can become the stock photo everyone sees for that card and
            help NeonBinder match cards. That goes for ones you add by hand too.
          </p>
          <p className="m-0">
            Once a photo is up, it stays up, even if you sell the card or turn this off. Change your answer anytime
            in Settings.
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          <NeonButton type="button" variant="negative" outline className="max-sm:min-h-11" onClick={() => answer(false)}>
            No thanks
          </NeonButton>
          <NeonButton type="button" variant="primary" className="max-sm:min-h-11" onClick={() => answer(true)}>
            Yes, share them
          </NeonButton>
        </div>
      </div>
    </Overlay>
  );
}
