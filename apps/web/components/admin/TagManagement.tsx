import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/primitives";
import { focusWithoutOpening } from "@/components/primitives/Autocomplete";
import NeonButton from "@/components/modules/NeonButton";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import {
  ATTRIBUTE_TAG_NAME_MAX,
  normalizeTagName,
  type AttributeTagMeaning,
} from "@/convex/lib/attributeTags";
import TagChipSelect from "@/components/SetSelector/TagChipSelect";
import { chipChoiceLabel } from "@/components/SetSelector/tag-chip-choices";
import { WRAP_LABEL_CLASS } from "@/components/SetSelector/tidy/TidyTile";

/**
 * NEO-743 — Admin → Tags: the card-tag vocabulary Tidy Up builds.
 *
 * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
 * update it on the fly." A chip the code table does not know is asked about in
 * Tidy Up, and the answer (a name, or "drop it from the listings") lands here.
 * This screen is where an answer is corrected: rename a tag, switch it between
 * named, dropped and matched to one of NB's chips (Jason: "Yes, offer chips
 * too"), or forget it so Tidy Up asks again.
 *
 * Edits here pass no `cardId`, so no stored title or description is rewritten.
 * That is intended: a card picks the new meaning up the next time its listing
 * is built.
 *
 * ## Adding a tag, and the starting tags (NEO-915)
 * Jason, 2026-12-19: "I'm still unclear why we don't want them to work the
 * same?" Every tag on this list comes off the end of a name and is stored on the
 * card, as a staff code ("Brett Kennedy PC") does. A field and an "Add tag"
 * button sit above the list: the new tag starts as left out of listings, and the
 * row's Add name and Match chip do the rest. The staff codes start on the list
 * as dropped tags (the reader's overlay, not rows); Forget takes one off the list
 * and the tag then stays on names, which the confirm says.
 * Enter in the field adds. A refusal is the server's own sentence, under the
 * field; the typed text is kept and focus returns to the field.
 *
 * ## What the rows say
 * A named tag, or one matched to a chip, wears a solid neutral pill; a tag
 * dropped from listings wears a dashed one. The dashed edge is the "this one is
 * not in your titles" signal, so the state reads from across the page as well
 * as from the words. The row says it in words too: "Named: ...", "Matches chip:
 * Coach (CO)", "Dropped from listings".
 *
 * ## Keyboard
 * Rename and Add name open the name field with focus in it. Enter saves, Escape
 * puts it back. Match chip and Change chip open the chip picker with focus in
 * it: Escape on the picker or either of its buttons puts it back; Enter is not
 * bound there (on a select it opens the list), so Save is the button. Every
 * action returns focus to a control that still exists, because a row changes
 * shape under the operator's hands (Add name becomes Rename; a forgotten row
 * disappears). Saving a chip lands on Match chip / Change chip, the control
 * that opened the picker.
 */

/** What the table's `list` returns for one row. */
interface TagRowData {
  token: string;
  meaning: AttributeTagMeaning;
  lastUpdated: number;
}

/** The name counter shows from here: close enough to the limit to be worth saying. */
export const NAME_COUNTER_FROM = 30;

const SAVE_FALLBACK = "Couldn't save that tag. Try again.";
const ADD_FALLBACK = "Couldn't add that tag. Try again.";
const FORGET_FALLBACK = "Couldn't forget that tag. Try again.";

type Editing = null | "rename" | "name" | "chip";
type Busy = null | "save" | "drop";
type FocusTarget = "primary" | "drop" | "input" | "chip";

interface TagRowProps {
  entry: TagRowData;
  onDefine: (token: string, name: string) => Promise<void>;
  onMapChip: (token: string, chip: string) => Promise<void>;
  onDrop: (token: string) => Promise<void>;
  onAskForget: (token: string) => void;
}

