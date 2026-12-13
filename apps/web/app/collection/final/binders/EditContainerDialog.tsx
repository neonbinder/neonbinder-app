import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Input } from "@/components/primitives/Input";
import Modal from "../../prototypes/p2/Modal";
import type { Container, ContainerPatch } from "../data/types";
import { cardCount } from "./model";
import NeonButton from "@/components/modules/NeonButton";

/**
 * NEO-359 — "Rename or delete", from a binder's settings or a box's cover, for one the
 * collector made (Main, the Want List and Up for Trade have neither).
 *
 * Deleting is a second step inside the dialog, and it says what happens:
 * a binder's cards go back to Main, a box's into Unsorted, still for sale
 * (out of their pockets or rows, trade flags kept), and there is no undo,
 * because the store keeps none.
 *
 * NEO-804: a box opens here as its **settings** (heading `{name} settings`):
 * `settings` is what the caller puts ahead of the name (Sort by set, Listed
 * on marketplaces, Edit label, Print label), then the name and Delete as
 * above. Unsorted has no name or delete (`container.system`): it shows the
 * settings and a Done button.
 *
 * The whole box dialog saves as you go (Jason, 2026-12-13): the toggles save
 * as they are flipped, and a changed name or description is saved when the
 * dialog closes, by "Done", Escape or a click on the scrim, so there is no
 * Save. An unchanged name and description make no write. Done is the form's
 * submit button, so Enter in a field saves the same way. Done keeps the dialog
 * open on a refusal: a name the server refuses, or a blank one, is said on the
 * name field itself and focus goes back to it; any other refusal is said in the
 * error line and parks focus on Done. Escape and a click outside **restore**
 * instead (Jason, 2026-12-13): a blank or refused name is dropped, the box keeps
 * its saved name, a valid changed description still saves, and the dialog
 * closes. What a flip says reaches the
 * dialog itself: the page behind a modal is inert, so its status line is not
 * heard while it is open. `settings` may be a function of `say`, which speaks
 * into the dialog's own always-mounted status region (or its alert, for a
 * refusal). A binder's rename form keeps "Cancel" and "Save".
 *
 * Both writes wait in the dialog: while one is out its buttons say busy and
 * ignore presses (`aria-disabled`, never native `disabled`, so focus stays
 * put), and a refusal is said inside the dialog, tied to the button that
 * asked. On success the caller closes it.
 */

/** Speaks into a box settings dialog's own live regions; `refused` goes to the alert. */
export type SettingsSay = (message: string, refused?: boolean) => void;

/** The longest name a box takes (the server's `MAX_CONTAINER_NAME_CHARS`; the field stops typing there). */
const NAME_MAX = 60;

/** A refusal that is about the name (the server's own words: "That name is too long...", "Give it a name first."). */
const aboutName = (message: string) => /\bnames?\b/i.test(message);

