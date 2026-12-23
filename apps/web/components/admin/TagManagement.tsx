import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Input } from "@/components/primitives";
import { focusWithoutOpening } from "@/components/primitives/Autocomplete";
import NeonButton from "@/components/modules/NeonButton";
import { ConfirmDialog } from "@/components/modules/confirm-dialog";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import {
  isTagLeftOut,
  normalizeTagChip,
  normalizeTagName,
  type AttributeTagMeaning,
} from "@/convex/lib/attributeTags";
import {
  NAME_COUNTER_FROM,
  TagMeaningFields,
  type TagMeaningFieldsHandle,
} from "@/components/SetSelector/TagChipField";

/**
 * NEO-743 — Catalog → Tags: the card-tag vocabulary.
 *
 * Jason, 2026-12-07: "We should keep the mapping in a table so that we can
 * update it on the fly." A tag the code table does not know is asked about in
 * Tidy Up, and the answer lands here. This screen is where an answer is
 * corrected: give a tag a chip and a name, take them off, or forget it so Tidy
 * Up asks again.
 *
 * Edits here pass no `cardId`, so no stored title or description is rewritten.
 * That is intended: a card picks the new meaning up the next time its listing
 * is built.
 *
 * ## A tag has a chip and a name (NEO-915)
 * Jason, 2026-12-19: "If a tag has no name and no chip then it is dropped. If a
 * tag has a chip then we show it in the attributes under that chip. [...] If a
 * tag has a name then it is printed in the description. All Chips get added to
 * the title of the card." A chip is free text of at most 4 characters and may
 * repeat across tags; the Chip field suggests the chips already in use so the
 * admin can see that. The row says what the tag does in words: "LL · League
 * Leaders", "LL · No name", "No chip · League Leaders" or "Left out of
 * listings". Left out is the tag with neither field, so there is no Drop
 * button: clearing both fields and saving does it.
 *
 * ## Adding a tag, and the starting tags
 * Jason, 2026-12-19: "I'm still unclear why we don't want them to work the
 * same?" Every tag on this list comes off the end of a name and is stored on the
 * card. A field and an "Add tag" button sit above the list: the new tag starts
 * left out of listings and Edit does the rest. The staff codes and the thirteen
 * card-type chips start on the list; Forget takes one off and the tag then stays
 * on names, which the confirm says. Enter in the field adds. A refusal is the
 * server's own sentence, under the field; the typed text is kept and focus
 * returns to the field.
 *
 * ## Keyboard
 * Edit opens Chip and Name with focus in Chip (its text selected). ONE Save
 * writes both and nothing is written before it. Enter in either field saves,
 * Escape discards (Escape on an open suggestion list shuts the list first).
 * Enter in Chip keeps what was typed: it takes a suggestion only after an arrow
 * key. A refusal of the chip shows under the Chip field with the text kept, a
 * refusal of the name under Name, and focus returns to that field. Every action
 * returns focus to a control that still exists: Save and Discard land on Edit,
 * a forgotten row hands focus to the row that took its place.
 */

export { NAME_COUNTER_FROM };

/** What the table's `list` returns for one row. */
interface TagRowData {
  token: string;
  meaning: AttributeTagMeaning;
  lastUpdated: number;
}

/** What a tag does, in words. */
export function tagMeaningWords(meaning: AttributeTagMeaning): string {
  if (isTagLeftOut(meaning)) return "Dropped from listings";
  return `${meaning.chip ?? "No chip"} · ${meaning.name ?? "No name"}`;
}

const SAVE_FALLBACK = "Couldn't save that tag. Try again.";
const ADD_FALLBACK = "Couldn't add that tag. Try again.";
const FORGET_FALLBACK = "Couldn't forget that tag. Try again.";

type FocusTarget = "primary" | "chip" | "name";

/** Which part of the edit a refusal belongs under. `row`: neither field's own. */
interface Refusals {
  chip: string | null;
  name: string | null;
  row: string | null;
}
const NO_REFUSALS: Refusals = { chip: null, name: null, row: null };

interface TagRowProps {
  entry: TagRowData;
  tags: ReadonlyArray<TagRowData>;
  onSave: (token: string, next: { chip?: string; name?: string }) => Promise<void>;
  onAskForget: (token: string) => void;
}

