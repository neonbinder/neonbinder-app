import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import NeonButton from "@/components/modules/NeonButton";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { teamFullName } from "@/lib/teams/team-name";
import { formatBirthDate } from "@/lib/players/birth-date";
import { stintRange } from "@/lib/players/stint-range";
import { useMlbIdentityOpen } from "./MlbSuggestionBlock";
import { useReportOpen } from "@/src/hooks/useReportOpen";

/**
 * NEO-699 — "Linked to MLB" and its Undo link, in the player panel's header
 * row. Shown for every player the server's `undoMlbLinkPreview` answers for
 * (it answers `null` for a player with no MLB link), so the client never reads
 * the id itself (NEO-676's pin). The one subscription is small (the player and
 * the teams of its removable stints) and lives only as long as the panel.
 *
 * Undo link opens the house `ConfirmDialog`, which lists exactly what goes
 * from that same answer. Confirming runs `undoMlbLink`, which takes back what the link added and
 * raises MLB's "Who is this?" question on the player at once.
 *
 * The dialog's own button is the shared "Cancel" (the primitive owns that
 * word); the confirm is named by what it does now, never "Undo link", so the
 * trigger (inert behind the dialog but still in the document) and the confirm
 * never share a name.
 *
 * A refusal lands in the dialog's `error`, where the question was asked. A
 * finished undo hands `asked` to the panel, which mounts `MlbUndoneNote`.
 */
export function MlbUndoLink({
  playerId,
  playerName,
  onUndone,
  otherDialogOpen = false,
  onOpenChange,
}: {
  playerId: Id<"players">;
  playerName: string;
  onUndone: (asked: boolean) => void;
  /** NEO-771: a football take-off dialog is up; the trigger goes inert with it. */
  otherDialogOpen?: boolean;
  /** NEO-771: tells the panel when this dialog opens and closes. */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  useReportOpen(open, onOpenChange);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  const undoMlbLink = useMutation(api.mlbSyncSuggestions.undoMlbLink);
  const preview = useQuery(api.mlbSyncSuggestions.undoMlbLinkPreview, {
    playerId,
  });

  // The trigger goes `inert` while the dialog is up, which blurs it to <body>;
  // cancelling lifts `inert`, and this effect (after that commit) puts focus
  // back. A finished undo removes the trigger, so there is nothing to focus
  // and the panel's note takes focus instead.
  useEffect(() => {
    if (wasOpenRef.current && !open) triggerRef.current?.focus();
    wasOpenRef.current = open;
  }, [open]);

  const close = () => {
    setOpen(false);
    setError(null);
  };

  const confirm = async () => {
    if (busy || !preview) return;
    setBusy(true);
    setError(null);
    try {
      // What this dialog listed; the server refuses if the player has moved on.
      const result = await undoMlbLink({
        playerId,
        expect: {
          ...(preview.birthDate !== undefined ? { birthDate: preview.birthDate } : {}),
          stints: preview.stints.map((stint) => ({
            teamId: stint.team._id,
            fromYear: stint.fromYear,
            toYear: stint.toYear,
          })),
        },
      });
      if (result.status === "notLinked") {
        setError("This player is not linked to MLB any more.");
        return;
      }
      onUndone(result.asked);
      close();
    } catch (e) {
      setError(userFacingMessage(e, "Could not undo the link."));
    } finally {
      setBusy(false);
    }
  };

  // Not linked (null) or still loading (undefined): no trigger. An open dialog
  // stays up through either, so a finished undo can close it itself.
  if (!open && (preview === undefined || preview === null)) return null;

  const birthDate =
    preview?.birthDate === undefined
      ? null
      : (formatBirthDate(preview.birthDate) ?? preview.birthDate);

  return (
    <>
      <span
        className="inline-flex flex-wrap items-center gap-x-3 gap-y-2"
        inert={open || otherDialogOpen}
      >
        <span className="text-sm text-ink-2">Linked to MLB</span>
        <NeonButton
          ref={triggerRef}
          type="button"
          variant="negative"
          outline
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          Undo link
        </NeonButton>
      </span>
      {open && (
        <ConfirmDialog
          title={`Undo ${playerName}'s MLB link?`}
          description="The link comes off, along with the details it filled in, and MLB asks who this is again. No cards change."
          confirmLabel="Yes, take it back"
          busyLabel="Undoing…"
          busy={busy}
          error={error}
          childrenLabel="What goes with the link"
          onConfirm={() => void confirm()}
          onCancel={close}
        >
          {preview === undefined ? (
            <p className="p-3 text-sm text-ink-2">Checking what the link added…</p>
          ) : preview === null ? (
            <p className="p-3 text-sm text-ink-2">
              There is nothing left to take back.
            </p>
          ) : (
            <ul className="divide-y divide-rule text-sm text-foreground">
              <li className="p-3">The link to MLB</li>
              {birthDate !== null && (
                <li className="p-3">Birth date: {birthDate}</li>
              )}
              {preview.birthYear !== undefined && (
                <li className="p-3">Birth year: {preview.birthYear}</li>
              )}
              {preview.stints.map((stint) => (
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
 * The line that follows a finished undo, mounted by the panel above MLB's
 * re-raised question. It takes focus when it mounts, because the Undo link
 * that had focus is gone. It points at that question, so it goes (`onSettled`)
 * once the question has been open and is open no more: answered, dismissed or
 * no longer holding. `onSettled` says whether the note still had focus, so
 * the panel can park it on its heading instead of letting it drop to `<body>`.
 */
export function MlbUndoneNote({
  playerId,
  asked,
  message,
  onSettled,
}: {
  playerId: Id<"players">;
  asked: boolean;
  /** NEO-771: the line another source's undo says instead (`FootballUndoLink`). */
  message?: string;
  onSettled: (hadFocus: boolean) => void;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  const identityOpen = useMlbIdentityOpen(playerId);
  const seenOpen = useRef(false);
  useEffect(() => {
    if (identityOpen === true) seenOpen.current = true;
    else if (identityOpen === false && seenOpen.current) {
      onSettled(document.activeElement === ref.current);
    }
  }, [identityOpen, onSettled]);
  return (
    <p
      ref={ref}
      role="status"
      tabIndex={-1}
      className="rounded-sm text-sm text-ink-2 focus-outline"
    >
      {message ??
        (asked
          ? "Link undone. MLB's question about who this is appears below."
          : "Link undone. MLB has nothing to ask about this player right now.")}
    </p>
  );
}
