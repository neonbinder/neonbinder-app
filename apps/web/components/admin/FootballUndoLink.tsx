import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SOURCE_SLOT_WORDS } from "@/convex/lib/sourceSlots";
import NeonButton from "@/components/modules/NeonButton";
import { useReportOpen } from "@/src/hooks/useReportOpen";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { teamFullName } from "@/lib/teams/team-name";
import { formatBirthDate } from "@/lib/players/birth-date";
import { stintRange } from "@/lib/players/stint-range";

type Preview = NonNullable<FunctionReturnType<typeof api.mlbSyncSuggestions.undoFootballLinkPreview>>;
type Link = Preview["links"][number];
type Slot = Link["slot"];

/**
 * NEO-771 — the football links a player holds, each with its own take-off
 * button, in the player panel's header row beside MLB's Undo link
 * (`MlbUndoLink`, which this mirrors). The server's `undoFootballLinkPreview`
 * names the slots he holds, never their values, and answers `null` when he
 * holds none, so nothing shows then.
 *
 * Each button carries the slot's words ("Take off NFL player id"), the same
 * words the merge refusal uses ("take it off that player first"), so the
 * refusal points at a control that is on screen. Confirming runs
 * `undoFootballLink` for that one slot with what the dialog listed; a player
 * who changed since is refused inside the dialog.
 *
 * The dialog lists what goes with the link, from the same answer; only the
 * NFL player id ever filled anything in, and taking it off re-asks nflverse's
 * "Who is this?" at once (`asked`). The client never names a slot (the
 * NEO-676 pin): it passes back the slot the preview handed it.
 */