function TagRow({ entry, tags, onSave, onAskForget }: TagRowProps) {
  const { token, meaning } = entry;
  const leftOut = isTagLeftOut(meaning);
  const [editing, setEditing] = useState(false);
  const [chipDraft, setChipDraft] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusals, setRefusals] = useState<Refusals>(NO_REFUSALS);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const fieldsRef = useRef<TagMeaningFieldsHandle | null>(null);
  const focusRef = useRef<FocusTarget | null>(null);

  // Focus lands once the control it names exists. While a write is in flight
  // the buttons are aria-disabled, not disabled, so they still take focus.
  useEffect(() => {
    const want = focusRef.current;
    if (!want) return;
    if (want === "primary") {
      const el = rowRef.current?.querySelector<HTMLElement>('[data-tag-focus="primary"]');
      if (!el) return;
      focusRef.current = null;
      el.focus();
      return;
    }
    if (!fieldsRef.current) return;
    focusRef.current = null;
    if (want === "chip") fieldsRef.current.focusChip();
    else fieldsRef.current.focusName();
  });

  const startEditing = () => {
    if (busy) return;
    setRefusals(NO_REFUSALS);
    setChipDraft(meaning.chip ?? "");
    setNameDraft(meaning.name ?? "");
    setEditing(true);
    focusRef.current = "chip";
  };

  const stopEditing = () => {
    if (busy) return;
    focusRef.current = "primary";
    setEditing(false);
    setChipDraft("");
    setNameDraft("");
    setRefusals(NO_REFUSALS);
  };

  const save = async () => {
    if (busy) return;
    // The server's own checks, so a refusal reads the same wherever it comes from.
    const refused: Refusals = { ...NO_REFUSALS };
    let chip: string | undefined;
    let name: string | undefined;
    if (chipDraft.trim() !== "") {
      const checked = normalizeTagChip(chipDraft);
      if (checked.ok) chip = checked.chip;
      else refused.chip = checked.message;
    }
    if (nameDraft.trim() !== "") {
      const checked = normalizeTagName(nameDraft);
      if (checked.ok) name = checked.name;
      else refused.name = checked.message;
    }
    if (refused.chip || refused.name) {
      setRefusals(refused);
      focusRef.current = refused.chip ? "chip" : "name";
      return;
    }
    if (chip === meaning.chip && name === meaning.name) {
      stopEditing();
      return;
    }
    setBusy(true);
    setRefusals(NO_REFUSALS);
    try {
      await onSave(token, {
        ...(chip !== undefined ? { chip } : {}),
        ...(name !== undefined ? { name } : {}),
      });
      setEditing(false);
      setChipDraft("");
      setNameDraft("");
      focusRef.current = "primary";
    } catch (err) {
      // Under the field the admin changed, else under the pair.
      const message = userFacingMessage(err, SAVE_FALLBACK);
      if (chip !== meaning.chip) {
        setRefusals({ ...NO_REFUSALS, chip: message });
        focusRef.current = "chip";
      } else if (name !== meaning.name) {
        setRefusals({ ...NO_REFUSALS, name: message });
        focusRef.current = "name";
      } else {
        setRefusals({ ...NO_REFUSALS, row: message });
        focusRef.current = "chip";
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      ref={rowRef}
      className="space-y-3 rounded-lg border border-rule bg-raised-deep/40 p-4 shadow-offset"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1 basis-56 space-y-1.5">
          <span
            className={
              "inline-flex max-w-full rounded-full border px-3 py-1 text-sm font-semibold wrap-anywhere " +
              (leftOut
                ? "border-dashed border-control bg-chip text-ink-2"
                : "border-control bg-chip-strong text-ink")
            }
          >
            {token}
          </span>
          <p className="text-sm wrap-anywhere">
            <span className={leftOut ? "text-ink-3" : "font-medium text-foreground"}>
              {tagMeaningWords(meaning)}
            </span>
          </p>
        </div>

        {!editing && (
          <div className="flex flex-wrap items-center gap-2">
            <NeonButton
              type="button"
              variant="secondary"
              outline
              data-tag-focus="primary"
              aria-label={`Edit tag ${token}`}
              aria-disabled={busy || undefined}
              onClick={startEditing}
            >
              Edit
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              data-tag-forget={token}
              aria-label={`Forget tag ${token}`}
              aria-disabled={busy || undefined}
              onClick={() => {
                if (busy) return;
                onAskForget(token);
              }}
            >
              Forget
            </NeonButton>
          </div>
        )}
      </div>

      {editing && (
        <div
          className="space-y-3"
          onKeyDown={(e) => {
            // A key the suggestion list already used (a pick, a shut list) is spent.
            if (e.defaultPrevented) return;
            if (e.key === "Enter") {
              if (!(e.target instanceof HTMLInputElement) || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              stopEditing();
            }
          }}
        >
          <TagMeaningFields
            ref={fieldsRef}
            token={token}
            tags={tags}
            chip={chipDraft}
            name={nameDraft}
            busy={busy}
            chipError={refusals.chip}
            nameError={refusals.name}
            onChipChange={(next) => {
              setChipDraft(next);
              setRefusals(NO_REFUSALS);
            }}
            onNameChange={(next) => {
              setNameDraft(next);
              setRefusals(NO_REFUSALS);
            }}
          />
          <p
            role="alert"
            className="text-sm text-neon-pink-text wrap-anywhere empty:hidden"
          >
            {refusals.row}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <NeonButton
              type="button"
              aria-label={`Save tag ${token}`}
              aria-disabled={busy || undefined}
              onClick={() => void save()}
            >
              {busy ? "Saving…" : "Save"}
            </NeonButton>
            <NeonButton
              type="button"
              variant="negative"
              outline
              aria-label={`Discard changes to tag ${token}`}
              aria-disabled={busy || undefined}
              onClick={stopEditing}
            >
              Discard
            </NeonButton>
          </div>
        </div>
      )}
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

  // Each write empties the live region first, so a repeat of the same
  // sentence is announced again.
  const onSave = async (token: string, next: { chip?: string; name?: string }) => {
    setNotice("");
    await save({ token, ...next });
    setNotice(
      next.chip === undefined && next.name === undefined
        ? `${token} is now dropped from listings.`
        : `Saved ${token}.`,
    );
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
                    tags={tags}
                    onSave={onSave}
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