export default function EditContainerDialog({
  container,
  settings,
  onSave,
  onDelete,
  onClose,
}: {
  container: Container;
  /** A box's settings (see above). Absent: a binder's "Rename or delete". */
  settings?: ReactNode | ((say: SettingsSay) => ReactNode);
  /** Resolves with null when saved (the caller closes the dialog), or why it was refused. */
  onSave: (patch: ContainerPatch) => Promise<string | null>;
  /** Resolves with null when deleted (the caller closes the dialog), or why it was refused. */
  onDelete: () => Promise<string | null>;
  onClose: () => void;
}) {
  const titleId = useId();
  const confirmId = useId();
  const errorId = useId();
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(container.name);
  const [description, setDescription] = useState(container.description ?? "");
  const [tried, setTried] = useState(false);
  // The server's refusal of the name, said on the field, and the name it refused.
  const [nameError, setNameError] = useState<string | null>(null);
  const refusedName = useRef<string | null>(null);
  const [nameRefusals, setNameRefusals] = useState(0);
  // What a settings toggle last said, for the dialog's own live regions (the page's are inert behind it).
  const [said, setSaid] = useState<{ id: number; text: string; refused: boolean } | null>(null);
  const say: SettingsSay = (text, refused = false) => setSaid((last) => ({ id: (last?.id ?? 0) + 1, text, refused }));
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  // Counts a box's refused saves (a counter, so the same words refused twice still moves focus).
  const [refusals, setRefusals] = useState(0);
  const wasConfirming = useRef(false);
  const noun = container.kind === "box" ? "box" : "binder";
  const trimmed = name.trim();
  const n = container.count?.copies ?? null;
  // A system box (Unsorted) has settings but no name or delete.
  const nameless = !!settings && !!container.system;

  // Into the confirm, focus its safe answer; back out of it, the button that opened it.
  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else if (wasConfirming.current) deleteRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // After a refused save, focus Done (so Tab stays in the trap and its aria-describedby reads the error),
  // once the error line and Done's description have rendered.
  useEffect(() => {
    if (refusals > 0) doneRef.current?.focus();
  }, [refusals]);
  // A refused name goes back to the field that says why.
  useEffect(() => {
    if (nameRefusals > 0) nameRef.current?.focus();
  }, [nameRefusals]);

  /** Says why a save was refused: on the name field when the name was sent and the words are about it, else in the error line. */
  function refuse(why: string, sentName: boolean) {
    if (sentName && aboutName(why)) {
      refusedName.current = trimmed;
      setNameError(why);
      if (settings) setNameRefusals((n) => n + 1);
      return;
    }
    if (settings) setRefusals((n) => n + 1);
    setError(why);
  }

  /** Saves a changed name or description, then the caller closes; unchanged, it just closes. A refusal stays open. */
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setTried(true);
    if (!trimmed) {
      // A blank name stays open and says so, on the field.
      nameRef.current?.focus();
      return;
    }
    const patch: ContainerPatch = {};
    if (trimmed !== container.name) patch.name = trimmed;
    if (description.trim() !== (container.description ?? "")) patch.description = description.trim();
    if (Object.keys(patch).length === 0) return onClose();
    setError(null);
    setNameError(null);
    setBusy("save");
    const refused = await onSave(patch);
    setBusy(null);
    if (refused) refuse(refused, patch.name !== undefined);
  }

  /**
   * Escape or a click outside (Jason, 2026-12-13, "Escape restores and closes"): what can be saved is,
   * a blank or refused name is dropped (the box keeps its saved name), and the dialog closes. A changed
   * description that is valid still saves. A refusal that is not about the name stays open.
   */
  async function closeRestoring() {
    if (busy) return;
    const keepsName = trimmed !== "" && trimmed !== container.name && trimmed !== refusedName.current;
    const redescribes = description.trim() !== (container.description ?? "");
    if (!keepsName && !redescribes) return onClose();
    const patch: ContainerPatch = {};
    if (keepsName) patch.name = trimmed;
    if (redescribes) patch.description = description.trim();
    setError(null);
    setNameError(null);
    setBusy("save");
    let refused = await onSave(patch);
    if (refused && keepsName && aboutName(refused)) {
      // The name is refused: drop it, and save the description alone if it changed.
      if (!redescribes) {
        setBusy(null);
        return onClose();
      }
      refused = await onSave({ description: patch.description });
      if (!refused) {
        setBusy(null);
        return onClose();
      }
    }
    setBusy(null);
    if (refused) refuse(refused, false);
  }

  async function remove() {
    if (busy) return;
    setError(null);
    setBusy("delete");
    const refused = await onDelete();
    setBusy(null);
    if (refused) setError(refused);
  }

  // A box's dialog closes by saving what is valid (Escape, the scrim); the delete confirm and Unsorted just close.
  const closeSaving = settings && !nameless && !confirming;
  const dismiss = () => {
    if (closeSaving) void closeRestoring();
    else onClose();
  };

  const errorLine = (
    <p id={errorId} role="alert" className="mt-3 text-sm text-neon-pink-text empty:hidden">
      {error ?? ""}
    </p>
  );
  /** A button that waits on a write: says busy, ignores presses, keeps focus. */
  const waiting = (which: "save" | "delete") => ({
    "aria-disabled": busy ? true : undefined,
    "aria-busy": busy === which ? true : undefined,
    "aria-describedby": error && busy === null ? errorId : undefined,
  });

  // Where the cards land, in the status line's words: a box's go to
  // Unsorted and stay for sale (the inventory's Main), a binder's to Main.
  const goes =
    n === 0
      ? "It's empty, so nothing moves."
      : container.kind === "box"
        ? `${n === null ? "Every card in it goes" : n === 1 ? "Its 1 card goes" : `Its ${cardCount(n)} go`} into Unsorted, still for sale.`
        : `${n === null ? "Every card in it goes" : n === 1 ? "Its 1 card goes" : `Its ${cardCount(n)} go`} back to Main.`;

  return (
    <Modal labelledBy={titleId} onClose={dismiss} className="max-w-lg">
      {confirming ? (
        <div
          className="p-5"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              // Escape steps back out of the confirm, not the whole dialog.
              e.stopPropagation();
              setConfirming(false);
            }
          }}
        >
          <h2 id={titleId} className="text-xl font-bold text-ink">
            Delete {container.name}?
          </h2>
          <p id={confirmId} className="mt-2 text-ink-2">
            {goes} You can&apos;t undo this.
            {container.kind === "box" && container.isPublic ? " Its share link stops working." : ""}
          </p>
          {errorLine}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <NeonButton
              ref={keepRef}
              type="button"
              variant="secondary"
              outline
              aria-describedby={confirmId}
              onClick={() => {
                if (!busy) setConfirming(false);
              }}
              className="min-h-10 max-sm:min-h-11"
            >
              Keep it
            </NeonButton>
            <NeonButton type="button" variant="negative" onClick={() => void remove()} {...waiting("delete")} className="min-h-10 max-sm:min-h-11">
              Yes, delete it
            </NeonButton>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="p-5" noValidate>
          <h2 id={titleId} className="text-xl font-bold text-ink">
            {settings ? `${container.name} settings` : `Rename or delete ${container.name}`}
          </h2>
          {settings && (
            <>
              {/* Always mounted (a live region inserted with words says nothing); a new key re-says the same words. */}
              <p role="status" className="sr-only">
                {said && !said.refused && <span key={said.id}>{said.text}</span>}
              </p>
              <p role="alert" className="sr-only">
                {said?.refused && <span key={said.id}>{said.text}</span>}
              </p>
              <div className="mt-4 space-y-3">{typeof settings === "function" ? settings(say) : settings}</div>
            </>
          )}
          {nameless ? (
            <div className="mt-6 flex justify-end border-t border-rule-strong pt-4">
              <NeonButton type="button" variant="secondary" outline onClick={onClose} className="min-h-10 max-sm:min-h-11">
                Done
              </NeonButton>
            </div>
          ) : (
            <>
              <div className={`${settings ? "mt-4 border-t border-rule-strong pt-4" : "mt-4"} space-y-3`}>
                <Input
                  ref={nameRef}
                  label={container.kind === "box" ? "Box name" : "Binder name"}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                    setNameError(null);
                  }}
                  // A box's name stops at the server's limit, so its too-long refusal can't be typed.
                  maxLength={container.kind === "box" ? NAME_MAX : undefined}
                  error={tried && !trimmed ? `Give the ${noun} a name.` : (nameError ?? undefined)}
                  data-autofocus={settings ? undefined : true}
                />
                <Input
                  label="What's in it (optional)"
                  placeholder={container.kind === "box" ? "Dupes for the card show" : "My Packers PC, every year"}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setError(null);
                  }}
                />
                {/* NEO-360 — a binder's share link is its own; a rename never moves it. A box's settings leave it out. */}
                {container.slug && !settings && (
                  <p className="text-sm text-ink-2">Renaming keeps its share link. Change the link from Share.</p>
                )}
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <NeonButton
                  ref={deleteRef}
                  type="button"
                  variant="negative"
                  outline
                  onClick={() => {
                    if (busy) return;
                    setError(null);
                    setConfirming(true);
                  }}
                  aria-disabled={busy ? true : undefined}
                  className="min-h-10 max-sm:min-h-11"
                >
                  Delete this {noun}
                </NeonButton>
                <div className="ml-auto flex flex-wrap gap-3">
                  {settings ? (
                    // A submit button, so Enter in a field saves and closes the same way Done does.
                    <NeonButton ref={doneRef} type="submit" variant="secondary" outline {...waiting("save")} className="min-h-10 max-sm:min-h-11">
                      Done
                    </NeonButton>
                  ) : (
                    <>
                      <NeonButton type="button" variant="negative" outline onClick={onClose} className="min-h-10 max-sm:min-h-11">
                        Cancel
                      </NeonButton>
                      <NeonButton type="submit" {...waiting("save")} className="min-h-10 max-sm:min-h-11">
                        Save
                      </NeonButton>
                    </>
                  )}
                </div>
              </div>
              {errorLine}
            </>
          )}
        </form>
      )}
    </Modal>
  );
}
