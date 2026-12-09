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

/**
 * NEO-771 — "Remove Sync Links", the one control that takes every outside-source
 * link off a player, in the player panel's heading row beside the name.
 * NeonBinder owns the player; the links only help the syncs refresh it, so an
 * admin never sees or picks between them (NEO-699's MLB Undo link and NEO-771's
 * football take-offs became this one button).
 *
 * Shown for every player the server's `removeSyncLinksPreview` answers for (it
 * answers `null` for a player holding no link of any kind), so the client never
 * reads an id or a slot (NEO-676's pin). The one subscription is small (the
 * player and the teams of its removable stints) and lives only as long as the
 * panel.
 *
 * The button opens the house `ConfirmDialog`, which lists exactly what comes
 * off the player's own data from that same answer: the birth date, the birth
 * year and the link season's stints. Confirming runs `removeSyncLinks` with
 * what the dialog listed, and the server refuses if the player has moved on.
 *
 * The dialog's own button is the shared "Cancel" (the primitive owns that
 * word); the confirm is named by what it does, never "Remove Sync Links", so
 * the trigger (inert behind the dialog but still in the document) and the
 * confirm never share a name.
 *
 * A refusal lands in the dialog's `error`, where the question was asked. A
 * finished removal hands `asked` to the panel, which mounts
 * `SyncLinksRemovedNote`.
 */
export function RemoveSyncLinks({
  playerId,
  playerName,
  onRemoved,
}: {
  playerId: Id<"players">;
  playerName: string;
  onRemoved: (asked: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  const removeSyncLinks = useMutation(api.mlbSyncSuggestions.removeSyncLinks);
  const preview = useQuery(api.mlbSyncSuggestions.removeSyncLinksPreview, { playerId });

  // The trigger goes `inert` while the dialog is up, which blurs it to <body>;
  // cancelling lifts `inert`, and this effect (after that commit) puts focus
  // back. A finished removal removes the trigger, so there is nothing to focus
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
      const result = await removeSyncLinks({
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
        setError("This player has no sync links any more.");
        return;
      }
      onRemoved(result.asked);
      close();
    } catch (e) {
      setError(userFacingMessage(e, "Could not remove the sync links."));
    } finally {
      setBusy(false);
    }
  };

  // No links (null) or still loading (undefined): no trigger. An open dialog
  // stays up through either, so a finished removal can close it itself.
  if (!open && (preview === undefined || preview === null)) return null;

  const birthDate =
    preview?.birthDate === undefined
      ? null
      : (formatBirthDate(preview.birthDate) ?? preview.birthDate);
  const hasDetails =
    preview !== undefined &&
    preview !== null &&
    (birthDate !== null || preview.birthYear !== undefined || preview.stints.length > 0);

  return (
    <>
      <span className="inline-flex" inert={open}>
        <NeonButton
          ref={triggerRef}
          type="button"
          variant="secondary"
          outline
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          Remove Sync Links
        </NeonButton>
      </span>
      {open && (
        <ConfirmDialog
          title={`Remove sync links from ${playerName}?`}
          description={
            hasDetails
              ? "The links come off, along with the details they filled in. No cards change."
              : "The links come off. No cards or player details change."
          }
          confirmLabel="Yes, remove them"
          busyLabel="Removing…"
          busy={busy}
          error={error}
          childrenLabel="What goes with the links"
          onConfirm={() => void confirm()}
          onCancel={close}
        >
          {preview === undefined ? (
            <p className="p-3 text-sm text-ink-2">Checking what the links added…</p>
          ) : preview === null ? (
            <p className="p-3 text-sm text-ink-2">There is nothing left to remove.</p>
          ) : hasDetails ? (
            <ul className="divide-y divide-rule text-sm text-foreground">
              {birthDate !== null && <li className="p-3">Birth date: {birthDate}</li>}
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
          ) : null}
        </ConfirmDialog>
      )}
    </>
  );
}

/**
 * The line that follows a finished removal, mounted by the panel above the
 * "Who is this?" question it may have raised. It takes focus when it mounts,
 * because the button that had focus is gone. When a question was asked it
 * points at it, and goes (`onSettled`) once the question has been open and is
 * open no more: answered, dismissed or no longer holding. `onSettled` says
 * whether the note still had focus, so the panel can park it on its heading
 * instead of letting it drop to `<body>`.
 */
export function SyncLinksRemovedNote({
  playerId,
  asked,
  onSettled,
}: {
  playerId: Id<"players">;
  asked: boolean;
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
      {asked
        ? "Sync links removed. The question about who this is appears below."
        : "Sync links removed."}
    </p>
  );
}
