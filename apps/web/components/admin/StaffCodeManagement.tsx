import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/primitives";
import { focusWithoutOpening } from "@/components/primitives/Autocomplete";
import NeonButton from "@/components/modules/NeonButton";
import { userFacingMessage } from "@/lib/errors/user-facing-message";

/**
 * NEO-915 — Admin → Staff Codes: the role codes a staff card prints after a
 * name ("Brett Kennedy PC", "Jacoby Dale HC / TA"), taken off before the name is
 * split into people and matched (NEO-871).
 *
 * Jason, 2026-12-18: "add MGR to the list"; "oh I thought this was in a table
 * and had a screen to edit it?" The rule lives in `lib/cards/staff-code-tokens.ts`
 * and reads the list this screen keeps; a card saved with a code in its name
 * keeps it. A code is added or removed, never edited: remove and add is enough.
 *
 * Modelled on Caption Words (`CaptionWordManagement`): the same Add field,
 * refusal slot, live region and rows, laid out as a wrapping grid because the
 * list is short words.
 *
 * ## What each screen state says
 * Every refusal is the server's own sentence (a ConvexError string), shown as it
 * arrives in an alert next to the control that caused it: under the Add field
 * (marked invalid and described by it), or above the list for a Remove.
 *
 * ## Keyboard
 * Enter in the Add field adds. Focus always lands on a control that still
 * exists: the Add field after an add (or a refused one), the code that took a
 * removed one's place after a Remove, the refused code's own Remove button.
 *
 * ## Names
 * Each Remove button names its code ("Remove HC").
 */

const ADD_FALLBACK = "Couldn't add that. Try again.";
const REMOVE_FALLBACK = "Couldn't remove that. Try again.";

export default function StaffCodeManagement() {
  const codes = useQuery(api.staffCodes.list, {});
  const addCode = useMutation(api.staffCodes.add);
  const removeCode = useMutation(api.staffCodes.remove);

  const addErrorId = useId();
  const removeErrorId = useId();
  const headingId = useId();
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<{ code: string; message: string } | null>(null);
  const [notice, setNotice] = useState("");

  const addRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  // Where focus goes once a removed code is gone: the one that took its place.
  const removedRef = useRef<{ code: string; index: number } | null>(null);
  // A control to focus once it exists: the refused code's own Remove button.
  const focusCodeRef = useRef<string | null>(null);

  useEffect(() => {
    const gone = removedRef.current;
    if (gone && codes !== undefined && !codes.includes(gone.code)) {
      removedRef.current = null;
      const buttons = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("button[data-staff-remove]") ?? [],
      );
      const next = buttons[Math.min(gone.index, buttons.length - 1)];
      focusWithoutOpening(next ?? addRef.current);
    }
    const want = focusCodeRef.current;
    if (want) {
      const button = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("button[data-staff-remove]") ?? [],
      ).find((b) => b.dataset.staffRemove === want);
      if (button) {
        focusCodeRef.current = null;
        focusWithoutOpening(button);
      }
    }
  });

  // Each write empties the live region first, so a repeat of the same
  // sentence is announced again.
  const add = async () => {
    if (adding || removing) return;
    setAdding(true);
    setAddError(null);
    setRemoveError(null);
    setNotice("");
    try {
      await addCode({ code: draft });
      setNotice(`Added ${draft.trim().toUpperCase()}.`);
      setDraft("");
    } catch (err) {
      setAddError(userFacingMessage(err, ADD_FALLBACK));
    } finally {
      setAdding(false);
      focusWithoutOpening(addRef.current);
    }
  };

  const remove = async (code: string, index: number) => {
    if (adding || removing) return;
    setRemoving(code);
    setRemoveError(null);
    setNotice("");
    // The code and its place are recorded now, not once the write resolves: the
    // list can drop the code (and unmount its button) before the promise does.
    removedRef.current = { code, index };
    try {
      await removeCode({ code });
      setNotice(`Removed ${code}.`);
    } catch (err) {
      removedRef.current = null;
      setRemoveError({ code, message: userFacingMessage(err, REMOVE_FALLBACK) });
      focusCodeRef.current = code;
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div className="space-y-6">
      <span role="status" aria-live="polite" className="sr-only">
        {notice}
      </span>

      {codes === undefined ? (
        <p role="status" className="text-sm text-ink-3">
          Loading staff codes…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={addRef}
              bare
              type="text"
              value={draft}
              placeholder="Staff code, like MGR"
              readOnly={adding}
              aria-label="Staff code to add"
              aria-invalid={addError ? true : undefined}
              aria-describedby={addError ? addErrorId : undefined}
              className="min-w-0 flex-1 basis-40 px-3 py-2 text-base"
              onChange={(e) => {
                setDraft(e.target.value);
                if (addError) setAddError(null);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                void add();
              }}
            />
            <NeonButton type="button" aria-disabled={adding || undefined} onClick={() => void add()}>
              {adding ? "Adding…" : "Add staff code"}
            </NeonButton>
            <p
              id={addErrorId}
              role="alert"
              className="basis-full text-sm text-neon-pink-text wrap-anywhere empty:hidden"
            >
              {addError}
            </p>
          </div>

          <section aria-labelledby={headingId} className="space-y-3">
            <h3 id={headingId} className="text-lg font-semibold">
              Codes
            </h3>
            <p
              id={removeErrorId}
              role="alert"
              className="text-sm text-neon-pink-text wrap-anywhere empty:hidden"
            >
              {removeError?.message}
            </p>
            <ul
              ref={listRef}
              aria-label="Staff codes"
              className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3"
            >
              {codes.map((code, index) => (
                <li
                  key={code}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-rule bg-raised-deep/40 p-3 shadow-offset"
                >
                  <span className="min-w-0 text-base font-semibold text-foreground wrap-anywhere">
                    {code}
                  </span>
                  <NeonButton
                    type="button"
                    variant="negative"
                    outline
                    data-staff-remove={code}
                    aria-label={`Remove ${code}`}
                    aria-disabled={adding || removing !== null || undefined}
                    aria-describedby={removeError?.code === code ? removeErrorId : undefined}
                    onClick={() => void remove(code, index)}
                  >
                    {removing === code ? "Removing…" : "Remove"}
                  </NeonButton>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