function TagRow({ entry, onDefine, onMapChip, onDrop, onAskForget }: TagRowProps) {
  const { token, meaning } = entry;
  // NEO-915 (interim, assignment 4 rebuilds this row): a meaning is {chip?, name?};
  // this row still reads it as one of its three old states.
  const kind = meaning.name !== undefined ? "named" : meaning.chip !== undefined ? "chip" : "dropped";
  const named = kind === "named";
  const dropped = kind === "dropped";
  const currentName = meaning.name ?? "";
  const currentChip = meaning.chip ?? "";
  const [editing, setEditing] = useState<Editing>(null);
  const [draft, setDraft] = useState("");
  const [chipDraft, setChipDraft] = useState("");
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const focusRef = useRef<FocusTarget | null>(null);
  const errorId = useId();
  const counterId = useId();

  // Focus lands once the control it names exists. While a write is in flight
  // the buttons are aria-disabled, not disabled, so they still take focus.
  useEffect(() => {
    const want = focusRef.current;
    if (!want) return;
    const el = rowRef.current?.querySelector<HTMLElement>(`[data-tag-focus="${want}"]`);
    if (!el) return;
    focusRef.current = null;
    el.focus();
  });

  const startEditing = (mode: Exclude<Editing, null>) => {
    if (busy) return;
    setError(null);
    setDraft(mode === "rename" ? currentName : "");
    setChipDraft(currentChip);
    setEditing(mode);
    focusRef.current = "input";
  };

  const stopEditing = () => {
    if (busy) return;
    // Back on the control that opened the part, which still exists.
    focusRef.current = editing === "chip" ? "chip" : "primary";
    setEditing(null);
    setDraft("");
    setChipDraft("");
    setError(null);
  };

  const saveChip = async () => {
    if (busy) return;
    if (chipDraft === "") {
      setError("Pick a chip to match.");
      focusRef.current = "input";
      return;
    }
    if (chipDraft === currentChip) {
      stopEditing();
      return;
    }
    setBusy("save");
    setError(null);
    try {
      await onMapChip(token, chipDraft);
      setEditing(null);
      setChipDraft("");
      // Back on Match chip / Change chip, the control that opened the picker.
      focusRef.current = "chip";
    } catch (err) {
      setError(userFacingMessage(err, SAVE_FALLBACK));
      focusRef.current = "input";
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (busy) return;
    const checked = normalizeTagName(draft);
    if (!checked.ok) {
      setError(checked.message);
      focusRef.current = "input";
      return;
    }
    if (named && checked.name === currentName) {
      stopEditing();
      return;
    }
    setBusy("save");
    setError(null);
    try {
      await onDefine(token, checked.name);
      setEditing(null);
      setDraft("");
      focusRef.current = "primary";
    } catch (err) {
      setError(userFacingMessage(err, SAVE_FALLBACK));
      focusRef.current = "input";
    } finally {
      setBusy(null);
    }
  };

  const dropIt = async () => {
    if (busy) return;
    setBusy("drop");
    setError(null);
    try {
      await onDrop(token);
      focusRef.current = "primary";
    } catch (err) {
      setError(userFacingMessage(err, SAVE_FALLBACK));
      focusRef.current = "drop";
    } finally {
      setBusy(null);
    }
  };

  const typed = draft.trim().length;
  const counterShown = editing !== "chip" && typed >= NAME_COUNTER_FROM;
  // The count joins the error in what the field is described by, so a screen
  // reader reaching the field hears "34 of 40" without a live region chattering.
  const nameDescribedBy =
    [counterShown ? counterId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  // One slot for the row's refusal: under the field being edited, or, when
  // nothing is open (a Drop that failed), at the foot of the row.
  const alert = (
    <p
      id={errorId}
      role="alert"
      className="basis-full text-sm text-neon-pink-text wrap-anywhere empty:hidden"
    >
      {error}
    </p>
  );

  return (
    <li
      ref={rowRef}
      className="flex flex-wrap items-start gap-x-4 gap-y-3 rounded-lg border border-rule bg-raised-deep/40 p-4 shadow-offset"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-1.5">
        <span
          className={
            "inline-flex max-w-full rounded-full border px-3 py-1 text-sm font-semibold wrap-anywhere " +
            (dropped
              ? "border-dashed border-control bg-chip text-ink-2"
              : "border-control bg-chip-strong text-ink")
          }
        >
          {token}
        </span>
        <p className="text-sm wrap-anywhere">
          {kind === "named" ? (
            <>
              <span className="text-ink-3">Named: </span>
              <span className="font-medium text-foreground">{meaning.name}</span>
            </>
          ) : kind === "chip" ? (
            <>
              <span className="text-ink-3">Matches chip: </span>
              <span className="font-medium text-foreground">{chipChoiceLabel(meaning.chip ?? "")}</span>
            </>
          ) : (
            <span className="text-ink-3">Dropped from listings</span>
          )}
        </p>
      </div>

      {editing ? (
        <div className="min-w-0 flex-1 basis-80 space-y-1.5">
          <div
            className="flex flex-wrap items-center gap-2"
            onKeyDown={
              editing === "chip"
                ? (e) => {
                    // Enter stays unbound: on the select it opens the list.
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    stopEditing();
                  }
                : undefined
            }
          >
            {editing === "chip" ? (
              <TagChipSelect
                value={chipDraft}
                placeholder="Pick a chip"
                disabled={busy !== null}
                invalid={Boolean(error)}
                describedBy={error ? errorId : undefined}
                data-tag-focus="input"
                aria-label={`Chip for tag ${token}`}
                className="min-w-0 flex-1 basis-48 px-3"
                onChange={(next) => {
                  setChipDraft(next);
                  if (error) setError(null);
                }}
              />
            ) : (
              <Input
                bare
                type="text"
                value={draft}
                placeholder="What it stands for"
                readOnly={busy !== null}
                aria-label={`Name for tag ${token}`}
                aria-invalid={error ? true : undefined}
                aria-describedby={nameDescribedBy}
                data-tag-focus="input"
                className="min-w-0 flex-1 basis-48 px-3 py-1.5 text-sm"
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void save();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    stopEditing();
                  }
                }}
              />
            )}
            <NeonButton
              type="button"
              aria-label={editing === "chip" ? `Save chip for tag ${token}` : `Save name for tag ${token}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => void (editing === "chip" ? saveChip() : save())}
            >
              {busy === "save" ? "Saving…" : "Save"}
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              aria-label={`Discard changes to tag ${token}`}
              aria-disabled={busy !== null || undefined}
              onClick={stopEditing}
            >
              Discard
            </NeonButton>
          </div>
          {counterShown && (
            <p
              id={counterId}
              className={`text-xs tabular-nums ${typed > ATTRIBUTE_TAG_NAME_MAX ? "text-neon-pink-text" : "text-ink-3"}`}
            >
              {`${typed} of ${ATTRIBUTE_TAG_NAME_MAX}`}
            </p>
          )}
          {alert}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {named ? (
            <NeonButton
              type="button"
              variant="secondary"
              outline
              data-tag-focus="primary"
              aria-label={`Rename tag ${token}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => startEditing("rename")}
            >
              Rename
            </NeonButton>
          ) : (
            <NeonButton
              type="button"
              variant="primary"
              outline
              data-tag-focus="primary"
              aria-label={`Add name to tag ${token}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => startEditing("name")}
            >
              Add name
            </NeonButton>
          )}
          <NeonButton
            type="button"
            variant="tertiary"
            outline
            data-tag-focus="chip"
            aria-label={kind === "chip" ? `Change chip for tag ${token}` : `Match chip for tag ${token}`}
            aria-disabled={busy !== null || undefined}
            onClick={() => startEditing("chip")}
          >
            {kind === "chip" ? "Change chip" : "Match chip"}
          </NeonButton>
          {!dropped && (
            <NeonButton
              type="button"
              variant="secondary"
              outline
              className={WRAP_LABEL_CLASS}
              data-tag-focus="drop"
              aria-label={`Drop tag ${token}`}
              aria-disabled={busy !== null || undefined}
              onClick={() => void dropIt()}
            >
              {busy === "drop" ? "Dropping…" : "Drop from listings"}
            </NeonButton>
          )}
          <NeonButton
            type="button"
            variant="negative"
            outline
            data-tag-forget={token}
            aria-label={`Forget tag ${token}`}
            aria-disabled={busy !== null || undefined}
            onClick={() => {
              if (busy) return;
              onAskForget(token);
            }}
          >
            Forget
          </NeonButton>
        </div>
      )}

      {!editing && alert}
    </li>
  );
}

export default function TagManagement() {
  const tags = useQuery(api.attributeTags.list, {}) as TagRowData[] | undefined;
  const save = useMutation(api.attributeTags.save);
  const forget = useMutation(api.attributeTags.forget);
  const addTag = useMutation(api.attributeTags.add);

  const addErrorId = useId();
  const addRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [forgetToken, setForgetToken] = useState<string | null>(null);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [forgetError, setForgetError] = useState<string | null>(null);
  // Where focus goes once the dialog closes: back on the Forget button after a
  // cancel, on the row that took the forgotten one's place after a confirm.
  const restoreRef = useRef<{ token: string; index: number; removed: boolean } | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const emptyRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    const restore = restoreRef.current;
    if (!restore || forgetToken !== null || !tags) return;
    const stillThere = tags.some((t) => t.token === restore.token);
    if (restore.removed && stillThere) return; // the row is still on its way out
    let target: HTMLElement | null | undefined;
    if (stillThere) {
      target = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>("[data-tag-forget]") ?? [],
      ).find((el) => el.dataset.tagForget === restore.token);
    } else {
      const primaries = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>('[data-tag-focus="primary"]') ?? [],
      );
      target = primaries[Math.min(restore.index, primaries.length - 1)] ?? emptyRef.current;
    }
    restoreRef.current = null;
    target?.focus();
  }, [tags, forgetToken]);

  // The half of a tag's meaning a write leaves alone.
  const currentOf = (token: string, keep: "chip" | "name" = "chip") => {
    const meaning = tags?.find((t) => t.token === token)?.meaning;
    return keep === "chip"
      ? meaning?.chip !== undefined ? { chip: meaning.chip } : {}
      : meaning?.name !== undefined ? { name: meaning.name } : {};
  };

  // Each write empties the live region first, so a repeat of the same
  // sentence is announced again.
  const onDefine = async (token: string, name: string) => {
    setNotice("");
    // `save` replaces the whole meaning: keep the chip the tag already has.
    await save({ token, name, ...currentOf(token) });
    setNotice(`Named ${token}: ${name}.`);
  };

  const onMapChip = async (token: string, chip: string) => {
    setNotice("");
    await save({ token, chip, ...currentOf(token, "name") });
    setNotice(`Matched ${token} to ${chipChoiceLabel(chip)}.`);
  };

  const onDrop = async (token: string) => {
    setNotice("");
    await save({ token });
    setNotice(`Dropped ${token} from listings.`);
  };

  // Each write empties the live region first, so a repeat of the same
  // sentence is announced again. A refusal keeps what was typed.
  const add = async () => {
    if (adding) return;
    setAdding(true);
    setAddError(null);
    setNotice("");
    try {
      const added = await addTag({ token: draft });
      setNotice(`Added ${added.token}.`);
      setDraft("");
    } catch (err) {
      setAddError(userFacingMessage(err, ADD_FALLBACK));
    } finally {
      setAdding(false);
      focusWithoutOpening(addRef.current);
    }
  };

  const askForget = (token: string) => {
    setForgetError(null);
    restoreRef.current = {
      token,
      index: tags?.findIndex((t) => t.token === token) ?? 0,
      removed: false,
    };
    setForgetToken(token);
  };

  const closeForget = () => {
    if (forgetBusy) return;
    setForgetToken(null);
    setForgetError(null);
  };

  const confirmForget = async () => {
    if (forgetToken === null || forgetBusy) return;
    setForgetBusy(true);
    setForgetError(null);
    setNotice("");
    try {
      await forget({ token: forgetToken });
      if (restoreRef.current) restoreRef.current.removed = true;
      setNotice(`Forgot ${forgetToken}.`);
      setForgetToken(null);
    } catch (err) {
      setForgetError(userFacingMessage(err, FORGET_FALLBACK));
    } finally {
      setForgetBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <span role="status" aria-live="polite" className="sr-only">
        {notice}
      </span>

      {tags === undefined ? (
        <p role="status" className="text-sm text-ink-3">
          Loading tags…
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={addRef}
              bare
              type="text"
              value={draft}
              placeholder="Tag, like TA"
              readOnly={adding}
              aria-label="Tag to add"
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
              {adding ? "Adding…" : "Add tag"}
            </NeonButton>
            <p
              id={addErrorId}
              role="alert"
              className="basis-full text-sm text-neon-pink-text wrap-anywhere empty:hidden"
            >
              {addError}
            </p>
          </div>
          {tags.length === 0 ? (
            <p ref={emptyRef} tabIndex={-1} className="text-sm text-ink-2 outline-none">
              No tags yet. Add one here, or name or drop one in Tidy Up and it lands here.
            </p>
          ) : (
            <>
              <p className="text-sm text-ink-2">
                Changes reach a card&apos;s title and description the next time it&apos;s rebuilt.
              </p>
              <ul
                ref={listRef}
                aria-label="Tags"
                inert={forgetToken !== null}
                className="space-y-3"
              >
                {tags.map((entry) => (
                  <TagRow
                    key={entry.token}
                    entry={entry}
                    onDefine={onDefine}
                    onMapChip={onMapChip}
                    onDrop={onDrop}
                    onAskForget={askForget}
                  />
                ))}
              </ul>
            </>
          )}
        </>
      )}

      {forgetToken !== null && (
        <ConfirmDialog
          title={`Forget ${forgetToken}?`}
          description="Tidy Up asks what it means again, and the tag stays on a name instead of coming off the end of it. Titles and descriptions already written keep their text."
          confirmLabel="Yes, ask again"
          busyLabel="Clearing…"
          busy={forgetBusy}
          error={forgetError}
          onConfirm={() => void confirmForget()}
          onCancel={closeForget}
        />
      )}
    </div>
  );
}
