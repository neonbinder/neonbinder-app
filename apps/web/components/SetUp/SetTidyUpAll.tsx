import { useEffect, useMemo, useRef, type RefObject } from "react";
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
 */
export default function SetTidyUpAll({
  jobs,
  restoreFocusFallbackRef,
}: {
  jobs: readonly SetUpJobView[];
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
}) {
  const { derived, walk, walkJob, tidyAll, startTidyAll, reportAttention } = useBuildTidyAll(jobs);
  const hasTidy = derived.some(({ state }) => state === "tidy");

  const buttonRef = useRef<HTMLButtonElement | null>(null);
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

  return (
    <>
      {hasTidy && (
        <EntryTab>
          <NeonButton
            ref={buttonRef}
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
        restoreFocusRef={restoreRef}
      />
    </>
  );
}
