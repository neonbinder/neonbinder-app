import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import NeonButton from "@/components/modules/NeonButton";
import type { SetUpJobView } from "./setUpApi";
import { BuildTidyHosts, useBuildTidyAll } from "./useBuildTidyAll";
import { nowhereToFocus } from "./useTidyAll";
import { EntryTab } from "./ui";

/**
 * NEO-739 (Jason, 2026-12-06): "add the Tidy Up All button to the set screen if there is
 * anything that needs to be tidy'd up ... it should open right there over the set screen
 * as it is a dialog."
 *
 * Shown by `SetUpEntry` once every job of the set's run is built or skipped (the moment
 * its Continue set up tab goes away), in the same tab. The button is there while at least
 * one built row still has a card that needs fixing (the Build step's own rule), and opens
 * the Build step's Tidy Up All run over the set screen. The probes and the walk mount
 * whether or not the button shows, so the dialog survives the last card clearing.
 *
 * When the last card clears while the button holds focus (the walk just closed and handed focus
 * back to it, then the settle cleared the final card), focus parks on the fallback instead of
 * falling to the page, and an always-mounted status says the button is gone.
 */
export default function SetTidyUpAll({
  jobs,
  restoreFocusFallbackRef,
}: {
  jobs: readonly SetUpJobView[];
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
}) {
  const { derived, walk, walkJob, tidyAll, startTidyAll, reportAttention, reportRunCount, countLeafIds } = useBuildTidyAll(jobs);
  const hasTidy = derived.some(({ state }) => state === "tidy");

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const hadFocus = useRef(false);
  // A callback-ref cleanup runs while the node is still in the document, so it is the one place
  // that can see the button held focus as it goes (as MlbReviewToggle).
  const buttonCallbackRef = useCallback((node: HTMLButtonElement | null) => {
    buttonRef.current = node;
    if (!node) return;
    return () => {
      if (document.activeElement === node) hadFocus.current = true;
      // React 19 calls this cleanup instead of `ref(null)`.
      if (buttonRef.current === node) buttonRef.current = null;
    };
  }, []);
  const fallbackRef = useRef(restoreFocusFallbackRef);
  const switchingRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    fallbackRef.current = restoreFocusFallbackRef;
    switchingRef.current = tidyAll.switching;
  });
  // Handed back to when the dialog closes: the button if it is still there (a run that cleared
  // every card has none), else the drill's selected row. Between two rows of a run it answers
  // "nowhere" (see `useTidyAll`).
  const restoreRef = useMemo<RefObject<HTMLElement | null>>(
    () =>
      ({
        get current(): HTMLElement | null {
          if (switchingRef.current()) return nowhereToFocus();
          return buttonRef.current ?? fallbackRef.current?.current ?? null;
        },
      }) as RefObject<HTMLElement | null>,
    [],
  );

  // Only a button that went from shown to gone during this mount is announced, never a first
  // load or a recount that was zero all along.
  const [sawTidy, setSawTidy] = useState(false);
  if (hasTidy && !sawTidy) setSawTidy(true);
  // Park focus on the fallback only when it fell to <body>: a dialog open, or the operator
  // having moved on, leaves it where it is.
  useEffect(() => {
    if (hasTidy || !hadFocus.current) return;
    hadFocus.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) fallbackRef.current?.current?.focus();
  }, [hasTidy]);

  return (
    <>
      <p role="status" className="sr-only">
        {sawTidy && !hasTidy ? "Everything's tidy." : ""}
      </p>
      {hasTidy && (
        <EntryTab>
          <NeonButton
            ref={buttonCallbackRef}
            variant="negative"
            outline
            aria-label="Tidy Up All"
            onClick={() => void startTidyAll()}
          >
            Tidy Up All
          </NeonButton>
        </EntryTab>
      )}
      <BuildTidyHosts
        jobs={jobs}
        walkJob={walkJob}
        walk={walk}
        tidyAll={tidyAll}
        reportAttention={reportAttention}
        reportRunCount={reportRunCount}
        countLeafIds={countLeafIds}
        restoreFocusRef={restoreRef}
      />
    </>
  );
}