export function FootballUndoLink({
  playerId,
  playerName,
  onUndone,
  otherDialogOpen = false,
  onOpenChange,
}: {
  playerId: Id<"players">;
  playerName: string;
  /** The line the panel shows once a link is off (it mounts the undone note with it). */
  onUndone: (asked: boolean, message: string) => void;
  /** MLB's Undo link dialog is up: the triggers go inert with it, so only one dialog opens. */
  otherDialogOpen?: boolean;
  /** Tells the panel when this dialog opens and closes (it unmounting closes it). */
  onOpenChange?: (open: boolean) => void;
}) {
  const [openSlot, setOpenSlot] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRefs = useRef(new Map<Slot, HTMLButtonElement>());
  const lastOpenRef = useRef<Slot | null>(null);

  const isOpen = openSlot !== null;
  useReportOpen(isOpen, onOpenChange);

  const undoFootballLink = useMutation(api.mlbSyncSuggestions.undoFootballLink);
  const preview = useQuery(api.mlbSyncSuggestions.undoFootballLinkPreview, { playerId });

  // The triggers go `inert` while the dialog is up, which blurs the one that
  // opened it; cancelling lifts `inert`, and this effect puts focus back on it.
  // A finished take-off removes that trigger, so the panel's note takes focus.
  useEffect(() => {
    if (lastOpenRef.current !== null && openSlot === null) {
      triggerRefs.current.get(lastOpenRef.current)?.focus();
    }
    lastOpenRef.current = openSlot;
  }, [openSlot]);

  const close = () => {
    setOpenSlot(null);
    setError(null);
  };

  const link: Link | undefined =
    openSlot === null ? undefined : preview?.links.find((l) => l.slot === openSlot);

  const confirm = async () => {
    // Still loading: nothing to confirm yet.
    if (busy || openSlot === null || preview === undefined) return;
    const words = SOURCE_SLOT_WORDS[openSlot];
    // Loaded, and the link has gone since the dialog opened: say so, as the
    // server's own `notLinked` answer does.
    if (link === undefined) {
      setError(`This player doesn't have an ${words} any more.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // What this dialog listed; the server refuses if the player has moved on.
      const result = await undoFootballLink({
        playerId,
        slot: openSlot,
        expect: {
          ...(link.birthDate !== undefined ? { birthDate: link.birthDate } : {}),
          stints: link.stints.map((stint) => ({
            teamId: stint.team._id,
            fromYear: stint.fromYear,
            toYear: stint.toYear,
          })),
        },
      });
      if (result.status === "notLinked") {
        setError(`This player doesn't have an ${words} any more.`);
        return;
      }
      const message = result.asked
        ? `${capitalise(words)} taken off. nflverse's question about who this is appears below.`
        : `${capitalise(words)} taken off.`;
      onUndone(result.asked, message);
      close();
    } catch (e) {
      setError(userFacingMessage(e, "Could not take that link off."));
    } finally {
      setBusy(false);
    }
  };

  // No football link (null) or still loading (undefined): nothing. An open
  // dialog stays up through either, so a finished take-off can close it itself.
  if (openSlot === null && (preview === undefined || preview === null)) return null;

  const words = openSlot === null ? "" : SOURCE_SLOT_WORDS[openSlot];
  const birthDate =
    link?.birthDate === undefined ? null : (formatBirthDate(link.birthDate) ?? link.birthDate);
  // The dialog's title names every id that goes, as the button did.
  const titleWords = link === undefined ? words : takeOffWords(link);
  // One line in "What comes off" is the link alone; several are the rest too.
  const itemCount =
    link === undefined
      ? 0
      : 1 +
        link.alsoSlots.length +
        (birthDate !== null ? 1 : 0) +
        (link.birthYear !== undefined ? 1 : 0) +
        link.stints.length;

  return (
    <>
      {preview && preview.links.length > 0 && (
        <span
          className="inline-flex flex-wrap items-center gap-x-3 gap-y-2"
          inert={isOpen || otherDialogOpen}
        >
          <span className="text-sm text-ink-2">
            {`Linked: ${preview.links.map((l) => SOURCE_SLOT_WORDS[l.slot]).join(" · ")}`}
          </span>
          {preview.links.map((l) => (
            <NeonButton
              key={l.slot}
              ref={(el) => {
                if (el) triggerRefs.current.set(l.slot, el);
                else triggerRefs.current.delete(l.slot);
              }}
              type="button"
              variant="negative"
              outline
              onClick={() => {
                setError(null);
                setOpenSlot(l.slot);
              }}
            >
              {`Take off ${takeOffWords(l)}`}
            </NeonButton>
          ))}
        </span>
      )}
      {openSlot !== null && (
        <ConfirmDialog
          title={`Take ${playerName}'s ${titleWords} off?`}
          description={
            itemCount === 1
              ? "This comes off the player. No cards change."
              : "Everything listed here comes off the player. No cards change."
          }
          confirmLabel="Yes, take it off"
          busyLabel="Taking it off…"
          busy={busy}
          error={error}
          childrenLabel="What comes off"
          onConfirm={() => void confirm()}
          onCancel={close}
        >
          {preview === undefined ? (
            <p className="p-3 text-sm text-ink-2">Checking what the link added…</p>
          ) : link === undefined ? (
            <p className="p-3 text-sm text-ink-2">There is nothing left to take off.</p>
          ) : (
            <ul className="divide-y divide-rule text-sm text-foreground">
              <li className="p-3">{`The ${words}`}</li>
              {link.alsoSlots.map((also) => (
                <li key={also} className="p-3">{`The ${SOURCE_SLOT_WORDS[also]}`}</li>
              ))}
              {birthDate !== null && <li className="p-3">Birth date: {birthDate}</li>}
              {link.birthYear !== undefined && (
                <li className="p-3">Birth year: {link.birthYear}</li>
              )}
              {link.stints.map((stint) => (
                <li
                  key={`${stint.team._id}-${stint.fromYear}-${stint.toYear}`}
                  className="p-3 wrap-anywhere"
                >
                  {teamFullName(stint.team)} · {stintRange(stint)}
                </li>
              ))}
            </ul>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

/**
 * What a take-off button and its dialog call the ids that go: the link's own
 * words, or "NFL player and ESPN ids" when another id goes with it.
 */
function takeOffWords(link: Pick<Link, "slot" | "alsoSlots">): string {
  const all = [link.slot, ...link.alsoSlots].map((slot) => SOURCE_SLOT_WORDS[slot]);
  if (all.length === 1) return all[0];
  if (!all.every((w) => w.endsWith(" id"))) return all.join(" and ");
  return `${all.map((w) => w.slice(0, -" id".length)).join(" and ")} ids`;
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
