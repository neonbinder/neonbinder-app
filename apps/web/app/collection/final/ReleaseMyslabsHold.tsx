import { CheckCircleIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { useMutation } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { PANEL_HELD_PARAM } from "@/app/dashboard/screen/panelLink";
import type { CardId } from "./data/types";
import {
  RELEASE_MYSLABS_FAILED,
  RELEASE_MYSLABS_HOLD,
  RELEASED_MYSLABS_HOLD,
  RELEASING_MYSLABS_HOLD,
} from "./inventory/listing/copy";
import { useReplaceParams } from "./mode";

/**
 * NEO-774 — the card panel's held line for a card MySlabs may already have
 * (`mayBeListed`), with the one way out: "Not on MySlabs? List it" (Jason,
 * 2026-12-09). The collector checks MySlabs first; pressing it releases the
 * hold and queues the card, and the listing goes up on their next Sync (this
 * never starts one).
 *
 * The panel's held reason rides the URL, not a subscription, so the line does
 * not go by itself: once the server says it is released, this swaps the line
 * for one that says what happens next, and takes the keyboard there (the
 * button it was on is gone). Once released it also takes `held` off the URL,
 * in place (no history entry), so Back, a reload or a reopen never bring the
 * held line back; `onReleased` lets the panel keep this line up meanwhile.
 * While it waits the button stays focusable and says it is busy (to a screen
 * reader too, through a hidden status beside it), so a second press can't send
 * a second release. A refusal (the server's own words, or a failed call)
 * shows under the button.
 *
 * Mounted only for MySlabs' `mayBeListed`, which only the signed-in app holds
 * back, so the logged-out demo never reaches Convex through here.
 */
export default function ReleaseMyslabsHold({
  cardId,
  notice,
  onReleased,
}: {
  cardId: CardId;
  notice: string;
  /** The server released the hold; the panel keeps this line up once `held` leaves the URL. */
  onReleased: () => void;
}) {
  const release = useMutation(api.listingDrainMyslabs.releaseMyslabsPosting);
  const replaceParams = useReplaceParams();
  const [phase, setPhase] = useState<"idle" | "busy" | "released">("idle");
  const [error, setError] = useState<string | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const errorId = useId();

  useEffect(() => {
    if (phase === "released") doneRef.current?.focus();
  }, [phase]);

  async function press() {
    // aria-disabled, not disabled: it stays focusable while the release runs.
    if (phase !== "idle") return;
    setPhase("busy");
    setError(null);
    try {
      const result = await release({ cardId: cardId as Id<"cardChecklist"> });
      if (result.ok) {
        setPhase("released");
        onReleased();
        replaceParams((p) => p.delete(PANEL_HELD_PARAM));
        return;
      }
      setError(result.error);
    } catch {
      setError(RELEASE_MYSLABS_FAILED);
    }
    setPhase("idle");
  }

  if (phase === "released") {
    return (
      // A focus target only: no role="status", so the focus move is the one announcement.
      <p
        ref={doneRef}
        tabIndex={-1}
        className="flex items-center gap-2 rounded-sm text-sm font-semibold text-neon-green-text focus-outline"
      >
        <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
        <span>{RELEASED_MYSLABS_HOLD}</span>
      </p>
    );
  }

  return (
    <div>
      <p className="flex items-start gap-2 rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink">
        <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{notice}</span>
      </p>
      <div className="mt-3">
        <NeonButton
          type="button"
          variant="secondary"
          outline
          size="2"
          aria-disabled={phase === "busy" || undefined}
          aria-busy={phase === "busy" || undefined}
          aria-describedby={error ? errorId : undefined}
          onClick={() => void press()}
          className="max-sm:min-h-11"
        >
          {RELEASE_MYSLABS_HOLD}
        </NeonButton>
        {/* Mounted with the button, empty at rest, so "busy" is announced when it fills. */}
        <p role="status" className="sr-only">
          {phase === "busy" ? RELEASING_MYSLABS_HOLD : ""}
        </p>
        {/* Mounted with the button, so a refusal is announced; empty, it takes no room. */}
        <p id={errorId} role="alert" className="mt-2 text-sm text-neon-pink-text empty:hidden">
          {error}
        </p>
      </div>
    </div>
  );
}
